/** The chat each lesson has open, by id. Kept for the browser session, so a
 * reload opens it again; past ones are in the history panel. */
const open = new Map<string, string>();
const keyOf = (lessonId: string) => `copilotkit-tutor-chat:${lessonId}`;

/** Makes a chat the lesson's open one: a past chat, or a new one. */
export function openChat(lessonId: string, id: string = `demo-user:${lessonId}:${crypto.randomUUID()}`) {
  open.set(lessonId, id);
  try {
    sessionStorage.setItem(keyOf(lessonId), id);
  } catch {
    // Private mode: remembered until a reload.
  }
  return id;
}

/** The lesson's open chat, or a new one the first time. */
export function currentChat(lessonId: string) {
  let id = open.get(lessonId);
  try {
    id ??= sessionStorage.getItem(keyOf(lessonId)) ?? undefined;
  } catch {
    // Private mode.
  }
  return id ?? openChat(lessonId);
}
