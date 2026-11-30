import { randomUUID } from 'node:crypto';
import { handleChatStream } from '@mastra/ai-sdk';
import { toAISdkMessages } from '@mastra/ai-sdk/ui';
import { RequestContext } from '@mastra/core/request-context';
import { createUIMessageStream, createUIMessageStreamResponse, type UIMessage, type UIMessageChunk } from 'ai';
import * as z from 'zod';
import { LESSON_IDS, LESSONS, TABLE_NAMES } from '../data/lessons';
import { mastra } from '../mastra';
import type { TurnContext } from '../mastra/context';
import { pageHtml, pageMeta } from '../mastra/pages';
import { QUESTION_TOOLS, TOOL_NAMES } from '../shared/tools-meta';

/** A real app reads its session; this one has a single stub user. */
const USER_ID = 'demo-user';
const threadOf = (lessonId: string) => `${USER_ID}:${lessonId}`;
type Params = Record<string, string>;
const tutorMemory = async () => (await mastra.getAgent('tutor').getMemory())!;

/** What `@` can add: the lesson tables. The server only takes these. */
const MENTIONABLE = new Map(TABLE_NAMES.map((name) => [name, { id: name, title: `${name} table`, source: 'table' }]));

const SUGGESTIONS = [
  { label: 'Run my query', toolChoice: 'run-query' },
  { label: 'Walk me through it', toolChoice: 'code-walkthrough' },
  { label: 'Quiz me', toolChoice: 'quiz' },
  { label: 'Show the tables', toolChoice: 'sample-rows' },
  { label: 'Explain my query' },
];

// ── Uploads: images only, checked by type and first bytes, kept in memory ──

const uploads = new Map<string, { bytes: Uint8Array; mediaType: string; filename: string }>();
const MAX_UPLOAD = 5 * 1024 * 1024;
const SIGNATURES: Record<string, (b: Uint8Array) => boolean> = {
  'image/png': (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => String.fromCharCode(...b.slice(0, 4)) === 'GIF8',
  'image/webp': (b) => String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP',
};
const FILE_URL = /^\/tutor\/files\/([0-9a-f-]{36})$/;

// ── The chat turn ───────────────────────────────────────────────────────

const messageSchema = z.object({
  id: z.string().min(1),
  role: z.literal('user'),
  parts: z
    .array(
      z.union([
        z.object({ type: z.literal('text'), text: z.string().max(20_000) }),
        z.object({ type: z.literal('file'), url: z.string(), mediaType: z.string(), filename: z.string().optional() }),
      ]),
    )
    .min(1)
    .max(8),
  metadata: z.object({ mentions: z.array(z.object({ id: z.string(), title: z.string(), source: z.string().optional() })).max(4) }).optional(),
});

const turnSchema = z.object({
  lessonId: z.enum(LESSON_IDS),
  editorCode: z.string().max(20_000).default(''),
  toolChoice: z.enum(TOOL_NAMES).optional(),
  /** The walkthrough step on screen, while the player is open. */
  onScreen: z
    .object({
      walkthrough: z.string().max(200),
      step: z.string().max(20),
      runs: z.string().max(200),
      lines: z.string().max(20),
      whatHappens: z.string().max(1000),
      resultColumns: z.array(z.string().max(100)).max(6),
      resultRows: z.number().int().min(0).max(8),
    })
    .optional(),
  /** A new message; with `edit`, it replaces the latest one and what followed. */
  message: messageSchema.optional(),
  edit: z.boolean().optional(),
  /** The learner's answer to a question card: resumes the suspended run. */
  resume: z
    .object({ runId: z.string().min(1), toolCallId: z.string().min(1), messageId: z.string().min(1), data: z.unknown() })
    .optional(),
});

/** The message as the model gets it: `@` items only from the known list,
 * and attached images inlined from the upload store (unknown files refused). */
function prepareMessage(message: z.infer<typeof messageSchema>) {
  const mentions = (message.metadata?.mentions ?? []).flatMap((m) => {
    const known = MENTIONABLE.get(m.id as (typeof TABLE_NAMES)[number]);
    return known ? [known] : [];
  });
  const parts = message.parts.map((part) => {
    if (part.type !== 'file') return part;
    const file = uploads.get(FILE_URL.exec(part.url)?.[1] ?? '');
    if (!file) throw new Error('Unknown attachment');
    return { ...part, mediaType: file.mediaType, url: `data:${file.mediaType};base64,${Buffer.from(file.bytes).toString('base64')}` };
  });
  return { message: { ...message, parts, metadata: { mentions } } as UIMessage, mentions };
}

/** Drops the latest user message and everything after it from the thread,
 * so an edited message is sent again in its place. */
async function dropLatestTurn(lessonId: string) {
  const memory = await tutorMemory();
  const { messages } = await memory.recall({ threadId: threadOf(lessonId), resourceId: USER_ID, perPage: false });
  const from = messages.findLastIndex((m) => m.role === 'user');
  if (from >= 0) await memory.deleteMessages(messages.slice(from).map((m) => m.id));
}

/** `POST /tutor/chat`: a turn (a new message, an edit, or a question's
 * answer resuming the suspended run), streamed as AI SDK UI messages. */
async function chat(request: Request): Promise<Response> {
  const parsed = turnSchema.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success || (!parsed.data.message === !parsed.data.resume)) return Response.json({ error: 'Bad request' }, { status: 400 });
  const { lessonId, editorCode, toolChoice, edit, resume, onScreen } = parsed.data;

  let prepared: ReturnType<typeof prepareMessage> | undefined;
  try {
    prepared = parsed.data.message && prepareMessage(parsed.data.message);
  } catch {
    return Response.json({ error: 'Unknown attachment' }, { status: 400 });
  }
  if (edit) await dropLatestTurn(lessonId);

  // The page context, checked above and resolved to the lesson here.
  const requestContext = new RequestContext<TurnContext>([
    ['userId', USER_ID],
    ['lessonId', lessonId],
    ['title', LESSONS[lessonId].title],
    ['editorCode', editorCode],
    ['mentions', prepared?.mentions ?? []],
    ['onScreen', onScreen],
  ]);

  const stream = await handleChatStream({
    mastra,
    agentId: 'tutor',
    version: 'v7',
    sendReasoning: true,
    params: {
      // With memory, only the new message goes in; Mastra loads the thread.
      messages: resume ? [{ id: resume.messageId, role: 'assistant', parts: [] }] : [prepared!.message],
      memory: { thread: threadOf(lessonId), resource: USER_ID },
      requestContext: requestContext as RequestContext,
      abortSignal: request.signal,
      ...(resume && { runId: resume.runId, toolCallId: resume.toolCallId, resumeData: resume.data }),
      // A forced tool runs first (a question may come before it); later
      // steps are free.
      ...(toolChoice && {
        prepareStep: ({ stepNumber }: { stepNumber: number }) =>
          stepNumber === 0 ? { toolChoice: 'required' as const, activeTools: [toolChoice, ...QUESTION_TOOLS.filter((t) => t !== toolChoice)] } : undefined,
      }),
    } as never,
  });

  // Suggestions follow the reply, unless it stopped on a question.
  const withSuggestions = createUIMessageStream({
    execute: async ({ writer }) => {
      const reader = (stream as ReadableStream<UIMessageChunk>).getReader();
      let finish: UIMessageChunk | undefined;
      let waiting = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.type === 'finish') finish = value;
        else writer.write(value);
        if (value.type === 'data-tool-call-suspended' && !(value.data as { resumed?: boolean }).resumed) waiting = true;
      }
      if (!waiting) writer.write({ type: 'data-suggestion', data: { suggestions: SUGGESTIONS }, transient: true });
      if (finish) writer.write(finish);
    },
  });
  return createUIMessageStreamResponse({ stream: withSuggestions });
}

