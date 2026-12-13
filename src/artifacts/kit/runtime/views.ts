/** DOM views for scene objects. Built only with DOM methods and textContent. */
import type { CodeObject, DistObject, StageObject, TableObject, Tone } from '../core/scene.js';
import { expectedCounts } from '../core/dist.js';
import { columnLetter } from '../core/expr.js';
import { tokenize } from './tokens.js';
import { names, themeVar } from './names.js';
import { formatCell, type Cell, type Table } from '../core/sql.js';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const TONE_LABEL: Record<Tone, string> = {
  left: 'left side',
  right: 'right side',
  both: 'matched',
  drop: 'removed',
  warn: 'attention',
  accent: 'highlighted',
};
const TONE_CLASSES = ['left', 'right', 'both', 'drop', 'warn', 'accent'].map((t) => `nlk-tone-${t}`);
export const clearTone = (node: Element) => node.classList.remove(...TONE_CLASSES);

export { formatCell };

export function card(title: string | undefined, extraClass = '') {
  const node = el('section', `nlk-card ${extraClass}`.trim());
  const head = el('div', 'nlk-card-title');
  if (title) head.append(el('span', 'nlk-card-name', title));
  node.append(head);
  return { node, head };
}

export class TableView {
  readonly card: HTMLElement;
  readonly count: HTMLElement;
  readonly body: HTMLElement;
  readonly notes: HTMLElement;
  /** A compute step's formula (a formula bar on a sheet); empty otherwise. */
  readonly formulaText?: HTMLElement;
  readonly evaluation?: HTMLElement;
  table?: HTMLTableElement;
  rows = new Map<string, HTMLTableRowElement>();
  data?: Table;
  readonly sheet: boolean;
  /** Rows open the Trace Inspector: the id of the hint that says so, set by `traceable`. */
  traced = '';
  /** Closes this table's open trace: its rows are about to change. */
  untrace?: () => void;

  constructor(readonly object: TableObject) {
    const title = object.alias ? `${object.title} (${object.alias})` : object.title;
    this.sheet = object.look === 'sheet';
    const { node, head } = card(title, this.sheet ? 'nlk-sheet' : '');
    this.card = node;
    this.count = el('span', 'nlk-chip');
    head.append(this.count);
    this.body = el('div', `${names.prefix}-table-wrap`);
    this.notes = el('div', 'nlk-notes');
    if (object.formula) {
      // Generated from the same expression that computes the column, so the
      // formula shown always matches the numbers.
      const bar = el('div', 'nlk-formula');
      bar.append(el('span', 'nlk-formula-label', this.sheet ? 'fx' : 'formula'));
      this.formulaText = el('code', 'nlk-formula-text', object.formula);
      this.evaluation = el('span', 'nlk-formula-eval');
      this.evaluation.setAttribute('aria-live', 'off');
      bar.append(this.formulaText, this.evaluation);
      node.append(bar);
    }
    node.append(this.body, this.notes);
    if (object.derive) this.placeholder();
    else this.render(object.data);
  }

  /** The cell of a row and column (by full column name). */
  cell(key: string, column: string) {
    return this.rows.get(key)?.querySelector<HTMLElement>(`td[data-col="${CSS.escape(column)}"]`) ?? undefined;
  }

  placeholder() {
    this.data = undefined;
    this.rows.clear();
    this.table = undefined;
    this.body.replaceChildren(el('div', 'nlk-empty', 'Not run yet'));
    this.count.textContent = '';
  }

  /** `o.region` shows as `region` unless another column also ends in `.region` (e.name vs d.name). */
  private label(name: string, columns: Table['columns']) {
    const dot = name.indexOf('.');
    if (dot < 0) return name;
    const bare = name.slice(dot + 1);
    const clashes = columns.filter((column) => column.name === bare || column.name.endsWith(`.${bare}`)).length;
    return clashes === 1 ? bare : name;
  }

  /** Renders `data`; returns the new row elements by key. */
  render(data: Table) {
    this.untrace?.();
    this.data = data;
    const table = el('table', 'nlk-table');
    const caption = el('caption', 'nlk-marker', this.object.title);
    const head = el('thead');
    if (this.sheet) {
      // Spreadsheet frame: column letters above the header row, which is row 1.
      const letters = el('tr', 'nlk-sheet-letters');
      letters.append(el('th', 'nlk-rownum'));
      data.columns.forEach((_, i) => letters.append(el('th', 'nlk-sheet-letter', columnLetter(i))));
      letters.setAttribute('aria-hidden', 'true');
      head.append(letters);
    }
    const headRow = el('tr');
    if (this.sheet) headRow.append(el('th', 'nlk-rownum', '1'));
    data.columns.forEach((column) => {
      const th = el('th', column.type === 'int' || column.type === 'number' ? 'nlk-num' : '', column.label ?? this.label(column.name, data.columns));
      th.scope = 'col';
      th.dataset.col = column.name;
      headRow.append(th);
    });
    head.append(headRow);
    const body = el('tbody');
    this.rows = new Map();
    for (const row of data.rows) body.append(this.row(data, row.key, row.cells));
    table.append(caption, head, body);
    this.table = table;
    this.body.replaceChildren(table);
    this.updateCount();
    return this.rows;
  }

