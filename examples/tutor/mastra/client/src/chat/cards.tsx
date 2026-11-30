import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type * as z from 'zod';
import type { chartSchema, codeDiffSchema, DataTable as DataTableProps, linkListSchema, Plan as PlanProps, statsSchema } from '../shared/schemas';
import { KitIcon } from './icons';

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ');

/** Lights a card where the pointer is: one listener for every card. */
const lit = new Set<HTMLElement>();
let frame = 0;
function onPointer(event: PointerEvent) {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const placed = [...lit].map((card) => [card, card.getBoundingClientRect()] as const);
    for (const [card, rect] of placed) {
      card.style.setProperty('--nl-spot-x', `${event.clientX - rect.left}px`);
      card.style.setProperty('--nl-spot-y', `${event.clientY - rect.top}px`);
      card.style.setProperty('--nl-spot-xp', (event.clientX / innerWidth).toFixed(3));
    }
  });
}
export function useSpotlight<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const card = ref.current;
    if (!card) return;
    if (!lit.size) document.addEventListener('pointermove', onPointer, { passive: true });
    lit.add(card);
    return () => {
      lit.delete(card);
      if (!lit.size) document.removeEventListener('pointermove', onPointer);
    };
  }, []);
  return { ref, style: { '--nl-spot-hue-base': 280, '--nl-spot-hue-spread': 300 } as CSSProperties };
}
export const Glow = () => <span aria-hidden="true" className="nl-spotlight-glow" />;

/** The lit frame every card shares. */
export function Surface({ kind, label, children }: { kind: string; label?: string; children: ReactNode }) {
  const { ref, style } = useSpotlight<HTMLElement>();
  return (
    <section ref={ref} style={style} className={`nl-surface nl-spotlight nl-${kind}`} aria-label={label}>
      <Glow />
      {children}
    </section>
  );
}

export const Pending = ({ kind }: { kind: string }) => (
  <div className={`nl-surface nl-pending nl-${kind}`} aria-busy="true">
    <span className="nl-skeleton" />
    <span className="nl-skeleton nl-skeleton-short" />
  </div>
);
export const Invalid = ({ kind, text }: { kind: string; text?: string }) => (
  <div className={`nl-surface nl-invalid nl-${kind}`} role="note">
    {text ?? "This content couldn't be shown."}
  </div>
);

const isNumber = (value: unknown) => typeof value === 'number';
const show = (value: unknown) => (value === null || value === undefined ? '' : isNumber(value) ? (value as number).toLocaleString() : String(value));

