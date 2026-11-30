import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware, type ToolSet, type UIMessage } from 'ai';
import { emptyTape, recordModel, recordTools, type Tape } from '../engine/tape.js';
import { traceModel, traceTools, type Span } from '../engine/trace.js';
import type { PostgresQuery } from './postgres.js';

/** One timed piece of a turn, from its start. */
export interface TraceSpan {
  kind: 'model' | 'tool';
  name: string;
  startMs: number;
  endMs: number;
  /** Model calls: time to the first token. */
  ttftMs?: number;
  tokens?: { input: number; cached: number; output: number };
  /** Tool calls: the call's id. */
  toolCallId?: string;
  error?: string;
}

/** Where a turn's time, tokens and money went. */
export interface TurnTrace {
  startedAt: string;
  durationMs: number;
  spans: TraceSpan[];
  tokens: { input: number; cached: number; output: number; total: number };
  /** Share of input tokens the provider read from its cache. */
  cacheRatio: number;
  /** With `pricing`: what the turn cost, in US dollars. */
  costUsd?: number;
}

/** Prices in US dollars per million tokens, or a function of the turn's
 * usage and model. */
export type Pricing =
  | { input: number; output: number; cachedInput?: number }
  | ((usage: { input: number; cached: number; output: number }, modelId: string) => number);

/** One recorded turn: everything needed to see it again, replay it with no
 * network, or run it against a changed prompt or model. */
export interface Recording {
  id: string;
  threadId: string;
  userId: string;
  at: string;
  /** The page context the client sent. */
  context: unknown;
  toolChoice?: string;
  system: string;
  /** The thread before the turn. */
  history: UIMessage[];
  /** What started the turn: the user's message, or the reply with answers. */
  message: UIMessage;
  /** What the turn added. */
  reply: UIMessage[];
  tape: Tape;
  trace: TurnTrace;
  aborted: boolean;
  /** E.g. `reported` when a user flagged it, `check` once kept as a test. */
  labels: string[];
}

export interface RecordingQuery {
  threadId?: string;
  userId?: string;
  since?: Date;
  until?: Date;
  label?: string;
  /** Newest first; default 50. */
  limit?: number;
}

/** Where recordings live. */
export interface RecordingStore {
  save(recording: Recording): Promise<void>;
  get(id: string): Promise<Recording | undefined>;
  list(query?: RecordingQuery): Promise<Recording[]>;
  label(id: string, labels: string[]): Promise<void>;
}

export interface RecorderOptions<USER = { id: string }> {
  store: RecordingStore;
  /** Which turns to keep: a share (`0.1` keeps one in ten) or a rule.
   * Default: all. */
  sample?: number | ((turn: { user: USER; threadId: string }) => boolean);
  /** Takes out what shouldn't be kept (emails, keys) before saving. */
  redact?: (recording: Recording) => Recording;
  /** Who may read recordings through `GET /recordings`: developers and
   * support. Default: nobody, so recordings stay server-side. */
  access?: (user: USER) => boolean | Promise<boolean>;
}

const matches = (recording: Recording, query: RecordingQuery) =>
  (!query.threadId || recording.threadId === query.threadId) &&
  (!query.userId || recording.userId === query.userId) &&
  (!query.since || recording.at >= query.since.toISOString()) &&
  (!query.until || recording.at < query.until.toISOString()) &&
  (!query.label || recording.labels.includes(query.label));

/** Recordings in memory, the newest `max` (default 1,000): for development. */
export function memoryRecordingStore({ max = 1000 }: { max?: number } = {}): RecordingStore {
  const recordings = new Map<string, Recording>();
  return {
    async save(recording) {
      recordings.set(recording.id, structuredClone(recording));
      while (recordings.size > max) recordings.delete(recordings.keys().next().value!);
    },
    async get(id) {
      const found = recordings.get(id);
      return found && structuredClone(found);
    },
    async list(query = {}) {
      return [...recordings.values()]
        .filter((recording) => matches(recording, query))
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, query.limit ?? 50)
        .map((recording) => structuredClone(recording));
    },
    async label(id, labels) {
      const found = recordings.get(id);
      if (found) found.labels = [...new Set([...found.labels, ...labels])];
    },
  };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/** The table `postgresRecordingStore` uses; run it in a migration. */
export function postgresRecordingSchema(table = 'nitrolus_recordings') {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  const index = table.replace('.', '_');
  return `create table if not exists ${table} (
  id text primary key,
  thread_id text not null,
  user_id text not null,
  at timestamptz not null,
  labels text[] not null default '{}',
  body jsonb not null
);
create index if not exists ${index}_thread_idx on ${table} (thread_id, at desc);
create index if not exists ${index}_at_idx on ${table} (at desc);`;
}

