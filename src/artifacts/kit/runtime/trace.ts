/**
 * Trace Inspector (prototype): tap or press Enter on a computed row to see the
 * source rows it came from, read from row provenance (`identities()`), with a
 * line for the cases learners ask about: a group's member rows, an outer join
 * row whose other side is NULL, and the copy a UNION kept. The same source
 * rows are marked in any source table on the page. The row again, Close or
 * Escape (inside its table) closes it; so does the table showing new rows.
 */
import { identities } from '../core/formats.js';
import type { KitObject, TableObject } from '../core/scene.js';
import { el, TableView } from './views.js';

/** `lineage`: the objects whose data is on screen now (an explorer's selected option). */
/** Every source table placed on the page (an explorer adds each option's stage). */
const sources = new Set<TableView>();
let hints = 0;

export function traceable(lineage: () => Map<string, KitObject>, views: TableView[]) {
  // Source rows lit on the page, only where they are visible; none when `keys` is empty.
  const light = (keys = new Set<string>()) => {
    for (const view of sources) {
      const shown = view.card.isConnected && !view.card.closest('[hidden]');
      view.rows.forEach((tr, key) => tr.classList.toggle('nlk-traced', shown && keys.has(key)));
    }
  };
  for (const view of views) if (!view.object.derive) sources.add(view);
  for (const view of views) {
    const derive = view.object.derive;
    if (!derive) continue;
    // Screen readers hear the action when a row takes focus (a table row has no role that says it).
    const hint = el('p', 'nlk-marker', 'Press Enter on a row to see the source rows it comes from.');
    hint.id = view.traced = `nlk-trace-hint-${++hints}`;
    view.card.append(hint);
    view.rows.forEach((tr) => ((tr.tabIndex = 0), tr.setAttribute('aria-describedby', hint.id)));
    let sheet: HTMLElement | undefined;
    let from: HTMLElement | undefined;
    const close = () => {
      sheet?.remove();
      from?.classList.remove('nlk-tracing');
      light();
      sheet = undefined;
    };
    view.untrace = close;
    const pick = (tr: HTMLElement) => {
      const objects = lineage();
      const row = view.data?.rows.find((r) => r.key === tr.dataset.key);
      const id = row && identities(objects, view.object.id).get(row.key);
      if (!row || id === undefined) return;
      const again = sheet && tr === from;
      close();
      if (again) return;
      from = tr;
      const keys = new Set(id.split('\u0000'));
      const count = (n: number) => `${n} source ${n === 1 ? 'row' : 'rows'}`;
      sheet = el('section', 'nlk-trace');
      const top = el('div', 'nlk-trace-top');
      const head = el('h3', 'nlk-trace-head', `Where this row comes from: ${count(keys.size)}`);
      head.tabIndex = -1;
      const shut = el('button', 'nlk-recap-toggle', 'Close');
      shut.type = 'button';
      shut.onclick = () => (close(), tr.focus());
      top.append(head, shut);
      sheet.append(top);
      const why = row.side
        ? `No ${row.side === 'left' ? 'right' : 'left'} row matched, so those columns are NULL.`
        : derive.op === 'union'
          ? 'UNION keeps one copy of rows that repeat; this is the copy kept.'
          : row.from.length > 1 && view.object.inputs.length < 2
            ? `${row.from.length} rows combine into this one.`
            : '';
      if (why) sheet.append(el('p', 'nlk-trace-why', why));
      // One small table per source table, its matching rows in order.
      for (const object of objects.values()) {
        if (object.type !== 'table' || object.derive) continue;
        const rows = object.data.rows.filter((r) => keys.has(r.key));
        if (rows.length) sheet.append(new TableView({ ...object, data: { ...object.data, rows } } as TableObject).card);
      }
      tr.classList.add('nlk-tracing');
      view.card.append(sheet);
      light(keys);
      head.focus();
    };
    const rowOf = (event: Event) => (event.target as Element).closest?.<HTMLElement>('tbody tr[tabindex]');
    view.body.onclick = (event) => {
      const tr = rowOf(event);
      if (tr) pick(tr);
    };
    // Enter or Space on a row opens it; Escape anywhere in this table's card closes its trace.
    view.card.onkeydown = (event) => {
      const tr = rowOf(event);
      if (event.key === 'Escape' && sheet) {
        const back = from;
        close();
        back?.focus();
      } else if (tr && view.body.contains(tr) && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        pick(tr);
      }
    };
  }
}
