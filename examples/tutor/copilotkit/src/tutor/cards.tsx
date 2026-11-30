import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from './icons';

// ── The pointer spotlight every card shares ──────────────────────────────

const lit = new Set<HTMLElement>();
let pointer: { x: number; y: number } | undefined;
let frame = 0;
const paint = () => {
  frame = 0;
  if (!pointer) return;
  const across = (pointer.x / window.innerWidth).toFixed(3);
  for (const [card, rect] of [...lit].map((card) => [card, card.getBoundingClientRect()] as const)) {
    card.style.setProperty('--nl-spot-x', `${pointer.x - rect.left}px`);
    card.style.setProperty('--nl-spot-y', `${pointer.y - rect.top}px`);
    card.style.setProperty('--nl-spot-xp', across);
  }
};
const schedule = () => void (frame ||= requestAnimationFrame(paint));
const follow = (event: PointerEvent) => {
  pointer = { x: event.clientX, y: event.clientY };
  schedule();
};

/** Lights an element with the pointer spotlight (purple glow). */
export function useSpotlight<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (!lit.size) {
      document.addEventListener('pointermove', follow, { passive: true });
      document.addEventListener('scroll', schedule, { passive: true, capture: true });
    }
    lit.add(element);
    schedule();
    return () => {
      lit.delete(element);
      if (lit.size) return;
      document.removeEventListener('pointermove', follow);
      document.removeEventListener('scroll', schedule, { capture: true });
    };
  }, []);
  return { ref, style: { '--nl-spot-hue-base': 280, '--nl-spot-hue-spread': 300 } as CSSProperties };
}

const Glow = () => <span aria-hidden="true" className="nl-spotlight-glow" />;

/** A titled, lit card. */
export function Surface({ kind, label, className, children }: { kind: string; label?: string; className?: string; children: ReactNode }) {
  const { ref, style } = useSpotlight<HTMLElement>();
  return (
    <section ref={ref} style={style} className={['nl-surface nl-spotlight', `nl-${kind}`, className].filter(Boolean).join(' ')} aria-label={label}>
      <Glow />
      {children}
    </section>
  );
}

/** A lit frame for the question cards. */
export function LitCard({ className, children }: { className: string; children: ReactNode }) {
  const { ref, style } = useSpotlight<HTMLDivElement>();
  return (
    <div ref={ref} style={style} className={`nl-spotlight ${className}`}>
      <Glow />
      {children}
    </div>
  );
}

export const Pending = ({ kind }: { kind: string }) => (
  <div className={`nl-surface nl-pending nl-${kind}`} aria-busy="true">
    <span className="nl-skeleton" />
    <span className="nl-skeleton nl-skeleton-short" />
  </div>
);

export const Failed = ({ kind, text }: { kind: string; text: string }) => (
  <div className={`nl-surface nl-invalid nl-${kind}`} role="note">
    {text}
  </div>
);

// ── The cards ────────────────────────────────────────────────────────────

type Cell = string | number | boolean | null;
const show = (value: Cell | undefined) => (value === null || value === undefined || value === '' ? '—' : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value));

export interface DataTableProps {
  caption?: string;
  columns: { key: string; label: string }[];
  rows: Record<string, Cell>[];
}

/** Query results with sortable columns. */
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
                    <button
                      type="button"
                      className="nl-sort"
                      onClick={() => setSort(active ? { key: column.key, up: !sort.up } : { key: column.key, up: true })}
                    >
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
export interface PlanProps {
  title: string;
  description?: string;
  todos: { id: string; label: string; description?: string; status?: keyof typeof STATUS_TEXT; href?: string }[];
}

/** A checklist: the query order, a study plan. */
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
          <li key={todo.id} className="nl-todo" data-status={todo.status ?? 'pending'}>
            <span className="nl-todo-mark" aria-hidden="true" />
            <span className="nl-todo-text">
              {todo.href ? (
                <a href={todo.href} className="nl-todo-label">
                  {todo.label}
                </a>
              ) : (
                <span className="nl-todo-label">{todo.label}</span>
              )}
              {todo.description && <span className="nl-todo-description">{todo.description}</span>}
            </span>
            <span className="nl-sr-only">{STATUS_TEXT[todo.status ?? 'pending']}</span>
          </li>
        ))}
      </ol>
    </Surface>
  );
}

export interface LinkListProps {
  title?: string;
  items: { href: string; title: string; meta?: string; description?: string }[];
}

