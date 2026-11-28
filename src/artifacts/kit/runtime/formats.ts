/**
 * Presenters for the formats that are not a step-by-step walkthrough. They
 * show final results (every computed table is built by the compiler), so they
 * have no step rail, autoplay, timeline or recap: a snapshot is one result to
 * look at, a compare is two or three results of the same inputs side by side
 * with the differences marked from computed row provenance.
 */
import type { Action, CodeObject, CompiledScript, KitObject, Scene, TableObject } from '../core/scene.js';
import type { CompareSide } from '../core/formats.js';
import { ChartView } from './chart.js';
import { topicOf } from './player.js';
import { CodeView, el, formatCell, TableView } from './views.js';
import { callout, ideasOf, pitfallOf } from './recap.js';

type Shown = TableView | CodeView | ChartView;

/** Whether a media query matches; true where it can't be read. */
const media = (query: string) => {
  try {
    return matchMedia(query).matches;
  } catch {
    return true;
  }
};
const reducedMotion = () => media('(prefers-reduced-motion: reduce)');

const animate = (element: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) =>
  element.animate(keyframes, options).finished.then(
    () => {},
    () => {},
  );

/** The final view of one object: tables filled, charts drawn, code complete. */
function viewOf(script: CompiledScript, id: string): Shown {
  const object = script.objects.get(id) as KitObject;
  if (object.type === 'chart') {
    const source = script.objects.get(object.source) as TableObject;
    const chart = new ChartView(object, source);
    chart.render(source.data);
    return chart;
  }
  if (object.type === 'code') return new CodeView(object as CodeObject);
  const table = new TableView(object as TableObject);
  table.render((object as TableObject).data);
  return table;
}

/**
 * A scene's pointing actions, applied at once (snapshot and compare have no
 * playback). An object shown in several places (the same code on each side of
 * a compare) has one view per place, and an action reaches all of them.
 */
function apply(placed: Map<string, Shown[]>, actions: Action[]) {
  const all = [...placed].flatMap(([id, list]) => list.map((view) => [id, view] as const));
  for (const action of actions) {
    const targets = 'target' in action && action.target ? (placed.get(action.target) ?? []) : [];
    for (const view of action.do === 'focus' || action.do === 'clear' ? [undefined] : targets) pointAt(view, action, all);
  }
}

function pointAt(view: Shown | undefined, action: Action, all: (readonly [string, Shown])[]) {
  switch (action.do) {
    case 'highlight':
      if (view instanceof ChartView) view.highlight(action.keys ?? [], action.tone);
      else if (view instanceof TableView) {
        if (action.columns) view.highlightColumns(action.columns, action.tone);
        if (action.keys) view.highlightRows(action.keys, action.tone);
      }
      break;
    case 'lines':
      if (view instanceof CodeView) view.highlight(action.lines, action.tone);
      break;
    case 'note':
      if (!view) break;
      if (action.key && view instanceof TableView) view.highlightRows([action.key], action.tone);
      if (action.key && view instanceof ChartView) view.highlight([action.key], action.tone);
      if (action.column && view instanceof TableView) view.highlightColumns([action.column], action.tone);
      view.note(action.text, action.tone);
      break;
    case 'focus':
      for (const [id, other] of all) {
        other.card.classList.toggle('nlk-dim', id !== action.target);
        other.card.classList.toggle('nlk-focus', id === action.target);
      }
      break;
    case 'clear':
      for (const [id, other] of all) {
        if (action.target && id !== action.target) continue;
        other.clear();
        other.card.classList.remove('nlk-dim', 'nlk-focus');
      }
      break;
  }
}

/** A step's why, set apart (snapshot, compare). */
const whyOf = (scene: Scene | undefined) => callout('nlk-why', 'Why', scene?.why);

/** Header shared by both formats: topic, title and the takeaway as the lead. */
function header(script: CompiledScript, kind: string) {
  const head = el('header', 'nlk-head');
  const row = el('div', 'nlk-head-row');
  row.append(el('span', 'nlk-chip nlk-chip-accent', topicOf(script)), el('span', 'nlk-chip', kind));
  head.append(row, el('h1', 'nlk-title', script.title), el('p', 'nlk-lead', script.takeaway));
  return head;
}

