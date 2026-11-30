import { defineTool, type DefinedTool } from 'nitrolus';
import type { ArtifactToolContext } from 'nitrolus/artifacts';
import {
  askTools,
  builtinUi,
  chartSchema,
  codeDiffSchema,
  dataTableSchema,
  linkListSchema,
  planSchema,
  statsSchema,
  walkthroughTool,
} from 'nitrolus/builtins';
import * as z from 'zod';
import { LESSON_IDS, LESSONS, READING, runQuery, TABLE_NAMES, TABLES, TOPICS, type QueryResult } from '../data/lessons';
import { learner } from '../data/learners';
import { createArtifact, reviseArtifact } from './walkthroughs';

/** What every tool gets for the turn: who and where, and what the
 * walkthrough tools need (their turn budget and one-visual guard). */
export interface TutorContext extends ArtifactToolContext {
  userId: string;
  lessonId: string;
}

/** Rows as a built-in table's props. */
const asTable = (caption: string, result: QueryResult) => ({
  caption: result.truncated ? `${caption} (first ${result.rows.length} rows)` : caption,
  columns: result.columns.map((key) => ({ key, label: key })),
  rows: result.rows as Record<string, string | number | boolean | null>[],
});

// ── Questions: the learner answers on a card, the turn goes on ─────────

/** Their level, with a built-in card. The answer is checked on the server. */
export const askLevel = askTools.optionList({
  name: 'ask-level',
  description: "Ask the learner how much SQL they know, when it isn't clear yet and it matters for the answer.",
  command: { slash: 'level', hint: 'Check how much SQL I know' },
});

/** A short quiz in steps; the model grades the answers when they come back. */
export const quiz = askTools.questionFlow({
  name: 'quiz',
  description:
    'Quiz the learner on the current lesson: 2 to 4 multiple-choice questions about the orders and customers tables, ' +
    'one step each, with a single right option. When the answers come back, say which were right and why, briefly.',
  command: { slash: 'quiz', hint: 'Quiz me on this lesson', icon: 'question', tone: 'warning' },
});

// ── Data: real queries on the lesson tables ─────────────────────────────

/** A few rows of a lesson table: `/rows`. */
export const sampleRows = defineTool({
  name: 'sample-rows',
  description: 'Show the rows of one of the lesson tables.',
  input: z.object({ table: z.enum(TABLE_NAMES) }),
  output: dataTableSchema,
  // Its line while it runs; the table follows once the rows are in. A
  // lookup: when the rows only fed another result (a chart, a query), just
  // its line shows.
  ui: builtinUi('data-table', {
    lookup: true,
    labels: {
      pending: 'Fetching rows from {{input.table}}...',
      done: 'Fetched rows from {{input.table}}',
      failed: "Couldn't fetch rows from {{input.table}}.",
    },
  }),
  command: { slash: 'rows', hint: 'Show the rows of a lesson table', icon: 'table', tone: 'success' },
  execute: async ({ table }) => {
    const rows = TABLES[table];
    return { caption: `${table}`, columns: Object.keys(rows[0]!).map((key) => ({ key, label: key })), rows };
  },
  // The model gets the rows the learner sees, so it explains those.
  toModel: (output) => `Shown to the user, ${output.caption}: ${JSON.stringify(output.rows)}`,
});

