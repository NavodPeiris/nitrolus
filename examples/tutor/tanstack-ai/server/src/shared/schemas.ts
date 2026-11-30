import * as z from 'zod';

/*
 * The props of every card and question, as plain JSON: a server tool returns
 * them as output (cards), or the model writes them as input (questions).
 * Shared by the server's tool definitions and the client's cards.
 */

const id = z.string().min(1);
const option = z.object({ id, label: z.string().min(1), description: z.string().optional() });

// ── Questions: the learner answers on a card ────────────────────────────

export const optionListSchema = z.object({
  question: z.string().min(1).describe('What to ask, in one sentence'),
  options: z.array(option).min(2),
  selectionMode: z.enum(['single', 'multi']).default('single'),
  confirmLabel: z.string().optional(),
});
export const optionListResultSchema = z.object({ selected: z.array(z.string()) });

export const questionFlowSchema = z.object({
  title: z.string().optional(),
  steps: z
    .array(
      z.object({
        id,
        title: z.string().min(1),
        options: z.array(option).min(2),
        selectionMode: z.enum(['single', 'multi']).default('single'),
      }),
    )
    .min(1),
});
export const questionFlowResultSchema = z.object({ answers: z.record(z.string(), z.array(z.string())) });

const choice = z.object({
  value: z.string().describe('Stable identifier for this option'),
  label: z.string().describe('Text shown to the user'),
});
const position = {
  index: z.number().int().min(1).describe('1-based position of this question within its sequence'),
  total: z.number().int().min(1).describe('Total number of questions in the sequence'),
};
export const choiceQuestionSchema = z.object({
  question: z.string().describe('The question text'),
  options: z.array(choice).min(2).describe('The selectable options'),
  ...position,
});
export const singleChoiceResultSchema = z.object({ value: z.string().nullable() });
export const multiChoiceResultSchema = z.object({ values: z.array(z.string()).nullable() });
export const textQuestionSchema = z.object({
  question: z.string().describe('The question text'),
  ...position,
  placeholder: z.string().optional().describe('Optional placeholder text shown in the answer field'),
});
export const textResultSchema = z.object({ text: z.string().nullable() });

// ── Cards: a server tool's output ────────────────────────────────────────

const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const dataTableSchema = z.object({
  caption: z.string().optional(),
  columns: z.array(z.object({ key: z.string().min(1), label: z.string().min(1) })).min(1),
  rows: z.array(z.record(z.string(), cell)),
});

export const planSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  todos: z
    .array(
      z.object({
        id,
        label: z.string().min(1),
        description: z.string().optional(),
        status: z.enum(['pending', 'in-progress', 'completed', 'cancelled']).default('pending'),
      }),
    )
    .min(1),
});

export const linkListSchema = z.object({
  title: z.string().optional(),
  items: z.array(z.object({ href: z.string().min(1), title: z.string().min(1), meta: z.string().optional() })),
});

export const statsSchema = z.object({
  title: z.string().optional(),
  stats: z.array(z.object({ key: z.string().min(1), label: z.string().min(1), value: z.union([z.number(), z.string()]) })).min(1),
});

export const chartSchema = z.object({
  title: z.string().optional(),
  kind: z.enum(['bar', 'line']).default('bar'),
  valueLabel: z.string().optional(),
  data: z.array(z.object({ label: z.string(), value: z.number() })).min(1).max(60),
});

export const codeDiffSchema = z.object({
  title: z.string().optional(),
  language: z.string().optional(),
  before: z.string(),
  after: z.string(),
});

/** A page tool's result: the page's id and revision, or why it failed. */
export const pageResultSchema = z.object({
  success: z.boolean(),
  artifactId: z.string().optional(),
  revision: z.number().optional(),
  name: z.string().optional(),
  failure: z.string().optional(),
  message: z.string().optional(),
});

