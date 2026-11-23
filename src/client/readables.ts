/** Something on the page the chat should know about (CopilotKit's
 * readables): a short description and its current value (text or JSON). */
export interface ChatReadable {
  description: string;
  value: unknown;
}

// Module-level, so a component anywhere on the page can register without a
// provider around both it and the chat. Registration happens in effects, so
// it stays empty during server rendering.
const registry = new Map<string, ChatReadable>();

/** Registers what a component shows under `id`, until `removeChatReadable`. */
export function setChatReadable(id: string, readable: ChatReadable) {
  registry.set(id, readable);
}

export function removeChatReadable(id: string) {
  registry.delete(id);
}

/** Every registered readable that has a value, in registration order. Two
 * registrations with the same description send it once, the latest. Send it
 * with each message (e.g. from the transport's request body). */
export function getChatReadables(): ChatReadable[] {
  const byDescription = new Map<string, ChatReadable>();
  for (const readable of registry.values()) {
    const { value } = readable;
    if (value === undefined || value === null || value === '') continue;
    byDescription.set(readable.description, readable);
  }
  return [...byDescription.values()];
}
