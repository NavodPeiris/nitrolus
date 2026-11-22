import { useMemo, useState } from 'react';
import { Card, Chip } from './card.js';
import { KitIcon, usePart } from './kit.js';

export type TableColumnType = 'text' | 'mono' | 'number' | 'percent' | 'badge';
export type TableTone = 'neutral' | 'success' | 'warning' | 'error' | 'info';
export interface TableCell {
  value: string | number | null;
  detail?: string;
  tone?: TableTone;
}
export interface TableColumn {
  label: string;
  type?: TableColumnType;
}
export interface TableData {
  title: string;
  caption?: string;
  columns: TableColumn[];
  rows: { cells: TableCell[] }[];
}

const COLUMN_TYPES = new Set<TableColumnType>(['text', 'mono', 'number', 'percent', 'badge']);
const TONES = new Set<TableTone>(['neutral', 'success', 'warning', 'error', 'info']);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const asString = (value: unknown) => (typeof value === 'string' ? value : undefined);

/**
 * A table from a tool call's input or output, read defensively: while the
 * model streams the arguments any field, row or cell can be missing or
 * half-written. Every row gets one cell per column. Undefined until there is
 * a column to show.
 */
export function readTable(raw: unknown): TableData | undefined {
  if (!isRecord(raw)) return undefined;
  const columns = Array.isArray(raw.columns)
    ? raw.columns.flatMap((column): TableColumn[] => {
        if (!isRecord(column)) return [];
        const label = asString(column.label);
        if (label === undefined) return [];
        const type = column.type as TableColumnType;
        return [{ label, type: COLUMN_TYPES.has(type) ? type : undefined }];
      })
    : [];
  if (!columns.length) return undefined;
  const rows = Array.isArray(raw.rows)
    ? raw.rows.flatMap((row) => {
        const cells: unknown = isRecord(row) ? row.cells : undefined;
        if (!Array.isArray(cells)) return [];
        return [
          {
            cells: columns.map((_, i): TableCell => {
              const cell = cells[i];
              if (!isRecord(cell)) return { value: null };
              const tone = cell.tone as TableTone;
              return {
                value: typeof cell.value === 'string' || typeof cell.value === 'number' ? cell.value : null,
                detail: asString(cell.detail),
                tone: TONES.has(tone) ? tone : undefined,
              };
            }),
          },
        ];
      })
    : [];
  return { title: asString(raw.title) ?? '', caption: asString(raw.caption), columns, rows };
}

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const percentFormat = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });

/** A cell's value as shown: numbers grouped ("38,800"), fractions as
 * percentages ("83%"), an empty value as a dash. */
export function formatCell(value: TableCell['value'], type: TableColumnType = 'text'): string {
  if (value === null || value === '') return '—';
  if (typeof value === 'number') return type === 'percent' ? percentFormat.format(value) : numberFormat.format(value);
  return value;
}

/** Numbers and percentages line up on the right, like the digits they are. */
export const isNumericColumn = (type?: TableColumnType) => type === 'number' || type === 'percent';

export interface TableSort {
  column: number;
  direction: 'ascending' | 'descending';
}

const collator = new Intl.Collator('en', { numeric: true });

/** Rows ordered by one column, empty values last; a copy, so the model's
 * order stays as it was. */
export function sortRows<ROW extends { cells: TableCell[] }>(rows: ROW[], { column, direction }: TableSort): ROW[] {
  const sign = direction === 'ascending' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a.cells[column]?.value ?? null;
    const y = b.cells[column]?.value ?? null;
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * sign;
    return collator.compare(String(x), String(y)) * sign;
  });
}

/** Tab-separated, so it pastes into a spreadsheet as cells. */
export function tableToTsv({ columns, rows }: TableData): string {
  const clean = (text: string) => text.replace(/[\t\n\r]+/g, ' ');
  return [
    columns.map((column) => clean(column.label)),
    ...rows.map((row) => row.cells.map((cell, i) => (cell.value === null ? '' : clean(formatCell(cell.value, columns[i]?.type))))),
  ]
    .map((line) => line.join('\t'))
    .join('\n');
}

/** Unsorted, then ascending, then descending, then the model's order. */
function nextSort(sort: TableSort | undefined, column: number): TableSort | undefined {
  if (sort?.column !== column) return { column, direction: 'ascending' };
  return sort.direction === 'ascending' ? { column, direction: 'descending' } : undefined;
}

