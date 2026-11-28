/**
 * Built-in sample tables. A scene script names one (`"dataset": "employees"`)
 * instead of typing its rows, which saves output tokens and gives every
 * explainer realistic data with deliberate edge cases.
 *
 * Datasets are part of the versioned kit and are FROZEN once published: a
 * stored page names a dataset and must keep resolving the same rows. To change
 * one, add a new name (`employees_v2`); never edit an existing entry. A unit
 * test pins every dataset's content hash.
 *
 * They join with each other: employees.dept_id → departments.id,
 * orders.customer_id → customers.id, orders.product_id → products.id,
 * web_events.user_id is a visitor id.
 */
import type { Cell, ColType } from './sql.js';

export type Dataset = {
  /** "name:type", the same compact form scripts may use. */
  columns: string[];
  rows: Cell[][];
  /** The edge cases it carries, for the prompt. */
  note: string;
};

export const DATASETS: Record<string, Dataset> = {
  employees: {
    columns: ['id:int', 'name:text', 'dept_id:int', 'salary:int', 'manager_id:int', 'hired:text'],
    rows: [
      [1, 'Ana', 10, 72000, null, '2019-03-01'],
      [2, 'Ben', 10, 58000, 1, '2020-07-15'],
      [3, 'Chloe', 20, 64000, 1, '2018-11-02'],
      [4, 'Dev', 20, 64000, 3, '2021-01-20'],
      [5, 'Elif', 30, 51000, 3, '2022-05-09'],
      [6, 'Farid', null, 47000, 1, '2023-02-27'],
      [7, 'Grace', 20, 81000, 1, '2017-09-12'],
      [8, 'Hugo', 40, 55000, 7, '2021-08-30'],
      [9, 'Ivy', 30, 51000, 5, '2023-10-03'],
      [10, 'Jon', 10, 60000, 2, '2024-01-08'],
    ],
    note: 'Ana has no manager (NULL), Farid no department (NULL), Hugo a department (40) that does not exist; salaries tie (64000, 51000)',
  },
  departments: {
    columns: ['id:int', 'name:text', 'location:text', 'budget:int'],
    rows: [
      [10, 'Sales', 'London', 400000],
      [20, 'Engineering', 'Berlin', 900000],
      [30, 'Marketing', 'London', 250000],
      [50, 'Legal', 'Paris', 150000],
    ],
    note: 'Legal (50) has no employees',
  },
  customers: {
    columns: ['id:int', 'name:text', 'city:text', 'segment:text', 'joined:text'],
    rows: [
      [1, 'Acme Ltd', 'London', 'Enterprise', '2021-02-10'],
      [2, 'Brightside', 'Manchester', 'SMB', '2022-06-01'],
      [3, 'Cobalt Inc', 'Leeds', 'Enterprise', '2020-11-23'],
      [4, 'Dunmore', 'London', 'SMB', '2023-03-14'],
      [5, 'Brightside', 'Bristol', 'SMB', '2023-09-05'],
      [6, 'Evergreen', null, 'Consumer', '2024-01-19'],
    ],
    note: 'two customers named Brightside; Evergreen has no city (NULL) and no orders',
  },
  products: {
    columns: ['id:int', 'name:text', 'category:text', 'price:number', 'stock:int'],
    rows: [
      [101, 'Laptop', 'Hardware', 899, 12],
      [102, 'Monitor', 'Hardware', 189.5, 30],
      [103, 'Keyboard', 'Accessories', 49.99, 0],
      [104, 'Mouse', 'Accessories', 24.99, 85],
      [105, 'Desk lamp', 'Office', 35, null],
      [106, 'Headset', 'Accessories', 79, 14],
    ],
    note: 'Keyboard is out of stock (0), Desk lamp stock unknown (NULL)',
  },
  orders: {
    columns: ['id:int', 'customer_id:int', 'product_id:int', 'qty:int', 'order_date:text', 'status:text'],
    rows: [
      [1001, 1, 101, 2, '2024-01-05', 'shipped'],
      [1002, 1, 104, 5, '2024-01-05', 'shipped'],
      [1003, 2, 102, 1, '2024-01-18', 'returned'],
      [1004, 3, 101, 1, '2024-02-02', 'shipped'],
      [1005, 3, 103, 3, '2024-02-14', 'pending'],
      [1006, 4, 106, 2, '2024-02-20', 'shipped'],
      [1007, 2, 104, 1, '2024-03-03', 'shipped'],
      [1008, 5, 102, 2, '2024-03-11', null],
      [1009, 1, 107, 1, '2024-03-25', 'shipped'],
      [1010, 4, 105, 4, '2024-03-28', 'shipped'],
    ],
    note: 'order 1009 is for product 107, which does not exist; order 1008 has no status (NULL); customer 6 never ordered',
  },
  sales: {
    columns: ['month:text', 'region:text', 'revenue:int', 'units:int'],
    rows: [
      ['2024-01', 'North', 12400, 310],
      ['2024-01', 'South', 9800, 245],
      ['2024-01', 'East', 7300, 180],
      ['2024-02', 'North', 13100, 322],
      ['2024-02', 'South', 9100, 230],
      ['2024-02', 'East', 7900, 195],
      ['2024-03', 'North', 14800, 361],
      ['2024-03', 'South', 10400, 262],
      ['2024-04', 'North', 15200, 370],
      ['2024-04', 'South', 11900, 297],
      ['2024-04', 'East', 8600, 214],
    ],
    note: 'East has no row for 2024-03 (a month with no sales)',
  },
  students: {
    columns: ['id:int', 'name:text', 'class:text', 'math:int', 'reading:int', 'passed:bool'],
    rows: [
      [1, 'Amara', 'A', 88, 92, true],
      [2, 'Bilal', 'A', 72, 65, true],
      [3, 'Carmen', 'B', 95, 88, true],
      [4, 'Diego', 'B', 58, 71, false],
      [5, 'Esha', 'A', 88, 79, true],
      [6, 'Femi', 'C', null, 84, null],
      [7, 'Gus', 'C', 64, 59, false],
      [8, 'Hana', 'B', 77, 90, true],
      [9, 'Ines', 'C', 91, null, true],
      [10, 'Jamal', 'A', 45, 62, false],
    ],
    note: 'Amara and Esha tie on math (88); Femi has no math score or result (NULL), Ines no reading score',
  },
  web_events: {
    columns: ['id:int', 'user_id:int', 'channel:text', 'event:text', 'day:text', 'revenue:number'],
    rows: [
      [1, 1, 'search', 'visit', '2024-05-01', null],
      [2, 1, 'search', 'signup', '2024-05-01', null],
      [3, 2, 'social', 'visit', '2024-05-01', null],
      [4, 3, 'email', 'visit', '2024-05-02', null],
      [5, 1, 'search', 'purchase', '2024-05-03', 49],
      [6, 2, 'social', 'visit', '2024-05-03', null],
      [7, 4, null, 'visit', '2024-05-03', null],
      [8, 3, 'email', 'purchase', '2024-05-04', 120.5],
      [9, 5, 'social', 'visit', '2024-05-04', null],
      [10, 5, 'social', 'signup', '2024-05-05', null],
      [11, 2, 'social', 'purchase', '2024-05-06', 35],
      [12, 4, 'search', 'visit', '2024-05-06', null],
    ],
    note: 'revenue is NULL except on purchases; one visit has no channel (NULL); users 2 and 5 return',
  },
};

export const COLUMN_SPEC = /^([a-z_][a-z0-9_]{0,23}):(int|number|text|bool)$/;

/** "name:type" as a column, or undefined when it isn't one. */
export function parseColumnSpec(spec: string): { name: string; type: ColType } | undefined {
  const match = COLUMN_SPEC.exec(spec);
  return match ? { name: match[1], type: match[2] as ColType } : undefined;
}

/** One line per dataset for the generation prompt: `employees(id int, …): edge cases`. */
export function datasetReference(datasets: Record<string, Dataset> = DATASETS) {
  return Object.entries(datasets)
    .map(([name, d]) => `${name}(${d.columns.map((c) => c.replace(':', ' ')).join(', ')}): ${d.note}`)
    .join('\n');
}
