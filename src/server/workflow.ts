import type { PostgresQuery } from './postgres.js';

/** A workflow run as stored. */
export interface StoredRun {
  id: string;
  workflow: string;
  input: unknown;
  status: 'running' | 'waiting' | 'done' | 'failed';
  /** Finished steps' results, by step key. */
  steps: Record<string, { output: unknown } | { error: string }>;
  /** Events a waiting run was given, by name. */
  events: Record<string, unknown>;
  waitingFor?: string;
  output?: unknown;
  error?: string;
}

/** Where runs live. */
export interface RunStore {
  get(id: string): Promise<StoredRun | undefined>;
  save(run: StoredRun): Promise<void>;
}

export function memoryRunStore(): RunStore {
  const runs = new Map<string, StoredRun>();
  return {
    async get(id) {
      const run = runs.get(id);
      return run && structuredClone(run);
    },
    async save(run) {
      runs.set(run.id, structuredClone(run));
    },
  };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/** The table `postgresRunStore` uses; run it in a migration. */
export function postgresRunSchema(table = 'nitrolus_runs') {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  return `create table if not exists ${table} (
  id text primary key,
  workflow text not null,
  run jsonb not null,
  status text not null,
  updated_at timestamptz not null default now()
);`;
}

export function postgresRunStore(db: PostgresQuery, { table = 'nitrolus_runs' } = {}): RunStore {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  return {
    async get(id) {
      const { rows } = await db.query(`select run from ${table} where id = $1`, [id]);
      if (!rows[0]) return undefined;
      return typeof rows[0].run === 'string' ? JSON.parse(rows[0].run) : rows[0].run;
    },
    async save(run) {
      await db.query(
        `insert into ${table} (id, workflow, run, status) values ($1, $2, $3::jsonb, $4)
         on conflict (id) do update set run = excluded.run, status = excluded.status, updated_at = now()`,
        [run.id, run.workflow, JSON.stringify(run), run.status],
      );
    },
  };
}

/** Thrown inside a run to pause it until an event arrives. */
class Waiting {
  constructor(readonly event: string) {}
}

export interface StepOptions {
  /** Extra attempts after a failure. Default 0. */
  retries?: number;
  /** Wait before each retry, in ms. Default 200, doubled each time. */
  backoffMs?: number;
}

export interface WorkflowContext {
  runId: string;
  /**
   * A step whose result is stored. When the run resumes (after a restart or
   * a wait), finished steps return their stored result instead of running
   * again, so side effects happen once. Keys must be unique in a run.
   */
  step<T>(key: string, run: () => Promise<T>, options?: StepOptions): Promise<T>;
  /** Pauses the run until `resume(runId, event, data)`, e.g. a user's
   * approval, then returns `data`. */
  waitFor<T = unknown>(event: string): Promise<T>;
}

export interface Workflow<INPUT, OUTPUT> {
  name: string;
  run(input: INPUT, ctx: WorkflowContext): Promise<OUTPUT>;
}

/** A long task in steps that survives restarts and can wait for people. */
export function defineWorkflow<INPUT, OUTPUT>(workflow: Workflow<INPUT, OUTPUT>): Workflow<INPUT, OUTPUT> {
  return workflow;
}

export type RunResult<OUTPUT> =
  | { runId: string; status: 'done'; output: OUTPUT }
  | { runId: string; status: 'waiting'; waitingFor: string }
  | { runId: string; status: 'failed'; error: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs workflows against a store. A run is replayed from the start each
 * time it resumes; stored step results make the replay fast and safe, so
 * the code reads top to bottom with no state machine.
 */
export function workflowRunner(store: RunStore) {
  const running = new Map<string, Promise<RunResult<unknown>>>();

  async function execute<INPUT, OUTPUT>(workflow: Workflow<INPUT, OUTPUT>, run: StoredRun): Promise<RunResult<OUTPUT>> {
    const used = new Set<string>();
    const ctx: WorkflowContext = {
      runId: run.id,
      async step<T>(key: string, fn: () => Promise<T>, { retries = 0, backoffMs = 200 }: StepOptions = {}) {
        if (used.has(key)) throw new Error(`Step "${key}" is used twice in ${workflow.name}`);
        used.add(key);
        const done = run.steps[key];
        if (done) {
          if ('error' in done) throw new Error(done.error);
          return done.output as T;
        }
        for (let attempt = 0; ; attempt++) {
          try {
            const output = await fn();
            run.steps[key] = { output: output === undefined ? null : structuredClone(output) };
            await store.save(run);
            return output;
          } catch (error) {
            if (attempt >= retries) {
              run.steps[key] = { error: String((error as Error)?.message ?? error) };
              await store.save(run);
              throw error;
            }
            await sleep(backoffMs * 2 ** attempt);
          }
        }
      },
      async waitFor<T>(event: string) {
        if (event in run.events) return run.events[event] as T;
        throw new Waiting(event);
      },
    };
    try {
      const output = await workflow.run(run.input as INPUT, ctx);
      Object.assign(run, { status: 'done', output: output ?? null, waitingFor: undefined });
      await store.save(run);
      return { runId: run.id, status: 'done', output };
    } catch (error) {
      if (error instanceof Waiting) {
        Object.assign(run, { status: 'waiting', waitingFor: error.event });
        await store.save(run);
        return { runId: run.id, status: 'waiting', waitingFor: error.event };
      }
      const message = String((error as Error)?.message ?? error);
      Object.assign(run, { status: 'failed', error: message, waitingFor: undefined });
      await store.save(run);
      return { runId: run.id, status: 'failed', error: message };
    }
  }

  /** One execution per run at a time in this process. */
  const exclusive = <T>(runId: string, task: () => Promise<RunResult<T>>) => {
    const previous = running.get(runId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    running.set(runId, next as Promise<RunResult<unknown>>);
    void next.finally(() => running.get(runId) === next && running.delete(runId)).catch(() => undefined);
    return next;
  };

  return {
    /** Starts a run, or continues it if `runId` exists (e.g. after a
     * crash). */
    start<INPUT, OUTPUT>(workflow: Workflow<INPUT, OUTPUT>, runId: string, input: INPUT): Promise<RunResult<OUTPUT>> {
      return exclusive(runId, async () => {
        const existing = await store.get(runId);
        if (existing && existing.workflow !== workflow.name)
          throw new Error(`Run ${runId} belongs to ${existing.workflow}`);
        if (existing?.status === 'done') return { runId, status: 'done', output: existing.output as OUTPUT };
        if (existing?.status === 'waiting') return { runId, status: 'waiting', waitingFor: existing.waitingFor! };
        const run: StoredRun = existing ?? { id: runId, workflow: workflow.name, input, status: 'running', steps: {}, events: {} };
        run.status = 'running';
        await store.save(run);
        return execute(workflow, run);
      });
    },

    /** Gives a waiting run its event and continues it. */
    resume<OUTPUT>(workflow: Workflow<any, OUTPUT>, runId: string, event: string, data?: unknown): Promise<RunResult<OUTPUT>> {
      return exclusive(runId, async () => {
        const run = await store.get(runId);
        if (!run) throw new Error(`There is no run ${runId}`);
        if (run.status !== 'waiting' || run.waitingFor !== event)
          throw new Error(`Run ${runId} isn't waiting for "${event}"`);
        run.events[event] = data ?? null;
        run.status = 'running';
        await store.save(run);
        return execute(workflow, run);
      });
    },

    get: (runId: string) => store.get(runId),
  };
}
