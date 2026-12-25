import {
  chat,
  chatParamsFromRequest,
  maxIterations,
  toServerSentEventsResponse,
  type ChatMiddleware,
  type FetchWrapper,
  type StreamChunk,
} from '@tanstack/ai';
import { reconstructChat, withPersistence } from '@tanstack/ai-persistence';
import * as z from 'zod';
import type { Suggestion } from '../shared/catalog';
import { walkthroughViewSchema, type WalkthroughView } from '../shared/schemas';
import { LESSON_IDS, LESSONS, TABLE_NAMES, type LessonId } from '../data/lessons';
import { learnerSummary } from '../data/learners';
import { deleteThread, listThreads, persistence, wasDeleted } from '../data/threads';
import { fileAt, serveFile, upload } from '../data/uploads';
import { chatAdapter } from '../llm/model';
import { pagesApi } from './pages';
import { TOOL_NAMES, tools, type TutorContext } from './tools';

/** A real app reads its session here. */
const USER = 'demo-user';

/** What the page sends with every request (`fetchServerSentEvents`'s body):
 * the lesson it's on and the editor's code; with a send, a tool to force. */
const requestSchema = z.object({
  lessonId: z.enum(LESSON_IDS),
  code: z.string().max(20_000).default(''),
  toolChoice: z.string().optional(),
  /** The walkthrough step on screen, while the player is open. */
  walkthrough: walkthroughViewSchema.optional(),
});

/** The `@` items a message is about (`metadata.mentions`): only the lesson
 * tables can be picked. */
const mentionsSchema = z.array(z.object({ id: z.enum(TABLE_NAMES), title: z.string().max(80) })).max(4);

const SUGGESTIONS: Suggestion[] = [
  { label: 'Run my query', toolChoice: 'run-query' },
  { label: 'Walk me through it', toolChoice: 'code-walkthrough' },
  { label: 'Quiz me', toolChoice: 'quiz' },
  { label: 'Show the tables', toolChoice: 'sample-rows' },
  { label: 'Explain my query' },
];

/** The system prompt, as the reference has it: the lesson and what we know
 * about the learner, then the rules for the tools. */
function systemPrompt(lessonId: LessonId) {
  const title = LESSONS[lessonId].title;
  const summary = learnerSummary(USER);
  return [
    `You are a friendly SQL tutor. The learner is on the lesson "${title}" (id "${lessonId}"), with two tables: orders and customers.`,
    summary && `What you know about the learner: ${summary}`,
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
    "After a tool, add only what the card doesn't already show. Keep replies short.",
  ]
    .filter(Boolean)
    .join('\n');
}

/** The page context for this turn, for the model only (system prompts
 * aren't stored in the thread): the editor's code, the walkthrough step on
 * screen, and the `@` items the latest message is about (its
 * `metadata.mentions`). */
function pageContext(code: string, messages: ReadonlyArray<{ role: string; metadata?: Record<string, unknown> }>, view?: WalkthroughView) {
  const latest = messages.findLast((m) => m.role === 'user');
  const mentions = mentionsSchema.safeParse(latest?.metadata?.mentions ?? []);
  const about = mentions.success && mentions.data.length ? `The learner's latest message is about: ${mentions.data.map((m) => `the ${m.id} table`).join(', ')}.\n` : '';
  const watching = view ? `The code walkthrough the learner is looking at, at the step on screen: ${JSON.stringify(view)}\n` : '';
  return `${about}${watching}Code in the learner's editor right now:\n\`\`\`sql\n${code || '(empty)'}\n\`\`\``;
}

/** Images we stored go to the model as data URLs (it can't fetch ours),
 * rewritten in the provider request only, so the thread keeps the URL. */
const inlineImages =
  (userId: string): FetchWrapper =>
  (next) =>
  async (input, init) => {
    const swap = (body: string) =>
      body.replace(/\/api\/chat\/file\/[0-9a-f-]{36}/g, (url) => {
        const file = fileAt(url, userId);
        return file ? `data:${file.mediaType};base64,${Buffer.from(file.bytes).toString('base64')}` : url;
      });
    if (typeof init?.body === 'string') return next(input, { ...init, body: swap(init.body) });
    if (input instanceof Request && !init?.body && input.body) return next(new Request(input, { body: swap(await input.text()) }), init);
    return next(input, init);
  };

