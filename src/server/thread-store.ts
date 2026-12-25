import type { UIMessage } from 'ai';
import type { ContinuationState } from './human-tools.js';

export interface StoredThread {
  id: string;
  ownerId: string;
  context: string;
  messages: UIMessage[];
  /** Set when the last turn ended on questions the user hasn't answered. */
  continuation: ContinuationState | null;
  /** Bumped on every save, for optimistic checks. */
  version: number;
}

/** A thread as the history panel lists it. */
export interface ThreadSummary {
  id: string;
  /** The start of the user's first message; null when it has no text. */
  title: string | null;
  /** When it was last saved, as an ISO date. */
  updatedAt: string;
}

export interface ThreadListOptions {
  /** Only threads begun with this context (`StoredThread.context`). */
  context?: string;
  /** Default 50. */
  limit?: number;
}

/** A thread's title, from the texts of the user's first message. */
export function threadTitle(texts: readonly string[] | null | undefined): string | null {
  return (texts ?? []).join(' ').replace(/\s+/g, ' ').trim().slice(0, 80) || null;
}
/** The texts of the user's first message. */
export const firstTexts = (messages: UIMessage[]) =>
  messages.find((message) => message.role === 'user')?.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []));

/**
 * Where threads live. Implement it on your database; the thread policies
 * (`threadPolicies`) decide what a valid thread is and how saves merge.
 */
export interface ThreadStore {
  get(id: string, ownerId: string): Promise<StoredThread | undefined>;
  /** A thread whoever owns it, for shared threads (`createChat`'s
   * `access`). Optional: without it, only owners reach a thread. */
  find?(id: string): Promise<StoredThread | undefined>;
  /** Creates or replaces a thread and returns the stored copy. With
   * `expectedVersion`, refuses (with `ThreadConflictError`) a save based on
   * a copy someone else has since replaced; 0 means "must not exist yet". */
  save(
    thread: Omit<StoredThread, 'version'>,
    options?: { expectedVersion?: number },
  ): Promise<StoredThread>;
  delete(id: string, ownerId: string): Promise<boolean>;
  /** The owner's threads, latest first, for the history panel. Optional:
   * without it, `createChat` lists none. */
  list?(ownerId: string, options?: ThreadListOptions): Promise<ThreadSummary[]>;
  /** Returns the thread's continuation and clears it, atomically, so a
   * question's answer is accepted at most once. */
  takeContinuation(
    id: string,
    ownerId: string,
  ): Promise<ContinuationState | null>;
}

/** A save based on a stale copy of the thread. Reload and try again. */
export class ThreadConflictError extends Error {
  constructor(readonly threadId: string) {
    super(`Thread ${threadId} was changed by someone else`);
  }
}

/** A thread store in memory, for tests and local development. */
export function memoryThreadStore(): ThreadStore {
  const threads = new Map<string, StoredThread>();
  /** When each was saved, the latest last. */
  const savedAt = new Map<string, Date>();
  const owned = (id: string, ownerId: string) => {
    const thread = threads.get(id);
    return thread?.ownerId === ownerId ? thread : undefined;
  };
  return {
    async get(id, ownerId) {
      const thread = owned(id, ownerId);
      return thread && structuredClone(thread);
    },
    async find(id) {
      const thread = threads.get(id);
      return thread && structuredClone(thread);
    },
    async save(thread, options) {
      const existing = threads.get(thread.id);
      if (existing && existing.ownerId !== thread.ownerId)
        throw new Error('Thread belongs to another user');
      if (options?.expectedVersion !== undefined && (existing?.version ?? 0) !== options.expectedVersion)
        throw new ThreadConflictError(thread.id);
      const stored = {
        ...structuredClone(thread),
        version: (existing?.version ?? 0) + 1,
      };
      threads.set(thread.id, stored);
      savedAt.delete(thread.id);
      savedAt.set(thread.id, new Date());
      return structuredClone(stored);
    },
    async delete(id, ownerId) {
      if (!owned(id, ownerId)) return false;
      savedAt.delete(id);
      return threads.delete(id);
    },
    async list(ownerId, { context, limit = 50 } = {}) {
      return [...savedAt]
        .reverse()
        .flatMap(([id, at]) => {
          const thread = owned(id, ownerId);
          if (!thread || (context !== undefined && thread.context !== context)) return [];
          return [{ id, title: threadTitle(firstTexts(thread.messages)), updatedAt: at.toISOString() }];
        })
        .slice(0, limit);
    },
    async takeContinuation(id, ownerId) {
      const thread = owned(id, ownerId);
      if (!thread) return null;
      const continuation = thread.continuation;
      thread.continuation = null;
      thread.version += 1;
      return continuation;
    },
  };
}