/** One result to look at: no player, the data one tap away. */
export class SnapshotView {
  readonly root: HTMLElement;

  constructor(host: HTMLElement, script: CompiledScript) {
    const scene = script.scenes[0];
    this.root = el('div', 'nlk nlk-flat nlk-snapshot');
    const main = el('div', 'nlk-main');
    const stage = el('div', 'nlk-stage');
    stage.dataset.count = String(scene.show.length);
    stage.dataset.layout = scene.layout;
    stage.style.setProperty('--nlk-n', String(scene.show.length));
    const placed = new Map(scene.show.map((id) => [id, [viewOf(script, id)]]));
    const views = [...placed.values()].flat();
    for (const view of views) stage.append(view.card);
    apply(placed, scene.actions);
    main.append(header(script, 'At a glance'));
    // The headline numbers first, each computed from the data.
    if (script.facts) {
      const facts = el('dl', 'nlk-facts');
      for (const fact of script.facts) {
        const tile = el('div');
        tile.append(el('dt', '', fact.label), el('dd', '', fact.text));
        facts.append(tile);
      }
      main.append(facts);
    }
    if (scene.caption) main.append(el('p', 'nlk-caption', scene.caption));
    main.append(stage);
    // How to read it: the narrated points in order, numbered on the rows they point at.
    const guide = el('ol', 'nlk-guide');
    for (const action of scene.actions) {
      if (!action.say) continue;
      guide.append(el('li', '', action.say));
      if (action.do === 'say') continue;
      const keys = action.do === 'note' && action.key ? [action.key] : action.do === 'highlight' ? (action.keys ?? []) : [];
      for (const view of placed.get(action.target ?? '') ?? [])
        if (view instanceof TableView) view.rows.get(keys[0] ?? '')?.querySelector('td')?.prepend(el('span', 'nlk-mark', String(guide.children.length)));
    }
    if (guide.firstChild) main.append(el('h3', 'nlk-guide-head', 'How to read this'), guide);
    main.append(...whyOf(scene), ...ideasOf(script), ...pitfallOf(script));
    // A chart's numbers stay one tap away, for every learner (the chart also has a screen-reader table).
    for (const id of scene.show) {
      const object = script.objects.get(id);
      if (object?.type !== 'chart' || scene.show.includes(object.source)) continue;
      const details = el('details', 'nlk-data');
      details.append(el('summary', '', 'Show the data'));
      details.append(viewOf(script, object.source).card);
      main.append(details);
    }
    this.root.append(main);
    host.replaceChildren(this.root);
    if (!reducedMotion())
      for (const view of views) {
        if (view instanceof ChartView) void view.grow(animate);
        else void animate(view.card, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 360, easing: 'ease-out' });
      }
  }
}

/** Two or three results of the same inputs side by side, the differences marked. */
export class CompareView {
  readonly root: HTMLElement;
  /** Every placement of each object: the same code can sit on each side. */
  private readonly views = new Map<string, Shown[]>();
  /** Charts of a side's result, redrawn when "Differences only" changes. */
  private readonly charts: { view: ChartView; side: CompareSide; s: number }[] = [];
  private readonly beatText?: HTMLElement;
  private readonly beatCount?: HTMLElement;
  private readonly back?: HTMLButtonElement;
  private readonly next?: HTMLButtonElement;
  private beat = 0;
  private diffOnly = false;

