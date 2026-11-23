/** A next step offered under a reply: sent as the user's message, with
 * `toolChoice` forcing that tool the way a `/` command does. */
export interface ChatSuggestion {
  label: string;
  toolChoice?: string;
}

/** The suggestions in a `data-suggestion` part's data, read defensively:
 * `{ suggestions: [{ label, toolChoice? }] }`, or plain strings. */
export function readSuggestions(data: unknown): ChatSuggestion[] {
  const raw: unknown =
    typeof data === 'object' && data !== null && 'suggestions' in data ? data.suggestions : undefined;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: unknown): ChatSuggestion[] => {
    if (typeof item === 'string') return item.trim() ? [{ label: item }] : [];
    if (typeof item !== 'object' || item === null) return [];
    const { label, toolChoice } = item as Record<string, unknown>;
    if (typeof label !== 'string' || !label.trim()) return [];
    return [typeof toolChoice === 'string' && toolChoice ? { label, toolChoice } : { label }];
  });
}

/** A chat's title from its first message: its first `max` characters. */
export function chatTitle(text: string, max = 40): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}...`;
}
