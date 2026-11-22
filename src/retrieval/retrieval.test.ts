import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  MockEmbeddingModelV4,
  MockLanguageModelV4,
  MockRerankingModelV4,
} from "ai/test";
import { describe, expect, it, vi } from "vitest";
import {
  chunkText,
  embedder,
  firstByKey,
  hybridSearch,
  indexer,
  memoryVectorStore,
  mergeScoredCandidates,
  pgvectorSchema,
  pgvectorStore,
  refineCandidates,
  type VectorStore,
} from "./index.js";

describe("candidate pooling", () => {
  it("deduplicates first-seen items and sums source scores with stable ties", () => {
    const vector = [
      { type: "lesson", id: "a", score: 3, title: "Vector title" },
      { type: "lesson", id: "b", score: 2, title: "B" },
    ];
    const tags = [
      { type: "lesson", id: "a", score: 1, title: "Tag title" },
      { type: "lesson", id: "c", score: 4, title: "C" },
    ];

    expect(
      mergeScoredCandidates(
        [vector, tags],
        (item) => `${item.type}:${item.id}`,
      ),
    ).toEqual([
      { type: "lesson", id: "a", score: 4, title: "Tag title" },
      { type: "lesson", id: "c", score: 4, title: "C" },
      { type: "lesson", id: "b", score: 2, title: "B" },
    ]);
    expect(
      firstByKey([...vector, ...tags], (item) => `${item.type}:${item.id}`).map(
        (item) => item.id,
      ),
    ).toEqual(["a", "b", "c"]);
  });
});

describe("refineCandidates", () => {
  it("runs filtering and ranking together, then filters ranked indices", async () => {
    const calls: string[] = [];
    let resolveRelevance!: (value: boolean[]) => void;
    let resolveRerank!: (value: number[]) => void;
    const pending = refineCandidates({
      candidates: ["a", "b", "c"],
      limit: 2,
      relevance: () => {
        calls.push("relevance");
        return new Promise((resolve) => {
          resolveRelevance = resolve;
        });
      },
      rerank: () => {
        calls.push("rerank");
        return new Promise((resolve) => {
          resolveRerank = resolve;
        });
      },
    });

    await Promise.resolve();
    expect(calls).toEqual(["relevance", "rerank"]);
    resolveRelevance([true, false, true]);
    resolveRerank([2, 1, 0]);
    const results = await pending;
    expect(results).toEqual(["c", "a"]);
  });

  it("falls back independently to keeping all candidates and input order", async () => {
    const relevanceError = new Error("judge unavailable");
    const rerankError = new Error("reranker unavailable");
    const onRelevanceError = vi.fn();
    const onRerankError = vi.fn();

    const relevanceFallback = await refineCandidates({
      candidates: ["a", "b", "c"],
      limit: 3,
      relevance: async () => {
        throw relevanceError;
      },
      rerank: async () => [2, 0, 1],
      onRelevanceError,
    });

    const rerankFallback = await refineCandidates({
      candidates: ["a", "b", "c"],
      limit: 3,
      relevance: async () => [false, true, true],
      rerank: async () => {
        throw rerankError;
      },
      onRerankError,
    });

    expect(relevanceFallback).toEqual(["c", "a", "b"]);
    expect(rerankFallback).toEqual(["b", "c"]);
    expect(onRelevanceError).toHaveBeenCalledWith(relevanceError);
    expect(onRerankError).toHaveBeenCalledWith(rerankError);
  });
});

/** Embeds by keyword presence, so similarity is predictable. */
const KEYWORDS = ["join", "window", "index", "chart"];
const embedText = (text: string) => {
  const lower = text.toLowerCase();
  const v = KEYWORDS.map((k) => (lower.includes(k) ? 1 : 0));
  return v.some(Boolean) ? v : [0, 0, 0, 0.01];
};
const embeddingModel = () =>
  new MockEmbeddingModelV4({
    doEmbed: async ({ values }: { values: string[] }) => ({
      embeddings: values.map(embedText),
      warnings: [],
    }),
  } as never);

describe("chunkText", () => {
  it("keeps whole sentences, overlaps one, and splits run-ons at words", () => {
    const text =
      "One two three. Four five six. Seven eight nine. Ten eleven twelve.";
    expect(chunkText(text, { maxChars: 32 })).toEqual([
      "One two three. Four five six.",
      "Four five six. Seven eight nine.",
      "Ten eleven twelve.",
    ]);
    const long = "word ".repeat(200).trim();
    expect(
      chunkText(long, { maxSentenceChars: 50, maxChars: 120 }).every(
        (c) => c.length <= 120,
      ),
    ).toBe(true);
    expect(chunkText("   ")).toEqual([]);
  });
});

const lessons = [
  {
    type: "lesson",
    id: "l1",
    header: "Lesson: Joins",
    text: "A join combines rows from two tables. Inner joins keep matches.",
    metadata: { title: "Joins" },
  },
  {
    type: "lesson",
    id: "l2",
    header: "Lesson: Windows",
    text: "A window function computes over related rows.",
    metadata: { title: "Window functions" },
  },
  {
    type: "course",
    id: "c1",
    text: "Learn to build a chart in a dashboard.",
    metadata: { title: "Charts" },
  },
];