  row(data: Table, key: string, cells: Cell[]) {
    const tr = el('tr');
    tr.dataset.key = key;
    if (this.traced) {
      tr.tabIndex = 0;
      tr.setAttribute('aria-describedby', this.traced);
    }
    if (this.sheet) {
      const number = el('th', 'nlk-rownum', String(this.rows.size + 2));
      number.scope = 'row';
      tr.append(number);
    }
    cells.forEach((value, i) => {
      const column = data.columns[i];
      const td = el('td', column.type === 'int' || column.type === 'number' ? 'nlk-num' : '');
      td.dataset.col = column.name;
      // Excel and Power BI show an empty cell where SQL shows NULL.
      if (value === null) {
        if (this.object.blanks) td.setAttribute('aria-label', 'blank');
        else td.append(el('span', 'nlk-null', 'NULL'));
      }
      else td.textContent = formatCell(value);
      tr.append(td);
    });
    this.rows.set(key, tr);
    return tr;
  }

  /** Appends one row to an already-rendered (possibly partial) table. */
  append(data: Table, key: string, cells: Cell[]) {
    const tbody = this.table?.tBodies[0];
    if (!tbody) return undefined;
    const tr = this.row(data, key, cells);
    tbody.append(tr);
    this.updateCount();
    return tr;
  }

  updateCount() {
    const n = this.rows.size;
    this.count.textContent = `${n} ${n === 1 ? 'row' : 'rows'}`;
  }

  tone(node: Element, tone: Tone) {
    clearTone(node);
    node.classList.add(`nlk-tone-${tone}`);
    // Tone is never color alone: screen readers get it as text.
    const target = node.tagName === 'TR' ? node.firstElementChild : node;
    target?.querySelector(':scope > .nlk-marker')?.remove();
    target?.prepend(el('span', 'nlk-marker', `${TONE_LABEL[tone]}: `));
  }

  highlightRows(keys: string[], tone: Tone) {
    for (const key of keys) {
      const row = this.rows.get(key);
      if (row) this.tone(row, tone);
    }
  }

  highlightColumns(names: string[], tone: Tone) {
    if (!this.table) return;
    for (const name of names)
      this.table.querySelectorAll(`[data-col="${CSS.escape(name)}"]`).forEach((cell) => {
        clearTone(cell);
        cell.classList.add(`nlk-tone-${tone}`);
      });
  }

  clear() {
    this.table?.querySelectorAll('[class*="nlk-tone-"]').forEach((node) => clearTone(node));
    this.table?.querySelectorAll('.nlk-marker').forEach((node) => {
      if (node.tagName !== 'CAPTION') node.remove();
    });
    this.notes.replaceChildren();
  }

  note(text: string, tone: Tone) {
    const note = el('div', `nlk-note nlk-tone-${tone}`, text);
    note.setAttribute('role', 'note');
    this.notes.append(note);
    return note;
  }
}

const LANGUAGE_LABEL: Record<CodeObject['language'], string> = { sql: 'SQL', python: 'Python', excel: 'Excel', dax: 'DAX', r: 'R', text: 'Text' };

/** Line height and top padding of a code panel, in px; the highlight bar is placed by them (kit.css). */
const CODE_LINE = 22;
const CODE_PAD = 10;

export class CodeView {
  readonly card: HTMLElement;
  readonly lines: HTMLElement[] = [];
  readonly notes: HTMLElement;
  readonly bar: HTMLElement;
  /** Lines highlighted so far: the rest are dimmed as "not run yet". */
  private readonly run = new Set<number>();

