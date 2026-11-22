import type { ToolSet, UIMessage } from 'ai';
import * as z from 'zod';
import { defineTool } from '../core/tool.js';

export const FIND_TOOLS = 'find-tools';

export interface DiscoveryOptions {
  /** Tools offered from the start. The rest are found with `find-tools`. */
  core: readonly string[];
  /** Most tools one search loads. Default 5. */
  maxResults?: number;
}

const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);

/**
 * Tool discovery that keeps the prompt cacheable. The model starts with the
 * `core` tools and `find-tools`; what it finds is loaded for the rest of the
 * thread and added after the tools already there, never in between, so the
 * cached prefix (system, tools, history) keeps matching. Choosing tools
 * afresh each turn breaks that prefix; it was measured at about 40% more
 * cost.
 */
export function toolDiscovery(options: DiscoveryOptions) {
  const core = new Set(options.core);
  const maxResults = options.maxResults ?? 5;

  /** The tools for one turn, in a stable order, and which are active. */
  function plan(messages: UIMessage[], bound: ToolSet, descriptions: Map<string, string>) {
    const declared = Object.keys(bound);
    const loaded: string[] = [];
    for (const message of messages)
      for (const part of message.parts as { type: string; state?: string; output?: { tools?: { name: string }[] } }[])
        if (part.type === `tool-${FIND_TOOLS}` && part.state === 'output-available')
          for (const { name } of part.output?.tools ?? [])
            if (bound[name] && !core.has(name) && !loaded.includes(name)) loaded.push(name);

    const found = new Set<string>();
    const searchable = declared.filter((name) => !core.has(name) && name !== 'inspect');
    const findTools = defineTool({
      name: FIND_TOOLS,
      description: `Finds and loads more tools for the task. Tools you can find: ${searchable.join(', ')}.`,
      input: z.object({ query: z.string().describe('What you need to do, in a few words') }),
      output: z.object({ tools: z.array(z.object({ name: z.string(), description: z.string() })) }),
      ui: { kind: 'hidden' },
      execute: async ({ query }) => {
        const wanted = new Set(words(query));
        const texts = new Map(searchable.map((name) => [name, new Set(words(`${name} ${descriptions.get(name) ?? ''}`))]));
        // Rare words count more: "lesson" in every description says little.
        const weight = (word: string) => 1 / [...texts.values()].filter((text) => text.has(word)).length;
        const ranked = searchable
          .map((name) => ({
            name,
            score:
              [...texts.get(name)!].filter((word) => wanted.has(word)).reduce((sum, word) => sum + weight(word), 0) +
              (query.includes(name) ? 5 : 0),
          }))
          .filter(({ score }) => score > 0)
          .sort((a, b) => b.score - a.score);
        const best = ranked[0]?.score ?? 0;
        const scored = ranked
          .filter(({ score }) => score >= best / 2)
          .slice(0, maxResults)
          .map(({ name }) => name);
        // Declared order, so the next turn lists them as this one does.
        const picked = searchable.filter((name) => scored.includes(name));
        picked.forEach((name) => found.add(name));
        return { tools: picked.map((name) => ({ name, description: descriptions.get(name) ?? '' })) };
      },
    }).bind({});

    const coreNames = declared.filter((name) => core.has(name) || name === 'inspect');
    const rest = declared.filter((name) => !coreNames.includes(name) && !loaded.includes(name));
    const ordered: ToolSet = {};
    for (const name of [...coreNames, ...loaded, ...rest]) ordered[name] = bound[name];
    ordered[FIND_TOOLS] = findTools;

    return {
      tools: ordered,
      /** Core, then loaded in load order, then found this turn, then
       * `find-tools` last. */
      active: (extra?: string): string[] => [
        ...coreNames,
        ...loaded,
        ...rest.filter((name) => found.has(name) || name === extra),
        FIND_TOOLS,
      ],
    };
  }

  return { plan };
}
