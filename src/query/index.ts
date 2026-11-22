import { useEffect, useMemo } from 'react';
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import type { Manifest } from '../core/manifest.js';
import { fillTemplate, isTemplateComplete } from '../core/template.js';

/** For each effect tag (the part before `:`), the query key it refreshes.
 * `arg` is what follows the colon, e.g. the list id in `bookmark-list:42`. */
export type TagQueries = Record<string, (arg?: string) => QueryKey>;

interface MessageLike {
  parts: readonly {
    type: string;
    toolCallId?: string;
    toolName?: string;
    state?: string;
    input?: unknown;
    output?: unknown;
  }[];
}

/**
 * Refreshes the queries a finished tool call changed, from the `effects`
 * tags in the manifest, once per call. Replaces "after this tool, refresh
 * that data" lists written by hand.
 */
export function createToolEffects(
  queryClient: QueryClient,
  manifest: Manifest,
  tags: TagQueries,
) {
  const effects = new Map(
    manifest.tools
      .filter((tool) => tool.effects?.invalidates.length)
      .map((tool) => [tool.name, tool.effects!.invalidates]),
  );
  const applied = new Set<string>();

  /** Refreshes for every finished call in `messages` not seen before.
   * Returns the query keys it refreshed. */
  function apply(messages: readonly MessageLike[]): QueryKey[] {
    const keys: QueryKey[] = [];
    for (const message of messages)
      for (const part of message.parts) {
        if (part.state !== 'output-available' || !part.toolCallId) continue;
        if (applied.has(part.toolCallId)) continue;
        const name =
          part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5);
        const templates = name && effects.get(name);
        if (!templates) continue;
        applied.add(part.toolCallId);
        const data = { input: part.input, output: part.output };
        for (const template of templates) {
          if (!isTemplateComplete(template, data)) continue;
          const tag = fillTemplate(template, data);
          const [base, ...rest] = tag.split(':');
          const toKey = tags[base];
          if (!toKey) continue;
          const key = toKey(rest.length ? rest.join(':') : undefined);
          keys.push(key);
          void queryClient.invalidateQueries({ queryKey: key });
        }
      }
    return keys;
  }

  /** Marks every call in `messages` as already applied, e.g. a restored
   * conversation whose effects happened long ago. */
  function skip(messages: readonly MessageLike[]) {
    for (const message of messages)
      for (const part of message.parts)
        if (part.toolCallId) applied.add(part.toolCallId);
  }

  return { apply, skip };
}

/** `createToolEffects` for a component: applies effects as `messages`
 * changes. Calls already finished on mount are skipped. */
export function useToolEffects(
  messages: readonly MessageLike[],
  manifest: Manifest,
  tags: TagQueries,
) {
  const queryClient = useQueryClient();
  const effects = useMemo(() => {
    const created = createToolEffects(queryClient, manifest, tags);
    created.skip(messages);
    return created;
    // Built once per manifest; `messages` on mount only seeds the skip list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, manifest]);
  useEffect(() => {
    effects.apply(messages);
  }, [effects, messages]);
}
