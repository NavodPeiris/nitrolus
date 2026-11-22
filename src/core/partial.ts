import type * as z from 'zod';

/** A path into a JSON value: object keys and array indexes. */
export type JsonPath = (string | number)[];

/**
 * The path still being written in a partly streamed JSON value: the last
 * key or item at each level. Everything off this spine is complete.
 */
export function openPath(value: unknown): JsonPath {
  const path: JsonPath = [];
  let node = value;
  for (;;) {
    if (Array.isArray(node)) {
      if (!node.length) return path;
      path.push(node.length - 1);
      node = node[node.length - 1];
    } else if (node && typeof node === 'object') {
      const keys = Object.keys(node);
      if (!keys.length) return path;
      const last = keys[keys.length - 1];
      path.push(last);
      node = (node as Record<string, unknown>)[last];
    } else return path;
  }
}

/** Whether `path` is on the open spine (so its value may still change). */
export const isOpen = (path: JsonPath, open: JsonPath) => path.every((part, i) => open[i] === part);

export const toPointer = (path: JsonPath) => (path.length ? `/${path.join('/')}` : '');

/** Whether a guard pattern like `/items/*\/id` matches a pointer. */
export function pointerMatches(pattern: string, pointer: string) {
  const a = pattern.split('/');
  const b = pointer.split('/');
  return a.length === b.length && a.every((part, i) => part === '*' || part === b[i]);
}

export function readJsonPath(value: unknown, path: JsonPath): unknown {
  let node = value;
  for (const part of path) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string | number, unknown>)[part];
  }
  return node;
}

type Def = {
  type: string;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  innerType?: z.ZodType;
  valueType?: z.ZodType;
  items?: z.ZodType[];
};
const defOf = (schema: z.ZodType) => (schema as unknown as { _zod: { def: Def } })._zod.def;

/** The sub-schema at one step of a path, through optional and nullable. */
export function childSchema(schema: z.ZodType | undefined, key: string | number): z.ZodType | undefined {
  let node = schema;
  while (node && defOf(node).innerType && !['object', 'array', 'record', 'tuple'].includes(defOf(node).type))
    node = defOf(node).innerType;
  if (!node) return undefined;
  const def = defOf(node);
  if (def.type === 'object') return def.shape?.[String(key)];
  if (def.type === 'array') return def.element;
  if (def.type === 'record') return def.valueType;
  if (def.type === 'tuple') return def.items?.[Number(key)];
  return undefined;
}

/**
 * The finished subtrees of a partly streamed value that weren't reported
 * before, each with its path: the largest ones off the open spine.
 */
export function newlyComplete(value: unknown, done: boolean, seen: Set<string>): { path: JsonPath; value: unknown }[] {
  const open = done ? [] : openPath(value);
  const found: { path: JsonPath; value: unknown }[] = [];
  const walk = (node: unknown, path: JsonPath) => {
    const entries: [string | number, unknown][] = Array.isArray(node)
      ? node.map((item, i) => [i, item])
      : node && typeof node === 'object'
        ? Object.entries(node)
        : [];
    for (const [key, child] of entries) {
      const childPath = [...path, key];
      if (!done && isOpen(childPath, open)) {
        walk(child, childPath);
        continue;
      }
      const pointer = toPointer(childPath);
      if (seen.has(pointer)) continue;
      seen.add(pointer);
      found.push({ path: childPath, value: child });
    }
  };
  walk(value, []);
  return found;
}
