import { useMemo, useState } from 'react';
import type * as z from 'zod';
import type {
  dataTableSchema,
  linkListSchema,
  planSchema,
  statsSchema,
} from '../builtins/schemas.js';
import { formatValue, isNumericFormat } from './format.js';
import { Surface, cx } from './shared.js';

type Plan = z.infer<typeof planSchema>;
type LinkList = z.infer<typeof linkListSchema>;
type DataTable = z.infer<typeof dataTableSchema>;
type Stats = z.infer<typeof statsSchema>;

const STATUS_TEXT = {
  pending: 'Not started',
  'in-progress': 'In progress',
  completed: 'Done',
  cancelled: 'Skipped',
} as const;

/** A checklist of steps with their status, e.g. a study plan. */
export function Plan({ title, description, todos }: Plan) {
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
              {todo.href ? (
                <a href={todo.href} className="nl-todo-label">
                  {todo.label}
                </a>
              ) : (
                <span className="nl-todo-label">{todo.label}</span>
              )}
              {todo.description && (
                <span className="nl-todo-description">{todo.description}</span>
              )}
            </span>
            <span className="nl-sr-only">{STATUS_TEXT[todo.status]}</span>
          </li>
        ))}
      </ol>
    </Surface>
  );
}

const isExternal = (href: string) => /^https?:\/\//.test(href);

/** Links with a title and context, e.g. recommended lessons or sources. */
export function LinkList({ title, items, emptyMessage }: LinkList) {
  return (
    <Surface kind="link-list" label={title ?? 'Links'}>
      {title && <p className="nl-title">{title}</p>}
      {items.length === 0 ? (
        <p className="nl-description">{emptyMessage ?? 'Nothing found.'}</p>
      ) : (
        <ul className="nl-links">
          {items.map((item, index) => (
            <li key={item.id ?? `${item.href}-${index}`} className="nl-link">
              {item.image && <img className="nl-link-image" src={item.image} alt="" />}
              <span className="nl-link-text">
                <a
                  href={item.href}
                  className="nl-link-title"
                  {...(isExternal(item.href) && { target: '_blank', rel: 'noopener noreferrer' })}
                >
                  {item.title}
                </a>
                {item.description && <span className="nl-link-description">{item.description}</span>}
                {item.meta && <span className="nl-link-meta">{item.meta}</span>}
              </span>
              {item.badge && <span className="nl-badge">{item.badge}</span>}
            </li>
          ))}
        </ul>
      )}
    </Surface>
  );
}

/** A table with formatted, sortable columns, e.g. query results. */
export function DataTable({ caption, columns, rows, maxRows }: DataTable) {
  const [sort, setSort] = useState<{ key: string; up: boolean } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const direction = sort.up ? 1 : -1;
    return [...rows].sort((a, b) => {
      const left = a[sort.key];
      const right = b[sort.key];
      if (left === right) return 0;
      if (left === null || left === undefined) return 1;
      if (right === null || right === undefined) return -1;
      return (left < right ? -1 : 1) * direction;
    });
  }, [rows, sort]);
  const visible = showAll || !maxRows ? sorted : sorted.slice(0, maxRows);

  return (
    <Surface kind="data-table" label={caption ?? 'Table'}>
      <div className="nl-table-scroll">
        <table className="nl-table">
          {caption && <caption>{caption}</caption>}
          <thead>
            <tr>
              {columns.map((column) => {
                const align = column.align ?? (isNumericFormat(column.format) ? 'right' : 'left');
                const active = sort?.key === column.key;
                return (
                  <th
                    key={column.key}
                    scope="col"
                    data-align={align}
                    aria-sort={active ? (sort.up ? 'ascending' : 'descending') : 'none'}
                  >
                    <button
                      type="button"
                      className="nl-sort"
                      onClick={() =>
                        setSort(active ? { key: column.key, up: !sort.up } : { key: column.key, up: true })
                      }
                    >
                      {column.label}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, index) => (
              <tr key={index}>
                {columns.map((column) => (
                  <td
                    key={column.key}
                    data-align={column.align ?? (isNumericFormat(column.format) ? 'right' : 'left')}
                  >
                    {formatValue(row[column.key], column.format)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {maxRows && rows.length > maxRows && (
        <div className="nl-actions">
          <button type="button" className="nl-button" onClick={() => setShowAll((value) => !value)}>
            {showAll ? 'Show fewer' : `Show all ${rows.length} rows`}
          </button>
        </div>
      )}
    </Surface>
  );
}

/** Key figures with optional change, e.g. rubric scores or usage. */
export function Stats({ title, stats }: Stats) {
  return (
    <Surface kind="stats" label={title ?? 'Stats'}>
      {title && <p className="nl-title">{title}</p>}
      <dl className="nl-stats">
        {stats.map((stat) => {
          const good = stat.diff && (stat.diff.value >= 0) === (stat.diff.upIsPositive ?? true);
          return (
            <div key={stat.key} className="nl-stat">
              <dt className="nl-stat-label">{stat.label}</dt>
              <dd className="nl-stat-value">
                {typeof stat.value === 'number' ? formatValue(stat.value, stat.format) : stat.value}
              </dd>
              {stat.diff && (
                <dd className={cx('nl-stat-diff', good ? 'nl-good' : 'nl-bad')}>
                  {stat.diff.value > 0 ? '+' : ''}
                  {formatValue(stat.diff.value, stat.format)}
                  {stat.diff.label && ` ${stat.diff.label}`}
                </dd>
              )}
              {stat.description && <dd className="nl-stat-description">{stat.description}</dd>}
            </div>
          );
        })}
      </dl>
    </Surface>
  );
}
