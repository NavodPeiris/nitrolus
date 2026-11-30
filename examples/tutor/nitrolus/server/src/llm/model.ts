import type { LanguageModel } from 'ai';
import { demoModel } from './demo-model';

/** The model for the chat and the pages it writes: OPENROUTER_MODEL
 * through OpenRouter when OPENROUTER_API_KEY is set
 * (`pnpm add @openrouter/ai-sdk-provider`), the demo model otherwise. */
async function openRouter(): Promise<LanguageModel> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return demoModel();
  const { createOpenRouter } = await import('@openrouter/ai-sdk-provider' as string);
  return createOpenRouter({ apiKey })(process.env.OPENROUTER_MODEL ?? 'deepseek/deepseek-v4.1-flash-1017');
}

export const chatModel = await openRouter();