  constructor(object: CodeObject) {
    const language = LANGUAGE_LABEL[object.language];
    const { node, head } = card(object.title ?? (object.language === 'sql' ? 'Query' : object.language === 'excel' || object.language === 'dax' ? 'Formula' : 'Code'), 'nlk-code-card');
    head.append(el('span', 'nlk-chip nlk-chip-accent', language));
    this.card = node;
    const frame = el('div', 'nlk-code-frame');
    const pre = el('pre', 'nlk-code');
    pre.setAttribute('aria-label', `${language} code`);
    this.bar = el('span', 'nlk-code-bar');
    this.bar.setAttribute('aria-hidden', 'true');
    pre.append(this.bar);
    object.lines.forEach((line, i) => {
      const row = el('span', 'nlk-line');
      row.append(el('span', 'nlk-line-no', String(i + 1)));
      const code = el('span', 'nlk-line-code');
      for (const token of tokenize(line || ' ', object.language)) code.append(el('span', `nlk-tok-${token.kind}`, token.text));
      row.append(code);
      this.lines.push(row);
      pre.append(row);
    });
    frame.append(pre);
    this.notes = el('div', 'nlk-notes');
    node.append(frame, this.notes);
  }

  /** Slides the bar over the lines (the span from first to last) and lights them. */
  highlight(lines: number[], tone: Tone) {
    for (const row of this.lines) clearTone(row);
    for (const n of lines) {
      this.run.add(n);
      this.lines[n - 1]?.classList.add(`nlk-tone-${tone}`);
    }
    this.lines.forEach((row, i) => row.classList.toggle('nlk-line-dim', this.run.size > 0 && !this.run.has(i + 1)));
    const first = Math.min(...lines);
    const last = Math.max(...lines);
    this.bar.className = `nlk-code-bar nlk-tone-${tone}`;
    this.bar.style.transform = `translateY(${CODE_PAD + (first - 1) * CODE_LINE}px)`;
    this.bar.style.height = `${(last - first + 1) * CODE_LINE}px`;
    this.bar.style.opacity = '1';
  }

  clear() {
    for (const row of this.lines) clearTone(row);
    this.bar.style.opacity = '0';
    this.notes.replaceChildren();
  }

  note(text: string, tone: Tone) {
    this.notes.append(el('div', `nlk-note nlk-tone-${tone}`, text));
  }
}

/**
 * Bin edges for a sampling histogram. Binomial counts get one bin per whole
 * number (centred on it) when the domain is whole numbers; a narrowed domain
 * for sample means is fractional and gets continuous bins, as any other.
 */
export function histogramEdges(object: Pick<DistObject, 'population' | 'domain'>) {
  const [lo, hi] = object.domain;
  const discrete = object.population.kind === 'binomial' && Number.isInteger(lo) && Number.isInteger(hi);
  const bins = discrete ? Math.min(60, hi - lo + 1) : 40;
  const width = discrete ? (hi - lo + 1) / bins : (hi - lo) / bins;
  const start = discrete ? lo - 0.5 : lo;
  return Array.from({ length: bins + 1 }, (_, i) => start + i * width);
}

export class DistView {
  readonly card: HTMLElement;
  readonly bars: HTMLElement[] = [];
  readonly hist: HTMLElement;
  readonly curve: SVGSVGElement;
  readonly stats: HTMLElement;
  readonly legend: HTMLElement;
  readonly notes: HTMLElement;
  readonly edges: number[];
  counts: number[];
  values: number[] = [];
  last?: { n: number; stat: 'mean' | 'value'; repeats: number };
  outside = 0;

  constructor(readonly object: DistObject) {
    const { node } = card(object.title);
    this.card = node;
    this.edges = histogramEdges(object);
    const bins = this.edges.length - 1;
    this.counts = Array<number>(bins).fill(0);
    this.hist = el('div', 'nlk-hist');
    this.hist.setAttribute('role', 'img');
    for (let i = 0; i < bins; i++) {
      const bar = el('div', 'nlk-bar');
      this.bars.push(bar);
      this.hist.append(bar);
    }
    this.curve = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.curve.setAttribute('class', 'nlk-curve');
    this.curve.setAttribute('viewBox', '0 0 1000 1000');
    this.curve.setAttribute('preserveAspectRatio', 'none');
    this.curve.setAttribute('aria-hidden', 'true');
    this.hist.append(this.curve);
    const axis = el('div', 'nlk-axis');
    const unit = object.unit ? ` ${object.unit}` : '';
    axis.append(el('span', '', `${formatCell(Number(this.edges[0].toFixed(2)))}${unit}`), el('span', '', `${formatCell(Number(this.edges[bins].toFixed(2)))}${unit}`));
    this.stats = el('div', 'nlk-stats');
    this.legend = el('div', 'nlk-legend');
    this.notes = el('div', 'nlk-notes');
    node.append(this.hist, axis, this.stats, this.legend, this.notes);
    this.describe();
  }

