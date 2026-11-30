import { sampleOf } from '../client/samples.js';
import type { Manifest, ManifestTool } from '../core/manifest.js';
import { checkManifests, type CheckIssue } from './check.js';
import { pascal } from './generate.js';

/** A source file of the app's screen code. */
export interface SourceFile {
  path: string;
  text: string;
}

/** The manifest a generated client module was written from, or undefined
 * when the text isn't one. */
export function embeddedManifest(module: string): Manifest | undefined {
  const start = module.indexOf('export const manifest: Manifest = ');
  if (start === -1) return undefined;
  const json = module.slice(module.indexOf('{', start));
  const end = json.lastIndexOf('};');
  try {
    const manifest = JSON.parse(json.slice(0, end + 1)) as Manifest;
    return manifest.version === 1 && Array.isArray(manifest.tools) ? manifest : undefined;
  } catch {
    return undefined;
  }
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether a file names a tool as an object key, e.g. `'add-to-cart': Card`
 * or `quiz: { done }`: how renderers are registered. */
const registers = (text: string, name: string) =>
  new RegExp(`(['"\`])${escape(name)}\\1\\s*:` + (/^[A-Za-z_$][\w$]*$/.test(name) ? `|(^|[\\s{,])${escape(name)}\\s*:` : ''), 'm').test(text);

/** Lines in `files` that use `field` (as `.field`, `field:` or `{ field }`). */
function usesOf(files: readonly SourceFile[], field: string) {
  const pattern = new RegExp(`(\\.|\\b)${escape(field)}\\b\\s*[:,}?.)\\]]|\\.${escape(field)}\\b`);
  return files.flatMap((file) =>
    file.text.split('\n').flatMap((line, index) => (pattern.test(line) ? [`${file.path}:${index + 1}`] : [])),
  );
}

/**
 * Checks the app's screen code against the server's tools, before a
 * release:
 * - the generated client module is current (`generated`): fields the server
 *   removed or renamed are listed with the screen code still using them;
 * - every `card` tool has a renderer somewhere in `files` (a tool without
 *   one would show only its name), with the command that makes one.
 */
export function checkScreen({
  manifest,
  generated,
  files = [],
}: {
  manifest: Manifest;
  /** The generated client module's text (`nitrolus generate --out`). */
  generated?: string;
  /** The app's screen code, searched for renderers and field uses. */
  files?: readonly SourceFile[];
}): CheckIssue[] {
  const issues: CheckIssue[] = [];
  if (generated !== undefined) {
    const before = embeddedManifest(generated);
    if (!before)
      issues.push({ level: 'breaking', tool: '*', path: '', message: "the client module isn't one nitrolus generate wrote" });
    else if (JSON.stringify(before) !== JSON.stringify(manifest)) {
      const changes = checkManifests(before, manifest);
      for (const change of changes) {
        if (change.level !== 'breaking' || !change.path) {
          issues.push(change);
          continue;
        }
        // The screen pieces that mention this tool and still use the field.
        const field = change.path.split(/[.[\]<>]+/).filter(Boolean).at(-1)!;
        const mentioning = files.filter((file) => file.text.includes(change.tool) || file.text.includes(pascal(change.tool)));
        const uses = ['input', 'output', 'execution'].includes(field) ? [] : usesOf(mentioning, field);
        issues.push({
          ...change,
          message: uses.length
            ? `${change.message}. ${uses.length} place(s) still use "${field}": ${uses.slice(0, 5).join(', ')}${uses.length > 5 ? ', ...' : ''}`
            : change.message,
        });
      }
      issues.push({ level: 'breaking', tool: '*', path: '', message: 'the client module is out of date: run nitrolus generate' });
    }
  }
  if (files.length)
    for (const tool of manifest.tools)
      if (tool.ui?.kind === 'card' && !files.some((file) => registers(file.text, tool.name)))
        issues.push({
          level: 'breaking',
          tool: tool.name,
          path: 'ui',
          message: `is a card tool with no screen piece yet. Run "nitrolus scaffold ${tool.name}" to create one`,
        });
  return issues;
}

/**
 * A module of sample input and output for every tool, typed by the
 * generated `ToolTypes`: test data and story data for a card before the
 * server side exists. Change the values to read like real data; generate
 * again only for new tools.
 */
export function generateSamplesModule(manifest: Manifest, { typesFrom = './nitrolus.gen' }: { typesFrom?: string } = {}) {
  const tools = [...manifest.tools].sort((a, b) => a.name.localeCompare(b.name));
  const body = tools
    .map((tool) => {
      const { input, output } = sampleOf(tool);
      return `  ${JSON.stringify(tool.name)}: ${JSON.stringify({ input, ...(tool.output && { output }) }, null, 2).replace(/\n/g, '\n  ')},`;
    })
    .join('\n');
  return [
    '// Sample data for every tool, from `nitrolus generate --samples`. Edit freely.',
    `import type { ToolTypes } from '${typesFrom}';`,
    '',
    'export const samples: { [NAME in keyof ToolTypes]: { input: ToolTypes[NAME]["input"]; output?: ToolTypes[NAME]["output"] } } = {',
    body,
    '};',
    '',
  ].join('\n');
}

const fieldsOf = (schema: unknown): string[] =>
  Object.keys(((schema ?? {}) as { properties?: Record<string, unknown> }).properties ?? {});

/**
 * A starter screen piece for a tool, designed state by state: the states
 * that make it special are written out, the rest come built in. Generated
 * once, then yours.
 */
export function scaffoldCard(tool: ManifestTool, { typesFrom = './nitrolus.gen', importFrom = 'nitrolus' }: { typesFrom?: string; importFrom?: string } = {}) {
  const name = `${pascal(tool.name)}Card`;
  const key = JSON.stringify(tool.name);
  const outputs = fieldsOf(tool.output).slice(0, 6);
  const inputs = fieldsOf(tool.input).slice(0, 6);
  const rows = (fields: string[], source: 'input' | 'output') =>
    fields.map((field) => `          <dt>${field}</dt>\n          <dd>{show(call.${source}?.${/^[A-Za-z_$][\w$]*$/.test(field) ? field : `[${JSON.stringify(field)}]`})}</dd>`).join('\n');
  const asks = tool.execution === 'human';
  const approves = !!tool.approval || tool.taintPolicy === 'approve' || !!tool.annotations?.destructive;
  const slots = [
    ...(approves
      ? [
          `  /** Waiting for the user's OK: what will happen, in their words. */
  approval: ({ call }) => (
    <div className="card" role="group" aria-label="Allow ${tool.name}?">
      <dl>
${rows(inputs, 'input')}
      </dl>
      <button type="button" onClick={() => call.approve?.(true)}>Go ahead</button>
      <button type="button" onClick={() => call.approve?.(false)}>Not now</button>
    </div>
  ),`,
        ]
      : []),
    ...(asks
      ? [
          `  /** The question, waiting for the user's answer. */
  answer: ({ call }) => (
    <div className="card">
      <dl>
${rows(inputs, 'input')}
      </dl>
      <button type="button" onClick={() => call.answer?.(${JSON.stringify(sampleOf(tool).output)} as never)}>Answer</button>
    </div>
  ),`,
        ]
      : []),
    `  /** The result. */
  done: ({ call }) => (
    <div className="card">
      <dl>
${rows(outputs.length ? outputs : inputs, outputs.length ? 'output' : 'input')}
      </dl>
    </div>
  ),`,
  ];
  return `import type { ToolStates } from '${importFrom}/react';
import type { ToolTypes } from '${typesFrom}';

type Tool = ToolTypes[${key}];

const show = (value: unknown) => (typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? ''));

/**
 * ${tool.name}, designed state by state. States left out are built in: a
 * status line while it fills in and runs, the approval prompt, a failure
 * with Try again, and a line when it's declined. Preview every state with
 * <ToolPreview tools={manifest} tool=${key} renderers={{ ${key}: ${name} }} />.
 *
 * Register it: <AssistantPanel renderers={{ ${key}: ${name} }} />
 */
export const ${name}: ToolStates<Tool['input'], Tool['output']> = {
${slots.join('\n')}
};
`;
}
