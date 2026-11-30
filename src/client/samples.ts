import type { JsonSchema, Manifest, ManifestTool } from '../core/manifest.js';
import type { ToolStatus } from '../core/status.js';
import type { ToolPartLike } from './resolver.js';

type Schema = JsonSchema & {
  type?: string | string[];
  properties?: Record<string, Schema>;
  items?: Schema | Schema[];
  prefixItems?: Schema[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  examples?: unknown[];
  format?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  $ref?: string;
  $defs?: Record<string, Schema>;
  definitions?: Record<string, Schema>;
};

const FORMATS: Record<string, string> = {
  email: 'ada@example.com',
  uri: 'https://example.com/item/1',
  url: 'https://example.com/item/1',
  uuid: '3f1c2a8e-6b0d-4c5e-9a71-2d4b8f0e1a23',
  'date-time': '2026-01-15T09:40:00.000Z',
  date: '2026-01-15',
  time: '09:40:00',
  hostname: 'example.com',
  ipv4: '192.0.2.1',
};

/** Words for fields whose names say what they hold. */
const BY_NAME: [RegExp, string][] = [
  [/^(e-?mail)$/i, 'ada@example.com'],
  [/(^|_)(url|href|link)$/i, 'https://example.com/item/1'],
  [/(^|_)id$|Id$/, 'item-1'],
  [/name$/i, 'Ada Lovelace'],
  [/title$/i, 'A sample title'],
  [/(description|summary|text|body|content|message|answer|reason)$/i, 'A short sample sentence that reads like real text.'],
  [/(sql|query|code)$/i, 'SELECT id, name FROM customers LIMIT 5;'],
  [/(color|colour)$/i, '#3b82f6'],
  [/(date|At)$/, '2026-01-15T09:40:00.000Z'],
];

const words = (key: string) =>
  key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .toLowerCase()
    .trim();

/**
 * A plausible value for a JSON Schema, for previews and tests: every
 * property is filled (optional ones too), arrays get two items, and strings
 * follow their format or their field's name. Deterministic: the same schema
 * always gives the same value. `examples` and `default` win when present.
 */
export function sampleFromSchema(schema: JsonSchema | undefined, key = 'value', root: JsonSchema | undefined = schema, depth = 0): unknown {
  const node = (schema ?? {}) as Schema;
  if (depth > 8) return null;
  if (node.$ref) {
    const name = node.$ref.replace(/^#\/(\$defs|definitions)\//, '');
    const defs = ((root as Schema | undefined)?.$defs ?? (root as Schema | undefined)?.definitions ?? {}) as Record<string, Schema>;
    return node.$ref === '#' ? null : sampleFromSchema(defs[name], key, root, depth + 1);
  }
  if (node.const !== undefined) return node.const;
  if (node.examples?.length) return node.examples[0];
  if (node.default !== undefined) return node.default;
  if (node.enum?.length) return node.enum[0];
  const choices = node.anyOf ?? node.oneOf;
  if (choices?.length) {
    const pick = choices.find((choice) => (choice as Schema).type !== 'null') ?? choices[0];
    return sampleFromSchema(pick, key, root, depth + 1);
  }
  if (node.allOf?.length)
    return Object.assign({}, ...node.allOf.map((part) => sampleFromSchema(part, key, root, depth + 1) as object));
  const type = Array.isArray(node.type) ? (node.type.find((t) => t !== 'null') ?? 'null') : (node.type ?? (node.properties ? 'object' : undefined));
  switch (type) {
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const [name, property] of Object.entries(node.properties ?? {}))
        out[name] = sampleFromSchema(property, name, root, depth + 1);
      return out;
    }
    case 'array': {
      if (node.prefixItems) return node.prefixItems.map((item, i) => sampleFromSchema(item, `${key}${i}`, root, depth + 1));
      const item = Array.isArray(node.items) ? node.items[0] : node.items;
      const count = Math.min(Math.max(node.minItems ?? 2, 1), node.maxItems ?? 2);
      return Array.from({ length: count }, (_, i) => {
        const value = sampleFromSchema(item, key.replace(/s$/, ''), root, depth + 1);
        // Two items read as two different things.
        return typeof value === 'string' && !(item as Schema | undefined)?.enum && !(item as Schema | undefined)?.format && i > 0
          ? `${value} ${i + 1}`
          : typeof value === 'number' && i > 0
            ? value + i
            : value;
      });
    }
    case 'string': {
      if (node.format && FORMATS[node.format]) return FORMATS[node.format];
      let text = BY_NAME.find(([pattern]) => pattern.test(key))?.[1] ?? `Sample ${words(key) || 'text'}`;
      if (node.maxLength !== undefined) text = text.slice(0, node.maxLength);
      if (node.minLength !== undefined && text.length < node.minLength) text = text.padEnd(node.minLength, 'x');
      return text;
    }
    case 'integer':
    case 'number': {
      const low = node.minimum ?? (node.exclusiveMinimum !== undefined ? node.exclusiveMinimum + 1 : undefined);
      const value = low ?? (node.maximum !== undefined ? Math.min(node.maximum, 2) : 2);
      return type === 'integer' ? Math.ceil(value) : value;
    }
    case 'boolean':
      return true;
    case 'null':
      return null;
    default:
      return null;
  }
}

