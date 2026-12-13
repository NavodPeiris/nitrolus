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
import { traceable } from './trace.js';

type Shown = TableView | CodeView | ChartView;
const tablesOf = (views: Shown[]) => views.filter((view): view is TableView => view instanceof TableView);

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
  protected readonly stage: HTMLElement;
  /** The facts' values, in order, and the caption: an explorer rewrites them per option. */
  protected readonly factValues: HTMLElement[] = [];
  protected readonly captionText?: HTMLElement;
  protected guideCard?: HTMLElement;
  /** The takeaway, why, key ideas and pitfall text: an explorer rewrites them per option. */
  protected readonly notes: { takeaway?: HTMLElement; why?: HTMLElement; ideas?: HTMLElement; pitfall?: HTMLElement } = {};
  /** "Show the data" tables with their source table id, one per chart (two charts may share a source). */
  protected readonly dataViews: [string, TableView][] = [];
  protected readonly views: Shown[];

  /** The objects on screen, for tracing rows: an explorer's selected option; the script's own otherwise. */
  protected lineage(): Map<string, KitObject> | undefined {
    return undefined;
  }

  constructor(host: HTMLElement, script: CompiledScript, kind = 'At a glance', top?: HTMLElement) {
    const scene = script.scenes[0];
    this.root = el('div', `nlk nlk-flat ${script.format === 'explorer' ? 'nlk-snapshot nlk-explorer' : 'nlk-snapshot'}`);
    const main = el('div', 'nlk-main');
    const stage = el('div', 'nlk-stage');
    this.stage = stage;
    stage.dataset.count = String(scene.show.length);
    stage.dataset.layout = scene.layout;
    stage.style.setProperty('--nlk-n', String(scene.show.length));
    const placed = new Map(scene.show.map((id) => [id, [viewOf(script, id)]]));
    const views = [...placed.values()].flat();
    this.views = views;
    for (const view of views) stage.append(view.card);
    apply(placed, scene.actions);
    main.append(header(script, kind));
    if (top) main.append(top);
    // The headline numbers first, each computed from the data.
    if (script.facts) {
      const facts = el('dl', 'nlk-facts');
      for (const fact of script.facts) {
        const tile = el('div');
        const value = el('dd', '', fact.text);
        this.factValues.push(value);
        tile.append(el('dt', '', fact.label), value);
        facts.append(tile);
      }
      main.append(facts);
    }
    // An explorer's caption exists when any option has one (an option without it hides it).
    if (scene.caption || script.vary?.options.some((option) => option.caption)) {
      this.captionText = el('p', 'nlk-caption', scene.caption);
      main.append(this.captionText);
    }
    main.append(stage);
    // How to read it: the narrated points in order, numbered on the rows and
    // bars they point at, which light up while a point is hovered, focused or tapped.
    const guide = el('ol', 'nlk-guide');
    // Each point's rows or bars, and whether it is hovered or focused (a tap
    // focuses it): a node is lit while any point on it is, so leaving one
    // point can't clear another's light.
    const points: { nodes: HTMLElement[]; hover: boolean; focus: boolean }[] = [];
    const relight = () => {
      const lit = new Set(points.filter((point) => point.hover || point.focus).flatMap((point) => point.nodes));
      for (const point of points) for (const node of point.nodes) node.classList.toggle('nlk-lit', lit.has(node));
    };
    // Points on the same row or bar share one marker ("1,2"), so no number
    // hides another. A chart bar too narrow for the whole list shows its
    // first point and a plus ("1+"), and one too narrow for any number a dot;
    // the guide and the marker's label keep every number.
    const marked = new Map<HTMLElement, { badge: HTMLElement; numbers: string[]; chart: boolean }>();
    const label = (numbers: string[]) => (numbers.length > 1 ? `Points ${numbers.join(', ')}` : `Point ${numbers[0]}`);
    const mark = (node: HTMLElement, n: string, table: boolean) => {
      const existing = marked.get(node);
      if (existing) {
        existing.numbers.push(n);
        existing.badge.textContent = existing.numbers.join(',');
        existing.badge.setAttribute('aria-label', label(existing.numbers));
        return;
      }
      const badge = el('span', 'nlk-mark', n);
      badge.setAttribute('role', 'img');
      badge.setAttribute('aria-label', label([n]));
      marked.set(node, { badge, numbers: [n], chart: !table });
      if (table) node.querySelector('td')?.prepend(badge);
      else node.append(badge);
    };
    const fit = () => {
      for (const [slot, { badge, numbers, chart }] of marked) {
        if (!chart) continue;
        // The badge's natural width (it is clipped to its bar) against the
        // bar's; the margins between bars keep neighbours apart.
        const room = slot.getBoundingClientRect().width;
        const fits = () => badge.scrollWidth <= room;
        badge.classList.remove('nlk-mark-short', 'nlk-mark-dot');
        badge.textContent = numbers.join(',');
        if (fits()) continue;
        if (numbers.length > 1) {
          badge.classList.add('nlk-mark-short');
          badge.textContent = `${numbers[0]}+`;
          if (fits()) continue;
        }
        // Too narrow for a legible number: a dot, the numbers stay in the guide and the label.
        badge.classList.remove('nlk-mark-short');
        badge.classList.add('nlk-mark-dot');
        badge.textContent = '';
      }
    };
    for (const action of scene.actions) {
      if (!action.say) continue;
      const item = el('li', '', action.say);
      guide.append(item);
      if (action.do === 'say') continue;
      const keys = action.do === 'note' && action.key ? [action.key] : action.do === 'highlight' ? (action.keys ?? []) : [];
      const n = String(guide.children.length);
      const views = placed.get(action.target ?? '') ?? [];
      const nodeOf = (view: Shown, key: string) => (view instanceof TableView ? view.rows.get(key) : view instanceof ChartView ? view.slots.get(key) : undefined);
      for (const view of views) {
        const first = keys[0] === undefined ? undefined : nodeOf(view, keys[0]);
        if (first) mark(first, n, view instanceof TableView);
      }
      if (!keys.length) continue;
      item.tabIndex = 0;
      const point = { nodes: views.flatMap((view) => keys.map((key) => nodeOf(view, key)).filter((node): node is HTMLElement => !!node)), hover: false, focus: false };
      points.push(point);
      for (const [type, state, on] of [['pointerenter', 'hover', true], ['pointerleave', 'hover', false], ['focus', 'focus', true], ['blur', 'focus', false]] as const)
        item.addEventListener(type, () => {
          point[state] = on;
          relight();
        });
    }
    if (guide.firstChild) {
      const card = el('section', 'nlk-guide-card');
      card.append(el('h3', 'nlk-guide-head', 'How to read this'), guide);
      main.append(card);
      this.guideCard = card;
    }
    // An explorer has a callout when any option has its text (an option without it hides it).
    const any = (key: 'why' | 'pitfall') => (script.vary?.options.some((option) => option[key]) ? ' ' : undefined);
    main.append(...callout('nlk-why', 'Why', scene.why || any('why')), ...ideasOf(script), ...callout('nlk-pitfall', 'Watch out', script.pitfall || any('pitfall'), 'nlk-chip'));
    const box = (selector: string) => main.querySelector<HTMLElement>(selector) ?? undefined;
    Object.assign(this.notes, { takeaway: box('.nlk-lead'), why: box('.nlk-why'), ideas: box('.nlk-ideas'), pitfall: box('.nlk-pitfall') });
    // A chart's numbers stay one tap away, for every learner (the chart also has a screen-reader table).
    for (const id of scene.show) {
      const object = script.objects.get(id);
      if (object?.type !== 'chart' || scene.show.includes(object.source)) continue;
      const details = el('details', 'nlk-data');
      details.append(el('summary', '', 'Show the data'));
      const data = viewOf(script, object.source);
      if (data instanceof TableView) this.dataViews.push([object.source, data]);
      details.append(data.card);
      main.append(details);
    }
    this.root.append(main);
    host.replaceChildren(this.root);
    traceable(() => this.lineage() ?? script.objects, [...tablesOf(views), ...this.dataViews.map(([, view]) => view)]);
    // Markers are fitted to their bars now and whenever the page resizes.
    fit();
    if ([...marked.values()].some((entry) => entry.chart) && typeof ResizeObserver === 'function')
      new ResizeObserver(fit).observe(stage);
    if (!reducedMotion())
      for (const view of views) {
        if (view instanceof ChartView) void view.grow(animate);
        else void animate(view.card, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 360, easing: 'ease-out' });
      }
  }
}

