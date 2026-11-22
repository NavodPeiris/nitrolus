import { createHash, randomUUID } from 'node:crypto';
import type { PostgresQuery } from '../server/postgres.js';

export interface ArtifactRecord {
  id: string;
  ownerId: string;
  name: string;
  latestRevision: number;
  threadId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactRevision {
  artifactId: string;
  revision: number;
  runtimeVersion: string;
  contentHash: string;
  byteSize: number;
  templateId?: string;
  data?: unknown;
  createdAt: string;
}

export interface ArtifactContent {
  html: string;
  runtimeVersion: string;
  templateId?: string;
  data?: unknown;
}

export class ArtifactConflictError extends Error {
  constructor(readonly latestRevision: number) {
    super(`The artifact changed: its latest revision is ${latestRevision}`);
  }
}
export class ArtifactNotFoundError extends Error {}

/** Where artifacts and their revisions live, scoped to their owner. Every
 * write carries an operation id (e.g. thread + tool call), so a retried
 * call returns the first result instead of writing twice. */
export interface ArtifactStore {
  findOperation(ownerId: string, operationId: string): Promise<{ artifactId: string; revision: number } | undefined>;
  create(input: { ownerId: string; name: string; threadId?: string; operationId: string; content: ArtifactContent }): Promise<{ artifact: ArtifactRecord; revision: number }>;
  /** Adds a revision on top of `baseRevision`; `ArtifactConflictError` if
   * someone else revised it first. */
  revise(input: { ownerId: string; artifactId: string; baseRevision: number; name?: string; operationId: string; content: ArtifactContent }): Promise<{ artifact: ArtifactRecord; revision: number }>;
  get(ownerId: string, id: string): Promise<ArtifactRecord | undefined>;
  list(ownerId: string): Promise<ArtifactRecord[]>;
  revisions(ownerId: string, id: string): Promise<ArtifactRevision[]>;
  /** A revision's page and details. Undefined when missing, or when the
   * stored bytes don't match their hash. */
  content(ownerId: string, id: string, revision: number): Promise<(ArtifactContent & ArtifactRevision) | undefined>;
  rename(ownerId: string, id: string, name: string): Promise<boolean>;
  delete(ownerId: string, id: string): Promise<boolean>;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const byteSize = (text: string) => new TextEncoder().encode(text).length;
/** A stable id for a new artifact from its operation, so a retry finds it. */
const idFor = (ownerId: string, operationId: string) => {
  const h = sha256(`${ownerId}:${operationId}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export function memoryArtifactStore(): ArtifactStore {
  const artifacts = new Map<string, ArtifactRecord>();
  const revisions = new Map<string, (ArtifactRevision & { html: string; operationId: string })[]>();
  const operations = new Map<string, { artifactId: string; revision: number }>();
  const owned = (ownerId: string, id: string) => {
    const artifact = artifacts.get(id);
    return artifact?.ownerId === ownerId ? artifact : undefined;
  };
  const addRevision = (artifact: ArtifactRecord, revision: number, operationId: string, content: ArtifactContent) => {
    const now = new Date().toISOString();
    revisions.set(artifact.id, [
      ...(revisions.get(artifact.id) ?? []),
      {
        artifactId: artifact.id,
        revision,
        runtimeVersion: content.runtimeVersion,
        contentHash: sha256(content.html),
        byteSize: byteSize(content.html),
        ...(content.templateId && { templateId: content.templateId, data: content.data }),
        createdAt: now,
        html: content.html,
        operationId,
      },
    ]);
    operations.set(`${artifact.ownerId}:${operationId}`, { artifactId: artifact.id, revision });
  };
  return {
    async findOperation(ownerId, operationId) {
      return operations.get(`${ownerId}:${operationId}`);
    },
    async create({ ownerId, name, threadId, operationId, content }) {
      const id = idFor(ownerId, operationId);
      const now = new Date().toISOString();
      if (!artifacts.has(id)) {
        const artifact = { id, ownerId, name, latestRevision: 1, ...(threadId && { threadId }), createdAt: now, updatedAt: now };
        artifacts.set(id, artifact);
        addRevision(artifact, 1, operationId, content);
      }
      return { artifact: structuredClone(artifacts.get(id)!), revision: 1 };
    },
    async revise({ ownerId, artifactId, baseRevision, name, operationId, content }) {
      const artifact = owned(ownerId, artifactId);
      if (!artifact) throw new ArtifactNotFoundError('No such artifact');
      if (artifact.latestRevision !== baseRevision) throw new ArtifactConflictError(artifact.latestRevision);
      artifact.latestRevision += 1;
      artifact.updatedAt = new Date().toISOString();
      if (name) artifact.name = name;
      addRevision(artifact, artifact.latestRevision, operationId, content);
      return { artifact: structuredClone(artifact), revision: artifact.latestRevision };
    },
    async get(ownerId, id) {
      const artifact = owned(ownerId, id);
      return artifact && structuredClone(artifact);
    },
    async list(ownerId) {
      return [...artifacts.values()].filter((a) => a.ownerId === ownerId).map((a) => structuredClone(a));
    },
    async revisions(ownerId, id) {
      if (!owned(ownerId, id)) return [];
      return (revisions.get(id) ?? []).map(({ html: _, operationId: __, ...rest }) => structuredClone(rest));
    },
    async content(ownerId, id, revision) {
      if (!owned(ownerId, id)) return undefined;
      const found = revisions.get(id)?.find((r) => r.revision === revision);
      if (!found || sha256(found.html) !== found.contentHash) return undefined;
      const { operationId: _, ...rest } = found;
      return structuredClone(rest);
    },
    async rename(ownerId, id, name) {
      const artifact = owned(ownerId, id);
      if (!artifact) return false;
      artifact.name = name;
      return true;
    },
    async delete(ownerId, id) {
      if (!owned(ownerId, id)) return false;
      artifacts.delete(id);
      revisions.delete(id);
      return true;
    },
  };
}

/** Object storage for pages (S3, R2, disk). */
export interface BlobStore {
  put(key: string, body: string, contentType: string): Promise<void>;
  get(key: string): Promise<string | undefined>;
  delete(key: string): Promise<void>;
}

export function memoryBlobStore(): BlobStore & { keys(): string[] } {
  const blobs = new Map<string, string>();
  return {
    async put(key, body) {
      blobs.set(key, body);
    },
    async get(key) {
      return blobs.get(key);
    },
    async delete(key) {
      blobs.delete(key);
    },
    keys: () => [...blobs.keys()],
  };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The tables `postgresArtifactStore` uses (`<prefix>_artifacts`,
 * `<prefix>_artifact_revisions`, `<prefix>_blob_cleanup`). */
export function postgresArtifactSchema(prefix = 'nitrolus') {
  if (!IDENTIFIER.test(prefix)) throw new Error(`"${prefix}" isn't a valid table prefix`);
  return `create table if not exists ${prefix}_artifacts (
  id text primary key,
  owner_id text not null,
  name text not null,
  latest_revision integer not null check (latest_revision > 0),
  thread_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ${prefix}_artifacts_owner_idx on ${prefix}_artifacts (owner_id, updated_at desc);
create table if not exists ${prefix}_artifact_revisions (
  artifact_id text not null references ${prefix}_artifacts (id) on delete cascade,
  revision integer not null,
  runtime_version text not null,
  content_hash text not null,
  byte_size integer not null,
  template_id text,
  data jsonb,
  operation_id text not null unique,
  html text,
  blob_key text unique,
  created_at timestamptz not null default now(),
  primary key (artifact_id, revision)
);
create table if not exists ${prefix}_blob_cleanup (
  key text primary key,
  ready_at timestamptz not null
);`;
}

/**
 * Artifacts in Postgres. Pages are stored inline, or in a `BlobStore` when
 * given. With a blob store, each upload is recorded first (cleaned up after
 * an hour unless committed), the revision is committed in one statement
 * that also checks the base revision, and deletions queue their blobs for
 * `sweep()` to remove. Writes never need a transaction from the caller.
 */
export function postgresArtifactStore(db: PostgresQuery, { prefix = 'nitrolus', blobs }: { prefix?: string; blobs?: BlobStore } = {}) {
  if (!IDENTIFIER.test(prefix)) throw new Error(`"${prefix}" isn't a valid table prefix`);
  const A = `${prefix}_artifacts`;
  const R = `${prefix}_artifact_revisions`;
  const C = `${prefix}_blob_cleanup`;
  const toRecord = (row: any): ArtifactRecord => ({
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    latestRevision: Number(row.latest_revision),
    ...(row.thread_id && { threadId: row.thread_id }),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  });
  const toRevision = (row: any): ArtifactRevision => ({
    artifactId: row.artifact_id,
    revision: Number(row.revision),
    runtimeVersion: row.runtime_version,
    contentHash: row.content_hash,
    byteSize: Number(row.byte_size),
    ...(row.template_id && { templateId: row.template_id, data: typeof row.data === 'string' ? JSON.parse(row.data) : row.data }),
    createdAt: new Date(row.created_at).toISOString(),
  });

  /** Uploads the page if a blob store is used; returns the columns to save. */
  async function stage(ownerId: string, artifactId: string, html: string) {
    if (!blobs) return { html, blobKey: null };
    const blobKey = `artifacts/${ownerId}/${artifactId}/${randomUUID()}.html`;
    await db.query(`insert into ${C} (key, ready_at) values ($1, now() + interval '1 hour') on conflict do nothing`, [blobKey]);
    await blobs.put(blobKey, html, 'text/html; charset=utf-8');
    return { html: null, blobKey };
  }
  const revisionValues = (content: ArtifactContent, operationId: string, staged: { html: string | null; blobKey: string | null }) => [
    content.runtimeVersion,
    sha256(content.html),
    byteSize(content.html),
    content.templateId ?? null,
    content.templateId ? JSON.stringify(content.data ?? null) : null,
    operationId,
    staged.html,
    staged.blobKey,
  ];

  const store: ArtifactStore & { sweep(batch?: number): Promise<number> } = {
    async findOperation(ownerId, operationId) {
      const { rows } = await db.query(
        `select r.artifact_id, r.revision from ${R} r join ${A} a on a.id = r.artifact_id where r.operation_id = $1 and a.owner_id = $2`,
        [`${ownerId}:${operationId}`, ownerId],
      );
      return rows[0] && { artifactId: rows[0].artifact_id, revision: Number(rows[0].revision) };
    },

    async create({ ownerId, name, threadId, operationId, content }) {
      const id = idFor(ownerId, operationId);
      const existing = await store.get(ownerId, id);
      if (existing) return { artifact: existing, revision: 1 }; // a retry: nothing to upload
      const staged = await stage(ownerId, id, content.html);
      await db.query(
        `with a as (
           insert into ${A} (id, owner_id, name, latest_revision, thread_id) values ($1, $2, $3, 1, $4)
           on conflict (id) do nothing returning id
         ), r as (
           insert into ${R} (artifact_id, revision, runtime_version, content_hash, byte_size, template_id, data, operation_id, html, blob_key)
           select id, 1, $5, $6, $7, $8, $9::jsonb, $10, $11, $12 from a returning artifact_id
         )
         delete from ${C} where key = $12 and exists (select 1 from r)`,
        [id, ownerId, name, threadId ?? null, ...revisionValues(content, `${ownerId}:${operationId}`, staged)],
      );
      const artifact = await store.get(ownerId, id);
      if (!artifact) throw new ArtifactNotFoundError('The artifact could not be created');
      return { artifact, revision: 1 };
    },

    async revise({ ownerId, artifactId, baseRevision, name, operationId, content }) {
      const staged = await stage(ownerId, artifactId, content.html);
      const { rows } = await db.query(
        `with a as (
           update ${A} set latest_revision = latest_revision + 1, name = coalesce($4, name), updated_at = now()
           where id = $1 and owner_id = $2 and latest_revision = $3
           returning id, latest_revision
         ), r as (
           insert into ${R} (artifact_id, revision, runtime_version, content_hash, byte_size, template_id, data, operation_id, html, blob_key)
           select id, latest_revision, $5, $6, $7, $8, $9::jsonb, $10, $11, $12 from a returning revision
         ), d as (
           delete from ${C} where key = $12 and exists (select 1 from r)
         )
         select revision from r`,
        [artifactId, ownerId, baseRevision, name ?? null, ...revisionValues(content, `${ownerId}:${operationId}`, staged)],
      );
      if (!rows[0]) {
        // The upload wasn't committed: let the next sweep remove it.
        if (staged.blobKey) await db.query(`update ${C} set ready_at = now() where key = $1`, [staged.blobKey]);
        const current = await store.get(ownerId, artifactId);
        if (!current) throw new ArtifactNotFoundError('No such artifact');
        throw new ArtifactConflictError(current.latestRevision);
      }
      return { artifact: (await store.get(ownerId, artifactId))!, revision: Number(rows[0].revision) };
    },

    async get(ownerId, id) {
      const { rows } = await db.query(`select * from ${A} where id = $1 and owner_id = $2`, [id, ownerId]);
      return rows[0] && toRecord(rows[0]);
    },

    async list(ownerId) {
      const { rows } = await db.query(`select * from ${A} where owner_id = $1 order by updated_at desc`, [ownerId]);
      return rows.map(toRecord);
    },

    async revisions(ownerId, id) {
      const { rows } = await db.query(
        `select r.* from ${R} r join ${A} a on a.id = r.artifact_id where a.id = $1 and a.owner_id = $2 order by r.revision`,
        [id, ownerId],
      );
      return rows.map(toRevision);
    },

    async content(ownerId, id, revision) {
      const { rows } = await db.query(
        `select r.* from ${R} r join ${A} a on a.id = r.artifact_id where a.id = $1 and a.owner_id = $2 and r.revision = $3`,
        [id, ownerId, revision],
      );
      if (!rows[0]) return undefined;
      const html: string | undefined = rows[0].blob_key ? await blobs?.get(rows[0].blob_key) : rows[0].html;
      if (html === undefined || sha256(html) !== rows[0].content_hash || byteSize(html) !== Number(rows[0].byte_size)) return undefined;
      return { ...toRevision(rows[0]), html, runtimeVersion: rows[0].runtime_version };
    },

    async rename(ownerId, id, name) {
      const { rows } = await db.query(`update ${A} set name = $3, updated_at = now() where id = $1 and owner_id = $2 returning id`, [id, ownerId, name]);
      return rows.length > 0;
    },

    async delete(ownerId, id) {
      const { rows } = await db.query(
        `with q as (
           insert into ${C} (key, ready_at)
           select r.blob_key, now() from ${R} r join ${A} a on a.id = r.artifact_id
           where a.id = $1 and a.owner_id = $2 and r.blob_key is not null
           on conflict (key) do update set ready_at = now()
         )
         delete from ${A} where id = $1 and owner_id = $2 returning id`,
        [id, ownerId],
      );
      return rows.length > 0;
    },

    /** Deletes queued blobs that no revision uses: deleted artifacts and
     * uploads that were never committed. Run it on a schedule. Returns how
     * many were removed. */
    async sweep(batch = 100) {
      if (!blobs) return 0;
      await db.query(`delete from ${C} c using ${R} r where r.blob_key = c.key`);
      const { rows } = await db.query(
        `delete from ${C} where key in (
           select key from ${C} where ready_at <= now() order by ready_at limit $1 for update skip locked
         ) returning key`,
        [batch],
      );
      let removed = 0;
      for (const { key } of rows) {
        try {
          await blobs.delete(key);
          removed++;
        } catch {
          await db.query(`insert into ${C} (key, ready_at) values ($1, now() + interval '15 minutes') on conflict do nothing`, [key]);
        }
      }
      return removed;
    },
  };
  return store;
}
