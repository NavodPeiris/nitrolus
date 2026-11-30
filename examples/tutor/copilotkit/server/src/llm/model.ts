import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LanguageModel } from 'ai';

/** OpenRouter through its AI SDK provider (an OpenAI-compatible router; this
 * provider also streams the reasoning of thinking models, which the plain
 * `@ai-sdk/openai` chat model drops). */
const openrouter = () =>
  createOpenRouter({
    apiKey: process.env.OPENROUTER_API_KEY ?? '',
    // Another OpenAI-compatible endpoint (e.g. a local stub for tests).
    ...(process.env.OPENROUTER_BASE_URL && { baseURL: process.env.OPENROUTER_BASE_URL }),
  });

/** The model for the chat and pages: OPENROUTER_MODEL, else DeepSeek V4.1 Flash. */
export const chatModel = (): LanguageModel => openrouter()(process.env.OPENROUTER_MODEL ?? 'deepseek/deepseek-v4.1-flash-1017');