/**
 * One result under a "try it" control: the learner switches one value (a
 * threshold, a join kind, a LIMIT) and the result, its facts and caption
 * follow. Every option was compiled with the page, so switching only shows a
 * known result; the points under "How to read this" describe the script's
 * own option, and the rows another option adds are marked, by source rows.
 */
export class ExplorerView extends SnapshotView {
  private readonly stages = new Map<number, HTMLElement>();
  private readonly buttons: HTMLButtonElement[];
  private readonly diff: HTMLElement;
  private readonly live: HTMLElement;
  private current: number;
  private readonly lineages: Map<string, KitObject>[] = [];

  constructor(
    host: HTMLElement,
    private readonly script: CompiledScript,
  ) {
    const vary = script.vary!;
    const bar = el('div', 'nlk-try nlk-explore-bar');
    const group = el('div', 'nlk-try-options');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', vary.label);
    const diff = el('p', 'nlk-explore-diff');
    const live = el('p', 'nlk-marker');
    live.setAttribute('aria-live', 'polite');
    bar.append(el('span', 'nlk-try-label', vary.label), group, diff, live);
    super(host, script, 'Explorer', bar);
    this.diff = diff;
    this.live = live;
    this.current = vary.selected;
    this.stages.set(vary.selected, this.stage);
    this.buttons = vary.options.map((option, i) => {
      const button = el('button', 'nlk-try-option', option.label) as HTMLButtonElement;
      button.type = 'button';
      button.setAttribute('aria-pressed', String(i === vary.selected));
      button.addEventListener('click', () => this.show(i));
      return button;
    });
    group.append(...this.buttons);
    this.name(this.stage, vary.options[vary.selected].label);
    this.describe(vary.selected);
  }