const lessonQuery = z.object({ lessonId: z.enum(LESSON_IDS) });

/** `GET /tutor/history?lessonId=`: the lesson's thread, as AI SDK UI
 * messages, for when the panel opens. */
async function history(request: Request): Promise<Response> {
  const parsed = lessonQuery.safeParse({ lessonId: new URL(request.url).searchParams.get('lessonId') ?? undefined });
  if (!parsed.success) return Response.json({ error: 'Bad request' }, { status: 400 });
  const memory = await tutorMemory();
  const thread = await memory.getThreadById({ threadId: threadOf(parsed.data.lessonId) });
  if (!thread) return Response.json({ messages: [] });
  const { messages } = await memory.recall({ threadId: thread.id, resourceId: USER_ID, perPage: false });
  // A resumed turn is saved as a second assistant message: show it as one.
  const merged = toAISdkMessages(messages, { version: 'v7' }).reduce<UIMessage[]>((all, message) => {
    const previous = all.at(-1);
    if (previous?.role === 'assistant' && message.role === 'assistant') previous.parts.push(...(message.parts as UIMessage['parts']));
    else all.push(message as UIMessage);
    return all;
  }, []);
  return Response.json({ messages: merged });
}

/** `POST /tutor/new-chat`: the lesson's thread starts over. */
async function newChat(request: Request): Promise<Response> {
  const parsed = lessonQuery.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return Response.json({ error: 'Bad request' }, { status: 400 });
  const memory = await tutorMemory();
  if (await memory.getThreadById({ threadId: threadOf(parsed.data.lessonId) })) await memory.deleteThread(threadOf(parsed.data.lessonId));
  return Response.json({ ok: true });
}

/** `POST /tutor/upload`: an image (form field `file`), checked and kept. */
async function upload(request: Request): Promise<Response> {
  const file = (await request.formData().catch(() => undefined))?.get('file');
  if (!(file instanceof File)) return Response.json({ error: 'No file' }, { status: 400 });
  if (file.size > MAX_UPLOAD) return Response.json({ error: 'Images up to 5 MB' }, { status: 413 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const check = SIGNATURES[file.type];
  if (!check?.(bytes)) return Response.json({ error: 'Only PNG, JPEG, GIF or WebP images' }, { status: 415 });
  const id = randomUUID();
  uploads.set(id, { bytes, mediaType: file.type, filename: file.name });
  return Response.json({ url: `/tutor/files/${id}`, mediaType: file.type, filename: file.name });
}

/** `GET /tutor/files/:id`: an uploaded image. */
function getFile(_request: Request, params: Params): Response {
  const file = uploads.get(params.id!);
  if (!file) return Response.json({ error: 'Not found' }, { status: 404 });
  return new Response(file.bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': file.mediaType, 'x-content-type-options': 'nosniff' } });
}

/** `GET /tutor/pages/:id`: a page's name and revisions. */
function pageInfo(_request: Request, params: Params): Response {
  const meta = pageMeta(params.id!);
  return meta ? Response.json(meta) : Response.json({ error: 'Not found' }, { status: 404 });
}

/** `GET /tutor/pages/:id/:revision`: a page's HTML, for the sandboxed
 * iframe: no network, no same origin. */
function pageContent(_request: Request, params: Params): Response {
  const html = pageHtml(params.id!, Number(params.revision));
  if (!html) return new Response('Not found', { status: 404 });
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy':
        "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:",
    },
  });
}

/** The `/tutor` handlers, each a Fetch handler (routes/tutor.ts mounts them). */
export const tutorApi = { chat, history, newChat, upload, file: getFile, pageInfo, pageContent };