/** Reading from the fixed list. */
export function LinkList({ title, items }: LinkListProps) {
  return (
    <Surface kind="link-list" label={title ?? 'Links'}>
      {title && <p className="nl-title">{title}</p>}
      <ul className="nl-links">
        {items.map((item, index) => (
          <li key={`${item.href}-${index}`} className="nl-link">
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

export interface StatsProps {
  title?: string;
  stats: { key: string; label: string; value: string | number }[];
}

/** The learner's progress. */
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

export interface ChartProps {
  title?: string;
  kind?: 'bar' | 'line';
  valueLabel?: string;
  data: { label: string; value: number }[];
}

/** One series as an SVG bar or line chart. */
export function Chart({ title, kind = 'bar', valueLabel, data }: ChartProps) {
  const values = data.map((point) => point.value);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const step = niceStep(max - min, 4);
  const low = Math.floor(min / step) * step;
  const high = Math.max(step, Math.ceil(max / step) * step);
  const ticks = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + i * step);
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const y = (value: number) => PAD.top + plotHeight - ((value - low) / (high - low)) * plotHeight;
  const band = plotWidth / data.length;
  const x = (index: number) => PAD.left + band * index + band / 2;
  const every = Math.ceil(data.length / 12);
  const name = title ?? valueLabel ?? 'Chart';
  return (
    <Surface kind="chart" label={name}>
      {title && <p className="nl-title">{title}</p>}
      <svg className="nl-chart-svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={name}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="nl-chart-grid" x1={PAD.left} x2={WIDTH - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text className="nl-chart-tick" x={PAD.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {tick.toLocaleString()}
            </text>
          </g>
        ))}
        {kind === 'bar' ? (
          data.map((point, index) => (
            <rect
              key={index}
              className="nl-chart-bar"
              x={x(index) - band * 0.3}
              width={band * 0.6}
              y={Math.min(y(point.value), y(0))}
              height={Math.abs(y(point.value) - y(0))}
            >
              <title>{`${point.label}: ${point.value}`}</title>
            </rect>
          ))
        ) : (
          <>
            <polyline className="nl-chart-line" points={data.map((point, index) => `${x(index)},${y(point.value)}`).join(' ')} />
            {data.map((point, index) => (
              <circle key={index} className="nl-chart-point" cx={x(index)} cy={y(point.value)} r={3.5}>
                <title>{`${point.label}: ${point.value}`}</title>
              </circle>
            ))}
          </>
        )}
        {data.map((point, index) =>
          index % every === 0 ? (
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
              <td>{point.value}</td>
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
  const lengths = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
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

export interface CodeDiffProps {
  title?: string;
  language?: string;
  before: string;
  after: string;
}

/** The learner's query and the fix, line by line. */
export function CodeDiff({ title, language, before, after }: CodeDiffProps) {
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  return (
    <Surface kind="code-diff" label={title ?? 'Changes'}>
      <div className="nl-header">
        <p className="nl-title">{title ?? 'Changes'}</p>
        <span className="nl-count">
          <span className="nl-good">+{lines.filter((line) => line.kind === 'added').length}</span>{' '}
          <span className="nl-bad">−{lines.filter((line) => line.kind === 'removed').length}</span>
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

export interface PageOutput {
  success: boolean;
  artifactId?: string;
  revision?: number;
  name?: string;
  message?: string;
}

/** A page: a lit card that opens it in a modal dialog, in a sandboxed iframe. */
export function ArtifactCard({ output }: { output: PageOutput }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const { ref, style } = useSpotlight<HTMLButtonElement>();
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);
  if (!output.success || !output.artifactId) return <Failed kind="artifact" text={output.message ?? "The page couldn't be made."} />;
  const name = output.name ?? 'Page';
  const revision = output.revision ?? 1;
  return (
    <>
      <button
        ref={ref}
        style={style}
        type="button"
        className="nl-artifact-card nl-spotlight"
        onClick={() => setOpen(true)}
        aria-label={`Open ${name}, revision ${revision}`}
      >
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
      <dialog
        ref={dialog}
        className="nl-artifact-dialog"
        aria-label={name}
        onClose={() => setOpen(false)}
        onClick={(event) => event.target === event.currentTarget && setOpen(false)}
      >
        {open && (
          <div className="nl-artifact-dialog-body">
            <button type="button" className="nl-artifact-dialog-close" aria-label="Close" onClick={() => setOpen(false)}>
              <Icon name="close" className="nl-icon-sm" />
            </button>
            <section className="nl-surface nl-artifact" aria-label={name}>
              <div className="nl-header">
                <p className="nl-title">{name}</p>
                <span className="nl-count">Revision {revision}</span>
              </div>
              <iframe
                title={name}
                src={`/api/artifacts/${output.artifactId}/${revision}`}
                sandbox="allow-scripts"
                style={{ width: '100%', height: 'min(76dvh, 860px)', border: 0, borderRadius: '0.75rem' }}
              />
            </section>
          </div>
        )}
      </dialog>
    </>
  );
}