/** Runs a query on a real (in-memory) PostgreSQL: `/run`. */
export const runQueryTool = defineTool<{ sql: string }, z.infer<typeof dataTableSchema>, TutorContext>({
  name: 'run-query',
  description:
    "Run a SELECT query on the lesson tables (orders, customers) in PostgreSQL and show the result. Use the learner's editor query " +
    'when they ask to run theirs. Read-only; a failing query returns PostgreSQL\'s error, which you then explain.',
  input: z.object({ sql: z.string().min(1).max(4000).describe('One SELECT statement') }),
  output: dataTableSchema,
  ui: builtinUi('data-table', {
    lookup: true,
    labels: { pending: 'Running the query...', done: 'Ran the query', failed: "The query didn't run." },
  }),
  command: { slash: 'run', hint: 'Run the query in my editor', icon: 'play', tone: 'success' },
  execute: async ({ sql }, { userId }) => {
    const l = learner(userId);
    try {
      const result = await runQuery(sql);
      l.queriesRun++;
      return asTable(`${result.rows.length} row${result.rows.length === 1 ? '' : 's'}`, result);
    } catch (error) {
      l.queriesFailed++;
      throw error;
    }
  },
  toModel: (output) => `Result shown to the user (${output.caption}): ${JSON.stringify(output.rows)}`,
});

/** A corrected query, checked by running it, as a before/after diff: `/fix`. */
export const fixQuery = defineTool<{ before: string; after: string; title?: string }, z.infer<typeof codeDiffSchema>, TutorContext>({
  name: 'fix-query',
  description:
    "Show a corrected version of the learner's query as a before/after diff. The fix is run first: if it fails you get the error " +
    'and should correct it again. Explain the change in a sentence or two after.',
  input: z.object({
    before: z.string().min(1).describe("The learner's query as it is"),
    after: z.string().min(1).describe('The corrected query'),
    title: z.string().optional().describe('A few words on what was fixed'),
  }),
  output: codeDiffSchema,
  ui: builtinUi('code-diff', { labels: { pending: 'Fixing the query...', done: 'Fixed the query', failed: "Couldn't fix the query." } }),
  command: { slash: 'fix', hint: 'Fix my query', icon: 'edit', tone: 'brand' },
  execute: async ({ before, after, title }) => {
    await runQuery(after);
    return { title: title ?? 'Corrected query', language: 'sql', before, after };
  },
});

/** A query's result as a chart: `/chart`. */
export const chartQuery = defineTool({
  name: 'chart-query',
  description:
    'Chart a query on the lesson tables: write a SELECT that returns one label column and one number column (e.g. total spent per customer).',
  input: z.object({
    sql: z.string().min(1).max(4000),
    label: z.string().describe('The column with the labels'),
    value: z.string().describe('The column with the numbers'),
    title: z.string().optional(),
    kind: z.enum(['bar', 'line']).default('bar'),
  }),
  output: chartSchema,
  ui: builtinUi('chart', { labels: { pending: 'Charting the query...', done: 'Charted the query', failed: "Couldn't chart the query." } }),
  command: { slash: 'chart', hint: 'Chart a query result', icon: 'chart', tone: 'info' },
  execute: async ({ sql, label, value, title, kind }) => {
    const { rows } = await runQuery(sql);
    const data = rows.map((row) => ({ label: String(row[label]), value: Number(row[value]) }));
    if (!data.length || data.some((d) => Number.isNaN(d.value))) throw new Error(`"${value}" isn't a number column in the result`);
    return { title, kind, valueLabel: value, data: data.slice(0, 60) };
  },
});

// ── Explaining ───────────────────────────────────────────────────────────

/**
 * A step-by-step run of a query, as AB plays them: the chat model writes the
 * query and the data after each step; Nitrolus checks it and plays it beside
 * the thread. Here the query also runs on the real tables, and the last step
 * has to match what PostgreSQL returns.
 */
/** The lesson tables as the model should see them: names, columns, rows. */
const TABLES_TEXT = Object.entries(TABLES)
  .map(([name, rows]) => `${name}(${Object.keys(rows[0]!).join(', ')}): ${rows.map((row) => JSON.stringify(Object.values(row))).join(', ')}`)
  .join('\n');

