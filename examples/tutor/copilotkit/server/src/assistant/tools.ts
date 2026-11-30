import { tool, type ToolSet } from 'ai';
import * as z from 'zod';
import { LESSON_IDS, LESSONS, READING, runQuery, TABLE_NAMES, TABLES, TOPICS, type QueryResult } from '../data/lessons';
import { learner } from '../data/learners';
import { createPage, revisePage, type PageResult } from './pages';
import { checkWalkthrough, walkthroughSchema } from './walkthrough';

/**
 * The 16 server tools, as AI SDK tools bound to the turn (who and which
 * lesson). The 5 question tools live in the browser (`useHumanInTheLoop`)
 * and reach the model through the run's `input.tools`.
 */
export interface TurnContext {
  userId: string;
  lessonId: string;
}

const planSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  todos: z
    .array(
      z.object({
        id: z.string().min(1),
        label: z.string().min(1),
        description: z.string().optional(),
        status: z.enum(['pending', 'in-progress', 'completed', 'cancelled']).default('pending'),
        href: z.string().optional(),
      }),
    )
    .min(1),
});

/** Rows as a table card's props. */
const asTable = (caption: string, result: QueryResult) => ({
  caption: result.truncated ? `${caption} (first ${result.rows.length} rows)` : caption,
  columns: result.columns.map((key) => ({ key, label: key })),
  rows: result.rows,
});

const text = (value: string) => ({ type: 'text' as const, value });

/** A page tool's result as the model reads it. */
const pageToModel = ({ output }: { output: PageResult }) =>
  text(
    output.success
      ? `Made "${output.name}" (artifact ${output.artifactId}, revision ${output.revision}). The user can see it; don't repeat its content.`
      : output.message,
  );

const pageRequest = z
  .string()
  .min(1)
  .max(8000)
  .describe('What the user wants to see or understand, in their own words, with their own query if any; never include HTML');

export function serverTools({ userId }: TurnContext): ToolSet {
  const l = learner(userId);
  return {
    'sample-rows': tool({
      description: 'Show the rows of one of the lesson tables.',
      inputSchema: z.object({ table: z.enum(TABLE_NAMES) }),
      execute: async ({ table }) => {
        const rows = TABLES[table];
        return { caption: `${table}`, columns: Object.keys(rows[0]!).map((key) => ({ key, label: key })), rows };
      },
      toModelOutput: ({ output }) => text(`Shown to the user, ${output.caption}: ${JSON.stringify(output.rows)}`),
    }),

    'run-query': tool({
      description:
        "Run a SELECT query on the lesson tables (orders, customers) in PostgreSQL and show the result. Use the learner's editor query " +
        "when they ask to run theirs. Read-only; a failing query returns PostgreSQL's error, which you then explain.",
      inputSchema: z.object({ sql: z.string().min(1).max(4000).describe('One SELECT statement') }),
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
      execute: async (plan) => plan,
    }),

    'find-reading': tool({
      description: 'Find reading on a SQL topic from the PostgreSQL docs. Only these topics have links.',
      inputSchema: z.object({ topic: z.enum(TOPICS) }),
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
      execute: checkWalkthrough,
      toModelOutput: ({ output }) =>
        text(
          output.success
            ? `The walkthrough is playing for the user (${output.steps.length} steps). Don't repeat the steps; add the key idea in a sentence or two.`
            : output.message,
        ),
    }),

    'create-artifact': tool({
      description:
        'Make an interactive page: a step-by-step walkthrough of a query running on the lesson tables, or a visual explainer of a concept. ' +
        'Use it when the learner asks to see, watch, step through or visualize something. Not for plain answers.',
      inputSchema: z.object({ name: z.string().trim().min(1).max(200).describe('Artifact name'), request: pageRequest }),
      execute: ({ name, request }) => createPage(userId, name, request),
      toModelOutput: pageToModel,
    }),

    'revise-artifact': tool({
      description:
        'Creates a new revision of an artifact when the user asks for a change. Use the artifact ID and revision from its previous successful result; never guess an artifact ID.',
      inputSchema: z.object({
        name: z.string().trim().min(1).max(200).optional(),
        request: pageRequest,
        artifactId: z.uuid(),
        baseRevision: z.number().int().positive(),
      }),
      execute: (input) => revisePage(userId, input),
      toModelOutput: pageToModel,
    }),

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
      execute: async (plan) => plan,
    }),

    'show-progress': tool({
      description: "Show the learner's progress: lessons completed, queries run and how many failed, notes saved.",
      inputSchema: z.object({}),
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
