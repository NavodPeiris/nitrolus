import type { UIMessage } from 'ai';
import { useEffect, useState } from 'react';
import type { ThreadSummary } from '../client/transport.js';
import type { Assistant } from '../react/use-assistant.js';
import { HeaderButton } from './chrome.js';
import { KitIcon } from './kit.js';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export interface AssistantHistoryProps<M extends UIMessage, ITEM> {
  /** From `useAssistant({ history: 'page' })`, or `'all'`. */
  assistant: Assistant<M, ITEM>;
  /** Default "History". */
  title?: string;
  /** Shown when there are none. */
  empty?: string;
}

/** The saved chats, latest first: open one, or delete it after a second
 * press. `AssistantPanel` shows it when `useAssistant` has `history`; it
 * mounts each time it opens, so the list is fresh. */
export function AssistantHistory<M extends UIMessage, ITEM = unknown>({
  assistant,
  title = 'History',
  empty = 'No saved chats yet.',
}: AssistantHistoryProps<M, ITEM>) {
  const { history, chatId } = assistant;
  const [threads, setThreads] = useState<ThreadSummary[]>();
  const [failed, setFailed] = useState(false);
  /** The chat whose delete button was pressed, waiting for a yes. */
  const [confirming, setConfirming] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    history.list(abort.signal).then(
      (found) => !abort.signal.aborted && setThreads(found),
      () => !abort.signal.aborted && setFailed(true),
    );
    return () => abort.abort();
    // Once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const remove = async (id: string) => {
    setDeleting(true);
    setDeleteFailed(false);
    try {
      await history.remove(id);
      setThreads((list) => list?.filter((thread) => thread.id !== id));
      setConfirming(undefined);
    } catch {
      setDeleteFailed(true);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section className="nl-history" aria-label={title}>
      <header className="nl-history-header">
        <h2>{title}</h2>
        <HeaderButton action={{ id: 'close', label: `Close ${title.toLowerCase()}`, icon: 'close', onClick: history.close }} />
      </header>
      {failed ? (
        <p className="nl-history-note" role="alert">
          Couldn't load your chats. Close this and try again.
        </p>
      ) : !threads ? (
        <p className="nl-history-note" role="status">
          Loading your chats...
        </p>
      ) : !threads.length ? (
        <p className="nl-history-note">{empty}</p>
      ) : (
        <ul className="nl-history-list" aria-label="Saved chats">
          {threads.map(({ id, updatedAt, ...thread }) => {
            const name = thread.title ?? 'Untitled chat';
            const active = id === chatId || undefined;
            return (
              <li key={id} data-active={active}>
                {confirming === id ? (
                  <div
                    className="nl-history-confirm"
                    role="group"
                    aria-label={`Delete "${name}"?`}
                    onKeyDown={(event) => {
                      if (event.key !== 'Escape') return;
                      event.preventDefault();
                      setConfirming(undefined);
                    }}
                  >
                    <span role={deleteFailed ? 'alert' : undefined}>{deleteFailed ? "Couldn't delete it. Try again?" : 'Delete this chat?'}</span>
                    <button type="button" autoFocus onClick={() => setConfirming(undefined)}>
                      Cancel
                    </button>
                    <button type="button" className="nl-history-danger" disabled={deleting} onClick={() => void remove(id)}>
                      Delete
                    </button>
                  </div>
                ) : (
                  <>
                    {/* The open chat is already on screen (and may be mid-reply). */}
                    <button type="button" className="nl-history-open" aria-current={active} onClick={() => (active ? history.close() : void history.select(id))}>
                      <span>{name}</span>
                      <time dateTime={updatedAt}>{when.format(new Date(updatedAt))}</time>
                    </button>
                    <button
                      type="button"
                      className="nl-history-delete"
                      aria-label={`Delete "${name}"`}
                      title="Delete"
                      onClick={() => {
                        setDeleteFailed(false);
                        setConfirming(id);
                      }}
                    >
                      <KitIcon name="trash" />
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
