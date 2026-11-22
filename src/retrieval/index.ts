import { createHash } from "node:crypto";
import {
  cosineSimilarity,
  embed,
  embedMany,
  rerank,
  type EmbeddingModel,
  type LanguageModel,
  type RerankingModel,
} from "ai";
import * as z from "zod";
import { defineDecisions } from "../judge/index.js";
import type { PostgresQuery } from "../server/postgres.js";

// ── Chunking ──────────────────────────────────────────────────────────────

export interface ChunkOptions {
  /** Longest chunk, in characters. Default 1,000. */
  maxChars?: number;
  /** Sentences repeated at the start of the next chunk. Default 1. */
  overlapSentences?: number;
  /** "Sentences" longer than this are split at word boundaries. Default 400. */
  maxSentenceChars?: number;
}

/** Splits text into chunks of whole sentences, with a little overlap so a
 * thought cut between chunks is still found. */
export function chunkText(
  text: string,
  {
    maxChars = 1000,
    overlapSentences = 1,
    maxSentenceChars = 400,
  }: ChunkOptions = {},
): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  const sentences = (
    normalized.match(/[^.!?]+(?:[.!?]+["')\]]*|$)\s*/g) ?? [normalized]
  )
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((sentence) => {
      if (sentence.length <= maxSentenceChars) return [sentence];
      const pieces: string[] = [];
      let piece = "";
      for (const word of sentence.split(" ")) {
        if (piece && piece.length + word.length + 1 > maxSentenceChars) {
          pieces.push(piece);
          piece = word;
        } else piece = piece ? `${piece} ${word}` : word;
      }
      if (piece) pieces.push(piece);
      return pieces;
    });
  const chunks: string[] = [];
  let current: string[] = [];
  for (const sentence of sentences) {
    const length = current.join(" ").length;
    if (current.length && length + sentence.length + 1 > maxChars) {
      chunks.push(current.join(" "));
      current = current
        .slice(-overlapSentences)
        .filter((s) => s.length + sentence.length + 1 <= maxChars);
    }
    current.push(sentence);
  }
  if (current.length) chunks.push(current.join(" "));
  return chunks;
}

// ── Embedding ─────────────────────────────────────────────────────────────

export interface EmbedderOptions {
  model: EmbeddingModel;
  /** Expected vector size; vectors of another size are rejected. */
  dimensions: number;
  /** Texts per request when indexing. Default 128. */
  batchSize?: number;
  /** Put before search queries (instruction-tuned embedding models want
   * one), e.g. `Instruct: find lessons that answer the question\nQuery: `. */
  queryPrefix?: string;
  /** Query embeddings cached by text. Default 24 h, 2,000 entries. */
  queryCache?: { ttlMs: number; max: number } | false;
  /** Query embedding timeout. Default 4 s. */
  queryTimeoutMs?: number;
  /** Passed to the provider, e.g. `{ openai: { dimensions: 1536 } }`. */
  providerOptions?: Record<string, Record<string, unknown>>;
}

export function embedder(options: EmbedderOptions) {
  const batchSize = options.batchSize ?? 128;
  const cacheConfig =
    options.queryCache === false
      ? undefined
      : (options.queryCache ?? { ttlMs: 24 * 3600_000, max: 2000 });
  const cache = new Map<string, { at: number; vector: number[] }>();
  const check = (vector: number[]) => {
    if (vector.length !== options.dimensions)
      throw new Error(
        `The embedding model returned ${vector.length} dimensions; ${options.dimensions} were expected`,
      );
    return vector;
  };
  return {
    dimensions: options.dimensions,
    /** A stable id for what produced the vectors, for content hashes. */
    id: `${typeof options.model === "string" ? options.model : `${options.model.provider}:${options.model.modelId}`}:${options.dimensions}`,
    async documents(
      texts: string[],
      signal?: AbortSignal,
    ): Promise<number[][]> {
      const vectors: number[][] = [];
      for (let i = 0; i < texts.length; i += batchSize) {
        const { embeddings } = await embedMany({
          model: options.model,
          values: texts.slice(i, i + batchSize),
          maxRetries: 3,
          abortSignal: signal,
          providerOptions: options.providerOptions as never,
        });
        vectors.push(...embeddings.map(check));
      }
      return vectors;
    },
    async query(text: string, signal?: AbortSignal): Promise<number[]> {
      const value = `${options.queryPrefix ?? ""}${text}`;
      const hit = cacheConfig && cache.get(value);
      if (hit && Date.now() - hit.at < cacheConfig!.ttlMs) return hit.vector;
      const timeout = AbortSignal.timeout(options.queryTimeoutMs ?? 4000);
      const { embedding } = await embed({
        model: options.model,
        value,
        maxRetries: 1,
        abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        providerOptions: options.providerOptions as never,
      });
      check(embedding);
      if (cacheConfig) {
        if (cache.size >= cacheConfig.max)
          cache.delete(cache.keys().next().value!);
        cache.set(value, { at: Date.now(), vector: embedding });
      }
      return embedding;
    },
  };
}

export type Embedder = ReturnType<typeof embedder>;
export type IndexingEmbedder = Pick<Embedder, "id" | "documents">;

// ── Vector stores ─────────────────────────────────────────────────────────

/** One indexed item, e.g. a lesson, split into embedded chunks. */
export interface IndexedDocument {
  type: string;
  id: string;
  /** Separates tenants (workspaces, organizations). Default `default`. */
  namespace?: string;
  contentHash: string;
  metadata?: Record<string, unknown>;
  chunks: { index: number; content: string; embedding: number[] }[];
}

export interface VectorHit {
  type: string;
  id: string;
  chunkIndex: number;
  content: string;
  similarity: number;
  metadata: Record<string, unknown>;
}

export interface VectorQuery {
  topK: number;
  types?: readonly string[];
  namespace?: string;
}

export interface VectorStore {
  /** Replaces all chunks of one document. */
  replace(document: IndexedDocument): Promise<void>;
  delete(type: string, id: string, namespace?: string): Promise<void>;
  /** The stored content hash, to skip unchanged documents. */
  hashOf(
    type: string,
    id: string,
    namespace?: string,
  ): Promise<string | undefined>;
  query(vector: number[], query: VectorQuery): Promise<VectorHit[]>;
  count(namespace?: string): Promise<number>;
}

/** The part of a vector store needed by the indexer. */
export type IndexerStore = Pick<VectorStore, "replace" | "delete" | "hashOf">;

export function memoryVectorStore(): VectorStore {
  const docs = new Map<string, IndexedDocument>();
  const key = (type: string, id: string, namespace = "default") =>
    `${namespace}\u0000${type}\u0000${id}`;
  return {
    async replace(document) {
      docs.set(
        key(document.type, document.id, document.namespace),
        structuredClone(document),
      );
    },
    async delete(type, id, namespace) {
      docs.delete(key(type, id, namespace));
    },
    async hashOf(type, id, namespace) {
      return docs.get(key(type, id, namespace))?.contentHash;
    },
    async query(vector, { topK, types, namespace = "default" }) {
      const hits: VectorHit[] = [];
      for (const doc of docs.values()) {
        if (
          (doc.namespace ?? "default") !== namespace ||
          (types && !types.includes(doc.type))
        )
          continue;
        for (const chunk of doc.chunks)
          hits.push({
            type: doc.type,
            id: doc.id,
            chunkIndex: chunk.index,
            content: chunk.content,
            similarity: cosineSimilarity(vector, chunk.embedding),
            metadata: doc.metadata ?? {},
          });
      }
      return hits.sort((a, b) => b.similarity - a.similarity).slice(0, topK);
    },
    async count(namespace = "default") {
      return [...docs.values()]
        .filter((doc) => (doc.namespace ?? "default") === namespace)
        .reduce((sum, doc) => sum + doc.chunks.length, 0);
    },
  };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/** The pgvector table; run it in a migration. Needs the `vector` extension. */
export function pgvectorSchema({
  table = "nitrolus_vectors",
  dimensions,
}: {
  table?: string;
  dimensions: number;
}) {
  if (!IDENTIFIER.test(table))
    throw new Error(`"${table}" isn't a valid table name`);
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 16000)
    throw new Error("dimensions must be an integer from 1 to 16,000");
  const index = table.replace(".", "_");
  return `create extension if not exists vector;
create table if not exists ${table} (
  namespace text not null default 'default',
  type text not null,
  id text not null,
  chunk_index integer not null,
  content text not null,
  content_hash text not null,
  metadata jsonb not null default '{}',
  embedding vector(${dimensions}) not null,
  updated_at timestamptz not null default now(),
  primary key (namespace, type, id, chunk_index)
);
create index if not exists ${index}_embedding_idx on ${table} using hnsw (embedding vector_cosine_ops);`;
}

const toVector = (vector: number[]) => `[${vector.join(",")}]`;

/** Vectors in Postgres with pgvector; search uses the HNSW cosine index. */
export function pgvectorStore(
  db: PostgresQuery,
  { table = "nitrolus_vectors" }: { table?: string } = {},
): VectorStore {
  if (!IDENTIFIER.test(table))
    throw new Error(`"${table}" isn't a valid table name`);
  return {
    async replace(document) {
      const namespace = document.namespace ?? "default";
      // Upsert the new chunks, then drop any left over from a longer
      // version. Readers never see the document missing.
      const rows = document.chunks.map((chunk) => ({
        chunk_index: chunk.index,
        content: chunk.content,
        embedding: toVector(chunk.embedding),
      }));
      await db.query(
        `insert into ${table} (namespace, type, id, chunk_index, content, content_hash, metadata, embedding)
         select $1, $2, $3, r.chunk_index, r.content, $4, $5::jsonb, r.embedding::vector
         from jsonb_to_recordset($6::jsonb) as r(chunk_index integer, content text, embedding text)
         on conflict (namespace, type, id, chunk_index) do update set
           content = excluded.content, content_hash = excluded.content_hash, metadata = excluded.metadata,
           embedding = excluded.embedding, updated_at = now()`,
        [
          namespace,
          document.type,
          document.id,
          document.contentHash,
          JSON.stringify(document.metadata ?? {}),
          JSON.stringify(rows),
        ],
      );
      await db.query(
        `delete from ${table} where namespace = $1 and type = $2 and id = $3 and chunk_index >= $4`,
        [namespace, document.type, document.id, rows.length],
      );
    },
    async delete(type, id, namespace = "default") {
      await db.query(
        `delete from ${table} where namespace = $1 and type = $2 and id = $3`,
        [namespace, type, id],
      );
    },
    async hashOf(type, id, namespace = "default") {
      const { rows } = await db.query(
        `select content_hash from ${table} where namespace = $1 and type = $2 and id = $3 limit 1`,
        [namespace, type, id],
      );
      return rows[0]?.content_hash;
    },
    async query(vector, { topK, types, namespace = "default" }) {
      const { rows } = await db.query(
        `select type, id, chunk_index, content, metadata, 1 - (embedding <=> $1::vector) as similarity
         from ${table}
         where namespace = $2 and ($3::text[] is null or type = any($3::text[]))
         order by embedding <=> $1::vector
         limit $4`,
        [toVector(vector), namespace, types ? [...types] : null, topK],
      );
      return rows.map((row) => ({
        type: row.type,
        id: row.id,
        chunkIndex: Number(row.chunk_index),
        content: row.content,
        similarity: Number(row.similarity),
        metadata:
          typeof row.metadata === "string"
            ? JSON.parse(row.metadata)
            : row.metadata,
      }));
    },
    async count(namespace = "default") {
      const { rows } = await db.query(
        `select count(*)::int as n from ${table} where namespace = $1`,
        [namespace],
      );
      return Number(rows[0]?.n ?? 0);
    },
  };
}

// ── Indexing ──────────────────────────────────────────────────────────────

/** Something to make searchable. */
export interface IndexItem {
  type: string;
  id: string;
  /** Embedded with every chunk (for context) but not stored, e.g.
   * `Lesson: Joins — Course: SQL`. */
  header?: string;
  text: string;
  metadata?: Record<string, unknown>;
  namespace?: string;
}

export interface IndexerOptions {
  embedder: IndexingEmbedder;
  store: IndexerStore;
  chunk?: ChunkOptions;
  /** Bump to re-embed everything (e.g. after changing chunking). */
  version?: number;
  /** Preserve an existing index's chunk boundaries when adopting the indexer. */
  split?: (text: string) => string[];
  /** Preserve an existing index's content-hash encoding when adopting it. */
  hash?: (item: IndexItem) => string;
  /** Customize how each chunk is prepared for embedding. */
  embeddingText?: (item: IndexItem, content: string) => string;
}

/**
 * Keeps a vector store in step with the app's content. Unchanged items are
 * skipped by content hash (model, dimensions, version, header and text), so
 * calling `index` on every save is cheap. Call it from the app's job queue
 * for large backfills.
 */
export function indexer({
  embedder,
  store,
  chunk,
  version = 1,
  split,
  hash,
  embeddingText,
}: IndexerOptions) {
  const hashOf = (item: IndexItem) =>
    hash?.(item) ??
    createHash("sha256")
      .update(
        JSON.stringify([embedder.id, version, item.header ?? "", item.text]),
      )
      .digest("hex");

  async function index(
    item: IndexItem,
    signal?: AbortSignal,
    { force = false }: { force?: boolean } = {},
  ): Promise<"indexed" | "unchanged" | "removed"> {
    const contentHash = hashOf(item);
    if (
      !force &&
      (await store.hashOf(item.type, item.id, item.namespace)) === contentHash
    )
      return "unchanged";
    const chunks = split ? split(item.text) : chunkText(item.text, chunk);
    if (!chunks.length) {
      await store.delete(item.type, item.id, item.namespace);
      return "removed";
    }
    const vectors = await embedder.documents(
      chunks.map(
        (content) =>
          embeddingText?.(item, content) ??
          (item.header ? `${item.header}\n\n${content}` : content),
      ),
      signal,
    );
    await store.replace({
      type: item.type,
      id: item.id,
      namespace: item.namespace,
      contentHash,
      metadata: item.metadata,
      chunks: chunks.map((content, i) => ({
        index: i,
        content,
        embedding: vectors[i],
      })),
    });
    return "indexed";
  }

  return {
    index,
    remove: (type: string, id: string, namespace?: string) =>
      store.delete(type, id, namespace),
    /** Indexes many items, a few at a time, and reports failures instead of
     * stopping at the first. */
    async backfill(
      items: AsyncIterable<IndexItem> | Iterable<IndexItem>,
      {
        concurrency = 4,
        onProgress,
        signal,
      }: {
        concurrency?: number;
        onProgress?: (done: number) => void;
        signal?: AbortSignal;
      } = {},
    ) {
      const counts = { indexed: 0, unchanged: 0, removed: 0 };
      const failed: { type: string; id: string; error: string }[] = [];
      let done = 0;
      const running = new Set<Promise<void>>();
      for await (const item of items as AsyncIterable<IndexItem>) {
        signal?.throwIfAborted();
        const task = index(item, signal)
          .then((result) => void counts[result]++)
          .catch(
            (error) =>
              void failed.push({
                type: item.type,
                id: item.id,
                error: String(error?.message ?? error),
              }),
          )
          .finally(() => {
            running.delete(task);
            onProgress?.(++done);
          });
        running.add(task);
        if (running.size >= concurrency) await Promise.race(running);
      }
      await Promise.all(running);
      return { ...counts, failed };
    },
  };
}

// ── Search ────────────────────────────────────────────────────────────────

export interface SearchResult {
  type: string;
  id: string;
  score: number;
  /** The best matching passage, when found by meaning. */
  passage?: string;
  metadata: Record<string, unknown>;
}

/** Merges ranked candidate pools by key, summing scores and retaining the
 * first-seen order for ties. Later entries supply the remaining fields. */
export function mergeScoredCandidates<T extends { score: number }>(
  pools: readonly (readonly T[])[],
  keyOf: (candidate: T) => string,
): T[] {
  const merged = new Map<string, T>();
  for (const pool of pools) {
    for (const candidate of pool) {
      const key = keyOf(candidate);
      const existing = merged.get(key);
      merged.set(key, {
        ...candidate,
        score: (existing?.score ?? 0) + candidate.score,
      });
    }
  }
  return [...merged.values()].sort((a, b) => b.score - a.score);
}

/** Keeps the first item for each key, preserving input order. */
export function firstByKey<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = keyOf(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface CandidateRefinementOptions<T> {
  candidates: readonly T[];
  limit: number;
  /** One decision per candidate; reject the whole pass on an error. */
  relevance?: (candidates: readonly T[]) => Promise<readonly boolean[]>;
  /** Candidate indices in best-first order; reject the whole pass on error. */
  rerank?: (candidates: readonly T[]) => Promise<readonly number[]>;
  onRelevanceError?: (error: unknown) => void;
  onRerankError?: (error: unknown) => void;
}

/** Runs relevance filtering and reranking concurrently. A failed pass falls
 * back independently: relevance keeps all candidates and ranking keeps their
 * original order. */
export async function refineCandidates<T>({
  candidates,
  limit,
  relevance,
  rerank: rank,
  onRelevanceError,
  onRerankError,
}: CandidateRefinementOptions<T>): Promise<T[]> {
  if (candidates.length === 0) return [];
  const [judged, ranked] = await Promise.allSettled([
    Promise.resolve().then(() =>
      relevance ? relevance(candidates) : candidates.map(() => true),
    ),
    Promise.resolve().then(() =>
      rank ? rank(candidates) : candidates.map((_, i) => i),
    ),
  ]);
  const keep =
    judged.status === "fulfilled"
      ? judged.value
      : (onRelevanceError?.(judged.reason), candidates.map(() => true));
  const order =
    ranked.status === "fulfilled"
      ? ranked.value
      : (onRerankError?.(ranked.reason), candidates.map((_, i) => i));
  return order
    .filter((i) => keep[i])
    .slice(0, limit)
    .map((i) => candidates[i]);
}

export interface HybridSearchOptions {
  embedder: Embedder;
  store: VectorStore;
  types?: readonly string[];
  namespace?: string;
  /** Results wanted. Default 6. */
  limit?: number;
  /** Chunks below this similarity are dropped. Default 0.4. */
  minSimilarity?: number;
  /** Weight of the vector score against keyword scores. Default 3. */
  vectorWeight?: number;
  /** The app's own lexical side (full-text, tags, names), with scores. */
  keyword?: (
    query: string,
    limit: number,
  ) => Promise<Omit<SearchResult, "passage">[]>;
  /** Optional second pass over the best candidates. Both parts fail open:
   * if a call fails or times out, results keep retrieval order. */
  refine?: {
    /** Keeps only candidates a model judges relevant (probability ≥ 0.5). */
    relevance?: { model: LanguageModel; question?: string };
    /** Reorders the kept candidates. */
    rerank?: RerankingModel;
    /** Candidates refined. Default 12. */
    maxCandidates?: number;
    /** Default 8 s. */
    timeoutMs?: number;
    /** The text a candidate is judged on. Default: its passage or title. */
    describe?: (result: SearchResult) => string;
  };
  signal?: AbortSignal;
}

/**
 * Hybrid search: meaning (vectors) plus the app's keyword side, merged by
 * score, then optionally checked by a model and reranked. One best passage
 * per document.
 */
export async function hybridSearch(
  query: string,
  options: HybridSearchOptions,
): Promise<SearchResult[]> {
  const limit = options.limit ?? 6;
  const minSimilarity = options.minSimilarity ?? 0.4;
  const weight = options.vectorWeight ?? 3;
  const pool = limit * 3;

  const [vectorHits, keywordHits] = await Promise.all([
    options.embedder
      .query(query, options.signal)
      .then((vector) =>
        options.store.query(vector, {
          topK: pool * 3,
          types: options.types,
          namespace: options.namespace,
        }),
      )
      .catch(() => [] as VectorHit[]), // keyword results still come back
    options.keyword?.(query, pool).catch(() => []) ?? Promise.resolve([]),
  ]);

  const merged = new Map<string, SearchResult>();
  for (const hit of vectorHits) {
    if (hit.similarity < minSimilarity) continue;
    const key = `${hit.type}:${hit.id}`;
    const existing = merged.get(key);
    if (existing && (existing.score ?? 0) >= hit.similarity * weight) continue;
    merged.set(key, {
      type: hit.type,
      id: hit.id,
      score: hit.similarity * weight,
      passage: hit.content,
      metadata: hit.metadata,
    });
  }
  for (const hit of keywordHits) {
    const key = `${hit.type}:${hit.id}`;
    const existing = merged.get(key);
    if (existing) existing.score += hit.score;
    else merged.set(key, { ...hit });
  }
  let results = [...merged.values()].sort((a, b) => b.score - a.score);
  if (!options.refine) return results.slice(0, limit);

  const refine = options.refine;
  const candidates = results.slice(0, refine.maxCandidates ?? 12);
  const describe =
    refine.describe ??
    ((r: SearchResult) =>
      r.passage ?? String(r.metadata.title ?? `${r.type} ${r.id}`));
  const timeout = AbortSignal.timeout(refine.timeoutMs ?? 8000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;

  const [kept, order] = await Promise.allSettled([
    refine.relevance
      ? Promise.all(
          candidates.map(async (candidate) => {
            const check = defineDecisions({
              name: "relevance",
              model: refine.relevance!.model,
              questions: {
                relevant: {
                  type: "boolean",
                  ask:
                    refine.relevance!.question ??
                    "Does this passage help answer the query?",
                },
              },
              onError: "open",
            });
            const answer = await check.decide(
              { query, passage: describe(candidate) },
              { signal },
            );
            return !answer || answer.relevant >= 0.5;
          }),
        )
      : Promise.resolve(candidates.map(() => true)),
    refine.rerank
      ? rerank({
          model: refine.rerank,
          query,
          documents: candidates.map(describe),
          abortSignal: signal,
        }).then((r) =>
          r.ranking.map(
            (entry: { originalIndex: number }) => entry.originalIndex,
          ),
        )
      : Promise.resolve(candidates.map((_, i) => i)),
  ]);
  const keep =
    kept.status === "fulfilled" ? kept.value : candidates.map(() => true);
  const ranking =
    order.status === "fulfilled" ? order.value : candidates.map((_, i) => i);
  results = ranking.filter((i) => keep[i]).map((i) => candidates[i]);
  return results.slice(0, limit);
}

/** A search tool over `hybridSearch` for an agent. */
export const searchInputSchema = z.object({
  query: z
    .string()
    .min(2)
    .describe("What the user is looking for, in their words"),
  types: z.array(z.string()).optional().describe("Only these kinds of content"),
});
