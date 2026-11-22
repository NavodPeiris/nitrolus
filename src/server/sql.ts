import type { PostgresQuery } from './postgres.js';

/**
 * A Knex instance as the query port the Postgres stores use:
 * `postgresThreadStore(knexQuery(knex))`. `$1`-style placeholders become
 * Knex's `?` bindings.
 */
export function knexQuery(knex: {
  raw(sql: string, bindings: readonly unknown[]): PromiseLike<{ rows: any[] }>;
}): PostgresQuery {
  return {
    async query(text, params = []) {
      const bindings: unknown[] = [];
      // A literal `?` would be read by Knex as a binding, so escape it first.
      const sql = text.replace(/\?/g, '\\?').replace(/\$(\d+)/g, (_, n: string) => {
        bindings.push(params[Number(n) - 1]);
        return '?';
      });
      const result = await knex.raw(sql, bindings);
      return { rows: result.rows };
    },
  };
}

/** A Prisma client as the query port: `postgresThreadStore(prismaQuery(prisma))`. */
export function prismaQuery(prisma: {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): PromiseLike<T>;
}): PostgresQuery {
  return {
    async query(text, params = []) {
      return { rows: (await prisma.$queryRawUnsafe<any[]>(text, ...params)) ?? [] };
    },
  };
}
