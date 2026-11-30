import { createTool } from '@mastra/core/tools';
import * as z from 'zod';
import {
  chartSchema,
  codeDiffSchema,
  dataTableSchema,
  linkListSchema,
  multiChoiceResultSchema,
  multiChoiceSchema,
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
  walkthroughProblem,
  walkthroughResultSchema,
  walkthroughSchema,
} from '../shared/schemas';
import { LESSON_IDS, LESSONS, READING, runQuery, TABLE_NAMES, TABLES, TOPICS, type QueryResult } from '../data/lessons';
import { userOf } from './context';
import { learner } from '../data/learners';
import { createArtifact, reviseArtifact } from './pages';


const asTable = (caption: string, result: QueryResult) => ({
  caption: result.truncated ? `${caption} (first ${result.rows.length} rows)` : caption,
  columns: result.columns.map((key) => ({ key, label: key })),
  rows: result.rows as Record<string, string | number | boolean | null>[],
});

/** What the model reads of a tool's result, instead of the whole output. */
const text = (value: string) => ({ type: 'text' as const, value });

// ── Questions: the tool suspends the run with the question; the learner's
// answer resumes it (Mastra's human-in-the-loop), checked by `resumeSchema`.

function question<I extends z.ZodType, R extends z.ZodType>(id: string, description: string, input: I, result: R) {
  return createTool({
    id,
    description,
    inputSchema: input,
    suspendSchema: input,
    resumeSchema: result,
    outputSchema: result,
    execute: async (asked, { agent }) => {
      if (agent?.resumeData) return agent.resumeData as never;
      return (await agent!.suspend(asked as never)) as never;
    },
  });
}

export const askLevel = question(
  'ask-level',
  "Ask the learner how much SQL they know, when it isn't clear yet and it matters for the answer.",
  optionListSchema,
  optionListResultSchema,
);
export const quiz = question(
  'quiz',
  'Quiz the learner on the current lesson: 2 to 4 multiple-choice questions about the orders and customers tables, ' +
    'one step each, with a single right option. When the answers come back, say which were right and why, briefly.',
  questionFlowSchema,
  questionFlowResultSchema,
);
export const singleChoiceQuestion = question(
  'single-choice-question',
  'Asks the user a single-choice question and waits for their answer. Use this any time you need the user to pick exactly one option from a short list.',
  singleChoiceSchema,
  singleChoiceResultSchema,
);
export const multiChoiceQuestion = question(
  'multi-choice-question',
  'Asks the user a multi-choice question and waits for their answer. Use this any time you need the user to pick one or more options from a short list.',
  multiChoiceSchema,
  multiChoiceResultSchema,
);
export const textInputQuestion = question(
  'text-input-question',
  'Asks the user a free-text question and waits for their answer. Use this when the answer does not fit a short multiple-choice list.',
  textInputSchema,
  textInputResultSchema,
);

// ── Data: real queries on the lesson tables ─────────────────────────────

export const sampleRows = createTool({
  id: 'sample-rows',
  description: 'Show the rows of one of the lesson tables.',
  inputSchema: z.object({ table: z.enum(TABLE_NAMES) }),
  outputSchema: dataTableSchema,
  execute: async ({ table }) => {
    const rows = TABLES[table];
    return { caption: table, columns: Object.keys(rows[0]!).map((key) => ({ key, label: key })), rows };
  },
  toModelOutput: (output) => text(`Shown to the user, ${output.caption}: ${JSON.stringify(output.rows)}`),
});

export const runQueryTool = createTool({
  id: 'run-query',
  description:
    "Run a SELECT query on the lesson tables (orders, customers) in PostgreSQL and show the result. Use the learner's editor query " +
    "when they ask to run theirs. Read-only; a failing query returns PostgreSQL's error, which you then explain.",
  inputSchema: z.object({ sql: z.string().min(1).max(4000).describe('One SELECT statement') }),
  outputSchema: dataTableSchema,
  execute: async ({ sql }, { requestContext }) => {
    const l = learner(userOf(requestContext));
    try {
      const result = await runQuery(sql);
      l.queriesRun++;
      return asTable(`${result.rows.length} row${result.rows.length === 1 ? '' : 's'}`, result);
    } catch (error) {
      l.queriesFailed++;
      throw error;
    }
  },
  toModelOutput: (output) => text(`Result shown to the user (${output.caption}): ${JSON.stringify(output.rows)}`),
});

export const fixQuery = createTool({
  id: 'fix-query',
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
});

export const chartQuery = createTool({
  id: 'chart-query',
  description: 'Chart a query on the lesson tables: write a SELECT that returns one label column and one number column (e.g. total spent per customer).',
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
});

/** A query run step by step, written by the chat model: checked (line
 * ranges, one value per column) and run on PGlite, where the last step must
 * match the real result; a problem goes back to the model to fix. */
export const codeWalkthrough = createTool({
  id: 'code-walkthrough',
  description:
    'Shows an animated step-by-step run of a SQL query on the lesson tables (orders, customers), with the data after each step. ' +
    'Use it when they ask to walk through, step through or watch a query run, or are unsure how a clause works. One clause per line; ' +
    'steps in the order the database runs them (FROM/JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY, LIMIT). Use the real rows of the ' +
    "tables (at most 8 rows and 6 columns per step); each step's data follows exactly from the step before; highlight the rows a step " +
    'changes or adds. Afterwards, a sentence or two on the key idea.',
  inputSchema: walkthroughSchema,
  outputSchema: walkthroughResultSchema,
  execute: async (walkthrough) => {
    const problem = walkthroughProblem(walkthrough) ?? (await checkQuery(walkthrough));
    if (problem) return { success: false as const, message: `${problem} Fix it and call code-walkthrough again.` };
    return { success: true as const, ...walkthrough };
  },
  toModelOutput: (output) =>
    text(
      output.success
        ? `The walkthrough is playing for the user (${output.steps.length} steps). Don't repeat the steps; add the key idea in a sentence or two.`
        : output.message,
    ),
});