/** Recordings in Postgres (`pg`, PGlite, `knexQuery`, `prismaQuery`). */
export function postgresRecordingStore(db: PostgresQuery, { table = 'nitrolus_recordings' }: { table?: string } = {}): RecordingStore {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  const parse = (row: { body: Recording | string; labels: string[] }) => {
    const recording = typeof row.body === 'string' ? (JSON.parse(row.body) as Recording) : row.body;
    return { ...recording, labels: row.labels };
  };
  return {
    async save(recording) {
      const { labels, ...body } = recording;
      await db.query(
        `insert into ${table} (id, thread_id, user_id, at, labels, body) values ($1, $2, $3, $4, $5, $6)
         on conflict (id) do update set labels = excluded.labels, body = excluded.body`,
        [recording.id, recording.threadId, recording.userId, recording.at, labels, JSON.stringify(body)],
      );
    },
    async get(id) {
      const { rows } = await db.query(`select body, labels from ${table} where id = $1`, [id]);
      return rows[0] && parse(rows[0]);
    },
    async list(query = {}) {
      const where: string[] = [];
      const params: unknown[] = [];
      const add = (sql: string, value: unknown) => {
        params.push(value);
        where.push(sql.replace('?', `$${params.length}`));
      };
      if (query.threadId) add('thread_id = ?', query.threadId);
      if (query.userId) add('user_id = ?', query.userId);
      if (query.since) add('at >= ?', query.since.toISOString());
      if (query.until) add('at < ?', query.until.toISOString());
      if (query.label) add('? = any(labels)', query.label);
      params.push(query.limit ?? 50);
      const { rows } = await db.query(
        `select body, labels from ${table}${where.length ? ` where ${where.join(' and ')}` : ''} order by at desc limit $${params.length}`,
        params,
      );
      return rows.map(parse);
    },
    async label(id, labels) {
      await db.query(`update ${table} set labels = array(select distinct unnest(labels || $2::text[])) where id = $1`, [id, labels]);
    },
  };
}

const costOf = (pricing: Pricing, usage: { input: number; cached: number; output: number }, modelId: string) =>
  typeof pricing === 'function'
    ? pricing(usage, modelId)
    : ((usage.input - usage.cached) * pricing.input + usage.cached * (pricing.cachedInput ?? pricing.input) + usage.output * pricing.output) / 1e6;

const isModelObject = (model: LanguageModel): model is Exclude<LanguageModel, string> =>
  typeof model === 'object' && model !== null && (model as { specificationVersion?: string }).specificationVersion === 'v4';

/**
 * Instruments one turn: times its model and tool calls and, with `record`,
 * keeps a tape of them. The model and tools it returns are used in the
 * turn's place; `done()` gives the trace (and the tape).
 */
export function instrumentTurn<TOOLS extends ToolSet>({
  model,
  tools,
  record,
  pricing,
}: {
  model: LanguageModel;
  tools: TOOLS;
  record: boolean;
  pricing?: Pricing;
}) {
  const startedAt = Date.now();
  const spans: Span[] = [];
  const tape = emptyTape();
  const onSpan = (span: Span) => spans.push(span);
  const middleware: LanguageModelMiddleware[] = [traceModel(onSpan), ...(record ? [recordModel(tape)] : [])];
  const wrapped = isModelObject(model) ? wrapLanguageModel({ model: model as never, middleware }) : model;
  let instrumentedTools = traceTools(tools, onSpan);
  if (record) instrumentedTools = recordTools(instrumentedTools, tape);
  const modelId = isModelObject(model) ? `${(model as { provider: string }).provider}:${(model as { modelId: string }).modelId}` : String(model);

  return {
    model: wrapped as LanguageModel,
    tools: instrumentedTools,
    tape,
    done(): TurnTrace {
      const tokens = { input: 0, cached: 0, output: 0, total: 0 };
      const traced: TraceSpan[] = spans
        .sort((a, b) => a.startTime - b.startTime)
        .map((span) => {
          const input = Number(span.attributes['tokens.input'] ?? 0);
          const cached = Number(span.attributes['tokens.cached'] ?? 0);
          const output = Number(span.attributes['tokens.output'] ?? 0);
          if (span.kind === 'model') {
            tokens.input += input;
            tokens.cached += cached;
            tokens.output += output;
          }
          return {
            kind: span.kind,
            name: span.name,
            startMs: span.startTime - startedAt,
            endMs: span.endTime - startedAt,
            ...(span.attributes['ttft.ms'] !== undefined && { ttftMs: Number(span.attributes['ttft.ms']) }),
            ...(span.kind === 'model' && { tokens: { input, cached, output } }),
            ...(span.attributes['tool.call_id'] !== undefined && { toolCallId: String(span.attributes['tool.call_id']) }),
            ...(span.error && { error: span.error }),
          };
        });
      tokens.total = tokens.input + tokens.output;
      return {
        startedAt: new Date(startedAt).toISOString(),
        durationMs: Date.now() - startedAt,
        spans: traced,
        tokens,
        cacheRatio: tokens.input ? tokens.cached / tokens.input : 0,
        ...(pricing && { costUsd: costOf(pricing, tokens, modelId) }),
      };
    },
  };
}

/** Whether to record this turn. */
export const shouldRecord = <USER>(options: RecorderOptions<USER> | undefined, turn: { user: USER; threadId: string }) => {
  if (!options) return false;
  const { sample = 1 } = options;
  return typeof sample === 'function' ? sample(turn) : Math.random() < sample;
};
