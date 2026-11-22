import * as z from 'zod';
import { readPath } from './template.js';
import { defineTool, type DefinedTool } from './tool.js';
export { refFor, type OutputRef } from './ref.js';

const inspectInput = z.object({
  ref: z.string().describe('The ref a tool returned'),
  path: z
    .string()
    .optional()
    .describe('Dot path into the output, e.g. "rows" or "rows.3.name". Omit for the top level'),
  offset: z.number().int().min(0).optional().describe('For lists and text: where to start'),
  limit: z.number().int().min(1).max(200).optional().describe('For lists: how many items (default 20)'),
  find: z.string().optional().describe('Only list items, or lines of text, that contain this'),
});

const MAX_CHARS = 8000;

/** One slice of a value, small enough for the context. */
function slice(value: unknown, offset = 0, limit = 20) {
  if (Array.isArray(value))
    return { value: value.slice(offset, offset + limit), total: value.length, offset };
  if (typeof value === 'string')
    return { value: value.slice(offset, offset + MAX_CHARS), total: value.length, offset };
  if (value && typeof value === 'object') {
    // An object shows its keys and the short values; long ones by path.
    const entries = Object.entries(value).map(([key, item]) => {
      const text = JSON.stringify(item) ?? '';
      return [key, text.length > 200 ? `<${Array.isArray(item) ? `list of ${item.length}` : typeof item}: inspect "${key}">` : item];
    });
    return { value: Object.fromEntries(entries) };
  }
  return { value };
}

/**
 * The `inspect` tool, for outputs stored by reference: the model reads a
 * path, a page of a list or a stretch of text instead of the whole output.
 * `lookup` returns the output for a ref (as the client may see it).
 */
export function inspectTool(lookup: (ref: string) => unknown): DefinedTool<z.infer<typeof inspectInput>, unknown, unknown> {
  return defineTool({
    name: 'inspect',
    description:
      'Reads part of a stored tool output by its ref: a path, a page of a list or a stretch of text.',
    input: inspectInput,
    ui: { kind: 'hidden' },
    execute: async ({ ref, path, offset, limit, find }) => {
      const output = lookup(ref);
      if (output === undefined) return { error: `No stored output has the ref "${ref}"` };
      let value = path ? readPath(output, path) : output;
      if (find && value !== undefined) {
        const needle = find.toLowerCase();
        value = Array.isArray(value)
          ? value.filter((item) => JSON.stringify(item).toLowerCase().includes(needle))
          : typeof value === 'string'
            ? value.split(/\r?\n/).filter((line) => line.toLowerCase().includes(needle)).join(String.fromCharCode(10))
            : value;
      }
      if (value === undefined) return { error: `The output has nothing at "${path}"` };
      const result = slice(value, offset, limit);
      const text = JSON.stringify(result);
      return text.length <= MAX_CHARS
        ? result
        : { ...result, value: text.slice(0, MAX_CHARS), truncated: true, hint: 'Ask for a deeper path or a smaller limit' };
    },
  });
}