export const codeWalkthrough = walkthroughTool<TutorContext>({
  description:
    'Shows an animated step-by-step run of a SQL query on the lesson tables, with the data after each step. ' +
    'Use it when they ask to walk through, step through or watch a query run, or are unsure how a clause works. One clause per line; ' +
    'steps in the order the database runs them (FROM/JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY, LIMIT). ' +
    "Use only these tables and their real rows (at most 8 rows and 6 columns per step); each step's data follows exactly from the " +
    'step before; highlight the rows a step changes or adds. Orders join customers on orders.customer = customers.name.\n' +
    TABLES_TEXT +
    "\nIf the learner's query doesn't run, walk through a corrected version and say what you changed. Afterwards, a sentence or two on the key idea.",
  command: { slash: 'walkthrough', hint: 'Watch my query run step by step', icon: 'play', tone: 'success' },
  check: async ({ language, code, steps }) => {
    if (language.toLowerCase() !== 'sql') return undefined;
    let result;
    try {
      result = await runQuery(code);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return (
        `This query fails in PostgreSQL (${message}). Walk through a version that runs instead (a JOIN needs ON, here ` +
        "ON orders.customer = customers.name) and tell the learner what you changed."
      );
    }
    const last = steps.at(-1)!;
    if (last.columns.join(',') !== result.columns.join(','))
      return `The last step shows columns ${last.columns.join(', ')}, but the query returns ${result.columns.join(', ')}.`;
    if (result.rows.length <= 8 && last.rows.length !== result.rows.length)
      return `The last step shows ${last.rows.length} rows, but the query returns ${result.rows.length}.`;
    return undefined;
  },
});

/** The lesson's key points, read before explaining: a line, no card. */
export const readLesson = defineTool({
  name: 'read-lesson',
  description: "Read the current lesson's key points before explaining a concept from it.",
  input: z.object({ lesson: z.enum(LESSON_IDS) }),
  ui: {
    kind: 'activity',
    labels: {
      pending: 'Reading the {{input.lesson}} lesson...',
      done: 'Read the {{input.lesson}} lesson',
      failed: "Couldn't read the {{input.lesson}} lesson.",
    },
  },
  execute: async ({ lesson }) => ({ title: LESSONS[lesson].title, notes: LESSONS[lesson].notes }),
});

/** The order the database runs a query's clauses in, as a checklist: `/order`. */
export const queryOrder = defineTool({
  name: 'query-order',
  description:
    "Show the order the database runs a query's clauses in (FROM and JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY, LIMIT), " +
    "one step per clause the query has, each saying what it does to the rows here. For the learner's query, or one they name.",
  input: planSchema,
  output: planSchema,
  ui: builtinUi('plan', { labels: { pending: 'Working out the order...', done: 'Worked out the order', failed: "Couldn't work out the order." } }),
  command: { slash: 'order', hint: 'How the database runs my query', icon: 'list', tone: 'brand' },
  execute: async (plan) => plan,
});

/** Reading from a fixed list, so links are real: `/docs`. */
export const findReading = defineTool({
  name: 'find-reading',
  description: 'Find reading on a SQL topic from the PostgreSQL docs. Only these topics have links.',
  input: z.object({ topic: z.enum(TOPICS) }),
  output: linkListSchema,
  ui: builtinUi('link-list', {
    labels: { pending: 'Looking for reading on {{input.topic}}...', done: 'Found reading on {{input.topic}}', failed: "Couldn't find reading." },
  }),
  command: { slash: 'docs', hint: 'Find something to read on this', icon: 'link', tone: 'info' },
  execute: async ({ topic }) => ({ title: `Reading on ${topic}`, items: READING[topic] }),
});

// ── The learner: goal, notes, plan, progress ────────────────────────────

/** Notes the learner's goal: a line ("Noted your goal."), no card. */
export const rememberGoal = defineTool<{ goal: string }, { ok: true }, TutorContext>({
  name: 'remember-goal',
  description: 'Remember what the learner wants to achieve, when they say it, so later answers aim at it.',
  input: z.object({ goal: z.string().min(1).max(200) }),
  ui: { kind: 'activity', labels: { pending: 'Noting your goal...', done: 'Noted your goal.', failed: "Couldn't note your goal." } },
  execute: async ({ goal }, { userId }) => {
    learner(userId).goal = goal;
    return { ok: true };
  },
});

