/**
 * The `chart` object: a bar or line chart of a computed table, one point per
 * row, built with DOM methods only. Marks are HTML (bars, dots) positioned in
 * percentages plus one stretched SVG for lines, so text stays crisp and
 * readable at any width instead of shrinking with a scaled viewBox.
 */
import type { ChartObject, TableObject, Tone } from '../core/scene.js';
import { columnIndex, type Cell, type Table } from '../core/sql.js';
import { card, clearTone, el, formatCell } from './views.js';
import { themeVar } from './names.js';

type Animate = (element: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) => Promise<void>;

/** The two series' colours (theme variables, so they follow light and dark). */
const series = (s: number) => themeVar(`chart-${s + 1}`);
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** About `count` round tick values covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, count = 4) {
  const span = hi - lo || Math.abs(hi) || 1;
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power;
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Number(v.toPrecision(12)));
  return ticks;
}

export class ChartView {
  readonly card: HTMLElement;
  readonly notes: HTMLElement;
  private readonly body: HTMLElement;
  private readonly box: HTMLElement;
  /** One focusable slot per row, by row key. */
  slots = new Map<string, HTMLElement>();
  private marks: { element: Element; delay: number; origin: string }[] = [];
  private lineLayer?: SVGSVGElement;

  constructor(
    readonly object: ChartObject,
    readonly source: TableObject,
  ) {
    const { node, head } = card(object.title ?? source.title, 'nlk-chart-card');
    head.append(el('span', 'nlk-chip', object.kind === 'bar' ? 'Bar chart' : 'Line chart'));
    this.card = node;
    this.box = el('div', 'nlk-chart');
    this.box.dataset.kind = object.kind;
    this.body = el('div', 'nlk-chart-wrap');
    this.notes = el('div', 'nlk-notes');
    node.append(this.body, this.notes);
    if (source.derive) this.placeholder();
    else this.render(source.data);
  }

  placeholder(text = 'Not run yet') {
    this.slots.clear();
    this.body.replaceChildren(el('div', 'nlk-empty', text));
  }

  /** Header labels of the plotted table (a pivot's East for its east column). */
  private labels = new Map<string, string>();

  private label(name: string) {
    const labelled = this.labels.get(name);
    if (labelled) return labelled;
    const dot = name.indexOf('.');
    return dot < 0 ? name : name.slice(dot + 1);
  }

  /** Draws the final chart; `grow` animates it in. */
  render(data: Table) {
    const { x, y, kind } = this.object;
    this.labels = new Map(data.columns.flatMap((c) => (c.label ? [[c.name, c.label] as const] : [])));
    const xi = columnIndex(data, x, x);
    const yis = y.map((name) => columnIndex(data, name, name));
    const values = data.rows.flatMap((row) => yis.map((i) => row.cells[i])).filter((v): v is number => typeof v === 'number');
    let lo = Math.min(0, ...values);
    let hi = Math.max(0, ...values);
    if (lo === hi) hi = lo + 1;
    const ticks = niceTicks(lo, hi);
    lo = Math.min(lo, ticks[0]);
    hi = Math.max(hi, ticks.at(-1)!);
    const pct = (v: number) => ((v - lo) / (hi - lo)) * 100;
    const zero = pct(0);

    this.slots = new Map();
    this.marks = [];
    this.lineLayer = undefined;
    const n = data.rows.length;
    this.box.replaceChildren();
    this.box.dataset.dense = String(n > 12);
    this.box.style.setProperty('--nlk-points', String(Math.max(1, n)));

    const yAxis = el('div', 'nlk-chart-y');
    yAxis.setAttribute('aria-hidden', 'true');
    const plot = el('div', 'nlk-chart-plot');
    for (const tick of ticks) {
      const line = el('div', `nlk-chart-tick${tick === 0 ? ' nlk-chart-zero' : ''}`);
      line.style.bottom = `${pct(tick)}%`;
      plot.append(line);
      const label = el('span', 'nlk-chart-tick-label', compact.format(tick));
      label.style.bottom = `${pct(tick)}%`;
      yAxis.append(label);
    }
    const slots = el('div', 'nlk-chart-slots');
    const xAxis = el('div', 'nlk-chart-x');
    xAxis.setAttribute('aria-hidden', 'true');
    const stagger = Math.min(40, 300 / Math.max(1, n));
    data.rows.forEach((row, i) => {
      const xLabel = row.cells[xi] === null ? (this.source.blanks ? '(blank)' : 'NULL') : formatCell(row.cells[xi]);
      const slot = el('div', 'nlk-chart-slot');
      slot.tabIndex = 0;
      slot.dataset.key = row.key;
      slot.setAttribute('role', 'listitem');
      slot.setAttribute('aria-label', `${xLabel}: ${yis.map((yi, s) => `${this.label(y[s])} ${this.text(row.cells[yi])}`).join(', ')}`);
      slot.addEventListener('click', () => {
        const open = slot.classList.contains('nlk-show');
        for (const other of this.slots.values()) other.classList.remove('nlk-show');
        slot.classList.toggle('nlk-show', !open);
      });
      yis.forEach((yi, s) => {
        const value = row.cells[yi];
        const tip = el('span', 'nlk-chart-value', this.text(value));
        if (kind === 'bar') {
          const width = 100 / yis.length;
          if (value === null) {
            tip.classList.add('nlk-chart-null');
            tip.style.bottom = `${zero}%`;
          } else {
            const top = pct(value as number);
            const bar = el('span', 'nlk-chart-bar');
            bar.style.left = `${s * width}%`;
            bar.style.width = `${width}%`;
            bar.style.bottom = `${Math.min(zero, top)}%`;
            bar.style.height = `${Math.max(0.6, Math.abs(top - zero))}%`;
            bar.style.setProperty('--nlk-series', series(s));
            slot.append(bar);
            this.marks.push({ element: bar, delay: i * stagger, origin: top >= zero ? 'bottom' : 'top' });
            tip.style.bottom = `${Math.max(zero, top)}%`;
          }
          tip.style.left = `${(s + 0.5) * width}%`;
        } else if (value !== null) {
          const dot = el('span', 'nlk-chart-dot');
          dot.style.bottom = `${pct(value as number)}%`;
          dot.style.setProperty('--nlk-series', series(s));
          slot.append(dot);
          this.marks.push({ element: dot, delay: 300 + i * stagger, origin: 'center' });
          tip.style.bottom = `${pct(value as number)}%`;
          tip.style.left = '50%';
        } else {
          tip.classList.add('nlk-chart-null');
          tip.style.bottom = `${zero}%`;
          tip.style.left = '50%';
        }
        slot.append(tip);
      });
      slots.append(slot);
      this.slots.set(row.key, slot);
      const tick = el('span', '', xLabel);
      tick.title = xLabel;
      xAxis.append(tick);
    });
    slots.setAttribute('role', 'list');
    slots.setAttribute('aria-label', `${this.object.title ?? this.source.title}: ${kind} chart of ${y.map((c) => this.label(c)).join(' and ')} by ${this.label(x)}`);
    plot.append(slots);
    if (kind === 'line') {
      // A NULL breaks the line: each unbroken run is its own polyline.
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 100 100');
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('class', 'nlk-chart-lines');
      svg.setAttribute('aria-hidden', 'true');
      yis.forEach((yi, s) => {
        let run: string[] = [];
        const flush = () => {
          if (run.length > 1) {
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
            line.setAttribute('points', run.join(' '));
            line.style.stroke = series(s);
            svg.append(line);
          }
          run = [];
        };
        data.rows.forEach((row, i) => {
          const value = row.cells[yi];
          if (value === null) flush();
          else run.push(`${((i + 0.5) / n) * 100},${100 - pct(value as number)}`);
        });
        flush();
      });
      plot.insertBefore(svg, slots);
      this.lineLayer = svg;
    }
    // Few single-series bars show their values; otherwise tap or focus a point.
    this.box.dataset.values = String(kind === 'bar' && yis.length === 1 && n <= 8);
    const frame = el('div', 'nlk-chart-frame');
    frame.append(yAxis, plot);
    this.box.append(frame, xAxis);
    if (yis.length > 1) {
      const legend = el('div', 'nlk-chart-legend');
      y.forEach((name, s) => {
        const item = el('span', 'nlk-chart-key', this.label(name));
        item.style.setProperty('--nlk-key', series(s));
        legend.append(item);
      });
      this.box.append(legend);
    }
    this.body.replaceChildren(this.box, this.dataTable(data, xi, yis));
  }