  /** Option `i`'s objects: its computed tables in place of the script's, so rows trace to that option's sources. */
  protected lineage(i = this.current) {
    // Kept per option: identities() is computed once per objects map.
    const { objects, vary } = this.script;
    const { tables } = vary!.options[i];
    return (this.lineages[i] ??= new Map([...objects].map(([id, object]) => [id, tables.has(id) ? ({ ...object, data: tables.get(id) } as KitObject) : object])));
  }

  /** The varied table's cards (it and its charts) name the option they show: a fixed title would lie. */
  private name(stage: HTMLElement, label: string) {
    const vary = this.script.vary!;
    if (stage === this.stage)
      for (const view of this.views)
        if ((view instanceof TableView && view.object.id === vary.target) || (view instanceof ChartView && view.object.source === vary.target)) view.card.dataset.exploreTarget = '';
    for (const card of stage.querySelectorAll('[data-explore-target]')) {
      const name = card.querySelector('.nlk-card-name');
      if (name) name.textContent = `${vary.label}: ${label}`;
    }
  }

  /** Another option's result: the scene's tables and charts built on its data (code describes the script's own option, so it stays there). */
  private stageFor(i: number) {
    const existing = this.stages.get(i);
    if (existing) return existing;
    const { script } = this;
    const option = script.vary!.options[i];
    const scene = script.scenes[0];
    const stage = el('div', 'nlk-stage');
    stage.dataset.layout = scene.layout;
    const views: Shown[] = [];
    for (const id of scene.show) {
      const object = script.objects.get(id) as KitObject;
      if (object.type === 'code') continue;
      if (object.type === 'chart') {
        const source = script.objects.get(object.source) as TableObject;
        const data = option.tables.get(object.source) ?? source.data;
        const chart = new ChartView(object, { ...source, data });
        chart.render(data);
        if (object.source === script.vary!.target) {
          chart.card.dataset.exploreTarget = '';
          if (option.added?.length) chart.highlight(option.added, 'accent');
        }
        views.push(chart);
      } else if (object.type === 'table') {
        const table = new TableView(object);
        table.render(option.tables.get(id) ?? object.data);
        if (id === script.vary!.target) {
          table.card.dataset.exploreTarget = '';
          if (option.added?.length) table.highlightRows(option.added, 'accent');
        }
        views.push(table);
      }
    }
    stage.dataset.count = String(views.length);
    stage.style.setProperty('--nlk-n', String(views.length));
    stage.append(...views.map((view) => view.card));
    traceable(() => this.lineage(i), tablesOf(views));
    stage.hidden = true;
    this.stage.after(stage);
    this.stages.set(i, stage);
    this.name(stage, option.label);
    return stage;
  }

