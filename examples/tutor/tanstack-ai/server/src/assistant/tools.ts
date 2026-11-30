import { toolDefinition } from '@tanstack/ai';
import * as z from 'zod';
import {
  chartSchema,
  choiceQuestionSchema,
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
  statsSchema,
  textQuestionSchema,
  textResultSchema,
  walkthroughProblem,
  walkthroughResultSchema,
  walkthroughSchema,
  type Walkthrough,
} from '../shared/schemas';
import { LESSON_IDS, LESSONS, READING, runQuery, TABLE_NAMES, TABLES, TOPICS, type QueryResult } from '../data/lessons';
import { learner } from '../data/learners';
import { createArtifact, reviseArtifact } from './pages';

/** What every server tool gets for the turn (`chat({ context })`). */
export interface TutorContext {
  userId: string;
  lessonId: string;
}

/** Rows as a table card's props. */
const asTable = (caption: string, result: QueryResult) => ({
  caption: result.truncated ? `${caption} (first ${result.rows.length} rows)` : caption,
  columns: result.columns.map((key) => ({ key, label: key })),
  rows: result.rows as Record<string, string | number | boolean | null>[],
});

// ── Questions: no `.server()`, so they are client tools. The run pauses on
// them; the card answers with `addToolResult` and the run resumes. The
// server checks the answer against `outputSchema`. ──────────────────────

export const askLevel = toolDefinition({
  name: 'ask-level',
  description: "Ask the learner how much SQL they know, when it isn't clear yet and it matters for the answer.",
  inputSchema: optionListSchema,
  outputSchema: optionListResultSchema,
});

export const quiz = toolDefinition({
  name: 'quiz',
  description:
    'Quiz the learner on the current lesson: 2 to 4 multiple-choice questions about the orders and customers tables, ' +
    'one step each, with a single right option. When the answers come back, say which were right and why, briefly.',
  inputSchema: questionFlowSchema,
  outputSchema: questionFlowResultSchema,
});

export const singleChoiceQuestion = toolDefinition({
  name: 'single-choice-question',
  description:
    'Asks the user a single-choice question and waits for their answer. Use this any time you need the user to pick exactly one option from a short list.',
  inputSchema: choiceQuestionSchema,
  outputSchema: singleChoiceResultSchema,
});

export const multiChoiceQuestion = toolDefinition({
  name: 'multi-choice-question',
  description:
    'Asks the user a multi-choice question and waits for their answer. Use this any time you need the user to pick one or more options from a short list.',
  inputSchema: choiceQuestionSchema,
  outputSchema: multiChoiceResultSchema,
});

export const textInputQuestion = toolDefinition({
  name: 'text-input-question',
  description:
    'Asks the user a free-text question and waits for their answer. Use this when the answer does not fit a short multiple-choice list.',
  inputSchema: textQuestionSchema,
  outputSchema: textResultSchema,
});

// ── Data: real queries on the lesson tables ─────────────────────────────

export const sampleRows = toolDefinition({
  name: 'sample-rows',
  description: 'Show the rows of one of the lesson tables.',
  inputSchema: z.object({ table: z.enum(TABLE_NAMES) }),
  outputSchema: dataTableSchema,
}).server(async ({ table }) => {
  const rows = TABLES[table];
  return { caption: table, columns: Object.keys(rows[0]!).map((key) => ({ key, label: key })), rows };
});

export const runQueryTool = toolDefinition({
  name: 'run-query',
  description:
    "Run a SELECT query on the lesson tables (orders, customers) in PostgreSQL and show the result. Use the learner's editor query " +
    "when they ask to run theirs. Read-only; a failing query returns PostgreSQL's error, which you then explain.",
  inputSchema: z.object({ sql: z.string().min(1).max(4000).describe('One SELECT statement') }),
  outputSchema: dataTableSchema,
}).server<TutorContext>(async ({ sql }, ctx) => {
  const l = learner(ctx.context.userId);
  try {
    const result = await runQuery(sql);
    l.queriesRun++;
    return asTable(`${result.rows.length} row${result.rows.length === 1 ? '' : 's'}`, result);
  } catch (error) {
    l.queriesFailed++;
    throw error;
  }
});

export const fixQuery = toolDefinition({
  name: 'fix-query',
  description:
    "Show a corrected version of the learner's query as a before/after diff. The fix is run first: if it fails you get the error " +
    'and should correct it again. Explain the change in a sentence or two after.',
  inputSchema: z.object({
    before: z.string().min(1).describe("The learner's query as it is"),
    after: z.string().min(1).describe('The corrected query'),
    title: z.string().optional().describe('A few words on what was fixed'),
  }),
  outputSchema: codeDiffSchema,
}).server(async ({ before, after, title }) => {
  await runQuery(after);
  return { title: title ?? 'Corrected query', language: 'sql', before, after };
});

export const chartQuery = toolDefinition({
  name: 'chart-query',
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
}).server(async ({ sql, label, value, title, kind }) => {
  const { rows } = await runQuery(sql);
  const data = rows.map((row) => ({ label: String(row[label]), value: Number(row[value]) }));
  if (!data.length || data.some((d) => Number.isNaN(d.value))) throw new Error(`"${value}" isn't a number column in the result`);
  return { title, kind, valueLabel: value, data: data.slice(0, 60) };
});

/** The PGlite check of a SQL walkthrough: the query runs, and its last step
 * shows the real result's columns (and row count, when it fits). */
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
  if (result.rows.length <= 8 && last.rows.length !== result.rows.length)
    return `The last step shows ${last.rows.length} rows, but the query returns ${result.rows.length}.`;
  return undefined;
}

