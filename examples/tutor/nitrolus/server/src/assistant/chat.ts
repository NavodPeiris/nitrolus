import { defineContext } from 'nitrolus';
import { artifactTurn, createVisualTurnGuard } from 'nitrolus/artifacts';
import { createChat, memoryAttachmentStore, memoryRecordingStore, type Pricing } from 'nitrolus/server';
import * as z from 'zod';
import { LESSON_IDS, LESSONS, TABLE_NAMES, TABLES } from '../data/lessons';
import { learnerSummary } from '../data/learners';
import { listThreads, threads } from '../data/threads';
import { chatModel } from '../llm/model';
import { tools, type TutorContext } from './tools';

/** How long one reply may spend making walkthrough pages. Nitrolus keeps
 * the last minute for the chat's own answer, so a page gets up to 3 min. */
const PAGE_DEADLINE_MS = 240_000;

/** The model's prices in dollars per million tokens, for the cost the
 * inspector shows: `OPENROUTER_PRICES=input,cachedInput,output` in `.env`. */
const [input, cachedInput, output] = (process.env.OPENROUTER_PRICES ?? '').split(',').map(Number);
const pricing: Pricing | undefined = Number.isFinite(input) && Number.isFinite(output) ? { input: input!, cachedInput, output: output! } : undefined;

/** Who is asking. A real app reads its session here; null answers 401. */
const authenticate = async () => ({ id: 'demo-user' });

/** The chat endpoint: every route (`POST /`, `GET /` history, `/manifest`,
 * `/upload`, ...) is served by `chat.fetch`. It runs on nitrolus's own
 * single-pass loop; pass `{ engine: 'ai-sdk' }` to compare with the AI SDK's. */
export function tutorChat({ engine = 'single-pass' }: { engine?: 'single-pass' | 'ai-sdk' } = {}) {
  return createChat({
    engine,
    authenticate,
    // The page the learner is on, sent by `useAssistant({ context })` and
    // checked here before the turn starts.
    context: defineContext({
      schema: z.object({ lessonId: z.enum(LESSON_IDS) }),
      resolve: async ({ lessonId }) => ({ lessonId, title: LESSONS[lessonId].title }),
    }),
    tools,
    toolContext: ({ user, page }): TutorContext => ({
      userId: user.id,
      lessonId: page.lessonId,
      // For the walkthrough tools: whose pages, one budget and deadline for
      // every page in this reply, and one visual answer per question.
      ownerId: user.id,
      threadId: `${user.id}:${page.lessonId}`,
      artifactTurn: artifactTurn({ deadline: Date.now() + PAGE_DEADLINE_MS }),
      visualGuard: createVisualTurnGuard(),
    }),
    model: chatModel,
    // What the learner told us goes in here: it changes rarely, so the
    // provider's prompt cache still covers most turns.
    system: ({ user, page }) =>
      [
        `You are a friendly SQL tutor. The learner is on the lesson "${page.title}" (id "${page.lessonId}"), with two tables: orders and customers.`,
        learnerSummary(user.id) && `What you know about the learner: ${learnerSummary(user.id)}`,
        'Answer what the learner just asked, first and directly, in a few sentences. If they send an image, say what it shows and how it relates.',
        "The code in their editor is context: use it when they ask about their query, or it's clearly what they mean.",
        'Use the tools rather than writing things out yourself:',
        `- read-lesson before explaining a concept from the lesson;`,
        '- sample-rows to show a table and run-query to run a query (never write a result table yourself); fix-query for a corrected query;',
        '- code-walkthrough for "walk me through", "step through" or "show me how it runs"; create-artifact for any other interactive page (a cheat sheet, a calculator, a visual explainer), revise-artifact to change one;',
        '- query-order for the order clauses run in; chart-query to chart a result; find-reading for links (never write a URL yourself);',
        '- quiz when they want practice; ask-level once if their level matters and is unknown, then remember-level;',
        '- remember-goal when they say what they want to achieve; save-note when they ask to keep something; complete-lesson when they finish;',
        '- study-plan for a plan; show-progress for how they are doing.',
        'When you need something from the learner to go on (which columns to chart, which table, their goal), ask with single-choice-question, multi-choice-question or text-input-question instead of asking in prose. Ask at most one question, and only when the answer changes what you do.',
        'After a tool, add only what the card doesn\'t already show. Keep replies short.',
      ]
        .filter(Boolean)
        .join('\n'),
    // The conversations, kept in memory (data/threads.ts).
    threads,
    // Every turn is kept (in memory here) with a tape of its model and tool
    // calls, so it can be replayed or kept as a check (`nitrolus eval`). A
    // real app lets only staff read them; this one is a local demo.
    recorder: { store: memoryRecordingStore(), access: () => true },
    // Each turn's timeline, tokens and cache use go to AssistantInspector.
    trace: true,
    pricing,
    // Files the learner attaches: uploaded to `/upload` and checked before a
    // turn uses them, then sent to the model (it must read images).
    attachments: { store: memoryAttachmentStore() },
    // What @ can add: the lesson tables, defined here only. The client loads
    // the list (`mentions: 'server'`); the model gets each picked table's
    // columns and rows from here, and anything not listed is dropped.
    mentions: {
      list: () => TABLE_NAMES.map((name) => ({ id: name, title: `${name} table`, source: 'table' })),
      resolve: ({ id }) => {
        if (!(id in TABLES)) return undefined;
        const rows = TABLES[id as keyof typeof TABLES];
        return { title: `${id} table`, details: `Columns: ${Object.keys(rows[0]!).join(', ')}. Rows: ${JSON.stringify(rows)}` };
      },
    },
    // Follow-up chips under each reply (`data-suggestion`). A chip with a
    // `toolChoice` runs that tool; a plain one is just text.
    enrich: async () => [
      {
        name: 'suggestion',
        data: {
          suggestions: [
            { label: 'Run my query', toolChoice: 'run-query' },
            { label: 'Walk me through it', toolChoice: 'code-walkthrough' },
            { label: 'Quiz me', toolChoice: 'quiz' },
            { label: 'Show the tables', toolChoice: 'sample-rows' },
            'Explain my query',
          ],
        },
      },
    ],
  });
}

export const chat = tutorChat();

/** GET `?lessonId=`: the learner's past chats on a lesson, for the history
 * panel. Opening one loads its messages from `chat.history`. */
export async function chatThreads(request: Request) {
  const user = await authenticate();
  const lessonId = new URL(request.url).searchParams.get('lessonId');
  if (!lessonId) return Response.json({ error: 'Send a lessonId' }, { status: 400 });
  return Response.json({ threads: listThreads(user.id, lessonId) });
}

/** DELETE `?threadId=`: deletes one of the learner's chats for good. */
export async function deleteChatThread(request: Request) {
  const user = await authenticate();
  const threadId = new URL(request.url).searchParams.get('threadId');
  if (!threadId) return Response.json({ error: 'Send a threadId' }, { status: 400 });
  // Only the owner's: someone else's chat is "not found" too.
  if (!(await threads.delete(threadId, user.id))) return Response.json({ error: 'That chat was not found' }, { status: 404 });
  return new Response(null, { status: 204 });
}