async function indexed(store: VectorStore) {
  const model = embeddingModel();
  const embed = embedder({ model, dimensions: 4, queryPrefix: "Query: " });
  const index = indexer({ embedder: embed, store });
  const first = await index.backfill(lessons);
  return { model, embed, index, first };
}

describe.each([
  [
    "memory",
    async () => ({ store: memoryVectorStore(), close: async () => undefined }),
  ],
  [
    "pgvector (PGlite)",
    async () => {
      const db = new PGlite({ extensions: { vector } });
      await db.exec(pgvectorSchema({ dimensions: 4 }));
      return { store: pgvectorStore(db), close: () => db.close() };
    },
  ],
] as const)("retrieval on %s", (_, open) => {
  it("indexes, skips unchanged items, and finds by meaning", async () => {
    const { store, close } = await open();
    const { model, embed, index, first } = await indexed(store);
    expect(first).toMatchObject({ indexed: 3, unchanged: 0, failed: [] });
    const calls = model.doEmbedCalls.length;
    expect(await index.index(lessons[0])).toBe("unchanged");
    expect(model.doEmbedCalls.length).toBe(calls);
    expect(
      await index.index({
        ...lessons[0],
        text: "A join combines rows. Outer joins keep everything.",
      }),
    ).toBe("indexed");

    const hits = await store.query(await embed.query("how do joins work"), {
      topK: 3,
    });
    expect(hits[0]).toMatchObject({ type: "lesson", id: "l1" });
    expect(hits[0].similarity).toBeCloseTo(1);
    expect(
      (
        await store.query(await embed.query("join"), {
          topK: 3,
          types: ["course"],
        })
      ).every((h) => h.type === "course"),
    ).toBe(true);
    await index.remove("lesson", "l1");
    expect(
      (await store.query(await embed.query("join"), { topK: 1 }))[0]?.id,
    ).not.toBe("l1");
    await close();
  });
});

describe("hybridSearch", () => {
  it("merges vector and keyword scores, drops weak matches, and refines with a judge and a reranker", async () => {
    const store = memoryVectorStore();
    const { embed } = await indexed(store);
    const keyword = vi.fn(async () => [
      {
        type: "lesson",
        id: "l2",
        score: 4,
        metadata: { title: "Window functions" },
      },
    ]);
    const plain = await hybridSearch("joins", {
      embedder: embed,
      store,
      keyword,
    });
    expect(plain.map((r) => r.id)).toEqual(["l2", "l1"]); // keyword 4 beats vector 3
    expect(plain[1].passage).toContain("join");

    const judge = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        const relevant = JSON.stringify(prompt).toLowerCase().includes("window")
          ? 0.1
          : 0.9;
        return {
          content: [{ type: "text", text: JSON.stringify({ relevant }) }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        } as never;
      },
    });
    const refined = await hybridSearch("joins", {
      embedder: embed,
      store,
      keyword,
      refine: { relevance: { model: judge } },
    });
    expect(refined.map((r) => r.id)).toEqual(["l1"]);

    const reranker = new MockRerankingModelV4({
      doRerank: async ({
        documents,
      }: {
        documents: { values: unknown[] };
      }) => ({
        ranking: documents.values
          .map((_, i) => ({ index: i, relevanceScore: i }))
          .reverse(),
      }),
    } as never);
    const reranked = await hybridSearch("joins", {
      embedder: embed,
      store,
      keyword,
      refine: { rerank: reranker },
    });
    expect(reranked.map((r) => r.id)).toEqual(["l1", "l2"]);

    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("down");
      },
    });
    const open = await hybridSearch("joins", {
      embedder: embed,
      store,
      keyword,
      refine: { relevance: { model: failing } },
    });
    expect(open.map((r) => r.id)).toEqual(["l2", "l1"]); // fails open
  });

  it("caches query embeddings and rejects vectors of the wrong size", async () => {
    const model = embeddingModel();
    const embed = embedder({ model, dimensions: 4 });
    await embed.query("join");
    await embed.query("join");
    expect(model.doEmbedCalls).toHaveLength(1);
    await expect(
      embedder({ model, dimensions: 8 }).documents(["x"]),
    ).rejects.toThrow("8 were expected");
  });
});

describe("indexer compatibility options", () => {
  it("uses custom chunking and hashing, and force bypasses the unchanged check", async () => {
    const model = embeddingModel();
    const embed = embedder({ model, dimensions: 4 });
    const store = memoryVectorStore();
    const index = indexer({
      embedder: embed,
      store,
      split: (text) => [`legacy:${text}`],
      hash: (item) => `legacy:${item.type}:${item.id}:${item.text}`,
      embeddingText: (item, content) => `${item.header}\n\n${content}`,
    });
    const item = {
      type: "lesson",
      id: "legacy",
      header: "Lesson: Joins",
      text: "join rows",
    };

    expect(await index.index(item)).toBe("indexed");
    expect(await store.hashOf(item.type, item.id)).toBe(
      "legacy:lesson:legacy:join rows",
    );
    expect((await store.query([1, 0, 0, 0], { topK: 1 }))[0]?.content).toBe(
      "legacy:join rows",
    );

    const calls = model.doEmbedCalls.length;
    expect(await index.index(item)).toBe("unchanged");
    expect(model.doEmbedCalls).toHaveLength(calls);
    expect(await index.index(item, undefined, { force: true })).toBe("indexed");
    expect(model.doEmbedCalls).toHaveLength(calls + 1);
  });
});
