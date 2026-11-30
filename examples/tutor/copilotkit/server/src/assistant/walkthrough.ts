import * as z from 'zod';
import { runQuery } from '../data/lessons';

/** A code walkthrough the chat model writes: the code, and the lines each
 * step runs with the data after it. Played beside the thread. */
const LIMITS = { codeLines: 30, steps: 8, columns: 6, rows: 8 } as const;
const cell = z.union([z.string(), z.number()]).nullable();

export const walkthroughSchema = z.object({
  title: z.string().min(1).describe('What the code does, e.g. "Top customers by revenue"'),
  language: z.string().min(1).describe("The code's language, e.g. sql, python or r"),
  code: z.string().min(1).describe(`The code, at most ${LIMITS.codeLines} lines, one clause or operation per line`),
  steps: z
    .array(
      z.object({
        fromLine: z.number().int().describe('First line (1-based) of the code that runs in this step'),
        toLine: z.number().int().describe('Last line of it'),
        label: z.string().min(1).describe('The step in a few words, e.g. "WHERE amount > 100"'),
        note: z.string().min(1).describe('What happens to the data, in one short sentence'),
        columns: z.array(z.string()).min(1).max(LIMITS.columns).describe('The data after this step: every column the real result has, in its order'),
        rows: z
          .array(
            z.object({
              cells: z.array(cell).describe('One value per column, in column order'),
              highlight: z.boolean().optional().describe('True for rows this step changed or added'),
            }),
          )
          .max(LIMITS.rows)
          .describe('The data after this step'),
      }),
    )
    .min(2)
    .max(LIMITS.steps),
});
export type Walkthrough = z.infer<typeof walkthroughSchema>;

/** What the schema can't see: line ranges outside the code, rows without
 * one value per column. */
function problemOf({ code, steps }: Walkthrough): string | undefined {
  const lineCount = code.replace(/\n+$/, '').split('\n').length;
  if (lineCount > LIMITS.codeLines) return `The code has ${lineCount} lines; keep it to ${LIMITS.codeLines}.`;
  for (const [index, step] of steps.entries()) {
    if (step.fromLine < 1 || step.toLine < step.fromLine || step.toLine > lineCount)
      return `Step ${index + 1} runs lines ${step.fromLine}-${step.toLine}, but the code has lines 1-${lineCount}.`;
    const bad = step.rows.findIndex((row) => row.cells.length !== step.columns.length);
    if (bad !== -1) return `Step ${index + 1}, row ${bad + 1} has ${step.rows[bad]!.cells.length} values for ${step.columns.length} columns.`;
  }
  return undefined;
}

/** SQL runs on PGlite: the last step must show the real result's columns
 * and (for a short result) its row count. */
async function sqlProblem({ language, code, steps }: Walkthrough): Promise<string | undefined> {
  if (language.toLowerCase() !== 'sql') return undefined;
  let result;
  try {
    result = await runQuery(code);
  } catch (error) {
    return `The query fails in PostgreSQL: ${error instanceof Error ? error.message : String(error)}`;
  }
  const last = steps.at(-1)!;
  if (last.columns.join(',') !== result.columns.join(','))
    return `The last step shows columns ${last.columns.join(', ')}, but the query returns ${result.columns.join(', ')}.`;
  if (result.rows.length <= LIMITS.rows && last.rows.length !== result.rows.length)
    return `The last step shows ${last.rows.length} rows, but the query returns ${result.rows.length}.`;
  return undefined;
}

export type WalkthroughResult = ({ success: true } & Walkthrough) | { success: false; message: string };

/** Checks a walkthrough: playable as it is, or sent back to the model to fix. */
export async function checkWalkthrough(walkthrough: Walkthrough): Promise<WalkthroughResult> {
  const problem = problemOf(walkthrough) ?? (await sqlProblem(walkthrough));
  return problem ? { success: false, message: `${problem} Fix it and call code-walkthrough again.` } : { success: true, ...walkthrough };
}
