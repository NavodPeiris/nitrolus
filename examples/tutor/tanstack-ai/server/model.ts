import { createOpenRouterText } from '@tanstack/ai-openrouter';

type OpenRouterTextModels = Parameters<typeof createOpenRouterText>[0];

/** OpenRouter's adapter for a model id from `.env`. The adapter's typed
 * list doesn't know every free variant, so the id is cast. */
const openRouter = (id: string) => {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('OPENROUTER_API_KEY is not set: copy .env from the reference app');
  return createOpenRouterText(id as OpenRouterTextModels, key);
};

/** The model for the chat and pages: OPENROUTER_MODEL, else DeepSeek V4.1 Flash. */
export const chatAdapter = () => openRouter(process.env.OPENROUTER_MODEL ?? 'deepseek/deepseek-v4.1-flash-1017');