  /** A missing value reads as SQL's NULL, or "blank" as in Excel and Power BI (the source table's convention). */
  private text(value: Cell) {
    return value === null ? (this.source.blanks ? 'blank' : 'NULL') : typeof value === 'number' ? full.format(value) : formatCell(value);
  }

  /** The numbers behind the chart, for screen readers. */
  private dataTable(data: Table, xi: number, yis: number[]) {
    const table = el('table', 'nlk-marker');
    const head = el('tr');
    for (const i of [xi, ...yis]) head.append(el('th', '', this.label(data.columns[i].name)));
    table.append(head);
    for (const row of data.rows) {
      const tr = el('tr');
      for (const i of [xi, ...yis]) tr.append(el('td', '', this.text(row.cells[i])));
      table.append(tr);
    }
    return table;
  }

  /** Bars grow from the zero line and lines draw in; within MOTION.chartGrow. */
  async grow(animate: Animate) {
    const runs: Promise<void>[] = [];
    for (const { element, delay, origin } of this.marks) {
      (element as HTMLElement).style.transformOrigin = origin;
      runs.push(
        animate(element, origin === 'center' ? [{ opacity: 0, transform: 'scale(0)' }, { opacity: 1, transform: 'none' }] : [{ transform: 'scaleY(0)' }, { transform: 'none' }], {
          duration: 600,
          delay,
          easing: 'cubic-bezier(.2,.8,.2,1)',
          fill: 'backwards',
        }),
      );
    }
    // Lines draw in left to right (a clip, which stays exact with a non-scaling stroke).
    if (this.lineLayer) runs.push(animate(this.lineLayer, [{ clipPath: 'inset(-10% 100% -10% 0)' }, { clipPath: 'inset(-10% 0 -10% 0)' }], { duration: 600, easing: 'ease-out' }));
    const values = [...this.box.querySelectorAll('.nlk-chart-value')];
    if (this.box.dataset.values === 'true')
      runs.push(...values.map((value, i) => animate(value, [{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: Math.min(600, 300 + i * 40), fill: 'backwards' })));
    await Promise.all(runs);
  }

  highlight(keys: string[], tone: Tone) {
    for (const key of keys) {
      const slot = this.slots.get(key);
      if (!slot) continue;
      clearTone(slot);
      slot.classList.add(`nlk-tone-${tone}`);
    }
    this.box.dataset.picked = 'true';
  }

  clear() {
    for (const slot of this.slots.values()) clearTone(slot);
    delete this.box.dataset.picked;
    this.notes.replaceChildren();
  }

  note(text: string, tone: Tone) {
    const note = el('div', `nlk-note nlk-tone-${tone}`, text);
    note.setAttribute('role', 'note');
    this.notes.append(note);
    return note;
  }
}
