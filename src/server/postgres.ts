import type { UIMessage } from 'ai';
import type { ContinuationState } from './human-tools.js';
import { ThreadConflictError, threadTitle, type StoredThread, type ThreadStore } from './thread-store.js';

/** The one method the store needs. `pg`'s `Pool` and `Client`, PGlite and
 * most Postgres drivers have it. */
export interface PostgresQuery {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

export interface PostgresThreadStoreOptions {
  /** Default `nitrolus_threads`. May include a schema: `chat.threads`. */
  table?: string;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/** The table `postgresThreadStore` uses; run it in a migration. */
export function postgresThreadSchema(table = 'nitrolus_threads') {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  const index = table.replace('.', '_');
  return `create table if not exists ${table} (
  id text primary key,
  owner_id text not null,
  context text not null,
  messages jsonb not null,
  continuation jsonb,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ${index}_owner_idx on ${table} (owner_id, updated_at desc);`;
}

type Row = {
  id: string;
  owner_id: string;
  context: string;
  messages: UIMessage[] | string;
  continuation: ContinuationState | string | null;
  version: number;
};
const parse = <T>(value: T | string): T => (typeof value === 'string' ? JSON.parse(value) : value);
const toThread = (row: Row): StoredThread => ({
  id: row.id,
  ownerId: row.owner_id,
  context: row.context,
  messages: parse(row.messages),
  continuation: row.continuation === null ? null : parse(row.continuation),
  version: Number(row.version),
});

/**
 * Threads in a Postgres table (see `postgresThreadSchema`). A thread is
 * only read, replaced or deleted by its owner, and taking a continuation is
 * one atomic statement, so an answer is accepted once.
 */
export function postgresThreadStore(
  db: PostgresQuery,
  { table = 'nitrolus_threads' }: PostgresThreadStoreOptions = {},
): ThreadStore {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  return {
    async get(id, ownerId) {
      const { rows } = await db.query(
        `select * from ${table} where id = $1 and owner_id = $2`,
        [id, ownerId],
      );
      return rows[0] && toThread(rows[0]);
    },

    async find(id) {
      const { rows } = await db.query(`select * from ${table} where id = $1`, [id]);
      return rows[0] && toThread(rows[0]);
    },

    async save(thread, options) {
      const expected = options?.expectedVersion;
      if (expected === 0) {
        const { rows } = await db.query(
          `insert into ${table} (id, owner_id, context, messages, continuation)
           values ($1, $2, $3, $4::jsonb, $5::jsonb)
           on conflict (id) do nothing
           returning *`,
          [
            thread.id,
            thread.ownerId,
            thread.context,
            JSON.stringify(thread.messages),
            thread.continuation === null ? null : JSON.stringify(thread.continuation),
          ],
        );
        if (!rows[0]) throw new ThreadConflictError(thread.id);
        return toThread(rows[0]);
      }
      if (expected !== undefined) {
        // Only an update: a thread deleted since then must not come back.
        const { rows } = await db.query(
          `update ${table} set
             context = $3,
             messages = $4::jsonb,
             continuation = $5::jsonb,
             version = version + 1,
             updated_at = now()
           where id = $1 and owner_id = $2 and version = $6::integer
           returning *`,
          [
            thread.id,
            thread.ownerId,
            thread.context,
            JSON.stringify(thread.messages),
            thread.continuation === null ? null : JSON.stringify(thread.continuation),
            expected,
          ],
        );
        if (!rows[0]) throw new ThreadConflictError(thread.id);
        return toThread(rows[0]);
      }
      const { rows } = await db.query(
        `insert into ${table} as t (id, owner_id, context, messages, continuation)
         values ($1, $2, $3, $4::jsonb, $5::jsonb)
         on conflict (id) do update set
           context = excluded.context,
           messages = excluded.messages,
           continuation = excluded.continuation,
           version = t.version + 1,
           updated_at = now()
         where t.owner_id = excluded.owner_id
         returning *`,
        [
          thread.id,
          thread.ownerId,
          thread.context,
          JSON.stringify(thread.messages),
          thread.continuation === null ? null : JSON.stringify(thread.continuation),
        ],
      );
      if (!rows[0]) throw new Error('Thread belongs to another user');
      return toThread(rows[0]);
    },

    async delete(id, ownerId) {
      const { rows } = await db.query(
        `delete from ${table} where id = $1 and owner_id = $2 returning id`,
        [id, ownerId],
      );
      return rows.length > 0;
    },

    async list(ownerId, { context, limit = 50 } = {}) {
      const { rows } = await db.query(
        // The first user message's texts only: threads can be large.
        `select id, updated_at, jsonb_path_query_array(
           jsonb_path_query_first(messages, '$[*] ? (@.role == "user")'),
           '$.parts[*] ? (@.type == "text").text'
         ) as texts
         from ${table}
         where owner_id = $1 and ($2::text is null or context = $2::text)
         order by updated_at desc
         limit $3::integer`,
        [ownerId, context ?? null, limit],
      );
      return rows.map((row: { id: string; updated_at: Date | string; texts: string[] | string | null }) => ({
        id: row.id,
        title: threadTitle(row.texts === null ? null : parse(row.texts)),
        updatedAt: new Date(row.updated_at).toISOString(),
      }));
    },

    async takeContinuation(id, ownerId) {
      const { rows } = await db.query(
        `with taken as (
           select id, continuation from ${table}
           where id = $1 and owner_id = $2 and continuation is not null
           for update
         )
         update ${table} t set continuation = null, version = t.version + 1, updated_at = now()
         from taken where t.id = taken.id
         returning taken.continuation`,
        [id, ownerId],
      );
      return rows[0] ? parse(rows[0].continuation) : null;
    },
  };
}
