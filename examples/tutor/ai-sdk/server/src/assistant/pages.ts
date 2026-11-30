import { generateText, tool } from 'ai';
import * as z from 'zod';
import { TABLES } from '../data/lessons';
import { chatModel } from '../llm/model';

/**
 * Interactive pages (`create-artifact`, `revise-artifact`): the model writes one self-contained HTML file,
 * we check it (and ask once for a repair), keep each revision in memory and
 * serve it under a strict CSP into a sandboxed iframe. The reference's scene
 * kit, data pack and repair pipeline are Nitrolus features; this is the
 * plain version the AI SDK leaves you to write.
 */

interface Page {
  id: string;
  ownerId: string;
  threadId: string;
  name: string;
  revisions: string[];
}
const pages = new Map<string, Page>();

/** Per reply: pages run one at a time, at most one new page answers it,
 * and after two failures the rest are refused. */
export interface PageTurn {
  queue: Promise<unknown>;
  made: number;
  failures: number;
}
export const pageTurn = (): PageTurn => ({ queue: Promise.resolve(), made: 0, failures: 0 });

export interface PageContext {
  ownerId: string;
  threadId: string;
  turn: PageTurn;
}

export type PageOutput =
  | { success: true; artifactId: string; revision: number; name: string }
  | { success: false; failure: string; message: string; skipped?: true };

const STOP = 'Do not call an artifact tool again for this request.';
const FAILURES: Record<string, string> = {
  timeout: `Artifact generation timed out. ${STOP} Tell the user and offer a simpler version.`,
  invalid: `The artifact failed validation after a repair attempt. ${STOP} Tell the user it could not be created and offer a simpler version.`,
  'not-found': `Artifact or revision not found. ${STOP} Tell the user.`,
  'stale-revision': 'Use the artifact ID and revision from its latest successful result to revise it.',
  'turn-limit': `This reply already used its artifact attempts, so this call was not run. ${STOP} Tell the user what went wrong and offer a simpler version.`,
  unknown: `Artifact could not be created because of a service error. ${STOP} Tell the user to try again later.`,
};
const fail = (failure: string): PageOutput => ({ success: false, failure, message: FAILURES[failure] ?? FAILURES.unknown! });

const SYSTEM = [
  'You write one complete, self-contained interactive HTML page for a SQL learner.',
  'These pages are for a SQL learner on a lesson about the orders and customers tables.',
  'A request to walk through, step through or watch a query run is a walkthrough: show the query as code,',
  'and give one scene per clause in the order the database runs it (FROM, JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY),',
  "each with the table that clause produces, computed from the orders and customers data below. Use the learner's own query when there is one.",
  'A walkthrough has Previous / Next buttons, a step counter, and highlights the clause of the current scene in the query.',
  'Rules: inline <style> and classic inline <script> only; no external files, fonts, images, CDNs or network requests;',
  'no localStorage, cookies or alert(): the page runs in a sandboxed iframe. Follow prefers-color-scheme for light and dark.',
  'Keep it compact and readable on a 900px-wide dialog. Never add quiz questions unless asked.',
  'Reply with the whole page in one ```html code block and nothing else.',
  `The lesson data, as JSON: ${JSON.stringify(TABLES)}. Orders join customers on orders.customer = customers.name.`,
].join('\n');

/** The page from a reply: the fenced block, or the document itself. */
function extractHtml(text: string) {
  const fenced = /```(?:html)?\s*([\s\S]*?)```/i.exec(text)?.[1];
  const body = fenced ?? /<!doctype html[\s\S]*<\/html>|<html[\s\S]*<\/html>/i.exec(text)?.[0] ?? text;
  return body.trim();
}

/** What is wrong with a page, or nothing. Scripts are compiled (not run)
 * to catch syntax errors before the learner sees a blank page. */