/** Forces the tool a command, tile or chip picked, on the first model call
 * of the turn only; the next call answers in words. */
function forceTool(name: string): ChatMiddleware<TutorContext> {
  return {
    name: 'force-tool',
    onConfig: (ctx) => {
      if (ctx.phase === 'beforeModel' && ctx.iteration === 0) return { toolChoice: { type: 'tool', name } };
    },
  };
}

/** Every image in the request is one this user uploaded. */
function imagesAreOurs(messages: ReadonlyArray<{ content?: unknown; parts?: unknown }>) {
  const urls = messages.flatMap((m) =>
    [m.content, m.parts].flatMap((list) =>
      Array.isArray(list) ? list.filter((p) => p?.type === 'image' && p.source?.type === 'url').map((p) => String(p.source.value)) : [],
    ),
  );
  return urls.every((url) => fileAt(url, USER));
}

/** The suggestion chips, as a CUSTOM event just before a reply that ended
 * (not one paused on a question). */
async function* withSuggestions(stream: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
  let held: StreamChunk | undefined;
  for await (const chunk of stream) {
    if (held) yield held;
    held = chunk.type === 'RUN_FINISHED' ? chunk : undefined;
    if (!held) yield chunk;
  }
  if (!held) return;
  if (held.type === 'RUN_FINISHED' && held.outcome?.type !== 'interrupt') {
    yield { type: 'CUSTOM', name: 'suggestions', value: { suggestions: SUGGESTIONS }, timestamp: Date.now() } as StreamChunk;
  }
  yield held;
}

/** The `/api/chat` handlers, each a Fetch handler (routes/chat.ts mounts
 * them): the turn, the stored thread, past chats, uploads and files. */
export const chatApi = {
  turn,
  // One user here; a real app checks the thread is theirs.
  thread: (request: Request) => reconstructChat(persistence, request, { authorize: (threadId) => threadId.startsWith('lesson:') }),
  /** `?lessonId=`: the past chats on a lesson. */
  threads: (request: Request) => {
    const lessonId = new URL(request.url).searchParams.get('lessonId');
    return lessonId ? Response.json({ threads: listThreads(lessonId) }) : Response.json({ error: 'Send a lessonId' }, { status: 400 });
  },
  /** `?threadId=`: deletes one. */
  deleteThread: (request: Request) =>
    deleteThread(new URL(request.url).searchParams.get('threadId') ?? '')
      ? new Response(null, { status: 204 })
      : Response.json({ error: 'That chat was not found' }, { status: 404 }),
  upload: (request: Request) => upload(request, USER),
  file: (request: Request) => serveFile(request, USER),
};

/** `POST`: a turn, streamed as server-sent events. */
async function turn(request: Request): Promise<Response> {
  const params = await chatParamsFromRequest(request);
  const page = requestSchema.safeParse(params.forwardedProps);
  if (!page.success) return Response.json({ error: 'Bad page context' }, { status: 400 });
  const { lessonId, code, toolChoice, walkthrough } = page.data;
  // Each lesson has its own threads.
  if (!params.threadId.startsWith(`lesson:${lessonId}:`)) return Response.json({ error: 'Wrong thread' }, { status: 400 });
  if (wasDeleted(params.threadId)) return Response.json({ error: 'That chat was deleted' }, { status: 404 });
  if (!imagesAreOurs(params.messages as never)) return Response.json({ error: 'Unknown attachment' }, { status: 400 });
  const forced = toolChoice && TOOL_NAMES.has(toolChoice) ? toolChoice : undefined;

  const stream = chat({
    adapter: chatAdapter(),
    messages: params.messages,
    threadId: params.threadId,
    runId: params.runId,
    parentRunId: params.parentRunId,
    ...(params.resume ? { resume: params.resume } : {}),
    systemPrompts: [systemPrompt(lessonId), pageContext(code, params.messages as never, walkthrough)],
    wrapFetch: inlineImages(USER),
    tools,
    context: { userId: USER, lessonId },
    middleware: [withPersistence(persistence), ...(forced ? [forceTool(forced)] : [])],
    agentLoopStrategy: maxIterations(10),
  });
  return toServerSentEventsResponse(withSuggestions(stream));
}

/** `/api/artifacts/...`: the pages the chat made. */
export const handleArtifacts = (request: Request) => pagesApi(request, USER);
