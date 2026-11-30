import { randomUUID } from 'node:crypto';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import * as z from 'zod';
import { pageResultSchema } from '../shared/schemas';
import { DATASETS } from '../data/lessons';
import { userOf } from './context';
import { demoModel, useDemoModel } from '../llm/demo-model';

/**
 * Interactive pages (`/artifact`): a second agent writes one self-contained
 * HTML page per request, kept in memory with its revisions, and the client
 * shows it in a sandboxed iframe.
 */
interface Page {
  ownerId: string;
  name: string;
  revisions: string[];
}
const pages = new Map<string, Page>();

export const pageMeta = (id: string) => {
  const page = pages.get(id);
  return page && { name: page.name, latest: page.revisions.length };
};
export const pageHtml = (id: string, revision: number) => pages.get(id)?.revisions[revision - 1];

const PAGE_MODEL = () =>
  useDemoModel() ? (demoModel('page') as never) : (`openrouter/${process.env.OPENROUTER_MODEL ?? 'deepseek/deepseek-v4.1-flash-1017'}` as const);
const TIMEOUT_MS = 180_000;
const MAX_HTML = 400_000;

export const pageWriter = new Agent({
  id: 'page-writer',
  name: 'Page writer',
  model: PAGE_MODEL,
  instructions: [
    'You write one interactive web page as a single, complete HTML document, and nothing else: no prose, no markdown fences.',
    'Everything inline (CSS and JavaScript); no external scripts, fonts, images or network requests. It runs in a sandboxed iframe.',
    'Make it clear and good-looking, readable in light and dark (prefers-color-scheme), with step controls where the content has steps.',
    'These pages are for a SQL learner on a lesson about the orders and customers tables.',
    "Compute any data from the tables below; use the learner's own query when there is one. Never add quiz questions unless asked.",
    `The tables: ${JSON.stringify(DATASETS)}`,
  ].join('\n'),
});

type Result = z.infer<typeof pageResultSchema>;
const fail = (failure: string): Result => ({ success: false, failure });

/** The model's answer as a page, or undefined if it isn't one. */
function asPage(text: string) {
  const html = text.replace(/^[\s\S]*?```(?:html)?\s*\n/, '').replace(/\n```[\s\S]*$/, '').trim();
  const start = html.search(/<!doctype html|<html/i);
  if (start < 0 || html.length > MAX_HTML || !/<\/html>\s*$/i.test(html)) return undefined;
  return html.slice(start);
}

async function write(request: string, previous?: string): Promise<string | Result> {
  const prompt = previous
    ? `Here is the current page:\n\n${previous}\n\nWrite the whole page again with this change: ${request}`
    : request;
  try {
    const result = await pageWriter.generate(prompt, {
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      providerOptions: { openrouter: { reasoning: { effort: 'low' } } },
    });
    return asPage(result.text) ?? fail(result.finishReason === 'length' ? 'output-limit' : 'invalid');
  } catch (error) {
    console.error('[pages] the page writer failed:', error);
    return fail((error as Error).name === 'TimeoutError' ? 'timeout' : 'unknown');
  }
}

const toModelOutput = (output: Result) => ({
  type: 'text' as const,
  value: output.success
    ? `Made page "${output.name}" (artifactId ${output.artifactId}, revision ${output.revision}); the learner sees a card that opens it. Don't describe it at length.`
    : `The page couldn't be made (${output.failure}). Say so briefly; don't retry.`,
});

async function create({ name, request }: { name: string; request: string }, ownerId: string): Promise<Result> {
  const html = await write(request);
  if (typeof html !== 'string') return html;
  const artifactId = randomUUID();
  pages.set(artifactId, { ownerId, name, revisions: [html] });
  return { success: true, artifactId, revision: 1, name };
}

export const createArtifact = createTool({
  id: 'create-artifact',
  description:
    'Makes an interactive page for the user (a chart, a cheat sheet, a small calculator, a visual explainer) when a page clearly beats a chat reply. ' +
    'Never add quiz or practice questions unless the user asked for them. Never put HTML in the chat or the arguments.',
  inputSchema: z.object({
    name: z.string().min(1).max(80).describe('A short title for the page'),
    request: z.string().min(1).max(4000).describe('What the page should show and do, in full'),
  }),
  outputSchema: pageResultSchema,
  execute: (input, { requestContext }) => create(input, userOf(requestContext)),
  toModelOutput,
});

export const reviseArtifact = createTool({
  id: 'revise-artifact',
  description:
    'Creates a new revision of an artifact when the user asks for a change. Use the artifact ID and revision from its previous successful result; never guess an artifact ID.',
  inputSchema: z.object({
    name: z.string().min(1).max(80).optional(),
    request: z.string().min(1).max(4000),
    artifactId: z.uuid(),
    baseRevision: z.number().int().positive(),
  }),
  outputSchema: pageResultSchema,
  execute: async ({ name, request, artifactId, baseRevision }, { requestContext }) => {
    const page = pages.get(artifactId);
    if (!page || page.ownerId !== userOf(requestContext)) return fail('not-found');
    if (page.revisions.length !== baseRevision) return fail('stale-revision');
    const html = await write(request, page.revisions[baseRevision - 1]);
    if (typeof html !== 'string') return html;
    page.revisions.push(html);
    if (name) page.name = name;
    return { success: true, artifactId, revision: page.revisions.length, name: page.name };
  },
  toModelOutput,
});
