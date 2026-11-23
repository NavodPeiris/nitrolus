import { defineContext } from 'nitrolus';
import { createChat, memoryThreadStore } from 'nitrolus/server';
import * as z from 'zod';
import { demoModel } from './demo-model';
import { tools } from './tools';

const LESSONS: Record<string, string> = {
  joins: 'Joining tables',
  'group-by': 'Grouping and totals',
};

/** A real model when OPENAI_API_KEY is set (`pnpm add @ai-sdk/openai`),
 * the demo model otherwise. */
async function model() {
  if (!process.env.OPENAI_API_KEY) return demoModel();
  const { openai } = await import('@ai-sdk/openai' as string);
  return openai('gpt-5-mini');
}

/** The chat endpoint: every route (`POST /`, `GET /` history, `/manifest`,
 * ...) is served by `chat.fetch`. */
export const chat = createChat({
  // A real app reads its session here; null answers 401.
  authenticate: async () => ({ id: 'demo-user' }),
  // The page the learner is on, sent by `useAssistant({ context })` and
  // checked here before the turn starts.
  context: defineContext({
    schema: z.object({ lessonId: z.string() }),
    resolve: async ({ lessonId }) => ({ lessonId, title: LESSONS[lessonId] ?? lessonId }),
  }),
  tools,
  toolContext: () => ({}),
  model: await model(),
  system: ({ page }) =>
    `You are a friendly SQL tutor. The learner is on the lesson "${page.title}". ` +
    'Use sample-rows to show data, and ask-level when you need their level.',
  threads: memoryThreadStore(),
  // Follow-up chips under each reply (`data-suggestion`).
  enrich: async () => [
    { name: 'suggestion', data: { suggestions: ['Show me some rows', 'Check my level', 'Explain my query'] } },
  ],
});
