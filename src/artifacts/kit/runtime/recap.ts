/**
 * The notes: the explainer as something to read. The takeaway in one
 * sentence, the key ideas, then every step with its explanation, what
 * happened (its narration), why it matters, and the code it ran beside the
 * result it produced; last, the common mistake. Built from the compiled
 * script, so it needs no playback and shows final results without animating
 * anything. Steps whose result only exists while playing (sampling, custom
 * drawings) show their text alone.
 */
import type { ChartObject, CodeObject, CompiledScript, Scene, TableObject, Tone } from '../core/scene.js';
import type { Table } from '../core/sql.js';
import { tokenize } from './tokens.js';
import { el, TableView } from './views.js';
import { ChartView } from './chart.js';

/** Rows shown per table before "+ n more rows". */
const RECAP_ROWS = 6;

type Snapshot =
  | { kind: 'table'; object: TableObject; keys?: string[]; tone?: Tone }
  | { kind: 'code'; object: CodeObject; lines: number[]; tone: Tone }
  | { kind: 'chart'; object: ChartObject; keys?: string[]; tone?: Tone };

/** The result a scene is about: what it built or picked out, else its source table, else the code it ran. */
export function snapshotOf(script: CompiledScript, scene: Scene): Snapshot | undefined {
  const actions = [...scene.actions].reverse();
  for (const action of actions) {
    const object = 'target' in action && action.target ? script.objects.get(action.target) : undefined;
    if (object?.type === 'chart' && (action.do === 'build' || (action.do === 'highlight' && action.keys?.length)))
      return { kind: 'chart', object, ...(action.do === 'highlight' && { keys: action.keys, tone: action.tone }) };
    if (action.do === 'build') return { kind: 'table', object: object as TableObject };
    if (action.do === 'highlight' && action.keys?.length)
      return { kind: 'table', object: object as TableObject, keys: action.keys, tone: action.tone };
  }
  // A scene that introduces its inputs: the source table beats a code line.
  const source = scene.show.map((id) => script.objects.get(id)).find((object) => object?.type === 'table' && !object.derive);
  if (source) return { kind: 'table', object: source as TableObject };
  const lines = actions.find((action) => action.do === 'lines');
  return lines ? { kind: 'code', object: script.objects.get(lines.target) as CodeObject, lines: lines.lines, tone: lines.tone } : undefined;
}

function tablePreview(snapshot: Extract<Snapshot, { kind: 'table' }>) {
  const data = snapshot.object.data;
  // Picked-out rows first, so a long table still shows what the step meant.
  const picked = new Set(snapshot.keys ?? []);
  const rows = picked.size ? [...data.rows.filter((r) => picked.has(r.key)), ...data.rows.filter((r) => !picked.has(r.key))] : data.rows;
  const shown: Table = { ...data, rows: rows.slice(0, RECAP_ROWS) };
  const view = new TableView(snapshot.object);
  view.render(shown);
  if (snapshot.tone) for (const key of picked) view.rows.get(key)?.classList.add(`nlk-tone-${snapshot.tone}`);
  const box = el('div', 'nlk-recap-result');
  const total = `${data.rows.length} ${data.rows.length === 1 ? 'row' : 'rows'}`;
  box.append(view.body, el('p', 'nlk-recap-more', shown.rows.length < data.rows.length ? `Showing ${shown.rows.length} of ${total}` : total));
  return box;
}

function chartPreview(script: CompiledScript, snapshot: Extract<Snapshot, { kind: 'chart' }>) {
  const source = script.objects.get(snapshot.object.source) as TableObject;
  const view = new ChartView(snapshot.object, source);
  view.render(source.data);
  if (snapshot.keys && snapshot.tone) view.highlight(snapshot.keys, snapshot.tone);
  const box = el('div', 'nlk-recap-result');
  box.append(...view.card.querySelectorAll(':scope > .nlk-chart-wrap'));
  return box;
}

