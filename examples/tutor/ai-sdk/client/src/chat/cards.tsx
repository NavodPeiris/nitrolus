import { useMemo, useState } from 'react';
import type { Chart as ChartProps, CodeDiff as CodeDiffProps, DataTable as DataTableProps, LinkList as LinkListProps, Plan as PlanProps, Stats as StatsProps } from '@server/assistant/schemas';
import { Surface } from './spotlight';

/*
 * The result cards, drawn from each tool's output with the reference's
 * markup and class names.
 */

const show = (value: string | number | boolean | null | undefined) =>
  value === null || value === undefined || value === '' ? '—' : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value);

/** A sortable table, e.g. query results. */
export function DataTable({ caption, columns, rows }: DataTableProps) {
  const [sort, setSort] = useState<{ key: string; up: boolean } | null>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    return [...rows].sort((a, b) => {
      const left = a[sort.key];
      const right = b[sort.key];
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
              {columns.map((column, c) => {
                const active = sort?.key === column.key;
                return (
                  <th key={c} scope="col" data-align="left" aria-sort={active ? (sort.up ? 'ascending' : 'descending') : 'none'}>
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
                {columns.map((column, c) => (
                  <td key={c} data-align="left">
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

const STATUS = { pending: 'Not started', 'in-progress': 'In progress', completed: 'Done', cancelled: 'Skipped' } as const;

/** A checklist, e.g. a study plan or the order clauses run in. */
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
            <span className="nl-sr-only">{STATUS[todo.status]}</span>
          </li>
        ))}
      </ol>
    </Surface>
  );
}

/** Links with a title and context. */
export function LinkList({ title, items }: LinkListProps) {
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
              {item.meta && <span className="nl-link-meta">{item.meta}</span>}
            </span>
          </li>
        ))}
      </ul>
    </Surface>
  );
}

/** Key figures, e.g. progress. */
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

const W = 600;
const H = 240;
const PAD = { top: 12, right: 12, bottom: 36, left: 48 };
/** Round axis steps: 1, 2 or 5 times a power of ten. */
function niceStep(range: number, ticks: number) {
  const raw = range / ticks || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

/** A bar or line chart of one series, as SVG. */
export function Chart({ title, kind, valueLabel, data }: ChartProps) {
  const values = data.map((point) => point.value);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const step = niceStep(max - min, 4);
  const low = Math.floor(min / step) * step;
  const high = Math.max(step, Math.ceil(max / step) * step);
  const ticks = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + i * step);
  const plotH = H - PAD.top - PAD.bottom;
  const y = (value: number) => PAD.top + plotH - ((value - low) / (high - low)) * plotH;
  const band = (W - PAD.left - PAD.right) / data.length;
  const x = (index: number) => PAD.left + band * index + band / 2;
  const every = Math.ceil(data.length / 12);
  const fmt = (value: number) => value.toLocaleString();
  return (
    <Surface kind="chart" label={title ?? valueLabel ?? 'Chart'}>
      {title && <p className="nl-title">{title}</p>}
      <svg className="nl-chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title ?? valueLabel ?? 'Chart'}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="nl-chart-grid" x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text className="nl-chart-tick" x={PAD.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {fmt(tick)}
            </text>
          </g>
        ))}
        {kind === 'bar'
          ? data.map((point, i) => (
              <rect key={i} className="nl-chart-bar" x={x(i) - band * 0.3} width={band * 0.6} y={Math.min(y(point.value), y(0))} height={Math.abs(y(point.value) - y(0))}>
                <title>{`${point.label}: ${fmt(point.value)}`}</title>
              </rect>
            ))
          : [
              <polyline key="line" className="nl-chart-line" points={data.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')} />,
              ...data.map((point, i) => (
                <circle key={i} className="nl-chart-point" cx={x(i)} cy={y(point.value)} r={3.5}>
                  <title>{`${point.label}: ${fmt(point.value)}`}</title>
                </circle>
              )),
            ]}
        {data.map((point, i) =>
          i % every === 0 ? (
            <text key={`l${i}`} className="nl-chart-tick" x={x(i)} y={H - PAD.bottom + 16} textAnchor="middle">
              {point.label.length > 10 ? `${point.label.slice(0, 9)}…` : point.label}
            </text>
          ) : null,
        )}
      </svg>
      <table className="nl-sr-only">
        <tbody>
          {data.map((point, i) => (
            <tr key={i}>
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
  const a = before.split('\n');
  const b = after.split('\n');
  const len = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) len[i]![j] = a[i] === b[j] ? len[i + 1]![j + 1]! + 1 : Math.max(len[i + 1]![j]!, len[i]![j + 1]!);
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (len[i + 1]![j]! >= len[i]![j + 1]!) lines.push({ kind: 'removed', text: a[i++]! });
    else lines.push({ kind: 'added', text: b[j++]! });
  }
  while (i < a.length) lines.push({ kind: 'removed', text: a[i++]! });
  while (j < b.length) lines.push({ kind: 'added', text: b[j++]! });
  return lines;
}
const MARK = { same: ' ', added: '+', removed: '-' } as const;

/** A corrected query, before and after. */
export function CodeDiff({ title, language, before, after }: CodeDiffProps) {
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  const added = lines.filter((l) => l.kind === 'added').length;
  const removed = lines.filter((l) => l.kind === 'removed').length;
  return (
    <Surface kind="code-diff" label={title ?? 'Changes'}>
      <div className="nl-header">
        <p className="nl-title">{title ?? 'Changes'}</p>
        <span className="nl-count">
          <span className="nl-good">+{added}</span> <span className="nl-bad">−{removed}</span>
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

/** While the model is still writing a card's input. */
export const Pending = ({ kind }: { kind: string }) => (
  <div className={`nl-surface nl-pending nl-${kind}`} aria-busy="true">
    <span className="nl-skeleton" />
    <span className="nl-skeleton nl-skeleton-short" />
  </div>
);