/** The SQL runs, and its last step shows what the query really returns. */
async function checkQuery({ language, code, steps }: z.infer<typeof walkthroughSchema>) {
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

// ── Explaining ───────────────────────────────────────────────────────────

export const readLesson = createTool({
  id: 'read-lesson',
  description: "Read the current lesson's key points before explaining a concept from it.",
  inputSchema: z.object({ lesson: z.enum(LESSON_IDS) }),
  execute: async ({ lesson }) => ({ title: LESSONS[lesson].title, notes: LESSONS[lesson].notes }),
});

export const queryOrder = createTool({
  id: 'query-order',
  description:
    "Show the order the database runs a query's clauses in (FROM and JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY, LIMIT), " +
    "one step per clause the query has, each saying what it does to the rows here. For the learner's query, or one they name.",
  inputSchema: planSchema,
  outputSchema: planSchema,
  execute: async (plan) => plan,
});

export const findReading = createTool({
  id: 'find-reading',
  description: 'Find reading on a SQL topic from the PostgreSQL docs. Only these topics have links.',
  inputSchema: z.object({ topic: z.enum(TOPICS) }),
  outputSchema: linkListSchema,
  execute: async ({ topic }) => ({ title: `Reading on ${topic}`, items: READING[topic] }),
});

// ── The learner: goal, notes, plan, progress ────────────────────────────

export const rememberGoal = createTool({
  id: 'remember-goal',
  description: 'Remember what the learner wants to achieve, when they say it, so later answers aim at it.',
  inputSchema: z.object({ goal: z.string().min(1).max(200) }),
  execute: async ({ goal }, { requestContext }) => {
    learner(userOf(requestContext)).goal = goal;
    return { ok: true };
  },
});

export const rememberLevel = createTool({
  id: 'remember-level',
  description: "Remember the learner's SQL level once they tell you (e.g. after ask-level).",
  inputSchema: z.object({ level: z.string().min(1).max(40) }),
  execute: async ({ level }, { requestContext }) => {
    learner(userOf(requestContext)).level = level;
    return { ok: true };
  },
});

export const saveNote = createTool({
  id: 'save-note',
  description: "Save a short note to the learner's notebook: what they asked to keep, in their words or a tight summary.",
  inputSchema: z.object({ title: z.string().min(1).max(80), text: z.string().min(1).max(2000) }),
  execute: async (note, { requestContext }) => {
    const l = learner(userOf(requestContext));
    l.notes.push(note);
    return { saved: l.notes.length };
  },
});

export const completeLesson = createTool({
  id: 'complete-lesson',
  description: 'Mark a lesson as complete when the learner says they finished it.',
  inputSchema: z.object({ lesson: z.enum(LESSON_IDS) }),
  execute: async ({ lesson }, { requestContext }) => {
    const l = learner(userOf(requestContext));
    l.completed.add(lesson);
    return { completed: l.completed.size };
  },
});

export const studyPlan = createTool({
  id: 'study-plan',
  description:
    `Build a short study plan (3 to 6 steps) toward the learner's goal, from these lessons: ${LESSON_IDS.join(', ')}, ` +
    'plus practice queries on the orders and customers tables. Mark completed lessons as completed.',
  inputSchema: planSchema,
  outputSchema: planSchema,
  execute: async (plan) => plan,
});

export const showProgress = createTool({
  id: 'show-progress',
  description: "Show the learner's progress: lessons completed, queries run and how many failed, notes saved.",
  inputSchema: z.object({}),
  outputSchema: statsSchema,
  execute: async (_, { requestContext }) => {
    const l = learner(userOf(requestContext));
    return {
      title: 'Your progress',
      stats: [
        { key: 'lessons', label: 'Lessons done', value: `${l.completed.size} of ${LESSON_IDS.length}` },
        { key: 'queries', label: 'Queries run', value: l.queriesRun },
        { key: 'failed', label: 'Queries that failed', value: l.queriesFailed },
        { key: 'notes', label: 'Notes saved', value: l.notes.length },
      ],
    };
  },
});

/** Every tool, by the name the model calls it. */
export const tools = {
  'ask-level': askLevel,
  quiz,
  'sample-rows': sampleRows,
  'run-query': runQueryTool,
  'fix-query': fixQuery,
  'chart-query': chartQuery,
  'read-lesson': readLesson,
  'query-order': queryOrder,
  'find-reading': findReading,
  'code-walkthrough': codeWalkthrough,
  'create-artifact': createArtifact,
  'revise-artifact': reviseArtifact,
  'remember-goal': rememberGoal,
  'remember-level': rememberLevel,
  'save-note': saveNote,
  'complete-lesson': completeLesson,
  'study-plan': studyPlan,
  'show-progress': showProgress,
  'single-choice-question': singleChoiceQuestion,
  'multi-choice-question': multiChoiceQuestion,
  'text-input-question': textInputQuestion,
};
