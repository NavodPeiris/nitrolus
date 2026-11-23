import { defineTool } from 'nitrolus';
import { askTools, builtinUi, dataTableSchema } from 'nitrolus/builtins';
import * as z from 'zod';

/** Asks the learner their level with a built-in card. The answer is checked
 * on the server before the turn goes on. */
export const askLevel = askTools.optionList({
  name: 'ask-level',
  description: "Ask the learner how much SQL they know, when it isn't clear yet.",
});

const TABLES = {
  orders: [
    { id: 1, customer: 'Ada', total: 120.5, status: 'shipped' },
    { id: 2, customer: 'Grace', total: 89, status: 'pending' },
    { id: 3, customer: 'Linus', total: 42.25, status: 'shipped' },
  ],
  customers: [
    { id: 1, name: 'Ada', country: 'UK' },
    { id: 2, name: 'Grace', country: 'US' },
    { id: 3, name: 'Linus', country: 'FI' },
  ],
};

/** Shows sample rows as a built-in table: `/rows` in the message box. */
export const sampleRows = defineTool({
  name: 'sample-rows',
  description: 'Show a few sample rows of one of the lesson tables.',
  input: z.object({ table: z.enum(['orders', 'customers']) }),
  output: dataTableSchema,
  ui: builtinUi('data-table'),
  command: { slash: 'rows', hint: 'Show sample rows' },
  execute: async ({ table }) => {
    const rows = TABLES[table];
    const columns = Object.keys(rows[0]!).map((key) => ({ key, label: key }));
    return { caption: `Sample of ${table}`, columns, rows };
  },
  toModel: (output) => `Shown to the user: ${output.rows.length} rows of ${output.caption}.`,
});

export const tools = [askLevel, sampleRows];
