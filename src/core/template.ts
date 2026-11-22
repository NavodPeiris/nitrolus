const PLACEHOLDER = /{{\s*([\w.$-]+)\s*}}/g;

/** The value at a dotted `path` in `data`, or undefined. */
export function readPath(data: unknown, path: string): unknown {
  let value: unknown = data;
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function show(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) return value.map(show).filter(Boolean).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * Fills `{{path}}` placeholders from `data`, e.g. `Searching {{input.query}}`
 * with `{ input: { query: 'joins' } }`. Missing values become empty, arrays
 * become comma lists. Labels and effect tags use this, so they stay plain
 * strings in the manifest and need no template engine on the client.
 */
export function fillTemplate(template: string, data: unknown): string {
  return template
    .replace(PLACEHOLDER, (_, path: string) => show(readPath(data, path)))
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Whether every placeholder in `template` has a value in `data`. */
export function isTemplateComplete(template: string, data: unknown): boolean {
  for (const [, path] of template.matchAll(PLACEHOLDER)) {
    const value = readPath(data, path);
    if (value === undefined || value === null || value === '') return false;
  }
  return true;
}
