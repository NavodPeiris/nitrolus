import { tool } from 'ai';
import * as z from 'zod';
import { LESSON_IDS, LESSONS, READING, runQuery, TABLE_NAMES, TABLES, TOPICS, type LessonId, type QueryResult } from '../data/lessons';
import { learner } from '../data/learners';
import { pageTools, type PageContext } from './pages';
import {
  chartSchema,
  codeDiffSchema,
  dataTableSchema,
  linkListSchema,
  multiChoiceResultSchema,
  optionListResultSchema,
  optionListSchema,
  planSchema,
  questionFlowResultSchema,
  questionFlowSchema,
  singleChoiceResultSchema,
  singleChoiceSchema,
  statsSchema,
  textInputResultSchema,
  textInputSchema,
  type DataTable,
  walkthroughProblem,
  walkthroughSchema,
  type Walkthrough,
  type WalkthroughResult,
} from './schemas';

/** What every tool gets for the reply: who and where. */
export interface TutorContext extends PageContext {
  userId: string;
  lessonId: LessonId;
}

/** Rows as a table card's props. */
const asTable = (caption: string, result: QueryResult): DataTable => ({
  caption: result.truncated ? `${caption} (first ${result.rows.length} rows)` : caption,
  columns: result.columns.map((key) => ({ key, label: key })),
  rows: result.rows as DataTable['rows'],
});

const text = (value: string) => ({ type: 'text' as const, value });
const labelsOf = (options: { id?: string; value?: string; label: string }[], ids: string[]) =>
  options.filter((o) => ids.includes(o.id ?? o.value ?? '')).map((o) => o.label).join(', ') || 'nothing';

/** The tools the user answers on a card: no `execute`, so the turn stops
 * at the call; the client adds the answer with `addToolOutput` and
 * `sendAutomaticallyWhen` sends it back. The model reads the answer as
 * labels, not ids. */
export const questionTools = {
  'ask-level': tool({
    description: "Ask the learner how much SQL they know, when it isn't clear yet and it matters for the answer.",
    inputSchema: optionListSchema,
    outputSchema: optionListResultSchema,
    toModelOutput: ({ input, output }) => text(`The learner answered: ${labelsOf(input.options, output.selected)}`),
  }),
  quiz: tool({
    description:
      'Quiz the learner on the current lesson: 2 to 4 multiple-choice questions about the orders and customers tables, ' +
      'one step each, with a single right option. When the answers come back, say which were right and why, briefly.',
    inputSchema: questionFlowSchema,
    outputSchema: questionFlowResultSchema,
    toModelOutput: ({ input, output }) =>
      text(input.steps.map((step) => `${step.title}: the learner picked ${labelsOf(step.options, output.answers[step.id] ?? [])}`).join('\n')),
  }),
  'single-choice-question': tool({
    description:
      'Asks the user a single-choice question and waits for their answer. Use this any time you need the user to pick exactly one option from a short list.',
    inputSchema: singleChoiceSchema,
    outputSchema: singleChoiceResultSchema,
    toModelOutput: ({ input, output }) =>
      text(output.value === null ? 'The user skipped the question.' : `The user picked: ${labelsOf(input.options, [output.value])}`),
  }),
  'multi-choice-question': tool({
    description:
      'Asks the user a multi-choice question and waits for their answer. Use this any time you need the user to pick one or more options from a short list.',
    inputSchema: singleChoiceSchema,
    outputSchema: multiChoiceResultSchema,
    toModelOutput: ({ input, output }) =>
      text(output.values === null ? 'The user skipped the question.' : `The user picked: ${labelsOf(input.options, output.values)}`),
  }),
  'text-input-question': tool({
    description:
      'Asks the user a free-text question and waits for their answer. Use this when the answer does not fit a short multiple-choice list.',
    inputSchema: textInputSchema,
    outputSchema: textInputResultSchema,
    toModelOutput: ({ output }) => text(output.text === null ? 'The user skipped the question.' : `The user answered: ${output.text}`),
  }),
};

/** Checks an answer against the question it answers: the client sends it,
 * so only option ids the question offered count. */
