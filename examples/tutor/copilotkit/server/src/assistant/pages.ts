import { generateText } from 'ai';
import { randomUUID } from 'node:crypto';
import { DATASETS } from '../data/lessons';
import { chatModel } from '../llm/model';

/**
 * Interactive pages (`create-artifact`, `revise-artifact`):
 * the model writes one self-contained HTML document, kept in memory
 * with its revisions and served into a sandboxed iframe. The reference's
 * validation against a runtime, repair loop and one-visual-per-reply guard
 * have no CopilotKit equivalent; this is the plain version.
 */
interface Page {
  ownerId: string;
  name: string;
  revisions: string[];
}
const pages = new Map<string, Page>();

export type PageResult =
  | { success: true; artifactId: string; revision: number; name: string }
  | { success: false; failure: string; message: string };

const INSTRUCTIONS = [
  'You write one self-contained interactive HTML page for a SQL learner on a lesson about the orders and customers tables.',
  'Reply with the HTML document only: no prose, no markdown fences. Inline all CSS and JavaScript; load nothing from the network.',
  'Support light and dark themes with prefers-color-scheme. Keep it compact and readable in a dialog about 900px wide.',
  'A request to walk through, step through or watch a query run is a step-by-step walkthrough: show the query as code,',
  'and give one step per clause in the order the database runs it (FROM, JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY),',
  'each with the table that clause produces, computed from the data below, with Previous/Next buttons. Use the learner\'s own query when there is one.',
  `The lesson data (columns and rows): ${JSON.stringify(DATASETS)}`,
].join(' ');

/** The HTML in a model reply, or undefined when there's no document. */
function htmlOf(text: string) {
  const fenced = /```(?:html)?\s*([\s\S]*?)```/i.exec(text);
  const body = (fenced ? fenced[1]! : text).trim();
  const start = body.search(/<!doctype html|<html/i);
  if (start === -1 || !/<\/html>\s*$/i.test(body)) return undefined;
  return body.slice(start);
}

async function write(request: string, previous?: string) {
  const { text } = await generateText({
    model: chatModel(),
    system: INSTRUCTIONS,
    prompt: previous
      ? `Revise this page as asked.\nRequest: ${request}\n\nThe current page:\n${previous}`
      : `Make this page.\nRequest: ${request}`,
    // Long output: little reasoning first, and a hard time limit.
    providerOptions: { openrouter: { reasoning: { effort: 'low' } } },
    abortSignal: AbortSignal.timeout(180_000),
    maxRetries: 1,
  });
  return htmlOf(text);
}

const failed = (failure: string, message: string): PageResult => ({ success: false, failure, message });

export async function createPage(ownerId: string, name: string, request: string): Promise<PageResult> {
  const html = await write(request).catch(() => undefined);
  if (!html) return failed('generation', "The page couldn't be made. Tell the user and offer to try a simpler page.");
  const id = randomUUID();
  pages.set(id, { ownerId, name, revisions: [html] });
  return { success: true, artifactId: id, revision: 1, name };
}

export async function revisePage(
  ownerId: string,
  input: { artifactId: string; baseRevision: number; request: string; name?: string },
): Promise<PageResult> {
  const page = pages.get(input.artifactId);
  if (!page || page.ownerId !== ownerId) return failed('not-found', 'That page no longer exists.');
  if (page.revisions.length !== input.baseRevision) return failed('stale-revision', 'The page changed in the meantime.');
  const html = await write(input.request, page.revisions.at(-1)).catch(() => undefined);
  if (!html) return failed('generation', "The revision couldn't be made. Tell the user.");
  page.revisions.push(html);
  if (input.name) page.name = input.name;
  return { success: true, artifactId: input.artifactId, revision: page.revisions.length, name: page.name };
}

/** `GET /api/artifacts/<id>/<revision>`: the page, locked down so it can't
 * reach the network even if the model wrote a fetch. */
export function pageResponse(ownerId: string, path: string) {
  const [, id, revision] = /^\/([\w-]+)\/(\d+)$/.exec(path) ?? [];
  const page = id ? pages.get(id) : undefined;
  const html = page && page.ownerId === ownerId ? page.revisions[Number(revision) - 1] : undefined;
  if (!html) return { status: 404, headers: { 'content-type': 'text/plain' }, body: 'Not found' };
  return {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:",
      'x-content-type-options': 'nosniff',
    },
    body: html,
  };
}