/** A tool's sample input and output (from its schemas), with your overrides
 * merged over them. */
export function sampleOf(tool: ManifestTool, overrides: { input?: unknown; output?: unknown } = {}) {
  const merge = (base: unknown, over: unknown) =>
    over === undefined
      ? base
      : base && typeof base === 'object' && !Array.isArray(base) && over && typeof over === 'object' && !Array.isArray(over)
        ? { ...base, ...over }
        : over;
  return {
    input: merge(sampleFromSchema(tool.input), overrides.input),
    output: merge(tool.output ? sampleFromSchema(tool.output) : { ok: true }, overrides.output),
  };
}

/** The states a tool's calls go through: what a preview shows. A tool that
 * may ask first (its tainted calls need approval) shows that state too. */
export function statesOf(tool: ManifestTool): ToolStatus[] {
  if (tool.execution === 'human') return ['streaming-input', 'awaiting-answer', 'done'];
  return [
    'streaming-input',
    ...(tool.approval || tool.taintPolicy === 'approve' || tool.annotations?.destructive ? (['awaiting-approval'] as const) : []),
    'running',
    'done',
    'failed',
    'denied',
  ];
}

const PART_STATE: Record<ToolStatus, string> = {
  'streaming-input': 'input-streaming',
  'awaiting-approval': 'approval-requested',
  'awaiting-answer': 'input-available',
  running: 'input-available',
  done: 'output-available',
  failed: 'output-error',
  denied: 'output-denied',
};

/** Half of an object's fields, as the model has written them so far. */
const partial = (input: unknown) =>
  input && typeof input === 'object' && !Array.isArray(input)
    ? Object.fromEntries(Object.entries(input).slice(0, Math.max(1, Math.ceil(Object.keys(input).length / 2))))
    : input;

/**
 * A tool part in `status`, filled with sample data: render it with a
 * registry's `ToolPart` to see a card in every state without the model, or
 * use it as test data before the server side exists.
 */
export function sampleToolPart(
  tool: ManifestTool,
  status: ToolStatus,
  overrides: { input?: unknown; output?: unknown; errorText?: string } = {},
): ToolPartLike {
  const { input, output } = sampleOf(tool, overrides);
  return {
    type: `tool-${tool.name}`,
    toolCallId: `sample-${tool.name}-${status}`,
    state: PART_STATE[status],
    input: status === 'streaming-input' ? partial(input) : input,
    ...(status === 'done' && { output }),
    ...(status === 'failed' && { errorText: overrides.errorText ?? 'The service did not answer in time.' }),
    ...((status === 'awaiting-approval' || status === 'denied') && {
      approval: { id: `sample-approval-${tool.name}`, ...(status === 'denied' && { approved: false }) },
    }),
  };
}

/** Sample input and output for every tool in a manifest, by name. */
export function manifestSamples(manifest: Manifest, overrides: Record<string, { input?: unknown; output?: unknown }> = {}) {
  return Object.fromEntries(manifest.tools.map((tool) => [tool.name, sampleOf(tool, overrides[tool.name])]));
}
