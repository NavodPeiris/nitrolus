import { createOpenRouter } from '@openrouter/ai-sdk-provider';

/** OpenRouter, from OPENROUTER_API_KEY in `.env` (loaded by vite.config.ts). */
const openrouter = () => {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('Put OPENROUTER_API_KEY in .env');
  return createOpenRouter({ apiKey });
};

/** The model for the chat and pages: OPENROUTER_MODEL, else the reference's default. */
export const chatModel = () => openrouter()(process.env.OPENROUTER_MODEL ?? 'deepseek/deepseek-v4.1-flash-1017');