export type DataTableProps = z.infer<typeof dataTableSchema>;
export type PlanProps = z.infer<typeof planSchema>;
export type LinkListProps = z.infer<typeof linkListSchema>;
export type StatsProps = z.infer<typeof statsSchema>;
export type ChartProps = z.infer<typeof chartSchema>;
export type CodeDiffProps = z.infer<typeof codeDiffSchema>;
export type PageResult = z.infer<typeof pageResultSchema>;
export type OptionListProps = z.infer<typeof optionListSchema>;
export type QuestionFlowProps = z.infer<typeof questionFlowSchema>;
export type ChoiceQuestionProps = z.infer<typeof choiceQuestionSchema>;
export type TextQuestionProps = z.infer<typeof textQuestionSchema>;

// ── Code walkthroughs: the chat model writes them, the player plays them ──

/** Limits of a walkthrough: short code, a few steps, small tables. */
export const WALKTHROUGH_LIMITS = { codeLines: 30, steps: 8, columns: 6, rows: 8 } as const;

const walkthroughCell = z.union([z.string(), z.number()]).nullable();

/** A step-by-step run of a short piece of code: the lines each step runs,
 * and the data after it. */
export const walkthroughSchema = z.object({
  title: z.string().min(1).describe('What the code does, e.g. "Top customers by revenue"'),
  language: z.string().min(1).describe("The code's language, e.g. sql, python or r"),
  code: z.string().min(1).describe(`The code, at most ${WALKTHROUGH_LIMITS.codeLines} lines, one clause or operation per line`),
  steps: z
    .array(
      z.object({
        fromLine: z.number().int().describe('First line (1-based) of the code that runs in this step'),
        toLine: z.number().int().describe('Last line of it'),
        label: z.string().min(1).describe('The step in a few words, e.g. "WHERE amount > 100"'),
        note: z.string().min(1).describe('What happens to the data, in one short sentence'),
        columns: z.array(z.string()).min(1).max(WALKTHROUGH_LIMITS.columns).describe('The data after this step: every column the real result has, in its order'),
        rows: z
          .array(
            z.object({
              cells: z.array(walkthroughCell).describe('One value per column, in column order'),
              highlight: z.boolean().optional().describe('True for rows this step changed or added'),
            }),
          )
          .max(WALKTHROUGH_LIMITS.rows)
          .describe('The data after this step'),
      }),
    )
    .min(2)
    .max(WALKTHROUGH_LIMITS.steps),
});
export type Walkthrough = z.infer<typeof walkthroughSchema>;

/** The walkthrough to play, or why it went back to the model. */
export const walkthroughResultSchema = z.union([
  walkthroughSchema.extend({ success: z.literal(true) }),
  z.object({ success: z.literal(false), message: z.string() }),
]);

/** What the schema can't see: line ranges outside the code, rows without
 * one value per column. */
export function walkthroughProblem({ code, steps }: Walkthrough): string | undefined {
  const lineCount = code.replace(/\n+$/, '').split('\n').length;
  if (lineCount > WALKTHROUGH_LIMITS.codeLines) return `The code has ${lineCount} lines; keep it to ${WALKTHROUGH_LIMITS.codeLines}.`;
  for (const [index, step] of steps.entries()) {
    const n = index + 1;
    if (step.fromLine < 1 || step.toLine < step.fromLine || step.toLine > lineCount)
      return `Step ${n} runs lines ${step.fromLine}-${step.toLine}, but the code has lines 1-${lineCount}.`;
    const bad = step.rows.findIndex((row) => row.cells.length !== step.columns.length);
    if (bad !== -1) return `Step ${n}, row ${bad + 1} has ${step.rows[bad]!.cells.length} values for ${step.columns.length} columns.`;
  }
  return undefined;
}

/** The step on screen, sent with each request while the player is open. */
export const walkthroughViewSchema = z.object({
  walkthrough: z.string().max(200),
  step: z.string().max(20),
  runs: z.string().max(200),
  lines: z.string().max(20),
  whatHappens: z.string().max(1000),
  resultColumns: z.array(z.string().max(100)).max(WALKTHROUGH_LIMITS.columns),
  resultRows: z.number().int().min(0).max(WALKTHROUGH_LIMITS.rows),
});
export type WalkthroughView = z.infer<typeof walkthroughViewSchema>;
