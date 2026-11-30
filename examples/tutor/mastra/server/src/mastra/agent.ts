import { Agent } from '@mastra/core/agent';
import type { ProcessLLMRequestArgs } from '@mastra/core/processors';
import { Memory } from '@mastra/memory';
import { turnOf } from './context';
import { demoModel, useDemoModel } from '../llm/demo-model';
import { learnerSummary } from '../data/learners';
import { tools } from './tools';

/** OpenRouter through Mastra's model router (it reads OPENROUTER_API_KEY),
 * or the demo model without a key. */
const CHAT_MODEL = () =>
  useDemoModel() ? (demoModel() as never) : (`openrouter/${process.env.OPENROUTER_MODEL ?? 'deepseek/deepseek-v4.1-flash-1017'}` as const);

/**
 * The page state the model reads with the latest message: the editor's code,
 * the `@` items and the walkthrough step on screen. Added to the outbound prompt only (Mastra's
 * `processLLMRequest`), so it isn't stored in the thread.
 */
const pageState = {
  id: 'page-state' as const,
  processLLMRequest: ({ prompt, requestContext }: ProcessLLMRequestArgs) => {
    if (!requestContext) return;
    const turn = turnOf(requestContext);
    const code = turn.get('editorCode');
    const mentions = turn.get('mentions') ?? [];
    const onScreen = turn.get('onScreen');
    const lastUser = prompt.findLastIndex((message) => message.role === 'user');
    if (lastUser < 0) return;
    const notes = [
      code?.trim() && `### Code in the editor\n${code}`,
      mentions.length > 0 && `### This message is about\n${mentions.map((m) => `- ${m.title}${m.source ? ` (${m.source})` : ''}`).join('\n')}`,
      onScreen && `### The code walkthrough the user is looking at, at the step on screen\n${JSON.stringify(onScreen)}`,
    ].filter(Boolean) as string[];
    if (!notes.length) return;
    const next = [...prompt];
    const message = next[lastUser] as Extract<(typeof prompt)[number], { role: 'user' }>;
    next[lastUser] = { ...message, content: [...message.content, { type: 'text', text: notes.join('\n\n') }] };
    return { prompt: next };
  },
};

/** The tutor: the reference's system prompt, built per turn from the
 * lesson (resolved by the chat route) and what we know of the learner. */
export const tutor = new Agent({
  id: 'tutor',
  name: 'SQL tutor',
  model: CHAT_MODEL,
  instructions: ({ requestContext }) => {
    const turn = turnOf(requestContext);
    const summary = learnerSummary(turn.get('userId'));
    return [
      `You are a friendly SQL tutor. The learner is on the lesson "${turn.get('title')}" (id "${turn.get('lessonId')}"), with two tables: orders and customers.`,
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
  },
  tools,
  // Threads live in the Mastra instance's storage (in memory here).
  memory: new Memory({ options: { lastMessages: 40 } }),
  inputProcessors: [pageState],
  defaultOptions: { maxSteps: 8 },
});