  constructor(
    host: HTMLElement,
    private readonly script: CompiledScript,
  ) {
    const compare = script.compare!;
    this.root = el('div', 'nlk nlk-flat nlk-compare-page');
    const main = el('div', 'nlk-main');
    main.append(header(script, 'Side by side'));

    // The shared inputs, once: open on wide screens, a tap away on phones.
    const inputs = el('details', 'nlk-inputs');
    inputs.open = media('(min-width: 720px)');
    inputs.append(el('summary', '', `Same input${compare.inputs.length > 1 ? 's' : ''}: ${compare.inputs.map((id) => (script.objects.get(id) as TableObject).title).join(' and ')}`));
    const inputStage = el('div', 'nlk-stage');
    inputStage.style.setProperty('--nlk-n', String(compare.inputs.length));
    for (const id of compare.inputs) inputStage.append(this.place(id).card);
    inputs.append(inputStage);
    main.append(inputs);

    // Differences-only toggle and the beats ("look here"), when the script has them.
    const tools = el('div', 'nlk-compare-tools');
    const toggle = el('button', 'nlk-diff-toggle', 'Differences only') as HTMLButtonElement;
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', 'false');
    toggle.addEventListener('click', () => {
      this.diffOnly = !this.diffOnly;
      toggle.setAttribute('aria-pressed', String(this.diffOnly));
      this.root.classList.toggle('nlk-diff-only', this.diffOnly);
      // Tables hide their matching rows with CSS; charts redraw with only the differing points.
      for (const chart of this.charts) this.drawChart(chart);
      if (script.scenes.length) this.go(this.beat);
    });
    tools.append(toggle);
    if (script.scenes.length) {
      const beats = el('div', 'nlk-beats');
      beats.setAttribute('role', 'group');
      beats.setAttribute('aria-label', 'What to look at');
      this.back = button('Previous point', '‹');
      this.next = button('Next point', '›');
      this.back.addEventListener('click', () => this.go(this.beat - 1));
      this.next.addEventListener('click', () => this.go(this.beat + 1));
      this.beatCount = el('span', 'nlk-beat-count');
      this.beatText = el('div', 'nlk-beat-text');
      this.beatText.setAttribute('aria-live', 'polite');
      beats.append(this.back, this.beatCount, this.next);
      tools.append(beats);
      main.append(tools, this.beatText);
    } else main.append(tools);

    const grid = el('div', 'nlk-compare');
    grid.style.setProperty('--nlk-sides', String(compare.sides.length));
    compare.sides.forEach((side, s) => grid.append(this.side(side, s)));
    main.append(grid, this.differs(), ...ideasOf(script), ...pitfallOf(script));
    this.root.append(main);
    host.replaceChildren(this.root);
    if (script.scenes.length) this.go(0);
    if (!reducedMotion())
      grid.querySelectorAll('.nlk-side').forEach((node, i) =>
        void animate(node, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: i * 90, easing: 'ease-out' }),
      );
  }

  /** A new view of `id` for one place on the page. */
  private place(id: string) {
    const view = viewOf(this.script, id);
    const list = this.views.get(id);
    if (list) list.push(view);
    else this.views.set(id, [view]);
    return view;
  }

  private side(side: CompareSide, s: number) {
    const node = el('section', 'nlk-side');
    node.dataset.side = String(s);
    node.setAttribute('aria-label', side.label);
    const rows = (this.script.objects.get(side.table) as TableObject).data.rows.length;
    const label = el('h2', 'nlk-side-label', side.label);
    label.append(el('span', 'nlk-chip', `${rows} ${rows === 1 ? 'row' : 'rows'}`));
    node.append(label);
    if (side.why) node.append(el('p', 'nlk-side-why', side.why));
    for (const id of side.show) {
      const view = this.place(id);
      node.append(view.card);
      const compared = view instanceof TableView ? id === side.table : view instanceof ChartView && view.object.source === side.table;
      if (!compared) continue;
      if (view instanceof TableView) this.markTable(view, side, s);
      else if (view instanceof ChartView) {
        const chart = { view, side, s };
        this.charts.push(chart);
        this.drawChart(chart);
      }
      // "Only here" means no other side has the row; with three sides a row can also be missing from just one.
      const others = this.script.compare!.sides.length - 1;
      const lacking = Object.values(side.missing);
      const only = lacking.filter((list) => list.length === others).length;
      const partial = lacking.length - only;
      const chips = [only && `${only} only here`, partial && `${partial} not in every result`].filter(Boolean) as string[];
      for (const chip of chips.length ? chips : ['no extra rows']) view.card.querySelector('.nlk-card-title')?.append(el('span', 'nlk-chip', chip));
    }
    return node;
  }

  /** What differs, in words: per side, the rows only it has (named by their first cell) and the rows whose values differ. */
  private differs() {
    const box = el('section', 'nlk-differs');
    const list = el('ul');
    for (const side of this.script.compare!.sides) {
      const data = (this.script.objects.get(side.table) as TableObject).data;
      const only = data.rows.filter((row) => row.key in side.missing);
      const changed = Object.keys(side.changed).length;
      const item = el('li');
      item.append(el('b', '', side.label), ': ');
      const parts = [];
      if (only.length) {
        const names = only.slice(0, 4).map((row) => formatCell(row.cells[0])).join(', ');
        parts.push(`${only.length} ${only.length === 1 ? 'row' : 'rows'} not in every result (${names}${only.length > 4 ? ', …' : ''})`);
      }
      if (changed) parts.push(`${changed} ${changed === 1 ? 'row' : 'rows'} with different values`);
      item.append(parts.join('; ') || 'nothing the others lack');
      if (side.why) item.append(`. ${side.why}`);
      list.append(item);
    }
    box.append(el('h3', '', 'What differs'), list);
    return box;
  }

  private tone(s: number) {
    return `var(--nlk-${['left', 'right', 'accent'][s]})`;
  }

  /** "only in LEFT JOIN", or which sides lack the row when there are three. */
  private lacking(side: CompareSide, key: string) {
    const lacking = side.missing[key];
    if (!lacking) return undefined;
    return lacking.length === this.script.compare!.sides.length - 1 ? `only in ${side.label}` : `not in ${lacking.join(', ')}`;
  }

  /** Marks each row: missing elsewhere (tone and chip), cells that differ, or the same. */
  private markTable(view: TableView, side: CompareSide, s: number) {
    for (const [key, row] of view.rows) {
      const only = this.lacking(side, key);
      const changed = side.changed[key];
      if (!only && !changed) {
        row.classList.add('nlk-same');
        continue;
      }
      if (only) {
        // Its own class, not a tone: a beat's clear removes tones but keeps these marks.
        row.classList.add('nlk-only-row');
        row.style.setProperty('--nlk-only', this.tone(s));
        // In the row's first cell, so it stays in view when a wide table scrolls on a phone.
        row.querySelector('td')?.append(el('span', 'nlk-only', only));
      }
      for (const column of changed ?? []) view.cell(key, column)?.classList.add('nlk-changed');
    }
  }

  /** Draws a side's chart, all points or only the differing ones, and marks them. */
  private drawChart({ view, side, s }: { view: ChartView; side: CompareSide; s: number }) {
    const data = (this.script.objects.get(view.object.source) as TableObject).data;
    const differs = (key: string) => key in side.missing || key in side.changed;
    const rows = this.diffOnly ? data.rows.filter((row) => differs(row.key)) : data.rows;
    if (!rows.length) return view.placeholder('No differences on this side');
    view.render({ ...data, rows });
    for (const [key, slot] of view.slots) {
      const only = this.lacking(side, key);
      const mark = only ?? (side.changed[key] && 'differs');
      if (!mark) continue;
      slot.classList.add(only ? 'nlk-only-point' : 'nlk-changed-point');
      if (only) slot.style.setProperty('--nlk-only', this.tone(s));
      slot.setAttribute('aria-label', `${slot.getAttribute('aria-label')} (${mark})`);
    }
  }

  /** Shows beat `k`: its caption and its highlights, from a clean slate. */
  private go(k: number) {
    const scenes: Scene[] = this.script.scenes;
    this.beat = Math.max(0, Math.min(scenes.length - 1, k));
    apply(this.views, [{ do: 'clear' }]);
    apply(this.views, scenes[this.beat].actions);
    const scene = scenes[this.beat];
    this.beatText!.replaceChildren(scene.caption, ...scene.actions.flatMap((action) => (action.say ? [el('span', 'nlk-beat-say', action.say)] : [])), ...whyOf(scene));
    this.beatCount!.textContent = `${this.beat + 1} / ${scenes.length}`;
    this.back!.disabled = this.beat === 0;
    this.next!.disabled = this.beat === scenes.length - 1;
  }
}

function button(label: string, glyph: string) {
  const b = el('button', 'nlk-beat-button', glyph) as HTMLButtonElement;
  b.type = 'button';
  b.setAttribute('aria-label', label);
  return b;
}
