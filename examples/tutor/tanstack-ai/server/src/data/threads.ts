import type { ModelMessage } from '@tanstack/ai';
import { composePersistence, defineMessageStore, memoryPersistence } from '@tanstack/ai-persistence';
import { LESSON_IDS, type LessonId } from './lessons';

interface Thread {
  lessonId?: LessonId;
  messages: ModelMessage[];
  updatedAt: Date;
}

/** The conversations, in memory: a restart clears them. The latest save is
 * last. */
const threads = new Map<string, Thread>();
/** A reply still being written would save its thread again after a delete. */
const deleted = new Set<string>();

/** The message store, written here because the persistence package's own
 * can't list threads or delete one. */
const messages = defineMessageStore({
  loadThread: async (threadId: string) => threads.get(threadId)?.messages.slice() ?? [],
  saveThread: async (threadId, saved) => {
    if (deleted.has(threadId)) return;
    threads.delete(threadId);
    // An edit empties the thread before its message goes again.
    if (!saved.length) return;
    // The lesson is in the id, which the turn checked: `lesson:joins:...`.
    const lessonId = LESSON_IDS.find((id) => threadId.startsWith(`lesson:${id}:`));
    threads.set(threadId, { lessonId, messages: saved.slice(), updatedAt: new Date() });
  },
});

/** Threads, runs and pending questions, kept for the server's life. */
export const persistence = composePersistence(memoryPersistence(), { overrides: { messages } });

export const wasDeleted = (threadId: string) => deleted.has(threadId);

/** Deletes a thread's messages for good; false when it isn't there. */
export function deleteThread(threadId: string) {
  if (!threads.delete(threadId)) return false;
  deleted.add(threadId);
  return true;
}

/** The start of the first thing the learner said. */
function titleOf(thread: Thread) {
  const content = thread.messages.find((message) => message.role === 'user')?.content;
  const text = (typeof content === 'string' ? content : (content ?? []).map((part) => (part.type === 'text' ? part.content : '')).join(' ')).replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 80) : 'Untitled chat';
}

/** The chats on one lesson, newest first, for the history panel. */
export const listThreads = (lessonId: string) =>
  [...threads]
    .filter(([, thread]) => thread.lessonId === lessonId)
    .reverse()
    .map(([id, thread]) => ({ id, title: titleOf(thread), updatedAt: thread.updatedAt.toISOString() }));
