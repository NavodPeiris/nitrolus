import { describe, expect, it } from 'vitest';
import { formatCell, readTable, sortRows, tableToTsv, type TableData } from './table.js';

const PLANES: TableData = {
  title: 'Nearby planes',
  columns: [
    { label: 'Flight', type: 'mono' },
    { label: 'Alt (ft)', type: 'number' },
    { label: 'Status', type: 'badge' },
  ],
  rows: [
    {
      cells: [
        { value: 'SWA2920', detail: 'Boeing 737-800' },
        { value: 38800 },
        { value: 'Cruising', tone: 'success' },
      ],
    },
    {
      cells: [
        { value: 'SKW3312', detail: 'Embraer 175' },
        { value: 32300 },
        { value: 'Descending', tone: 'warning' },
      ],
    },
    {
      cells: [{ value: 'QXE2268' }, { value: null }, { value: 'Climbing' }],
    },
  ],
};

describe('tableData', () => {
  it('reads a half-streamed table, padding rows to the columns', () => {
    const table = readTable({
      title: 'Nearby',
      columns: [{ label: 'Flight' }, { label: 'Alt', type: 'number' }, {}],
      rows: [{ cells: [{ value: 'SWA2920' }] }, { cells: 'garbage' }],
    });

    expect(table?.columns.map((c) => c.label)).toEqual(['Flight', 'Alt']);
    expect(table?.rows).toEqual([
      { cells: [{ value: 'SWA2920' }, { value: null }] },
    ]);
  });

  it('has nothing to show before a column arrives', () => {
    expect(readTable({ title: 'Nearby' })).toBeUndefined();
    expect(readTable(undefined)).toBeUndefined();
  });

  it('groups numbers, shows fractions as percents, and dashes empties', () => {
    expect(formatCell(38800, 'number')).toBe('38,800');
    expect(formatCell(0.834, 'percent')).toBe('83.4%');
    expect(formatCell(null)).toBe('—');
  });

  it('sorts numbers by value, with empty values last either way', () => {
    const altitudes = (direction: 'ascending' | 'descending') =>
      sortRows(PLANES.rows, { column: 1, direction }).map(
        (row) => row.cells[1]?.value,
      );

    expect(altitudes('ascending')).toEqual([32300, 38800, null]);
    expect(altitudes('descending')).toEqual([38800, 32300, null]);
  });

  it('copies as tab-separated cells', () => {
    expect(tableToTsv(PLANES).split('\n')[1]).toBe('SWA2920\t38,800\tCruising');
  });
});

