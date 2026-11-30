import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChartProps, CodeDiffProps, DataTableProps, LinkListProps, PageResult, PlanProps, StatsProps } from '../../shared/schemas';
import { Icon } from './icons';
import { Glow, Surface, useSpotlight } from './spotlight';

const show = (value: unknown) => (value === null || value === undefined || value === '' ? '—' : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value));

/** Query results: sortable columns. */
export function DataTable({ caption, columns, rows }: DataTableProps) {
  const [sort, setSort] = useState<{ key: string; up: boolean } | null>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    return [...rows].sort((a, b) => {
      const [left, right] = [a[sort.key], b[sort.key]];
      if (left === right) return 0;
      if (left === null || left === undefined) return 1;
      if (right === null || right === undefined) return -1;
      return (left < right ? -1 : 1) * (sort.up ? 1 : -1);
    });
  }, [rows, sort]);
  return (
    <Surface kind="data-table" label={caption ?? 'Table'}>
      <div className="nl-table-scroll">
        <table className="nl-table">
          {caption && <caption>{caption}</caption>}
          <thead>
            <tr>
              {columns.map((column) => {
                const active = sort?.key === column.key;
                return (
                  <th key={column.key} scope="col" data-align="left" aria-sort={active ? (sort.up ? 'ascending' : 'descending') : 'none'}>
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
                {columns.map((column) => (
                  <td key={column.key} data-align="left">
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

/** A checklist: a study plan, or the order clauses run in. */
export function Plan({ title, description, todos }: PlanProps) {
  const done = todos.filter((todo) => todo.status === 'completed').length;
  return (
    <Surface kind="plan" label={title}>
      <div className="nl-header">
        <p className="nl-title">{title}</p>
        <span className="nl-count">
          {done} of {todos.length} done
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

/** Reading from the fixed list. */
export function LinkList({ title, items }: LinkListProps) {
  return (
    <Surface kind="link-list" label={title ?? 'Links'}>
      {title && <p className="nl-title">{title}</p>}
      {items.length === 0 ? (
        <p className="nl-description">Nothing found.</p>
      ) : (
        <ul className="nl-links">
          {items.map((item) => (
            <li key={item.href} className="nl-link">
              <span className="nl-link-text">
                <a href={item.href} className="nl-link-title" target="_blank" rel="noopener noreferrer">
                  {item.title}
                </a>
                {item.meta && <span className="nl-link-meta">{item.meta}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Surface>
  );
}

/** Key figures: the learner's progress. */
export function Stats({ title, stats }: StatsProps) {
  return (
    <Surface kind="stats" label={title ?? 'Stats'}>
      {title && <p className="nl-title">{title}</p>}
      <dl className="nl-stats">
        {stats.map((stat) => (
          <div key={stat.key} className="nl-stat">
            <dt className="nl-stat-label">{stat.label}</dt>
            <dd className="nl-stat-value">{typeof stat.value === 'number' ? stat.value.toLocaleString() : stat.value}</dd>
          </div>
        ))}
      </dl>
    </Surface>
  );
}

const [WIDTH, HEIGHT] = [600, 240];
const PAD = { top: 12, right: 12, bottom: 36, left: 48 };
/** Round axis steps: 1, 2 or 5 times a power of ten. */
function niceStep(range: number, ticks: number) {
  const raw = range / ticks || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

/** One series as a bar or line chart in SVG, with a table for screen readers. */
export function Chart({ title, kind, valueLabel, data }: ChartProps) {
  const values = data.map((point) => point.value);
  const min = Math.min(0, ...values);
  const step = niceStep(Math.max(0, ...values) - min, 4);
  const low = Math.floor(min / step) * step;
  const high = Math.max(step, Math.ceil(Math.max(0, ...values) / step) * step);
  const ticks = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + i * step);
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const y = (value: number) => PAD.top + plotHeight - ((value - low) / (high - low)) * plotHeight;
  const band = (WIDTH - PAD.left - PAD.right) / data.length;
  const x = (index: number) => PAD.left + band * index + band / 2;
  const labelEvery = Math.ceil(data.length / 12);
  const fmt = (value: number) => value.toLocaleString();
  const label = title ?? valueLabel ?? 'Chart';
  return (
    <Surface kind="chart" label={label}>
      {title && <p className="nl-title">{title}</p>}
      <svg className="nl-chart-svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="nl-chart-grid" x1={PAD.left} x2={WIDTH - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text className="nl-chart-tick" x={PAD.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {fmt(tick)}
            </text>
          </g>
        ))}
        {kind === 'bar'
          ? data.map((point, index) => (
              <rect
                key={index}
                className="nl-chart-bar"
                x={x(index) - (band * 0.6) / 2}
                width={band * 0.6}
                y={Math.min(y(point.value), y(0))}
                height={Math.abs(y(point.value) - y(0))}
              >
                <title>{`${point.label}: ${fmt(point.value)}`}</title>
              </rect>
            ))
          : [
              <polyline key="line" className="nl-chart-line" points={data.map((point, index) => `${x(index)},${y(point.value)}`).join(' ')} />,
              ...data.map((point, index) => (
                <circle key={index} className="nl-chart-point" cx={x(index)} cy={y(point.value)} r={3.5}>
                  <title>{`${point.label}: ${fmt(point.value)}`}</title>
                </circle>
              )),
            ]}
        {data.map((point, index) =>
          index % labelEvery === 0 ? (
            <text key={`label-${index}`} className="nl-chart-tick" x={x(index)} y={HEIGHT - PAD.bottom + 16} textAnchor="middle">
              {point.label.length > 10 ? `${point.label.slice(0, 9)}…` : point.label}
            </text>
          ) : null,
        )}
      </svg>
      <table className="nl-sr-only">
        <thead>
          <tr>
            <th>Label</th>
            <th>{valueLabel ?? 'Value'}</th>
          </tr>
        </thead>
        <tbody>
          {data.map((point, index) => (
            <tr key={index}>
              <td>{point.label}</td>
              <td>{fmt(point.value)}</td>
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
  const [a, b] = [before.split('\n'), after.split('\n')];
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) lengths[i]![j] = a[i] === b[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
  const lines: DiffLine[] = [];
  let [i, j] = [0, 0];
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) lines.push({ kind: 'removed', text: a[i++]! });
    else lines.push({ kind: 'added', text: b[j++]! });
  }
  while (i < a.length) lines.push({ kind: 'removed', text: a[i++]! });
  while (j < b.length) lines.push({ kind: 'added', text: b[j++]! });
  return lines;
}
const MARK = { same: ' ', added: '+', removed: '-' } as const;

/** A corrected query as a before/after diff. */
export function CodeDiff({ title, language, before, after }: CodeDiffProps) {
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  const count = (kind: DiffLine['kind']) => lines.filter((line) => line.kind === kind).length;
  return (
    <Surface kind="code-diff" label={title ?? 'Changes'}>
      <div className="nl-header">
        <p className="nl-title">{title ?? 'Changes'}</p>
        <span className="nl-count">
          <span className="nl-good">+{count('added')}</span> <span className="nl-bad">−{count('removed')}</span>
        </span>
      </div>
      <pre className="nl-diff" data-language={language}>
        {lines.map((line, index) => (
          <div key={index} className={`nl-diff-line nl-diff-${line.kind}`}>
            <span className="nl-diff-mark" aria-hidden="true">
              {MARK[line.kind]}
            </span>
            <span className="nl-sr-only">{line.kind === 'same' ? '' : line.kind === 'added' ? 'Added: ' : 'Removed: '}</span>
            {line.text || ' '}
          </div>
        ))}
      </pre>
    </Surface>
  );
}

// ── Pages ────────────────────────────────────────────────────────────────

/** A page in a sandboxed iframe, with its revisions and a download. */
function PageViewer({ id, revision }: { id: string; revision: number }) {
  const [current, setCurrent] = useState(revision);
  const [meta, setMeta] = useState<{ name: string; revisions: number }>();
  useEffect(() => {
    fetch(`/api/artifacts/${id}`)
      .then((r) => (r.ok ? r.json() : undefined))
      .then(setMeta, () => undefined);
  }, [id]);
  const latest = Math.max(meta?.revisions ?? 0, current);
  const url = `/api/artifacts/${id}/${current}`;
  return (
    <section className="nl-surface nl-artifact" aria-label={meta?.name ?? 'Page'}>
      <div className="nl-header">
        <p className="nl-title">{meta?.name ?? 'Page'}</p>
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
          <a className="nl-button" href={url} download={`${(meta?.name ?? 'page').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-revision-${current}.html`}>
            Download
          </a>
        </div>
      </div>
      {/* No allow-same-origin: the page runs in an opaque origin, and the
          server's CSP blocks every network request. */}
      <iframe key={url} src={url} title={meta?.name ?? 'Page'} sandbox="allow-scripts" className="nl-artifact-frame" style={{ width: '100%', height: 'min(76dvh, 860px)', border: 0 }} />
    </section>
  );
}

/** A native modal: focus stays inside, Escape and the backdrop close it. */
function PageDialog({ open, onClose, label, children }: { open: boolean; onClose: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (open && dialog && !dialog.open) dialog.showModal();
    if (!open && dialog?.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} className="nl-artifact-dialog" aria-label={label} onClose={onClose} onClick={(event) => event.target === event.currentTarget && onClose()}>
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

/** A page tool's card: a lit card with the page's name and revision that
 * opens it, or why it failed. */
export function PageCard({ output }: { output: PageResult }) {
  const [open, setOpen] = useState(false);
  const { ref, style } = useSpotlight<HTMLButtonElement>();
  if (!output.success || !output.artifactId) {
    return (
      <div className="nl-surface nl-invalid" role="note">
        {output.message?.replace(/ Tell the learner.*$/, '') ?? "The page couldn't be made."}
      </div>
    );
  }
  const name = output.name ?? 'Page';
  const revision = output.revision ?? 1;
  return (
    <>
      <button ref={ref} style={style} type="button" className="nl-artifact-card nl-spotlight" onClick={() => setOpen(true)} aria-label={`Open ${name}, revision ${revision}`}>
        <Glow />
        <span className="nl-icon-tile nl-tone-accent">
          <Icon name="sparkle" className="nl-icon-md" />
        </span>
        <span className="nl-artifact-card-text">
          <span className="nl-artifact-card-name">{name}</span>
          <span className="nl-artifact-card-meta">Interactive artifact · Revision {revision}</span>
        </span>
        <Icon name="chevron-right" className="nl-artifact-card-chevron" />
      </button>
      <PageDialog open={open} onClose={() => setOpen(false)} label={name}>
        <PageViewer id={output.artifactId} revision={revision} />
      </PageDialog>
    </>
  );
}