/** Records the level once the learner says it: a line. */
export const rememberLevel = defineTool<{ level: string }, { ok: true }, TutorContext>({
  name: 'remember-level',
  description: 'Remember the learner\'s SQL level once they tell you (e.g. after ask-level).',
  input: z.object({ level: z.string().min(1).max(40) }),
  ui: { kind: 'activity', labels: { pending: 'Noting your level...', done: 'Noted your level: {{input.level}}', failed: "Couldn't note your level." } },
  execute: async ({ level }, { userId }) => {
    learner(userId).level = level;
    return { ok: true };
  },
});

/** Saves something to the learner's notes: `/note`. */
export const saveNote = defineTool<{ title: string; text: string }, { saved: number }, TutorContext>({
  name: 'save-note',
  description: 'Save a short note to the learner\'s notebook: what they asked to keep, in their words or a tight summary.',
  input: z.object({ title: z.string().min(1).max(80), text: z.string().min(1).max(2000) }),
  ui: { kind: 'activity', labels: { pending: 'Saving a note...', done: 'Saved "{{input.title}}" to your notes', failed: "Couldn't save the note." } },
  command: { slash: 'note', hint: 'Save this to my notes', icon: 'document', tone: 'accent' },
  execute: async (note, { userId }) => {
    const l = learner(userId);
    l.notes.push(note);
    return { saved: l.notes.length };
  },
});

/** Marks a lesson done: `/complete`. */
export const completeLesson = defineTool<{ lesson: (typeof LESSON_IDS)[number] }, { completed: number }, TutorContext>({
  name: 'complete-lesson',
  description: 'Mark a lesson as complete when the learner says they finished it.',
  input: z.object({ lesson: z.enum(LESSON_IDS) }),
  ui: {
    kind: 'activity',
    labels: { pending: 'Marking {{input.lesson}} complete...', done: 'Marked {{input.lesson}} complete', failed: "Couldn't mark it complete." },
  },
  command: { slash: 'complete', hint: 'Mark this lesson as complete', icon: 'check', tone: 'success' },
  execute: async ({ lesson }, { userId }) => {
    const l = learner(userId);
    l.completed.add(lesson);
    return { completed: l.completed.size };
  },
});

/** A study plan as a checklist, tied to the lessons: `/plan`. */
export const studyPlan = defineTool<z.infer<typeof planSchema>, z.infer<typeof planSchema>, TutorContext>({
  name: 'study-plan',
  description:
    `Build a short study plan (3 to 6 steps) toward the learner's goal, from these lessons: ${LESSON_IDS.join(', ')}, ` +
    'plus practice queries on the orders and customers tables. Mark completed lessons as completed.',
  input: planSchema,
  output: planSchema,
  ui: builtinUi('plan', { labels: { pending: 'Building your study plan...', done: 'Built your study plan', failed: "Couldn't build the plan." } }),
  command: { slash: 'plan', hint: 'Build me a study plan', icon: 'list', tone: 'accent' },
  execute: async (plan) => plan,
});

/** The learner's progress as stats: `/progress`. */
export const showProgress = defineTool<Record<string, never>, z.infer<typeof statsSchema>, TutorContext>({
  name: 'show-progress',
  description: "Show the learner's progress: lessons completed, queries run and how many failed, notes saved.",
  input: z.object({}),
  output: statsSchema,
  ui: builtinUi('stats', { labels: { pending: 'Checking your progress...', done: 'Checked your progress', failed: "Couldn't check your progress." } }),
  command: { slash: 'progress', hint: 'Show my progress', icon: 'chart', tone: 'accent' },
  execute: async (_, { userId }) => {
    const l = learner(userId);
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

/** Every tool, with the context the chat gives them for a turn. */
export const tools: readonly DefinedTool<any, any, TutorContext>[] = [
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
];
