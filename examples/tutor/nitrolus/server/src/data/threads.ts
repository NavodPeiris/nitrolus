import { memoryThreadStore, type StoredThread, type ThreadStore } from 'nitrolus/server';
import type { LessonId } from './lessons';

/** A past chat, as the history panel lists it. */
export interface ThreadSummary {
  id: string;
  title: string;
  /** When it was last saved, as an ISO date. */
  updatedAt: string;
}

const store = memoryThreadStore();
/** What the list needs and the store doesn't keep. The latest save is last. */
const saved = new Map<string, ThreadSummary & { ownerId: string; lessonId?: LessonId }>();

/** The start of the first thing the learner said. */
function titleOf(thread: Pick<StoredThread, 'messages'>) {
  const first = thread.messages.find((message) => message.role === 'user');
  const text = first?.parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 80) : 'Untitled chat';
}

/** The conversations, in memory: a restart clears them. A real app uses
 * `postgresThreadStore` and lists its table instead. */
export const threads: ThreadStore = {
  ...store,
  async save(thread, options) {
    const result = await store.save(thread, options);
    const context = JSON.parse(thread.context) as { lessonId?: LessonId } | null;
    saved.delete(thread.id);
    saved.set(thread.id, {
      id: thread.id,
      title: titleOf(thread),
      updatedAt: new Date().toISOString(),
      ownerId: thread.ownerId,
      lessonId: context?.lessonId,
    });
    return result;
  },
  async delete(id, ownerId) {
    const deleted = await store.delete(id, ownerId);
    if (deleted) saved.delete(id);
    return deleted;
  },
};

/** A learner's chats on one lesson, newest first. */
export function listThreads(ownerId: string, lessonId: string): ThreadSummary[] {
  return [...saved.values()]
    .filter((thread) => thread.ownerId === ownerId && thread.lessonId === lessonId)
    .reverse()
    .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
}