export function validAnswer(name: string, input: any, output: unknown): boolean {
  const ids = (options: { id?: string; value?: string }[]) => new Set(options.map((o) => o.id ?? o.value));
  try {
    switch (name) {
      case 'ask-level': {
        const { selected } = optionListResultSchema.parse(output);
        const allowed = ids(input.options);
        return selected.every((id) => allowed.has(id)) && (input.selectionMode === 'multi' || selected.length <= 1);
      }
      case 'quiz': {
        const { answers } = questionFlowResultSchema.parse(output);
        return Object.entries(answers).every(([step, picked]) => {
          const found = input.steps.find((s: { id: string }) => s.id === step);
          return found && picked.every((id) => ids(found.options).has(id));
        });
      }
      case 'single-choice-question': {
        const { value } = singleChoiceResultSchema.parse(output);
        return value === null || ids(input.options).has(value);
      }
      case 'multi-choice-question': {
        const { values } = multiChoiceResultSchema.parse(output);
        return values === null || values.every((v) => ids(input.options).has(v));
      }
      case 'text-input-question':
        return textInputResultSchema.safeParse(output).success;
    }
  } catch {
    return false;
  }
  return false;
}

/** The SQL runs on PGlite: the last step must show the real result's
 * columns, and its rows when there are few enough to show. */
async function checkOnPostgres({ language, code, steps }: Walkthrough): Promise<string | undefined> {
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
  if (result.rows.length <= 8 && last.rows.length !== result.rows.length)
    return `The last step shows ${last.rows.length} rows, but the query returns ${result.rows.length}.`;
  return undefined;
}