function codePreview(snapshot: Extract<Snapshot, { kind: 'code' }>) {
  const box = el('div', 'nlk-recap-result nlk-code-frame');
  const pre = el('pre', 'nlk-code nlk-recap-code');
  const lines = [...new Set(snapshot.lines)].sort((a, b) => a - b);
  for (const n of lines) {
    const row = el('span', `nlk-line nlk-tone-${snapshot.tone}`);
    row.append(el('span', 'nlk-line-no', String(n)));
    const code = el('span', 'nlk-line-code');
    for (const token of tokenize(snapshot.object.lines[n - 1] || ' ', snapshot.object.language)) code.append(el('span', `nlk-tok-${token.kind}`, token.text));
    row.append(code);
    pre.append(row);
  }
  box.append(pre);
  return box;
}

/** The key ideas, as a short list (the notes, a compare and a snapshot). */
export function ideasOf(script: CompiledScript) {
  if (!script.ideas) return [];
  const box = el('section', 'nlk-ideas');
  const list = el('ul');
  for (const idea of script.ideas) list.append(el('li', '', idea));
  box.append(el('h3', '', 'Key ideas'), list);
  return [box];
}

/** A labelled line set apart (a why, the takeaway, the pitfall); nothing when there is no text. */
export function callout(className: string, label: string, text?: string, chip = 'nlk-chip nlk-chip-accent') {
  if (!text) return [];
  const box = el('p', className);
  box.append(el('span', chip, label), ` ${text}`);
  return [box];
}

/** The common mistake, set apart. */
export const pitfallOf = (script: CompiledScript) => callout('nlk-pitfall', 'Watch out', script.pitfall, 'nlk-chip');

export function buildRecap(script: CompiledScript, replay: (step: number) => void) {
  const list = el('ol', 'nlk-recap-list');
  script.scenes.forEach((scene, i) => {
    const item = el('li', 'nlk-card nlk-recap-step');
    const head = el('div', 'nlk-recap-head');
    head.append(el('span', 'nlk-step-num', String(i + 1)), el('h3', 'nlk-recap-title', scene.title));
    const again = el('button', 'nlk-recap-replay', 'Replay');
    again.type = 'button';
    again.setAttribute('aria-label', `Replay step ${i + 1}: ${scene.title}`);
    again.addEventListener('click', () => replay(i));
    head.append(again);
    item.append(head, el('p', 'nlk-recap-text', scene.caption));
    // What happened, in the order it played.
    const said = scene.actions.flatMap((action) => (action.say ? [action.say] : []));
    if (said.length) {
      const list = el('ul', 'nlk-recap-said');
      for (const line of said) list.append(el('li', '', line));
      item.append(list);
    }
    item.append(...callout('nlk-why', 'Why', scene.why));
    // A film scene's answer, so the notes still say what each step found.
    if (scene.answer) item.append(el('span', 'nlk-chip nlk-chip-accent', `= ${scene.answer.text} ${scene.answer.label ?? ''}`.trim()));
    // The code the step ran beside the result it produced (stacked when narrow).
    const snapshot = snapshotOf(script, scene);
    const pair = el('div', 'nlk-recap-pair');
    // The lines it ran, else the code it showed (a film shows a short query without pointing at it).
    const lines = snapshot && snapshot.kind !== 'code' ? [...scene.actions].reverse().find((action) => action.do === 'lines') : undefined;
    const shown = snapshot && snapshot.kind !== 'code' && !lines ? (scene.show.map((id) => script.objects.get(id)).find((object) => object?.type === 'code') as CodeObject | undefined) : undefined;
    if (lines) pair.append(codePreview({ kind: 'code', object: script.objects.get(lines.target) as CodeObject, lines: lines.lines, tone: lines.tone }));
    else if (shown) pair.append(codePreview({ kind: 'code', object: shown, lines: shown.lines.map((_, i) => i + 1).slice(0, 8), tone: 'accent' }));
    if (snapshot) pair.append(snapshot.kind === 'table' ? tablePreview(snapshot) : snapshot.kind === 'chart' ? chartPreview(script, snapshot) : codePreview(snapshot));
    if (pair.firstChild) item.append(pair);
    list.append(item);
  });
  return list;
}
