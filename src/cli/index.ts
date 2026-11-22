#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import type { Manifest } from '../core/manifest.js';
import { generateClientModule } from '../codegen/generate.js';
import { checkManifests } from '../codegen/check.js';
import { extractComponents } from '../codegen/components.js';
import { diffTapes, type Tape } from '../engine/tape.js';

const USAGE = `Usage:
  nitrolus generate --manifest <file or URL> --out <file.ts>
      Writes the client module for a manifest: tool types, the ToolTypes map
      and the manifest itself. Produce the manifest with createManifest().

  nitrolus diff <before.tape.json> <after.tape.json>
      Shows the steps where two recorded runs said or did something
      different (e.g. a tape and its fork). Exits 1 when they differ.

  nitrolus components --src <dir or file> [--src ...] --out <catalog.json>
      Reads exported components tagged @nitrolus.render and writes their
      props as JSON Schema, for renderTool({ catalog }). Needs typescript.

  nitrolus check --before <manifest or URL> --after <manifest or URL>
      Lists changes that would break clients built for the old manifest.
      Exits 1 when something breaks.`;

async function filesUnder(path: string): Promise<string[]> {
  const { readdir, stat } = await import('node:fs/promises');
  const { join } = await import('node:path');
  if (!(await stat(path)).isDirectory()) return [path];
  const entries = await readdir(path, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(tsx?|mts)$/.test(entry.name) && !/\.(test|spec|d)\./.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

async function components(args: string[]) {
  const { values } = parseArgs({ args, options: { src: { type: 'string', multiple: true }, out: { type: 'string' } } });
  if (!values.src?.length || !values.out) {
    console.error(USAGE);
    return 1;
  }
  let ts: Parameters<typeof extractComponents>[0];
  try {
    const loaded: any = await import('typescript');
    ts = loaded.default ?? loaded;
  } catch {
    console.error('nitrolus components needs the typescript package installed.');
    return 1;
  }
  const files = (await Promise.all(values.src.map(filesUnder))).flat();
  const catalog = extractComponents(ts, files);
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(values.out, JSON.stringify(catalog, null, 2) + '\n');
  console.log(`Wrote ${Object.keys(catalog.components).length} components to ${values.out}`);
  return 0;
}

async function check(args: string[]) {
  const { values } = parseArgs({ args, options: { before: { type: 'string' }, after: { type: 'string' } } });
  if (!values.before || !values.after) {
    console.error(USAGE);
    return 1;
  }
  const issues = checkManifests(await loadManifest(values.before), await loadManifest(values.after));
  for (const issue of issues)
    console.log(`${issue.level === 'breaking' ? 'BREAKING' : 'warning '}  ${issue.tool}${issue.path ? ` ${issue.path}` : ''}: ${issue.message}`);
  const breaking = issues.filter((issue) => issue.level === 'breaking').length;
  console.log(breaking ? `${breaking} breaking change(s).` : 'No breaking changes.');
  return breaking ? 1 : 0;
}

async function loadTape(file: string): Promise<Tape> {
  const tape = JSON.parse(await readFile(file, 'utf8')) as Tape;
  if (tape.version !== 1 || !Array.isArray(tape.steps)) throw new Error(`${file} is not a nitrolus tape`);
  return tape;
}

async function diff(files: string[]) {
  if (files.length !== 2) {
    console.error(USAGE);
    return 1;
  }
  const result = diffTapes(await loadTape(files[0]), await loadTape(files[1]));
  if (result.same) {
    console.log('The runs match.');
    return 0;
  }
  for (const { step, before, after } of result.steps) {
    console.log(`Step ${step + 1}`);
    console.log(`  before: ${before ? JSON.stringify(before) : '(none)'}`);
    console.log(`  after:  ${after ? JSON.stringify(after) : '(none)'}`);
  }
  return 1;
}

async function loadManifest(source: string): Promise<Manifest> {
  const text = /^https?:\/\//.test(source)
    ? await (await fetch(source)).text()
    : await readFile(source, 'utf8');
  const manifest = JSON.parse(text) as Manifest;
  if (manifest.version !== 1 || !Array.isArray(manifest.tools))
    throw new Error(`${source} is not a nitrolus manifest`);
  return manifest;
}

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  if (command === 'diff') return diff(rest);
  if (command === 'components') return components(rest);
  if (command === 'check') return check(rest);
  const { values } = parseArgs({
    args: rest,
    options: {
      manifest: { type: 'string' },
      out: { type: 'string' },
      'import-from': { type: 'string' },
    },
  });
  if (command !== 'generate' || !values.manifest || !values.out) {
    console.error(USAGE);
    return 1;
  }
  const manifest = await loadManifest(values.manifest);
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(
    values.out,
    generateClientModule(manifest, { importFrom: values['import-from'] }),
  );
  console.log(`Wrote ${manifest.tools.length} tools to ${values.out}`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