export function problemsOf(html: string): string[] {
  const problems: string[] = [];
  if (!/^(<!doctype html|<html)/i.test(html)) problems.push('It must start with <!doctype html>.');
  if (!/<\/html>\s*$/i.test(html)) problems.push('It must end with </html> (it looks cut off).');
  if (html.length > 300_000) problems.push('It is too long; keep it under 300 KB.');
  if (/<script[^>]+src=|<link[^>]+href=["']?https?:|@import/i.test(html)) problems.push('It loads external files; inline everything.');
  if (/\b(fetch\(|XMLHttpRequest|localStorage|sessionStorage|document\.cookie)/.test(html)) problems.push('It uses the network or storage, which the sandbox blocks.');
  for (const [, attrs, code] of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/type=["']?module/i.test(attrs!)) {
      problems.push('Use classic scripts, not modules.');
      continue;
    }
    try {
      new Function(code!);
    } catch (error) {
      problems.push(`A script has a syntax error: ${(error as Error).message}`);
    }
  }
  return problems;
}

/** Writes a page, with one repair round if the first draft fails the checks. */
async function writePage(prompt: string, signal?: AbortSignal) {
  const model = chatModel();
  const call = (text: string) =>
    generateText({
      model,
      system: SYSTEM,
      prompt: text,
      maxOutputTokens: 24_000,
      // Long structured output: thinking at length mostly costs time.
      providerOptions: { openrouter: { reasoning: { effort: 'low' } } },
      abortSignal: AbortSignal.any([AbortSignal.timeout(180_000), ...(signal ? [signal] : [])]),
    });
  let html = extractHtml((await call(prompt)).text);
  let problems = problemsOf(html);
  if (problems.length) {
    const repair = `${prompt}\n\nYour previous page had these problems:\n- ${problems.join('\n- ')}\n\nThe previous page:\n${html.slice(0, 60_000)}\n\nWrite the corrected page.`;
    html = extractHtml((await call(repair)).text);
    problems = problemsOf(html);
  }
  if (problems.length) throw Object.assign(new Error(problems.join(' ')), { failure: 'invalid' });
  return html;
}

/** One page call: queued behind the reply's others, within its budget. */
function run(ctx: PageContext, work: () => Promise<PageOutput>): Promise<PageOutput> {
  const next = ctx.turn.queue.then(async (): Promise<PageOutput> => {
    if (ctx.turn.failures >= 2) return fail('turn-limit');
    try {
      const result = await work();
      if (result.success) ctx.turn.made++;
      else if (!result.skipped) ctx.turn.failures++;
      return result;
    } catch (error) {
      ctx.turn.failures++;
      const e = error as { failure?: string; name?: string };
      console.error('page failed:', (error as Error).message);
      return fail(e.failure ?? (e.name === 'TimeoutError' || e.name === 'AbortError' ? 'timeout' : 'unknown'));
    }
  });
  ctx.turn.queue = next.catch(() => undefined);
  return next;
}

async function createPage(ctx: PageContext, name: string, request: string, signal?: AbortSignal): Promise<PageOutput> {
  return run(ctx, async () => {
    // One visual answer per reply: a second new page is skipped, not failed.
    if (ctx.turn.made > 0) return { success: false, failure: 'skipped', message: 'Another page already answers this reply.', skipped: true };
    const html = await writePage(`Make this page, titled "${name}":\n${request}`, signal);
    const page: Page = { id: crypto.randomUUID(), ownerId: ctx.ownerId, threadId: ctx.threadId, name, revisions: [html] };
    pages.set(page.id, page);
    return { success: true, artifactId: page.id, revision: 1, name };
  });
}

const describe = (output: PageOutput) => ({
  type: 'text' as const,
  value: output.success
    ? `Made "${output.name}" (artifact ${output.artifactId}, revision ${output.revision}). The user can see it; don't repeat its content.`
    : output.message,
});

const name = z.string().trim().min(1).max(200).describe('Artifact name');
const request = z
  .string()
  .min(1)
  .max(8000)
  .describe('What the user wants to see or understand, in their own words, with their own data if they gave any; never include HTML');

/** The two page tools, bound to this reply. */
export function pageTools(ctx: PageContext) {
  return {
    'create-artifact': tool({
      description:
        'Make an interactive page: a step-by-step walkthrough of a query running on the lesson tables, or a visual explainer of a concept. ' +
        'Use it when the learner asks to see, watch, step through or visualize something. Not for plain answers.',
      inputSchema: z.object({ name, request }),
      execute: ({ name, request }, { abortSignal }) => createPage(ctx, name, request, abortSignal),
      toModelOutput: ({ output }) => describe(output),
    }),
    'revise-artifact': tool({
      description:
        'Creates a new revision of an artifact when the user asks for a change. Use the artifact ID and revision from its previous successful result; never guess an artifact ID.',
      inputSchema: z.object({
        name: name.optional(),
        request,
        artifactId: z.uuid(),
        baseRevision: z.number().int().positive(),
      }),
      execute: (input, { abortSignal }) =>
        run(ctx, async () => {
          const page = pages.get(input.artifactId);
          if (!page || page.ownerId !== ctx.ownerId) return fail('not-found');
          if (page.revisions.length !== input.baseRevision) return fail('stale-revision');
          const html = await writePage(
            `Change this page as asked: ${input.request}\n\nThe current page:\n${page.revisions.at(-1)!.slice(0, 80_000)}`,
            abortSignal,
          );
          page.revisions.push(html);
          if (input.name) page.name = input.name;
          return { success: true, artifactId: page.id, revision: page.revisions.length, name: page.name };
        }),
      toModelOutput: ({ output }) => describe(output),
    }),
  };
}

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";

/** `/api/artifacts/:id` (name and latest revision) and
 * `/api/artifacts/:id/revisions/:n/content` (the page, under a strict CSP). */
export function artifactsApi(request: Request, userId: string): Response {
  const [, id, revisions, n, content] = new URL(request.url).pathname.replace(/^\/api\/artifacts/, '').split('/');
  const page = id ? pages.get(id) : undefined;
  if (!page || page.ownerId !== userId) return new Response('Not found', { status: 404 });
  if (!revisions) return Response.json({ id: page.id, name: page.name, latestRevision: page.revisions.length });
  const html = revisions === 'revisions' && content === 'content' ? page.revisions[Number(n) - 1] : undefined;
  if (!html) return new Response('Not found', { status: 404 });
  return new Response(html, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
  });
}