/** Every tool, bound to this reply's context. */
export function makeTools(ctx: TutorContext) {
  const l = learner(ctx.userId);
  return {
    ...questionTools,

    'sample-rows': tool({
      description: 'Show the rows of one of the lesson tables.',
      inputSchema: z.object({ table: z.enum(TABLE_NAMES) }),
      outputSchema: dataTableSchema,
      execute: async ({ table }) => {
        const rows = TABLES[table];
        return { caption: `${table}`, columns: Object.keys(rows[0]!).map((key) => ({ key, label: key })), rows };
      },
      // The model gets the rows the learner sees, so it explains those.
      toModelOutput: ({ output }) => text(`Shown to the user, ${output.caption}: ${JSON.stringify(output.rows)}`),
    }),

    'run-query': tool({
      description:
        "Run a SELECT query on the lesson tables (orders, customers) in PostgreSQL and show the result. Use the learner's editor query " +
        "when they ask to run theirs. Read-only; a failing query returns PostgreSQL's error, which you then explain.",
      inputSchema: z.object({ sql: z.string().min(1).max(4000).describe('One SELECT statement') }),
      outputSchema: dataTableSchema,
      execute: async ({ sql }) => {
        try {
          const result = await runQuery(sql);
          l.queriesRun++;
          return asTable(`${result.rows.length} row${result.rows.length === 1 ? '' : 's'}`, result);
        } catch (error) {
          l.queriesFailed++;
          throw error;
        }
      },
      toModelOutput: ({ output }) => text(`Result shown to the user (${output.caption}): ${JSON.stringify(output.rows)}`),
    }),

    'fix-query': tool({
      description:
        "Show a corrected version of the learner's query as a before/after diff. The fix is run first: if it fails you get the error " +
        'and should correct it again. Explain the change in a sentence or two after.',
      inputSchema: z.object({
        before: z.string().min(1).describe("The learner's query as it is"),
        after: z.string().min(1).describe('The corrected query'),
        title: z.string().optional().describe('A few words on what was fixed'),
      }),
      outputSchema: codeDiffSchema,
      execute: async ({ before, after, title }) => {
        await runQuery(after);
        return { title: title ?? 'Corrected query', language: 'sql', before, after };
      },
    }),

    'chart-query': tool({
      description:
        'Chart a query on the lesson tables: write a SELECT that returns one label column and one number column (e.g. total spent per customer).',
      inputSchema: z.object({
        sql: z.string().min(1).max(4000),
        label: z.string().describe('The column with the labels'),
        value: z.string().describe('The column with the numbers'),
        title: z.string().optional(),
        kind: z.enum(['bar', 'line']).default('bar'),
      }),
      outputSchema: chartSchema,
      execute: async ({ sql, label, value, title, kind }) => {
        const { rows } = await runQuery(sql);
        const data = rows.map((row) => ({ label: String(row[label]), value: Number(row[value]) }));
        if (!data.length || data.some((d) => Number.isNaN(d.value))) throw new Error(`"${value}" isn't a number column in the result`);
        return { title, kind, valueLabel: value, data: data.slice(0, 60) };
      },
    }),

    'read-lesson': tool({
      description: "Read the current lesson's key points before explaining a concept from it.",
      inputSchema: z.object({ lesson: z.enum(LESSON_IDS) }),
      execute: async ({ lesson }) => ({ title: LESSONS[lesson].title, notes: LESSONS[lesson].notes }),
    }),

    'query-order': tool({
      description:
        "Show the order the database runs a query's clauses in (FROM and JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY, LIMIT), " +
        "one step per clause the query has, each saying what it does to the rows here. For the learner's query, or one they name.",
      inputSchema: planSchema,
      outputSchema: planSchema,
      execute: async (plan) => plan,
    }),

    'find-reading': tool({
      description: 'Find reading on a SQL topic from the PostgreSQL docs. Only these topics have links.',
      inputSchema: z.object({ topic: z.enum(TOPICS) }),
      outputSchema: linkListSchema,
      execute: async ({ topic }) => ({ title: `Reading on ${topic}`, items: READING[topic] }),
    }),

    'code-walkthrough': tool({
      description:
        'Shows an animated step-by-step run of a SQL query on the lesson tables (orders, customers), with the data after each step. ' +
        'Use it when they ask to walk through, step through or watch a query run, or are unsure how a clause works. One clause per line; ' +
        'steps in the order the database runs them (FROM/JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY, LIMIT). Use the real rows of the ' +
        "tables (at most 8 rows and 6 columns per step); each step's data follows exactly from the step before; highlight the rows a step " +
        'changes or adds. Afterwards, a sentence or two on the key idea.',
      inputSchema: walkthroughSchema,
      // Checked here, then against PostgreSQL: a walkthrough whose last step
      // isn't the real result goes back to the model to fix.
      execute: async (walkthrough): Promise<WalkthroughResult> => {
        const problem = walkthroughProblem(walkthrough) ?? (await checkOnPostgres(walkthrough));
        if (problem) return { success: false, message: `${problem} Fix it and call code-walkthrough again.` };
        return { success: true, ...walkthrough };
      },
      toModelOutput: ({ output }) =>
        text(
          output.success
            ? `The walkthrough is playing for the user (${output.steps.length} steps). Don't repeat the steps; add the key idea in a sentence or two.`
            : output.message,
        ),
    }),

    ...pageTools(ctx),

    'remember-goal': tool({
      description: 'Remember what the learner wants to achieve, when they say it, so later answers aim at it.',
      inputSchema: z.object({ goal: z.string().min(1).max(200) }),
      execute: async ({ goal }) => {
        l.goal = goal;
        return { ok: true };
      },
    }),

    'remember-level': tool({
      description: "Remember the learner's SQL level once they tell you (e.g. after ask-level).",
      inputSchema: z.object({ level: z.string().min(1).max(40) }),
      execute: async ({ level }) => {
        l.level = level;
        return { ok: true };
      },
    }),

    'save-note': tool({
      description: "Save a short note to the learner's notebook: what they asked to keep, in their words or a tight summary.",
      inputSchema: z.object({ title: z.string().min(1).max(80), text: z.string().min(1).max(2000) }),
      execute: async (note) => {
        l.notes.push(note);
        return { saved: l.notes.length };
      },
    }),

    'complete-lesson': tool({
      description: 'Mark a lesson as complete when the learner says they finished it.',
      inputSchema: z.object({ lesson: z.enum(LESSON_IDS) }),
      execute: async ({ lesson }) => {
        l.completed.add(lesson);
        return { completed: l.completed.size };
      },
    }),

    'study-plan': tool({
      description:
        `Build a short study plan (3 to 6 steps) toward the learner's goal, from these lessons: ${LESSON_IDS.join(', ')}, ` +
        'plus practice queries on the orders and customers tables. Mark completed lessons as completed.',
      inputSchema: planSchema,
      outputSchema: planSchema,
      execute: async (plan) => plan,
    }),

    'show-progress': tool({
      description: "Show the learner's progress: lessons completed, queries run and how many failed, notes saved.",
      inputSchema: z.object({}),
      outputSchema: statsSchema,
      execute: async () => ({
        title: 'Your progress',
        stats: [
          { key: 'lessons', label: 'Lessons done', value: `${l.completed.size} of ${LESSON_IDS.length}` },
          { key: 'queries', label: 'Queries run', value: l.queriesRun },
          { key: 'failed', label: 'Queries that failed', value: l.queriesFailed },
          { key: 'notes', label: 'Notes saved', value: l.notes.length },
        ],
      }),
    }),
  };
}

export type TutorTools = ReturnType<typeof makeTools>;