function Cell({ cell, type }: { cell: TableCell; type?: TableColumnType }) {
  const text = formatCell(cell.value, type);
  const empty = cell.value === null || cell.value === '';
  return (
    <>
      {type === 'badge' && !empty ? (
        <Chip tone={cell.tone ?? 'neutral'}>{text}</Chip>
      ) : (
        <span
          className={[
            'nl-table-value',
            empty ? 'nl-table-empty' : `nl-tone-text-${cell.tone ?? 'neutral'}`,
            type === 'mono' && 'nl-table-mono',
            isNumericColumn(type) && 'nl-table-number',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {text}
        </span>
      )}
      {cell.detail && <span className="nl-table-detail">{cell.detail}</span>}
    </>
  );
}

export interface ResultTableLabels {
  copy: string;
  copied: string;
  copyTitle: string;
  noRows: string;
  showFewer: string;
  showAll: (rows: number) => string;
}

const DEFAULT_LABELS: ResultTableLabels = {
  copy: 'Copy table',
  copied: 'Copied',
  copyTitle: 'Copy as spreadsheet cells',
  noRows: 'No rows.',
  showFewer: 'Show fewer',
  showAll: (rows) => `Show all ${rows} rows`,
};

/**
 * Data shown as a table in a card: a heading, then rows under column headers
 * that sort on click. Long tables show their first rows and expand. While
 * the model is still writing it (`streaming`), rows appear as they arrive
 * and a placeholder row marks that more are coming.
 */
export function ResultTable({
  table,
  streaming = false,
  collapsedRows = 8,
  labels,
}: {
  table: TableData;
  streaming?: boolean;
  /** Rows shown before "Show all". */
  collapsedRows?: number;
  labels?: Partial<ResultTableLabels>;
}) {
  const text = { ...DEFAULT_LABELS, ...labels };
  const part = usePart();
  const [sort, setSort] = useState<TableSort>();
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const { title, caption, columns } = table;
  // Keyed by their place in the model's order, which sorting doesn't change.
  const rows = useMemo(() => {
    const keyed = table.rows.map((row, key) => ({ ...row, key }));
    return sort && !streaming ? sortRows(keyed, sort) : keyed;
  }, [table.rows, sort, streaming]);
  const collapsible = rows.length > collapsedRows;
  const shown = collapsible && !expanded ? rows.slice(0, collapsedRows) : rows;
  const copy = () => {
    void navigator.clipboard.writeText(tableToTsv(table)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <Card className={part('table', 'nl-result-table')}>
      <div className="nl-result-table-head">
        <div className="nl-result-table-heading">
          {title ? <h3 className="nl-result-table-title">{title}</h3> : <div className="nl-skeleton-bar nl-skeleton-title" />}
          {caption && <p className="nl-result-table-caption">{caption}</p>}
        </div>
        {!streaming && (
          <button type="button" onClick={copy} aria-label={copied ? text.copied : text.copy} title={text.copyTitle} className="nl-icon-button">
            <KitIcon name={copied ? 'check' : 'copy'} className="nl-icon-sm" />
          </button>
        )}
      </div>
      <div className="nl-result-table-scroll">
        <table className="nl-result-table-grid">
          {title && <caption className="nl-sr-only">{title}</caption>}
          <thead>
            <tr>
              {columns.map((column, i) => {
                const numeric = isNumericColumn(column.type);
                const sorted = sort?.column === i ? sort.direction : undefined;
                return (
                  <th key={i} scope="col" aria-sort={sorted ?? 'none'} data-numeric={numeric || undefined}>
                    <button
                      type="button"
                      disabled={streaming}
                      onClick={() => setSort((current) => nextSort(current, i))}
                      className="nl-sort-button"
                      data-sorted={sorted}
                    >
                      {column.label}
                      <KitIcon name="chevron-down" className="nl-sort-icon" />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.key} className={part('table.row', streaming && 'nl-enter')}>
                {row.cells.map((cell, i) => {
                  const type = columns[i]?.type;
                  return (
                    <td key={i} data-type={type ?? 'text'} data-numeric={isNumericColumn(type) || undefined}>
                      <Cell cell={cell} type={type} />
                    </td>
                  );
                })}
              </tr>
            ))}
            {streaming && shown.length === rows.length && (
              <tr aria-hidden>
                <td colSpan={columns.length}>
                  <div className="nl-skeleton-bar nl-skeleton-row" />
                </td>
              </tr>
            )}
            {!streaming && rows.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="nl-table-empty-row">
                  {text.noRows}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {collapsible && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)} className="nl-result-table-toggle">
          {expanded ? text.showFewer : text.showAll(rows.length)}
          <KitIcon name="chevron-down" className="nl-toggle-icon" />
        </button>
      )}
    </Card>
  );
}
