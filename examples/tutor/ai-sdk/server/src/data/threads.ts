import type { TutorMessage } from '../assistant/chat';
import type { LessonId } from './lessons';

/** A conversation, as the server keeps it. */
export interface Thread {
  id: string;
  ownerId: string;
  lessonId: LessonId;
  messages: TutorMessage[];
  updatedAt: Date;
}

/** The conversations, in memory: a restart clears them. A real app keeps them
 * in its database. The latest save is last. */
const threads = new Map<string, Thread>();

/** A thread by id, whoever owns it: the caller checks. */
export const findThread = (id: string) => threads.get(id);

/** Saves a thread's messages, and makes it the newest. */
export function saveThread(thread: Omit<Thread, 'updatedAt'>) {
  threads.delete(thread.id);
  threads.set(thread.id, { ...thread, updatedAt: new Date() });
}

/** Deletes one of the owner's threads; false when it isn't there. */
export const deleteThread = (id: string, ownerId: string) => threads.get(id)?.ownerId === ownerId && threads.delete(id);

/** The start of the first thing the learner said. */
function titleOf(messages: TutorMessage[]) {
  const first = messages.find((message) => message.role === 'user');
  const text = first?.parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 80) : 'Untitled chat';
}

/** A learner's chats on one lesson, newest first, for the history panel. */
export const listThreads = (ownerId: string, lessonId: LessonId) =>
  [...threads.values()]
    .filter((thread) => thread.ownerId === ownerId && thread.lessonId === lessonId)
    .reverse()
    .map(({ id, messages, updatedAt }) => ({ id, title: titleOf(messages), updatedAt: updatedAt.toISOString() }));
