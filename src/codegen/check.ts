import type { JsonSchema, Manifest, ManifestTool } from '../core/manifest.js';

export interface CheckIssue {
  level: 'breaking' | 'warning';
  tool: string;
  /** Where: `input.steps[].lessonId`, `actions.grade.input`, ... */
  path: string;
  message: string;
}

/** Whether the client reads a value (tool inputs and outputs it shows) or
 * writes it (answers to human tools, action inputs). */
type Side = 'reads' | 'writes';

const typeOf = (schema: JsonSchema): string | undefined => {
  if (schema.const !== undefined) return typeof schema.const === 'object' ? 'object' : typeof schema.const;
  if (typeof schema.type === 'string') return schema.type === 'integer' ? 'number' : schema.type;
  return undefined;
};

const variants = (schema: JsonSchema) => (schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined;

/** A label for a union member, by its discriminator (`component`, `kind`,
 * `type`) when it has one. */
const variantKey = (schema: JsonSchema, index: number) => {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  for (const key of ['component', 'kind', 'type'])
    if (properties[key]?.const !== undefined) return `${key}=${String(properties[key].const)}`;
  return String(index);
};

function compare(before: JsonSchema, after: JsonSchema, side: Side, tool: string, path: string, issues: CheckIssue[]) {
  const push = (level: CheckIssue['level'], message: string, at = path) => issues.push({ level, tool, path: at, message });
  const a = typeOf(before);
  const b = typeOf(after);
  if (a && b && a !== b) return push('breaking', `type changed from ${a} to ${b}`);
  if (before.const !== undefined && after.const !== undefined && before.const !== after.const)
    return push('breaking', `value changed from ${JSON.stringify(before.const)} to ${JSON.stringify(after.const)}`);

  const enumA = before.enum as unknown[] | undefined;
  const enumB = after.enum as unknown[] | undefined;
  if (enumA && enumB) {
    const removed = enumA.filter((value) => !enumB.includes(value));
    const added = enumB.filter((value) => !enumA.includes(value));
    if (removed.length && side === 'writes') push('breaking', `no longer accepts ${removed.map(String).join(', ')}`);
    if (added.length && side === 'reads') push('warning', `may now be ${added.map(String).join(', ')}, which older clients don't know`);
  }

  const va = variants(before);
  const vb = variants(after);
  if (va && vb) {
    const keyed = new Map(vb.map((variant, i) => [variantKey(variant, i), variant]));
    va.forEach((variant, i) => {
      const key = variantKey(variant, i);
      const match = keyed.get(key);
      if (!match) push(side === 'writes' ? 'breaking' : 'warning', `the ${key} variant was removed`, `${path}<${key}>`);
      else compare(variant, match, side, tool, `${path}<${key}>`, issues);
    });
    return;
  }

  if (a === 'object' || before.properties || after.properties) {
    const pa = (before.properties ?? {}) as Record<string, JsonSchema>;
    const pb = (after.properties ?? {}) as Record<string, JsonSchema>;
    const ra = new Set((before.required ?? []) as string[]);
    const rb = new Set((after.required ?? []) as string[]);
    for (const key of Object.keys(pa)) {
      const at = path ? `${path}.${key}` : key;
      if (!(key in pb)) {
        // One new field of the same type in its place reads as a rename.
        const added = Object.keys(pb).filter((other) => !(other in pa) && typeOf(pb[other]) === typeOf(pa[key]));
        const renamed = added.length === 1 ? `was renamed to "${added[0]}"` : undefined;
        if (side === 'reads') push('breaking', renamed ? `${renamed}; clients that show it will break` : 'was removed; clients that show it will break', at);
        else if (after.additionalProperties === false) push('breaking', 'is no longer accepted', at);
        continue;
      }
      if (side === 'reads' && ra.has(key) && !rb.has(key)) push('warning', 'is now optional; clients may assume it is there', at);
      compare(pa[key], pb[key], side, tool, at, issues);
    }
    for (const key of Object.keys(pb)) {
      if (key in pa) continue;
      if (side === 'writes' && rb.has(key)) push('breaking', 'is new and required; older clients don\'t send it', path ? `${path}.${key}` : key);
    }
    for (const key of rb) if (key in pa && !ra.has(key) && side === 'writes') push('breaking', 'is now required', path ? `${path}.${key}` : key);
  }

  if (before.items && after.items && !Array.isArray(before.items))
    compare(before.items as JsonSchema, after.items as JsonSchema, side, tool, `${path}[]`, issues);
}

/**
 * The changes between two manifests that would break clients built for the
 * old one: removed tools, props or actions, changed types, new required
 * fields in what clients send. Also flags `prefetch` on tools that aren't
 * `readOnly` and `idempotent`. Run it in CI: `nitrolus check --before ... --after ...`.
 */
export function checkManifests(before: Manifest, after: Manifest): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const next = new Map(after.tools.map((tool) => [tool.name, tool]));
  for (const old of before.tools) {
    const tool = next.get(old.name);
    if (!tool) {
      issues.push({ level: 'breaking', tool: old.name, path: '', message: 'the tool was removed' });
      continue;
    }
    if (tool.execution !== old.execution)
      issues.push({ level: 'breaking', tool: tool.name, path: 'execution', message: `changed from ${old.execution} to ${tool.execution}` });
    if (old.ui?.component && tool.ui?.component !== old.ui.component)
      issues.push({ level: 'warning', tool: tool.name, path: 'ui', message: `now shows as ${tool.ui?.component ?? tool.ui?.kind}` });
    compare(old.input, tool.input, 'reads', tool.name, 'input', issues);
    if (old.output && tool.output)
      compare(old.output, tool.output, old.execution === 'human' ? 'writes' : 'reads', tool.name, 'output', issues);
    for (const [name, action] of Object.entries(old.actions ?? {})) {
      const now = tool.actions?.[name];
      if (!now) {
        issues.push({ level: 'breaking', tool: tool.name, path: `actions.${name}`, message: 'the action was removed' });
        continue;
      }
      compare(action.input, now.input, 'writes', tool.name, `actions.${name}.input`, issues);
      if (action.output && now.output) compare(action.output, now.output, 'reads', tool.name, `actions.${name}.output`, issues);
    }
  }
  for (const tool of after.tools) issues.push(...lintTool(tool));
  return issues;
}

function lintTool(tool: ManifestTool): CheckIssue[] {
  if (tool.prefetch && !(tool.annotations?.readOnly && tool.annotations?.idempotent))
    return [{ level: 'breaking', tool: tool.name, path: 'prefetch', message: 'prefetch needs a readOnly and idempotent tool' }];
  return [];
}
