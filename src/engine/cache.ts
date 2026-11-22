import type { LanguageModelV4CallOptions, LanguageModelV4Message } from '@ai-sdk/provider';
import type { LanguageModelMiddleware } from 'ai';
import type { DefinedTool } from '../core/tool.js';

const MARKS = {
  anthropic: { cacheControl: { type: 'ephemeral' } },
  openrouter: { cacheControl: { type: 'ephemeral' } },
  bedrock: { cachePoint: { type: 'default' } },
} as const;

const mark = (message: LanguageModelV4Message): LanguageModelV4Message => ({
  ...message,
  providerOptions: { ...message.providerOptions, ...MARKS },
});

export interface CacheLayoutOptions {
  /** Where to put cache breakpoints for providers that need them
   * (Anthropic, Bedrock, OpenRouter): after the system prompt and at the end
   * of the history. `false` leaves messages alone. Default `auto`. */
  breakpoints?: 'auto' | false;
  /** Send tools sorted by name, so their order never depends on code
   * order. Turn it off with `createChat`'s `discovery`, which already keeps
   * an append-only order. Default true. */
  sortTools?: boolean;
}

/**
 * Lays the prompt out for cache hits: tools in a fixed order (by name), and
 * breakpoints after the stable prefix (system, tools, history), before the
 * new message. Providers that cache on their own (OpenAI) still gain from
 * the fixed order.
 */
export function cacheLayout({ breakpoints = 'auto', sortTools = true }: CacheLayoutOptions = {}): LanguageModelMiddleware {
  return {
    specificationVersion: 'v4',
    async transformParams({ params }) {
      const tools = sortTools && params.tools ? [...params.tools].sort((a, b) => a.name.localeCompare(b.name)) : params.tools;
      if (!breakpoints) return { ...params, ...(tools && { tools }) };

      const prompt = [...params.prompt];
      const lastSystem = prompt.findLastIndex((message) => message.role === 'system');
      // The history ends where the newest user message starts.
      const newest = prompt.findLastIndex((message) => message.role === 'user');
      const historyEnd = newest - 1;
      for (const index of new Set([lastSystem, historyEnd]))
        if (index >= 0 && index < prompt.length) prompt[index] = mark(prompt[index]);
      return { ...params, prompt, ...(tools && { tools }) } satisfies LanguageModelV4CallOptions;
    },
  };
}

export interface CacheStats {
  inputTokens: number;
  cachedTokens: number;
  /** Cached share of the input, 0 to 1. */
  hitRatio: number;
}

/** Reports each model call's cache use, from the provider's usage. */
export function cacheStats(onStats: (stats: CacheStats) => void): LanguageModelMiddleware {
  const report = (usage: { inputTokens: { total?: number; cacheRead?: number } }) => {
    const inputTokens = usage.inputTokens.total ?? 0;
    const cachedTokens = usage.inputTokens.cacheRead ?? 0;
    onStats({ inputTokens, cachedTokens, hitRatio: inputTokens ? cachedTokens / inputTokens : 0 });
  };
  return {
    specificationVersion: 'v4',
    async wrapGenerate({ doGenerate }) {
      const result = await doGenerate();
      report(result.usage);
      return result;
    },
    async wrapStream({ doStream }) {
      const result = await doStream();
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream({
            transform(part, controller) {
              if (part.type === 'finish') report(part.usage);
              controller.enqueue(part);
            },
          }),
        ),
      };
    },
  };
}

export interface CacheIssue {
  rule: 'tools-vary' | 'system-varies' | 'system-has-time' | 'tool-set-varies';
  message: string;
  tool?: string;
}

export interface LintCacheInput<CONTEXT> {
  tools: readonly DefinedTool<any, any, CONTEXT>[];
  /** Two tool contexts from different users or requests. */
  contexts?: [CONTEXT, CONTEXT];
  /** The system prompt as rendered for two different turns. */
  system?: [string, string];
}

const TIME = /\b(\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}(:\d{2})?|(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2})\b/;

/**
 * Finds what breaks prompt caching: tool definitions that change with the
 * request, a system prompt that changes between turns or holds the time,
 * and tool sets that change by page. Move what changes into the per-turn
 * context instead.
 */
export function lintPromptCache<CONTEXT>({ tools, contexts, system }: LintCacheInput<CONTEXT>): CacheIssue[] {
  const issues: CacheIssue[] = [];
  if (contexts) {
    const [a, b] = contexts.map((context) =>
      Object.fromEntries(
        tools.map((tool) => {
          const bound = tool.bind(context) as { description?: string; inputSchema?: unknown };
          return [tool.name, JSON.stringify([bound.description, bound.inputSchema])];
        }),
      ),
    );
    for (const tool of tools)
      if (a[tool.name] !== b[tool.name])
        issues.push({
          rule: 'tools-vary',
          tool: tool.name,
          message: `${tool.name}'s definition changes with the request, so the tools block can't be cached. Move what changes into the context.`,
        });
  }
  for (const tool of tools)
    if (tool.availableOn)
      issues.push({
        rule: 'tool-set-varies',
        tool: tool.name,
        message: `${tool.name} is offered on some pages only, so moving between pages changes the tool set mid-thread.`,
      });
  if (system) {
    if (system[0] !== system[1]) {
      let at = 0;
      while (at < system[0].length && system[0][at] === system[1][at]) at++;
      issues.push({
        rule: 'system-varies',
        message: `The system prompt changes between turns from character ${at} ("${system[0].slice(at, at + 40)}"). Keep it fixed and put what changes in the context.`,
      });
    }
    const time = system[0].match(TIME);
    if (time)
      issues.push({
        rule: 'system-has-time',
        message: `The system prompt holds a date or time ("${time[0]}"), so it changes over time. Put it in the context.`,
      });
  }
  return issues;
}
