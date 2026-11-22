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
      return structuredClone(stored);
    },
    async delete(id, ownerId) {
      return owned(id, ownerId) ? threads.delete(id) : false;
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
