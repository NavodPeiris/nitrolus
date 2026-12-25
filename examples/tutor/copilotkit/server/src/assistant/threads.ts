import { InMemoryAgentRunner } from '@copilotkit/runtime/v2';

type Runner = InMemoryAgentRunner;
type Message = ReturnType<Runner['getThreadMessages']>[number];

/**
 * CopilotKit's in-memory runner, which keeps every thread until the server
 * restarts, with a way to delete one. The runner can list threads but only
 * clear all of a user's at once (deleting one needs CopilotKit
 * Intelligence), so a deleted thread is hidden here: it can't be listed,
 * read, replayed or continued. Its events stay in memory until the runner
 * drops them or the server restarts.
 */
class TutorRunner extends InMemoryAgentRunner {
  private readonly deleted = new Set<string>();

  deleteThread(threadId: string, ownerId: string) {
    if (!this.listThreads({ ownerId }).some((thread) => thread.id === threadId)) return false;
    this.deleted.add(threadId);
    return true;
  }
  override listThreads(...args: Parameters<Runner['listThreads']>) {
    return super.listThreads(...args).filter((thread) => !this.deleted.has(thread.id));
  }
  override getThreadMessages(...args: Parameters<Runner['getThreadMessages']>) {
    return this.deleted.has(args[0]) ? [] : super.getThreadMessages(...args);
  }
  override getThreadEvents(...args: Parameters<Runner['getThreadEvents']>) {
    return this.deleted.has(args[0]) ? [] : super.getThreadEvents(...args);
  }
  /** Replays a thread: a deleted one as if it was never there. */
  override connect(request: Parameters<Runner['connect']>[0]) {
    return super.connect(this.deleted.has(request.threadId) ? { ...request, threadId: '' } : request);
  }
  /** The runtime answers "Thread not found" to a run when this is false. */
  override isThreadAccessible(...args: Parameters<Runner['isThreadAccessible']>) {
    return !this.deleted.has(args[0]) && super.isThreadAccessible(...args);
  }
}

export const runner = new TutorRunner();

/** The start of the first thing the learner said. */
function titleOf(messages: Message[]) {
  const content = messages.find((message) => message.role === 'user')?.content;
  const parts = Array.isArray(content) ? (content as { type: string; text?: string }[]) : [{ type: 'text', text: String(content ?? '') }];
  const text = parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 80) : 'Untitled chat';
}

/** A learner's chats on one lesson, newest first, for the history panel. The
 * lesson is in the thread's id (`demo-user:joins:...`). */
export const listThreads = (ownerId: string, lessonId: string) =>
  runner
    .listThreads({ ownerId })
    .filter((thread) => thread.id.startsWith(`${ownerId}:${lessonId}:`))
    .map(({ id, updatedAt }) => ({ id, title: titleOf(runner.getThreadMessages(id, { ownerId })), updatedAt }));
