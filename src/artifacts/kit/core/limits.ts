/**
 * Bounds for scene-kit scripts. Shared by the API validator and the
 * browser runtime, so both accept exactly the same scripts. DOM-free and
 * dependency-free: the browser bundle imports this file directly.
 */
export const LIMITS = {
  /** Canonical JSON of a whole script. */
  scriptBytes: 24 * 1024,
  /** The escaped `#<prefix>-scenes` text as stored (`<`, `>`, `&` become `\uXXXX`). */
  escapedBytes: 64 * 1024,
  jsonDepth: 12,
  jsonNodes: 3_000,
  objects: 12,
  scenes: { min: 2, max: 14 },
  /** A film: one idea per scene, little to read (see filmScene in scene.ts). */
  film: { scenes: { min: 3, max: 10 }, visuals: 2, title: 48, caption: 140, codeLines: 3, rows: 10, columns: 4, actions: 4, answer: 12 },
  sceneShow: 4,
  sceneActions: 6,
  sceneBeats: 16,
  totalMs: 150_000,
  hold: { min: 2_000, max: 12_000 },
  title: 80,
  objectTitle: 40,
  takeaway: 200,
  caption: 220,
  stepTitle: 60,
  note: 120,
  /** Narration: an action's say, a scene's why, the recap's key ideas and pitfall, a compare side's why, snapshot facts. */
  say: 90,
  why: 160,
  ideas: { min: 2, max: 4, text: 120 },
  pitfall: 140,
  sideWhy: 120,
  facts: { max: 4, label: 24 },
  cellText: 40,
  table: { columns: 6, rows: 12 },
  derived: { columns: 8, rows: 40, depth: 6 },
  joinPairs: 400,
  predicate: { leaves: 6, depth: 2, inList: 8 },
  code: { chars: 1_200, lines: 24 },
  callArgsBytes: 2 * 1024,
  callsPerScene: 6,
  /** Longest one custom function may animate for; the player stops it there. */
  callMs: 5_000,
  dist: {
    drawsPerAction: 200_000,
    drawsPerScript: 1_000_000,
    bins: 60,
    binomialN: 1_000,
  },
  custom: { height: { min: 160, max: 640 } },
  chart: { points: 24 },
} as const;

export const ID = /^[a-z][a-z0-9_]{0,23}$/;
export const NAME = /^[a-z_][a-z0-9_]{0,23}$/;
export const ALIAS = /^[a-z]{1,8}$/;

/** A problem with a script, addressed by its JSON path. */
export class KitError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
  }
}

/**
 * Rejects input too deep or too large before anything recursive (including
 * JSON.stringify) touches it. Iterative, so hostile nesting can't overflow
 * the stack.
 */
export function guardJson(value: unknown) {
  const pending: [unknown, number][] = [[value, 0]];
  let nodes = 0;
  while (pending.length) {
    const [current, depth] = pending.pop()!;
    if (++nodes > LIMITS.jsonNodes)
      throw new KitError('(root)', `more than ${LIMITS.jsonNodes} JSON values; make the script smaller`);
    if (depth > LIMITS.jsonDepth)
      throw new KitError('(root)', `nested more than ${LIMITS.jsonDepth} levels deep`);
    if (current !== null && typeof current === 'object')
      for (const child of Object.values(current)) pending.push([child, depth + 1]);
  }
}

/** UTF-8 length without TextEncoder allocation of huge strings twice. */
export function utf8Length(text: string) {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/** The text `scriptSafeJson` stores for a value: JSON with HTML-significant characters escaped. */
export function escapedJson(value: unknown) {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}