export function DataTable({ caption, columns, rows }: DataTableProps) {
  const [sort, setSort] = useState<{ key: string; up: boolean } | null>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    return [...rows].sort((a, b) => {
      const [left, right] = [a[sort.key], b[sort.key]];
      if (left === right) return 0;
      if (left == null) return 1;
      if (right == null) return -1;
      return (left < right ? -1 : 1) * (sort.up ? 1 : -1);
    });
  }, [rows, sort]);
  const align = (key: string) => (rows.length && rows.every((row) => row[key] == null || isNumber(row[key])) ? 'right' : 'left');
  return (
    <Surface kind="data-table" label={caption ?? 'Table'}>
      <div className="nl-table-scroll">
        <table className="nl-table">
          {caption && <caption>{caption}</caption>}
          <thead>
            <tr>
              {columns.map((column, i) => {
                const active = sort?.key === column.key;
                return (
                  <th key={`${column.key}-${i}`} scope="col" data-align={align(column.key)} aria-sort={active ? (sort.up ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className="nl-sort" onClick={() => setSort({ key: column.key, up: active ? !sort.up : true })}>
                      {column.label}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, index) => (
              <tr key={index}>
                {columns.map((column, i) => (
                  <td key={`${column.key}-${i}`} data-align={align(column.key)}>
                    {show(row[column.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Surface>
  );
}

const STATUS_TEXT = { pending: 'Not started', 'in-progress': 'In progress', completed: 'Done', cancelled: 'Skipped' } as const;

export function Plan({ title, description, todos }: PlanProps) {
  return (
    <Surface kind="plan" label={title}>
      <div className="nl-header">
        <p className="nl-title">{title}</p>
        <span className="nl-count">
          {todos.filter((todo) => todo.status === 'completed').length} of {todos.length} done
        </span>
      </div>
      {description && <p className="nl-description">{description}</p>}
      <ol className="nl-todos">
        {todos.map((todo) => (
          <li key={todo.id} className="nl-todo" data-status={todo.status}>
            <span className="nl-todo-mark" aria-hidden="true" />
            <span className="nl-todo-text">
              <span className="nl-todo-label">{todo.label}</span>
              {todo.description && <span className="nl-todo-description">{todo.description}</span>}
            </span>
            <span className="nl-sr-only">{STATUS_TEXT[todo.status]}</span>
          </li>
        ))}
      </ol>
    </Surface>
  );
}

export function LinkList({ title, items }: z.infer<typeof linkListSchema>) {
  return (
    <Surface kind="link-list" label={title ?? 'Links'}>
      {title && <p className="nl-title">{title}</p>}
      <ul className="nl-links">
        {items.map((item) => (
          <li key={item.href} className="nl-link">
            <span className="nl-link-text">
              <a href={item.href} className="nl-link-title" target="_blank" rel="noopener noreferrer">
                {item.title}
              </a>
              {item.description && <span className="nl-link-description">{item.description}</span>}
              {item.meta && <span className="nl-link-meta">{item.meta}</span>}
            </span>
          </li>
        ))}
      </ul>
    </Surface>
  );
}

export function Stats({ title, stats }: z.infer<typeof statsSchema>) {
  return (
    <Surface kind="stats" label={title ?? 'Stats'}>
      {title && <p className="nl-title">{title}</p>}
      <dl className="nl-stats">
        {stats.map((stat) => (
          <div key={stat.key} className="nl-stat">
            <dt className="nl-stat-label">{stat.label}</dt>
            <dd className="nl-stat-value">{show(stat.value)}</dd>
          </div>
        ))}
      </dl>
    </Surface>
  );
}

const W = 600;
const H = 240;
const PAD = { top: 12, right: 12, bottom: 36, left: 48 };
const niceStep = (range: number) => {
  const raw = range / 4 || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
};

/** One series as an SVG bar or line chart, numbers in a table for screen readers. */
export function Chart({ title, kind, valueLabel, data }: z.infer<typeof chartSchema>) {
  const values = data.map((d) => d.value);
  const step = niceStep(Math.max(0, ...values) - Math.min(0, ...values));
  const low = Math.floor(Math.min(0, ...values) / step) * step;
  const high = Math.max(step, Math.ceil(Math.max(0, ...values) / step) * step);
  const ticks = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + i * step);
  const plotH = H - PAD.top - PAD.bottom;
  const band = (W - PAD.left - PAD.right) / data.length;
  const y = (v: number) => PAD.top + plotH - ((v - low) / (high - low)) * plotH;
  const x = (i: number) => PAD.left + band * i + band / 2;
  const name = title ?? valueLabel ?? 'Chart';
  return (
    <Surface kind="chart" label={name}>
      {title && <p className="nl-title">{title}</p>}
      <svg className="nl-chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={name}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="nl-chart-grid" x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text className="nl-chart-tick" x={PAD.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {show(tick)}
            </text>
          </g>
        ))}
        {kind === 'bar' ? (
          data.map((d, i) => (
            <rect key={i} className="nl-chart-bar" x={x(i) - band * 0.3} width={band * 0.6} y={Math.min(y(d.value), y(0))} height={Math.abs(y(d.value) - y(0))}>
              <title>{`${d.label}: ${show(d.value)}`}</title>
            </rect>
          ))
        ) : (
          <>
            <polyline className="nl-chart-line" points={data.map((d, i) => `${x(i)},${y(d.value)}`).join(' ')} />
            {data.map((d, i) => (
              <circle key={i} className="nl-chart-point" cx={x(i)} cy={y(d.value)} r={3.5}>
                <title>{`${d.label}: ${show(d.value)}`}</title>
              </circle>
            ))}
          </>
        )}
        {data.map((d, i) =>
          i % Math.ceil(data.length / 12) === 0 ? (
            <text key={`l${i}`} className="nl-chart-tick" x={x(i)} y={H - PAD.bottom + 16} textAnchor="middle">
              {d.label.length > 10 ? `${d.label.slice(0, 9)}…` : d.label}
            </text>
          ) : null,
        )}
      </svg>
      <table className="nl-sr-only">
        <tbody>
          {data.map((d, i) => (
            <tr key={i}>
              <td>{d.label}</td>
              <td>{show(d.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Surface>
  );
}

type DiffLine = { kind: 'same' | 'added' | 'removed'; text: string };
/** A line diff by longest common subsequence. */
function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const L = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const lines: DiffLine[] = [];
  let [i, j] = [0, 0];
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) lines.push({ kind: 'same', text: a[i++]! }), j++;
    else if (L[i + 1]![j]! >= L[i]![j + 1]!) lines.push({ kind: 'removed', text: a[i++]! });
    else lines.push({ kind: 'added', text: b[j++]! });
  }
  while (i < a.length) lines.push({ kind: 'removed', text: a[i++]! });
  while (j < b.length) lines.push({ kind: 'added', text: b[j++]! });
  return lines;
}
const MARK = { same: ' ', added: '+', removed: '-' } as const;

export function CodeDiff({ title, language, before, after }: z.infer<typeof codeDiffSchema>) {
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  return (
    <Surface kind="code-diff" label={title ?? 'Changes'}>
      <div className="nl-header">
        <p className="nl-title">{title ?? 'Changes'}</p>
        <span className="nl-count">
          <span className="nl-good">+{lines.filter((l) => l.kind === 'added').length}</span>{' '}
          <span className="nl-bad">−{lines.filter((l) => l.kind === 'removed').length}</span>
        </span>
      </div>
      <pre className="nl-diff" data-language={language}>
        {lines.map((line, index) => (
          <div key={index} className={cx('nl-diff-line', `nl-diff-${line.kind}`)}>
            <span className="nl-diff-mark" aria-hidden="true">
              {MARK[line.kind]}
            </span>
            {line.text || ' '}
          </div>
        ))}
      </pre>
    </Surface>
  );
}

// ── Pages: a lit card that opens the page in a modal, in a sandboxed iframe ──

const FAILURES: Record<string, string> = {
  'output-limit': 'The page came out too long.',
  timeout: 'Making the page took too long.',
  invalid: "The page couldn't be made safely.",
  'stale-revision': 'The page changed in the meantime.',
  'not-found': 'That page no longer exists.',
  unknown: "The page couldn't be made.",
};

export function PageCard({ output }: { output: { success: boolean; artifactId?: string; revision?: number; name?: string; failure?: string } }) {
  const [open, setOpen] = useState(false);
  const { ref, style } = useSpotlight<HTMLButtonElement>();
  if (!output.success || !output.artifactId) return <Invalid kind="artifact" text={FAILURES[output.failure ?? 'unknown'] ?? FAILURES.unknown} />;
  const name = output.name ?? 'Page';
  const revision = output.revision ?? 1;
  return (
    <>
      <button ref={ref} style={style} type="button" className="nl-artifact-card nl-spotlight" onClick={() => setOpen(true)} aria-label={`Open ${name}, revision ${revision}`}>
        <Glow />
        <span className="nl-icon-tile nl-tone-accent">
          <KitIcon name="sparkle" className="nl-icon-md" />
        </span>
        <span className="nl-artifact-card-text">
          <span className="nl-artifact-card-name">{name}</span>
          <span className="nl-artifact-card-meta">Interactive artifact · Revision {revision}</span>
        </span>
        <KitIcon name="chevron-right" className="nl-artifact-card-chevron" />
      </button>
      {open && <PageDialog id={output.artifactId} name={name} revision={revision} onClose={() => setOpen(false)} />}
    </>
  );
}

function PageDialog({ id, name, revision, onClose }: { id: string; name: string; revision: number; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [current, setCurrent] = useState(revision);
  const [latest, setLatest] = useState(revision);
  useEffect(() => {
    ref.current?.showModal();
    void fetch(`/tutor/pages/${id}`)
      .then((response) => response.json())
      .then((meta: { latest?: number }) => meta.latest && setLatest(meta.latest));
  }, [id]);
  const src = `/tutor/pages/${id}/${current}`;
  return (
    <dialog ref={ref} className="nl-artifact-dialog" aria-label={name} onClose={onClose} onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="nl-artifact-dialog-body">
        <button type="button" className="nl-artifact-dialog-close" aria-label="Close" onClick={onClose}>
          <KitIcon name="close" className="nl-icon-sm" />
        </button>
        <section className="nl-surface nl-artifact" aria-label={name}>
          <div className="nl-header">
            <p className="nl-title">{name}</p>
            <div className="nl-actions">
              <button type="button" className="nl-button" disabled={current <= 1} onClick={() => setCurrent(current - 1)} aria-label="Previous revision">
                ‹
              </button>
              <span className="nl-count" aria-live="polite">
                Revision {current} of {latest}
              </span>
              <button type="button" className="nl-button" disabled={current >= latest} onClick={() => setCurrent(current + 1)} aria-label="Next revision">
                ›
              </button>
              <a className="nl-button" href={src} download={`${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-revision-${current}.html`}>
                Download
              </a>
            </div>
          </div>
          <iframe title={name} src={src} sandbox="allow-scripts" style={{ width: '100%', height: 'min(76dvh, 860px)', border: 0, display: 'block', background: 'white' }} />
        </section>
      </div>
    </dialog>
  );
}