  reset(stat: 'mean' | 'value', n: number, repeats: number) {
    this.counts.fill(0);
    this.values = [];
    this.outside = 0;
    this.last = { n, stat, repeats };
    this.curve.replaceChildren();
    this.legend.replaceChildren();
  }

  add(values: number[]) {
    const [lo, hi] = [this.edges[0], this.edges[this.edges.length - 1]];
    const width = this.edges[1] - this.edges[0];
    for (const value of values) {
      this.values.push(value);
      if (value < lo || value >= hi) {
        this.outside++;
        continue;
      }
      this.counts[Math.min(this.counts.length - 1, Math.floor((value - lo) / width))]++;
    }
  }

  /** Bar heights relative to the tallest bar (or the fitted curve's peak, if taller). */
  draw(peak = 0) {
    const max = Math.max(1, peak, ...this.counts);
    this.counts.forEach((count, i) => {
      this.bars[i].style.height = `${(count / max) * 100}%`;
    });
    const n = this.values.length;
    const mean = n ? this.values.reduce((a, b) => a + b, 0) / n : 0;
    const sd = n > 1 ? Math.sqrt(this.values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
    this.stats.replaceChildren();
    if (this.last) {
      const what = this.last.stat === 'mean' ? `means of ${this.last.n} draws` : 'draws';
      const stat = (label: string, value: string) => {
        const span = el('span', '', `${label} `);
        span.append(el('b', '', value));
        return span;
      };
      this.stats.append(stat(what.charAt(0).toUpperCase() + what.slice(1), String(n)), stat('mean', formatCell(Number(mean.toFixed(3)))), stat('SD', formatCell(Number(sd.toFixed(3)))));
      if (this.outside) this.stats.append(el('span', '', `${this.outside} beyond the axis`));
    }
    this.describe();
    return max;
  }

  /** Expected counts per bin: the population (single draws) or the CLT normal (means). */
  /** Expected counts per bin: exact for single draws, the CLT normal for means. */
  expected() {
    if (!this.last) return [];
    return expectedCounts(this.object.population, this.last.stat, this.last.n, this.last.repeats, this.edges);
  }

  fitPath(max: number) {
    const expected = this.expected();
    const bins = expected.length;
    const points = expected.map((value, i) => `${(((i + 0.5) / bins) * 1000).toFixed(1)},${(1000 - (value / max) * 1000).toFixed(1)}`);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M${points.join(' L')}`);
    this.curve.replaceChildren(path);
    const label = this.last?.stat === 'mean' ? 'Normal approximation (CLT): μ, σ/√n' : 'Population shape (exact)';
    const item = el('span');
    const swatch = el('i');
    swatch.style.background = themeVar('chart-3');
    item.append(swatch, document.createTextNode(label));
    const bars = el('span');
    const barSwatch = el('i');
    barSwatch.style.background = themeVar('chart-1');
    bars.append(barSwatch, document.createTextNode('Simulated'));
    this.legend.replaceChildren(bars, item);
    return path;
  }

  describe() {
    const n = this.values.length;
    this.hist.setAttribute('aria-label', n ? `Histogram of ${n} ${this.last?.stat === 'mean' ? 'sample means' : 'draws'}` : `Empty histogram: ${this.object.title}`);
  }

  clear() {
    this.notes.replaceChildren();
  }

  note(text: string, tone: Tone) {
    this.notes.append(el('div', `nlk-note nlk-tone-${tone}`, text));
  }
}

export class StageView {
  readonly card: HTMLElement;
  readonly area: HTMLElement;
  readonly notes: HTMLElement;

  constructor(readonly object: StageObject) {
    const { node } = card(object.title);
    this.card = node;
    this.area = el('div', 'nlk-custom');
    this.area.style.height = `${object.height}px`;
    this.notes = el('div', 'nlk-notes');
    node.append(this.area, this.notes);
  }

  clear() {
    this.notes.replaceChildren();
  }

  note(text: string, tone: Tone) {
    this.notes.append(el('div', `nlk-note nlk-tone-${tone}`, text));
  }

  error(message: string) {
    const box = el('div', 'nlk-error', message);
    box.setAttribute('role', 'alert');
    this.area.replaceChildren(box);
  }
}

export type View = TableView | CodeView | DistView | StageView;

export function viewFor(object: TableObject | CodeObject | DistObject | StageObject): View {
  switch (object.type) {
    case 'table':
      return new TableView(object);
    case 'code':
      return new CodeView(object);
    case 'dist':
      return new DistView(object);
    default:
      return new StageView(object);
  }
}
