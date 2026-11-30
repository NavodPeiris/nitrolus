import { useEffect, useRef, useState } from 'react';
import type { PageOutput } from '@server/assistant/pages';
import { Icon } from './icons';
import { Glow, useSpotlight } from './spotlight';

const FAILURES: Record<string, string> = {
  timeout: 'Making the page took too long.',
  invalid: "The page couldn't be made safely.",
  'stale-revision': 'The page changed in the meantime.',
  'not-found': 'That page no longer exists.',
  'turn-limit': 'Too many pages failed in this reply.',
  unknown: "The page couldn't be made.",
};

/** A page with its revisions, in a sandboxed iframe (scripts only: no
 * same origin, so it can't reach the app), under the server's CSP. */
function Viewer({ artifactId, revision }: { artifactId: string; revision: number }) {
  const [meta, setMeta] = useState<{ name: string; latestRevision: number }>();
  const [current, setCurrent] = useState(revision);
  const [error, setError] = useState(false);
  useEffect(() => {
    fetch(`/api/artifacts/${encodeURIComponent(artifactId)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setMeta, () => setError(true));
  }, [artifactId]);
  if (error)
    return (
      <div className="nl-surface nl-invalid" role="note">
        This page couldn't be loaded.
      </div>
    );
  const latest = Math.max(meta?.latestRevision ?? 0, current);
  const src = `/api/artifacts/${encodeURIComponent(artifactId)}/revisions/${current}/content`;
  return (
    <section className="nl-surface nl-artifact" aria-label={meta?.name ?? 'Page'}>
      <div className="nl-header">
        <p className="nl-title">{meta?.name ?? 'Page'}</p>
        <div className="nl-actions">
          <button type="button" className="nl-button" disabled={current <= 1} onClick={() => setCurrent((c) => c - 1)} aria-label="Previous revision">
            ‹
          </button>
          <span className="nl-count" aria-live="polite">
            Revision {current} of {latest}
          </span>
          <button type="button" className="nl-button" disabled={current >= latest} onClick={() => setCurrent((c) => c + 1)} aria-label="Next revision">
            ›
          </button>
          <a className="nl-button" href={src} download={`page-revision-${current}.html`}>
            Download
          </a>
        </div>
      </div>
      <iframe
        key={src}
        className="nl-artifact-frame"
        title={meta?.name ?? 'Page'}
        src={src}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={{ width: '100%', height: 'min(76dvh, 860px)', border: 0, display: 'block' }}
      />
    </section>
  );
}

/** A native modal dialog: focus stays inside, Escape and the backdrop close it. */
function Dialog({ open, onClose, label, children }: { open: boolean; onClose: () => void; label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} className="nl-artifact-dialog" aria-label={label} onClose={onClose} onClick={(e) => e.target === e.currentTarget && onClose()}>
      {open && (
        <div className="nl-artifact-dialog-body">
          <button type="button" className="nl-artifact-dialog-close" aria-label="Close" onClick={onClose}>
            <Icon name="close" className="nl-icon-sm" />
          </button>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** A page in the thread: a lit card ("Interactive artifact · Revision N")
 * that opens it in the dialog. */
export function ArtifactCard({ output, failed }: { output: PageOutput | undefined; failed: boolean }) {
  const [open, setOpen] = useState(false);
  const { ref, style } = useSpotlight<HTMLButtonElement>();
  if (output && !output.success && output.skipped) return null;
  if (failed || !output || !output.success)
    return (
      <div className="nl-surface nl-invalid" role="note">
        {FAILURES[(output && !output.success && output.failure) || 'unknown'] ?? FAILURES.unknown}
      </div>
    );
  return (
    <>
      <button ref={ref} style={style} type="button" className="nl-artifact-card nl-spotlight" onClick={() => setOpen(true)} aria-label={`Open ${output.name}, revision ${output.revision}`}>
        <Glow />
        <span className="nl-icon-tile nl-tone-accent">
          <Icon name="sparkle" className="nl-icon-md" />
        </span>
        <span className="nl-artifact-card-text">
          <span className="nl-artifact-card-name">{output.name}</span>
          <span className="nl-artifact-card-meta">Interactive artifact · Revision {output.revision}</span>
        </span>
        <Icon name="chevron-right" className="nl-artifact-card-chevron" />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} label={output.name}>
        <Viewer artifactId={output.artifactId} revision={output.revision} />
      </Dialog>
    </>
  );
}
