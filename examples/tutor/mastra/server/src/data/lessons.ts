import { PGlite } from '@electric-sql/pglite';

/** The lesson tables. Mia has an order but no customer row, and Ken is a
 * customer with no orders, so inner and outer joins give different rows. */
export const TABLES = {
  orders: [
    { id: 1, customer: 'Ada', total: 120.5, status: 'shipped' },
    { id: 2, customer: 'Grace', total: 89, status: 'pending' },
    { id: 3, customer: 'Linus', total: 42.25, status: 'shipped' },
    { id: 4, customer: 'Ada', total: 15, status: 'shipped' },
    { id: 5, customer: 'Mia', total: 60, status: 'cancelled' },
  ],
  customers: [
    { id: 1, name: 'Ada', country: 'UK' },
    { id: 2, name: 'Grace', country: 'US' },
    { id: 3, name: 'Linus', country: 'FI' },
    { id: 4, name: 'Ken', country: 'JP' },
  ],
};
export type TableName = keyof typeof TABLES;
export const TABLE_NAMES = Object.keys(TABLES) as [TableName, ...TableName[]];

/** The same tables for the scene kit's walkthroughs, which compute every
 * step with their own PostgreSQL subset. */
export const DATASETS = {
  orders: {
    columns: ['id:int', 'customer:text', 'total:number', 'status:text'],
    rows: TABLES.orders.map((o) => [o.id, o.customer, o.total, o.status]),
    note: 'Mia (order 5) has no customer row; Ada has two orders',
  },
  customers: {
    columns: ['id:int', 'name:text', 'country:text'],
    rows: TABLES.customers.map((c) => [c.id, c.name, c.country]),
    note: 'Ken (4) has no orders; orders join customers on orders.customer = customers.name',
  },
};

export const LESSONS = {
  joins: {
    title: 'Joining tables',
    notes: [
      'JOIN pairs rows from two tables where the ON condition holds: here ON orders.customer = customers.name.',
      'INNER JOIN keeps only matches, so Mia (no customer row) and Ken (no orders) drop out.',
      'LEFT JOIN keeps every row of the left table, with NULLs where nothing matches.',
      'Without ON, every row pairs with every row (a cross join): 5 orders × 4 customers = 20 rows.',
    ],
  },
  'group-by': {
    title: 'Grouping and totals',
    notes: [
      'GROUP BY folds rows that share a value into one row per value.',
      'Every selected column is grouped or inside an aggregate such as SUM, COUNT or AVG.',
      'HAVING filters groups after aggregating; WHERE filters rows before.',
      'COUNT(*) counts rows; COUNT(column) skips NULLs.',
    ],
  },
} as const;
export type LessonId = keyof typeof LESSONS;
export const LESSON_IDS = Object.keys(LESSONS) as [LessonId, ...LessonId[]];

/** Reading per topic, from a fixed list: links the model can't make up. */
export const READING = {
  joins: [
    { href: 'https://www.postgresql.org/docs/current/tutorial-join.html', title: 'Joins Between Tables', meta: 'PostgreSQL tutorial' },
    { href: 'https://www.postgresql.org/docs/current/queries-table-expressions.html#QUERIES-JOIN', title: 'Joined Tables', meta: 'PostgreSQL reference' },
  ],
  'group-by': [
    { href: 'https://www.postgresql.org/docs/current/tutorial-agg.html', title: 'Aggregate Functions', meta: 'PostgreSQL tutorial' },
    { href: 'https://www.postgresql.org/docs/current/queries-table-expressions.html#QUERIES-GROUP', title: 'GROUP BY and HAVING', meta: 'PostgreSQL reference' },
  ],
  filtering: [{ href: 'https://www.postgresql.org/docs/current/queries-table-expressions.html#QUERIES-WHERE', title: 'The WHERE Clause', meta: 'PostgreSQL reference' }],
  sorting: [{ href: 'https://www.postgresql.org/docs/current/queries-order.html', title: 'Sorting Rows (ORDER BY)', meta: 'PostgreSQL reference' }],
};
export type Topic = keyof typeof READING;
export const TOPICS = Object.keys(READING) as [Topic, ...Topic[]];

/** Most rows a query shows. */
const MAX_ROWS = 50;

let database: Promise<PGlite> | undefined;
/** One in-memory PostgreSQL with the lesson tables, made on first use. */
function db() {
  database ??= (async () => {
    const pg = await PGlite.create();
    await pg.exec(`
      CREATE TABLE orders (id int PRIMARY KEY, customer text, total double precision, status text);
      CREATE TABLE customers (id int PRIMARY KEY, name text, country text);
    `);
    for (const o of TABLES.orders) await pg.query('INSERT INTO orders VALUES ($1, $2, $3, $4)', [o.id, o.customer, o.total, o.status]);
    for (const c of TABLES.customers) await pg.query('INSERT INTO customers VALUES ($1, $2, $3)', [c.id, c.name, c.country]);
    return pg;
  })();
  return database;
}

let queue: Promise<unknown> = Promise.resolve();

export interface QueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  /** More rows matched than are shown. */
  truncated: boolean;
}

/**
 * Runs one SQL statement against the lesson tables, read-only and with a
 * time limit: a learner's query can't change the data or hang the server.
 * Throws PostgreSQL's own error message for a bad query.
 */
export function runQuery(sql: string): Promise<QueryResult> {
  const run = async () => {
    const pg = await db();
    await pg.exec("BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '2s';");
    try {
      // One statement only: the extended protocol refuses several.
      const result = await pg.query<Record<string, unknown>>(sql.trim().replace(/;\s*$/, ''));
      return {
        columns: result.fields.map((field) => field.name),
        rows: result.rows.slice(0, MAX_ROWS),
        truncated: result.rows.length > MAX_ROWS,
      };
    } finally {
      await pg.exec('ROLLBACK');
    }
  };
  // PGlite runs one transaction at a time.
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
