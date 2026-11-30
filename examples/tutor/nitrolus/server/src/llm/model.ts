import type { LanguageModel } from 'ai';
import { demoModel } from './demo-model';

/** The model for the chat and the pages it writes: OPENROUTER_MODEL
 * through OpenRouter when OPENROUTER_API_KEY is set
 * (`pnpm add @openrouter/ai-sdk-provider`), the demo model otherwise.
 *
 * OPENROUTER_PROVIDER (e.g. `river`, or `river,wafer`) sends every call to
 * those providers first. OpenRouter otherwise spreads calls over several,
 * each with its own prompt cache, so a conversation's next call often
 * misses the cache the last one filled. */
async function openRouter(): Promise<LanguageModel> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return demoModel();
  const { createOpenRouter } = await import('@openrouter/ai-sdk-provider' as string);
  const order = process.env.OPENROUTER_PROVIDER?.split(',').map((name) => name.trim()).filter(Boolean);
  return createOpenRouter({ apiKey })(
    process.env.OPENROUTER_MODEL ?? 'deepseek/deepseek-v4.1-flash-1017',
    order?.length ? { provider: { order, allow_fallbacks: true } } : undefined,
  );
}

export const chatModel = await openRouter();