  /** The facts, caption, rows changed and data for option `i`. */
  private describe(i: number) {
    const vary = this.script.vary!;
    const option = vary.options[i];
    option.facts?.forEach((fact, f) => this.factValues[f] && (this.factValues[f].textContent = fact.text));
    const { notes } = this;
    // This option's text; an empty value (a blank cell) hides its box. A callout's text follows its chip.
    const put = (box: HTMLElement | undefined, value: string | undefined, chip = true) => {
      if (!box || value === undefined) return;
      (chip ? box.lastChild! : box).textContent = chip ? ` ${value}` : value;
      box.hidden = !value;
    };
    put(this.captionText, option.caption, false);
    put(notes.takeaway, option.takeaway, false);
    put(notes.why, option.why);
    put(notes.pitfall, option.pitfall);
    if (notes.ideas && option.ideas) {
      const items = notes.ideas.querySelectorAll('li');
      option.ideas.forEach((idea, k) => put(items[k], idea, false));
      notes.ideas.hidden = !option.ideas.some(Boolean);
    }
    for (const [id, view] of this.dataViews) view.render(option.tables.get(id) ?? (this.script.objects.get(id) as TableObject).data);
    const own = vary.options[vary.selected].label;
    const count = (n: number) => `${n} ${n === 1 ? 'row' : 'rows'}`;
    const added = option.added?.length ?? 0;
    const removed = option.removed ?? 0;
    const change =
      i === vary.selected
        ? ''
        : added || removed
          ? `Against ${own}: ${[added && `${count(added)} added`, removed && `${count(removed)} removed`].filter(Boolean).join(', ')}.`
          : `Against ${own}: the same rows.`;
    this.diff.textContent = change;
    this.diff.hidden = !change;
    // "How to read this" points at the script's own option.
    if (this.guideCard) this.guideCard.hidden = i !== vary.selected;
    const rows = option.tables.get(vary.target)?.rows.length ?? 0;
    return `${vary.label}: ${option.label}. ${count(rows)}.${change ? ` ${change}` : ''}`;
  }

  private show(i: number) {
    if (i === this.current) return;
    const previous = this.stages.get(this.current);
    const next = this.stageFor(i);
    this.current = i;
    this.buttons.forEach((button, j) => button.setAttribute('aria-pressed', String(j === i)));
    if (previous) previous.hidden = true;
    next.hidden = false;
    this.live.textContent = this.describe(i);
    // Focus stays on the option chosen: a switch can close what had it (an open trace), and WebKit
    // doesn't focus a clicked button, so it would be left on the page body.
    this.buttons[i].focus({ preventScroll: true });
    if (reducedMotion()) return;
    void animate(next, [{ opacity: 0.25, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'ease-out' });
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
    traceable(() => script.objects, tablesOf([...this.views.values()].flat()));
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
    node.style.setProperty('--nlk-only', this.tone(s));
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
      item.style.setProperty('--nlk-only', this.tone(this.script.compare!.sides.indexOf(side)));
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
    // The point's number, drawn as a badge (an attribute, so the text stays the point's own).
    this.beatText!.dataset.step = String(this.beat + 1);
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
