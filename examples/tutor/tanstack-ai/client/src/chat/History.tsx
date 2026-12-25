import { useEffect, useState } from 'react';

/** A past chat, from `GET /api/chat/threads`. */
interface ThreadSummary {
  id: string;
  title: string;
  updatedAt: string;
}

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

interface HistoryProps {
  lessonId: string;
  activeId: string;
  /** The open chat can't be deleted right now. */
  activeBusy: boolean;
  onSelect: (id: string) => void;
  onDeleted: (id: string) => void;
  onClose: () => void;
}

/** The panel's history: this lesson's chats, newest first. The panel mounts
 * it each time it opens, so the list is always fresh. */
export function History({ lessonId, activeId, activeBusy, onSelect, onDeleted, onClose }: HistoryProps) {
  const [threads, setThreads] = useState<ThreadSummary[]>();
  const [failed, setFailed] = useState(false);
  /** The chat whose delete button was pressed, waiting for a yes. */
  const [confirming, setConfirming] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/chat/threads?lessonId=${encodeURIComponent(lessonId)}`, { signal: abort.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setThreads(((await response.json()) as { threads: ThreadSummary[] }).threads);
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      }
    })();
    return () => abort.abort();
  }, [lessonId]);

  const remove = async (id: string) => {
    setDeleting(true);
    setDeleteFailed(false);
    try {
      const response = await fetch(`/api/chat/threads?threadId=${encodeURIComponent(id)}`, { method: 'DELETE' });
      // Already gone (404) is what was asked for.
      if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
      setThreads((list) => list?.filter((thread) => thread.id !== id));
      setConfirming(undefined);
      onDeleted(id);
    } catch {
      setDeleteFailed(true);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section className="nl-history" aria-labelledby="history-title">
      <header className="nl-history-header">
        <h2 id="history-title">History</h2>
        <button type="button" aria-label="Close history" title="Close history" onClick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      {failed ? (
        <p className="nl-history-note" role="alert">Couldn't load your chats. Close this and try again.</p>
      ) : !threads ? (
        <p className="nl-history-note" role="status">Loading your chats...</p>
      ) : !threads.length ? (
        <p className="nl-history-note">No chats on this lesson yet.</p>
      ) : (
        <ul className="nl-history-list" aria-label="Past chats">
          {threads.map((thread) => (
            <li key={thread.id} data-active={thread.id === activeId || undefined}>
              {confirming === thread.id ? (
                <div
                  className="nl-history-confirm"
                  role="group"
                  aria-label={`Delete "${thread.title}"?`}
                  onKeyDown={(event) => event.key === 'Escape' && (event.preventDefault(), setConfirming(undefined))}
                >
                  <span role={deleteFailed ? 'alert' : undefined}>{deleteFailed ? "Couldn't delete it. Try again?" : 'Delete this chat?'}</span>
                  <button type="button" autoFocus onClick={() => setConfirming(undefined)}>
                    Cancel
                  </button>
                  <button type="button" className="nl-history-danger" disabled={deleting} onClick={() => void remove(thread.id)}>
                    Delete
                  </button>
                </div>
              ) : (
                <>
                  <button type="button" className="nl-history-open" aria-current={thread.id === activeId || undefined} onClick={() => onSelect(thread.id)}>
                    <span>{thread.title}</span>
                    <time dateTime={thread.updatedAt}>{when.format(new Date(thread.updatedAt))}</time>
                  </button>
                  <button
                    type="button"
                    className="nl-history-delete"
                    aria-label={`Delete "${thread.title}"`}
                    title="Delete"
                    disabled={activeBusy && thread.id === activeId}
                    onClick={() => {
                      setDeleteFailed(false);
                      setConfirming(thread.id);
                    }}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />
                    </svg>
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
