import { ChatError, type ChatUser } from './chat.js';
import type { AllowancePort, MeterStat } from './meter.js';
import type { PostgresQuery } from './postgres.js';

/** How often an allowance starts over. */
export type AllowancePeriod = 'day' | 'week' | 'month';

/** The current period's start and end, in UTC. Weeks start on Monday. */
export function periodBounds(period: AllowancePeriod, now = new Date()) {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), period === 'month' ? 1 : now.getUTCDate()),
  );
  if (period === 'week') start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const end = new Date(start);
  if (period === 'day') end.setUTCDate(end.getUTCDate() + 1);
  else if (period === 'week') end.setUTCDate(end.getUTCDate() + 7);
  else end.setUTCMonth(end.getUTCMonth() + 1);
  return { start, end };
}

export interface AllowanceOptions {
  /** Requests per period: a number for everyone, or per user (e.g. by
   * plan). `null` is unlimited; 0 means no access. */
  limit: number | null | ((user: ChatUser) => number | null | Promise<number | null>);
  period: AllowancePeriod;
  /** Shown when the allowance is used up. */
  message?: string;
  now?: () => Date;
}

/** Where usage is counted. */
interface Counter {
  /** Counts one request; null when the limit is reached. */
  increment(owner: string, start: Date, limit: number | null): Promise<number | null>;
  decrement(owner: string, start: Date): Promise<void>;
  used(owner: string, start: Date): Promise<number>;
  addTokens(owner: string, start: Date, tokens: number): Promise<void>;
}

const NO_ACCESS = 'Your plan does not include the assistant';

function allowanceFrom(counter: Counter, options: AllowanceOptions) {
  const limitFor = async (user: ChatUser) =>
    typeof options.limit === 'function' ? await options.limit(user) : options.limit;
  return (user: ChatUser): AllowancePort => {
    const bounds = () => periodBounds(options.period, options.now?.() ?? new Date());
    return {
      async reserve() {
        const { start, end } = bounds();
        const limit = await limitFor(user);
        if (limit === 0) throw new ChatError(403, NO_ACCESS);
        const used = await counter.increment(user.id, start, limit);
        if (used === null)
          throw new ChatError(429, options.message ?? "You've used this period's messages");
        let released = false;
        return {
          periodStart: start,
          limit: limit ?? 0,
          used,
          remaining: limit === null ? null : limit - used,
          resetsAt: end,
          release: async () => {
            if (released) return;
            released = true;
            await counter.decrement(user.id, start);
          },
        };
      },
      async requireAccess() {
        if ((await limitFor(user)) === 0) throw new ChatError(403, NO_ACCESS);
        return bounds().start;
      },
      async currentStat(): Promise<MeterStat> {
        const { start, end } = bounds();
        const limit = await limitFor(user);
        const used = await counter.used(user.id, start);
        return {
          remainingPrompts: limit === null ? null : Math.max(0, limit - used),
          limit: limit ?? 0,
          used,
          resetsAt: end,
        };
      },
      addTokens: (periodStart, tokens) => counter.addTokens(user.id, periodStart, tokens),
    };
  };
}

/** Allowances counted in memory, for tests and local development. */
export function memoryAllowance(options: AllowanceOptions) {
  const rows = new Map<string, { used: number; tokens: number }>();
  const row = (owner: string, start: Date) => {
    const key = `${owner}\u0000${start.toISOString()}`;
    if (!rows.has(key)) rows.set(key, { used: 0, tokens: 0 });
    return rows.get(key)!;
  };
  return allowanceFrom(
    {
      async increment(owner, start, limit) {
        const r = row(owner, start);
        if (limit !== null && r.used >= limit) return null;
        return ++r.used;
      },
      async decrement(owner, start) {
        const r = row(owner, start);
        r.used = Math.max(0, r.used - 1);
      },
      async used(owner, start) {
        return row(owner, start).used;
      },
      async addTokens(owner, start, tokens) {
        row(owner, start).tokens += tokens;
      },
    },
    options,
  );
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/** The table `postgresAllowance` uses; run it in a migration. */
export function postgresAllowanceSchema(table = 'nitrolus_usage') {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  return `create table if not exists ${table} (
  owner_id text not null,
  period_start timestamptz not null,
  used integer not null default 0,
  tokens bigint not null default 0,
  primary key (owner_id, period_start)
);`;
}

/** Allowances counted in Postgres. Counting a request is one atomic
 * statement, so parallel requests can't go past the limit. */
export function postgresAllowance(db: PostgresQuery, options: AllowanceOptions & { table?: string }) {
  const table = options.table ?? 'nitrolus_usage';
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  return allowanceFrom(
    {
      async increment(owner, start, limit) {
        const { rows } = await db.query(
          `insert into ${table} as t (owner_id, period_start, used) values ($1, $2, 1)
           on conflict (owner_id, period_start) do update set used = t.used + 1
           where $3::integer is null or t.used < $3::integer
           returning used`,
          [owner, start.toISOString(), limit],
        );
        return rows[0] ? Number(rows[0].used) : null;
      },
      async decrement(owner, start) {
        await db.query(
          `update ${table} set used = greatest(used - 1, 0) where owner_id = $1 and period_start = $2`,
          [owner, start.toISOString()],
        );
      },
      async used(owner, start) {
        const { rows } = await db.query(
          `select used from ${table} where owner_id = $1 and period_start = $2`,
          [owner, start.toISOString()],
        );
        return rows[0] ? Number(rows[0].used) : 0;
      },
      async addTokens(owner, start, tokens) {
        await db.query(
          `insert into ${table} as t (owner_id, period_start, used, tokens) values ($1, $2, 0, $3)
           on conflict (owner_id, period_start) do update set tokens = t.tokens + excluded.tokens`,
          [owner, start.toISOString(), tokens],
        );
      },
    },
    options,
  );
}