/** `/walkthrough`: the chat model writes the steps; the server checks them
 * and runs the query. A problem goes back to the model to fix. */
export const codeWalkthrough = toolDefinition({
  name: 'code-walkthrough',
  description:
    'Shows an animated step-by-step run of a SQL query on the lesson tables (orders, customers), with the data after each step. ' +
    'Use it when they ask to walk through, step through or watch a query run, or are unsure how a clause works. One clause per line; ' +
    'steps in the order the database runs them (FROM/JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY, LIMIT). Use the real rows of the ' +
    "tables (at most 8 rows and 6 columns per step); each step's data follows exactly from the step before; highlight the rows a step " +
    'changes or adds. Afterwards, a sentence or two on the key idea.',
  inputSchema: walkthroughSchema,
  outputSchema: walkthroughResultSchema,
}).server(async (walkthrough) => {
  const problem = walkthroughProblem(walkthrough) ?? (await sqlProblem(walkthrough));
  if (problem) return { success: false as const, message: `${problem} Fix it and call code-walkthrough again.` };
  return { success: true as const, ...walkthrough };
});

// ── Explaining ───────────────────────────────────────────────────────────

export const readLesson = toolDefinition({
  name: 'read-lesson',
  description: "Read the current lesson's key points before explaining a concept from it.",
  inputSchema: z.object({ lesson: z.enum(LESSON_IDS) }),
}).server(async ({ lesson }) => ({ title: LESSONS[lesson].title, notes: LESSONS[lesson].notes }));

export const queryOrder = toolDefinition({
  name: 'query-order',
  description:
    "Show the order the database runs a query's clauses in (FROM and JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY, LIMIT), " +
    "one step per clause the query has, each saying what it does to the rows here. For the learner's query, or one they name.",
  inputSchema: planSchema,
  outputSchema: planSchema,
}).server(async (plan) => plan);

export const findReading = toolDefinition({
  name: 'find-reading',
  description: 'Find reading on a SQL topic from the PostgreSQL docs. Only these topics have links.',
  inputSchema: z.object({ topic: z.enum(TOPICS) }),
  outputSchema: linkListSchema,
}).server(async ({ topic }) => ({ title: `Reading on ${topic}`, items: READING[topic] }));

// ── The learner: goal, notes, plan, progress ────────────────────────────

export const rememberGoal = toolDefinition({
  name: 'remember-goal',
  description: 'Remember what the learner wants to achieve, when they say it, so later answers aim at it.',
  inputSchema: z.object({ goal: z.string().min(1).max(200) }),
}).server<TutorContext>(async ({ goal }, ctx) => {
  learner(ctx.context.userId).goal = goal;
  return { ok: true };
});

export const rememberLevel = toolDefinition({
  name: 'remember-level',
  description: "Remember the learner's SQL level once they tell you (e.g. after ask-level).",
  inputSchema: z.object({ level: z.string().min(1).max(40) }),
}).server<TutorContext>(async ({ level }, ctx) => {
  learner(ctx.context.userId).level = level;
  return { ok: true };
});

export const saveNote = toolDefinition({
  name: 'save-note',
  description: "Save a short note to the learner's notebook: what they asked to keep, in their words or a tight summary.",
  inputSchema: z.object({ title: z.string().min(1).max(80), text: z.string().min(1).max(2000) }),
}).server<TutorContext>(async (note, ctx) => {
  const l = learner(ctx.context.userId);
  l.notes.push(note);
  return { saved: l.notes.length };
});

export const completeLesson = toolDefinition({
  name: 'complete-lesson',
  description: 'Mark a lesson as complete when the learner says they finished it.',
  inputSchema: z.object({ lesson: z.enum(LESSON_IDS) }),
}).server<TutorContext>(async ({ lesson }, ctx) => {
  const l = learner(ctx.context.userId);
  l.completed.add(lesson);
  return { completed: l.completed.size };
});

export const studyPlan = toolDefinition({
  name: 'study-plan',
  description:
    `Build a short study plan (3 to 6 steps) toward the learner's goal, from these lessons: ${LESSON_IDS.join(', ')}, ` +
    'plus practice queries on the orders and customers tables. Mark completed lessons as completed.',
  inputSchema: planSchema,
  outputSchema: planSchema,
}).server(async (plan) => plan);

export const showProgress = toolDefinition({
  name: 'show-progress',
  description: "Show the learner's progress: lessons completed, queries run and how many failed, notes saved.",
  inputSchema: z.object({}),
  outputSchema: statsSchema,
}).server<TutorContext>(async (_, ctx) => {
  const l = learner(ctx.context.userId);
  return {
    title: 'Your progress',
    stats: [
      { key: 'lessons', label: 'Lessons done', value: `${l.completed.size} of ${LESSON_IDS.length}` },
      { key: 'queries', label: 'Queries run', value: l.queriesRun },
      { key: 'failed', label: 'Queries that failed', value: l.queriesFailed },
      { key: 'notes', label: 'Notes saved', value: l.notes.length },
    ],
  };
});

/** Every tool, as `chat()` gets them. */
export const tools = [
  askLevel,
  quiz,
  sampleRows,
  runQueryTool,
  fixQuery,
  chartQuery,
  readLesson,
  queryOrder,
  findReading,
  codeWalkthrough,
  createArtifact,
  reviseArtifact,
  rememberGoal,
  rememberLevel,
  saveNote,
  completeLesson,
  studyPlan,
  showProgress,
  singleChoiceQuestion,
  multiChoiceQuestion,
  textInputQuestion,
];
export const TOOL_NAMES: ReadonlySet<string> = new Set(tools.map((tool) => tool.name));
