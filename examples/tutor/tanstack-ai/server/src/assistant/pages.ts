import { chat, toolDefinition } from '@tanstack/ai';
import * as z from 'zod';
import { pageResultSchema, type PageResult } from '../shared/schemas';
import { TABLES } from '../data/lessons';
import { chatAdapter } from '../llm/model';
import type { TutorContext } from './tools';

/**
 * Interactive pages: the model writes one self-contained HTML file,
 * which is checked, locked down with a CSP and kept in memory with its
 * revisions. The card opens it in a sandboxed iframe. (The reference's page
 * runtime, repair and visual guard have no TanStack AI counterpart.)
 */
interface Page {
  id: string;
  ownerId: string;
  name: string;
  revisions: string[];
}
const pages = new Map<string, Page>();

const PAGE_TIMEOUT_MS = 180_000;
const MAX_PAGE_BYTES = 400_000;

const PAGE_RULES = [
  'You write one self-contained interactive HTML page for a SQL learner on a lesson about the orders and customers tables.',
  'Reply with the HTML document only, starting with <!doctype html>: no prose, no markdown fence.',
  'Inline all CSS and JavaScript. No external scripts, styles, fonts, images or network requests (they are blocked).',
  'Make it readable in light and dark (prefers-color-scheme), responsive, and accessible (real buttons, labels, contrast).',
  'A request to walk through, step through or watch a query run is a step-by-step walkthrough: show the query as code,',
  'and give one step per clause in the order the database runs it (FROM, JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY),',
  'each with the table that clause produces, computed from the data given. Next/Previous buttons move between steps.',
  'Never invent rows: use only the tables given. Never add quiz questions unless asked.',
].join(' ');

const DATA = `The lesson tables as JSON (orders join customers on orders.customer = customers.name; Mia has no customer row, Ken has no orders):\n${JSON.stringify(TABLES)}`;

/** The document from a reply: an optional fence and prose around it removed. */
function extractHtml(text: string) {
  const fenced = /```(?:html)?\s*([\s\S]*?)```/i.exec(text)?.[1] ?? text;
  const start = fenced.search(/<!doctype html|<html/i);
  const end = fenced.toLowerCase().lastIndexOf('</html>');
  if (start < 0) return undefined;
  return fenced.slice(start, end > start ? end + 7 : undefined).trim();
}

/** Asks the model for a page; throws a short reason on failure. */
async function writePage(request: string, previous: string | undefined, signal?: AbortSignal): Promise<string> {
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(new Error('timeout')), PAGE_TIMEOUT_MS);
  signal?.addEventListener('abort', () => abortController.abort(signal.reason), { once: true });
  try {
    const { text } = await chat({
      adapter: chatAdapter(),
      threadId: crypto.randomUUID(),
      stream: false,
      abortController,
      systemPrompts: [PAGE_RULES],
      messages: [
        {
          role: 'user',
          content: previous
            ? `${DATA}\n\nHere is the current page:\n${previous}\n\nRewrite the whole page with this change: ${request}`
            : `${DATA}\n\nMake this page: ${request}`,
        },
      ],
    });
    const html = extractHtml(text);
    if (!html) throw new Error('invalid');
    if (html.length > MAX_PAGE_BYTES) throw new Error('output-limit');
    return html;
  } finally {
    clearTimeout(timer);
  }
}

const FAILURES: Record<string, string> = {
  timeout: 'Making the page took too long.',
  invalid: "The page couldn't be made safely.",
  'output-limit': 'The page came out too long.',
  'not-found': 'That page no longer exists.',
  'stale-revision': 'The page changed in the meantime.',
};
const failed = (error: unknown): PageResult => {
  const reason = error instanceof Error && error.message in FAILURES ? error.message : abortReason(error);
  return { success: false, failure: reason, message: `${FAILURES[reason] ?? "The page couldn't be made."} Tell the learner; don't retry.` };
};
const abortReason = (error: unknown) => (error instanceof Error && /abort|timeout/i.test(error.name + error.message) ? 'timeout' : 'unknown');

async function createPage(ownerId: string, name: string, request: string, signal?: AbortSignal): Promise<PageResult> {
  try {
    const html = await writePage(request, undefined, signal);
    const page: Page = { id: crypto.randomUUID(), ownerId, name: name.trim().slice(0, 200) || 'Page', revisions: [html] };
    pages.set(page.id, page);
    return { success: true, artifactId: page.id, revision: 1, name: page.name };
  } catch (error) {
    return failed(error);
  }
}

const name = z.string().trim().min(1).max(200).describe('Artifact name');
const request = z.string().min(1).max(4000).describe('What to explain or visualize, in the learner\'s words, with their query if any; never include HTML');

/** `create-artifact`: any interactive page, `/artifact` in the message box. */
export const createArtifact = toolDefinition({
  name: 'create-artifact',
  description:
    'Make an interactive page: a step-by-step walkthrough of a query running on the lesson tables, or a visual explainer of a concept. ' +
    'Use it when the learner asks to see, watch, step through or visualize something. Not for plain answers. If it fails, follow the failure message instead of retrying.',
  inputSchema: z.object({ name, request }),
  outputSchema: pageResultSchema,
}).server<TutorContext>(({ name, request }, ctx) => createPage(ctx.context.userId, name, request, ctx.abortSignal));

/** `revise-artifact`: a new revision of a page the chat made. */
export const reviseArtifact = toolDefinition({
  name: 'revise-artifact',
  description:
    'Creates a new revision of an artifact when the user asks for a change. Use the artifact ID and revision from its previous successful result; never guess an artifact ID.',
  inputSchema: z.object({ name: name.optional(), request, artifactId: z.string(), baseRevision: z.number().int().positive() }),
  outputSchema: pageResultSchema,
}).server<TutorContext>(async ({ name, request, artifactId, baseRevision }, ctx) => {
  const page = pages.get(artifactId);
  if (!page || page.ownerId !== ctx.context.userId) return failed(new Error('not-found'));
  if (baseRevision !== page.revisions.length) return failed(new Error('stale-revision'));
  try {
    const html = await writePage(request, page.revisions.at(-1), ctx.abortSignal);
    page.revisions.push(html);
    if (name) page.name = name;
    return { success: true, artifactId, revision: page.revisions.length, name: page.name };
  } catch (error) {
    return failed(error);
  }
});


/** The content no page may escape: scripts and styles inline only, no
 * network, in an opaque origin. */
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy':
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:",
  'cache-control': 'no-store',
};

/** `GET /api/artifacts/:id` (its name and revision count) and
 * `GET /api/artifacts/:id/:revision` (the page). */
export function pagesApi(request: Request, userId: string): Response {
  const [, id, revision] = new URL(request.url).pathname.match(/^\/api\/artifacts\/([^/]+)(?:\/(\d+))?$/) ?? [];
  const page = id ? pages.get(id) : undefined;
  if (!page || page.ownerId !== userId) return new Response('Not found', { status: 404 });
  if (!revision) return Response.json({ name: page.name, revisions: page.revisions.length });
  const html = page.revisions[Number(revision) - 1];
  return html ? new Response(html, { headers: PAGE_HEADERS }) : new Response('Not found', { status: 404 });
}
