#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import type { Manifest } from '../core/manifest.js';
import { generateClientModule, pascal } from '../codegen/generate.js';
import { checkManifests, type CheckIssue } from '../codegen/check.js';
import { checkScreen, generateSamplesModule, scaffoldCard } from '../codegen/screen.js';
import { migrateSource } from '../codegen/migrate.js';
import { extractComponents } from '../codegen/components.js';
import { diffTapes, type Tape } from '../engine/tape.js';
import type { Check } from '../engine/evals.js';
import type { Recording } from '../server/recorder.js';
import { compareReports, evalFile, runRecordingEvals, type EvalFile, type RecordingReport, type RerunOptions } from '../server/replay.js';

const USAGE = `Usage:
  nitrolus generate --manifest <file or URL> --out <file.ts> [--samples <file.ts>]
      Writes the client module for a manifest: tool types, the ToolTypes map
      and the manifest itself. Produce the manifest with createManifest().
      --samples also writes sample input and output for every tool, typed,
      for tests and previews (it never overwrites an existing file).

  nitrolus scaffold <tool> --manifest <file or URL> [--out <dir>] [--types <module>]
      Writes a starter card for a tool, designed state by state, typed by
      the generated module (--types, default ./nitrolus.gen). Never
      overwrites a file.

  nitrolus diff <before.tape.json> <after.tape.json>
      Shows the steps where two recorded runs said or did something
      different (e.g. a tape and its fork). Exits 1 when they differ.

  nitrolus components --src <dir or file> [--src ...] --out <catalog.json>
      Reads exported components tagged @nitrolus.render and writes their
      props as JSON Schema, for renderTool({ catalog }). Needs typescript.

  nitrolus check --before <manifest or URL> --after <manifest or URL>
      Lists changes that would break clients built for the old manifest.
      Exits 1 when something breaks.

  nitrolus recordings --url <chat api>/recordings --out <dir> [--since 7d] [--thread <id>]
                      [--label reported] [--limit 50] [--header "Authorization: Bearer ..."]
      Saves recorded turns (createChat's recorder) as eval files: one JSON
      per turn, which you keep as permanent checks by adding "expect".
      Never overwrites a file.

  nitrolus eval <dir or file.json ...> [--config <file.mjs>] [--out <report.json>]
                [--baseline <report.json>] [--max-drop 0.05]
      Runs kept recordings again and checks them. Without --config the
      recorded replies stand in for the model: free and repeatable. The
      config's default export sets { model, system, tools, checks } (or is a
      function of each recording returning them) to try a fix against real
      conversations. Exits 1 when a check fails, or with --baseline when a
      case that passed now fails or the pass rate drops more than --max-drop.

  nitrolus migrate <dir or file ...> [--write] [--import-from nitrolus]
      Rewrites the AI SDK's tool({ ... }) definitions as defineTool: names,
      input and output schemas, approval, the abort signal and imports.
      Shows what it would change; --write changes the files. Lists what it
      left for you to check. Needs typescript.

  nitrolus check --after <manifest or URL> --client <generated.ts> [--src <dir>]
      Checks the screen against the server: the generated module is current
      (fields removed or renamed are listed with the code that still uses
      them, from --src), and every card tool has a renderer in --src.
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

const printIssues = (issues: CheckIssue[]) => {
  for (const issue of issues)
    console.log(`${issue.level === 'breaking' ? 'BREAKING' : 'warning '}  ${issue.tool}${issue.path ? ` ${issue.path}` : ''}: ${issue.message}`);
  const breaking = issues.filter((issue) => issue.level === 'breaking').length;
  console.log(breaking ? `${breaking} breaking change(s).` : 'No breaking changes.');
  return breaking ? 1 : 0;
};

async function check(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      before: { type: 'string' },
      after: { type: 'string' },
      client: { type: 'string' },
      src: { type: 'string', multiple: true },
    },
  });
  if (!values.after || (!values.before && !values.client && !values.src?.length)) {
    console.error(USAGE);
    return 1;
  }
  const after = await loadManifest(values.after);
  const issues = values.before ? checkManifests(await loadManifest(values.before), after) : [];
  if (values.client || values.src?.length) {
    const paths = (await Promise.all((values.src ?? []).map(filesUnder))).flat();
    const files = await Promise.all(paths.map(async (path) => ({ path, text: await readFile(path, 'utf8') })));
    const generated = values.client ? await readFile(values.client, 'utf8') : undefined;
    issues.push(...checkScreen({ manifest: after, generated, files: files.filter((file) => file.path !== values.client) }));
  }
  return printIssues(issues);
}

async function scaffold(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { manifest: { type: 'string' }, out: { type: 'string' }, types: { type: 'string' }, 'import-from': { type: 'string' } },
  });
  const name = positionals[0];
  if (!name || !values.manifest) {
    console.error(USAGE);
    return 1;
  }
  const manifest = await loadManifest(values.manifest);
  const tool = manifest.tools.find((each) => each.name === name);
  if (!tool) {
    console.error(`No tool named ${name}. The manifest has: ${manifest.tools.map((each) => each.name).join(', ')}`);
    return 1;
  }
  const { join } = await import('node:path');
  const dir = values.out ?? '.';
  const file = join(dir, `${pascal(name)}Card.tsx`);
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(file, scaffoldCard(tool, { typesFrom: values.types, importFrom: values['import-from'] }), { flag: 'wx' });
  } catch (error) {
    if ((error as { code?: string }).code === 'EEXIST') {
      console.error(`${file} already exists; nothing was written.`);
      return 1;
    }
    throw error;
  }
  console.log(`Wrote ${file}. Register it with renderers={{ ${JSON.stringify(name)}: ${pascal(name)}Card }}.`);
  return 0;
}

const parseSince = (since: string) => {
  const relative = /^(\d+)([hdw])$/.exec(since);
  if (!relative) return new Date(since);
  const hours = { h: 1, d: 24, w: 24 * 7 }[relative[2] as 'h' | 'd' | 'w'] * Number(relative[1]);
  return new Date(Date.now() - hours * 3_600_000);
};

async function recordingsCommand(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      url: { type: 'string' },
      out: { type: 'string' },
      since: { type: 'string' },
      thread: { type: 'string' },
      label: { type: 'string' },
      limit: { type: 'string' },
      header: { type: 'string', multiple: true },
    },
  });
  if (!values.url || !values.out) {
    console.error(USAGE);
    return 1;
  }
  const url = new URL(values.url);
  if (values.since) url.searchParams.set('since', parseSince(values.since).toISOString());
  if (values.thread) url.searchParams.set('threadId', values.thread);
  if (values.label) url.searchParams.set('label', values.label);
  url.searchParams.set('limit', values.limit ?? '50');
  const headers = Object.fromEntries(
    (values.header ?? []).map((header) => {
      const at = header.indexOf(':');
      return [header.slice(0, at).trim(), header.slice(at + 1).trim()];
    }),
  );
  const response = await fetch(url, { headers });
  if (!response.ok) {
    console.error(`${url.origin}${url.pathname} answered ${response.status}: ${await response.text()}`);
    return 1;
  }
  const { recordings } = (await response.json()) as { recordings: Recording[] };
  const { join } = await import('node:path');
  await mkdir(values.out, { recursive: true });
  let written = 0;
  for (const recording of recordings) {
    try {
      await writeFile(join(values.out, `${recording.id}.json`), JSON.stringify(evalFile(recording), null, 2) + '\n', { flag: 'wx' });
      written++;
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error;
    }
  }
  const kept = recordings.length - written;
  console.log(`Saved ${written} recording(s) to ${values.out}${kept ? ` (${kept} already there)` : ''}.`);
  return 0;
}

type EvalConfig = RerunOptions & { checks?: Check[]; concurrency?: number };

async function evalCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { config: { type: 'string' }, out: { type: 'string' }, baseline: { type: 'string' }, 'max-drop': { type: 'string' } },
  });
  if (!positionals.length) {
    console.error(USAGE);
    return 1;
  }
  const { readdir, stat } = await import('node:fs/promises');
  const { join, resolve } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const paths: string[] = [];
  for (const path of positionals) {
    if ((await stat(path)).isDirectory())
      paths.push(...(await readdir(path)).filter((name) => name.endsWith('.json')).sort().map((name) => join(path, name)));
    else paths.push(path);
  }
  const files: EvalFile[] = [];
  for (const path of paths) {
    const file = JSON.parse(await readFile(path, 'utf8')) as EvalFile;
    if (file.version !== 1 || !file.recording) throw new Error(`${path} is not a nitrolus eval file`);
    files.push(file);
  }
  const loaded = values.config ? ((await import(pathToFileURL(resolve(values.config)).href)).default as unknown) : undefined;
  let report: RecordingReport;
  if (typeof loaded === 'function') {
    const cases: RecordingReport['cases'] = [];
    for (const file of files) cases.push(...(await runRecordingEvals([file], await (loaded as (r: Recording) => EvalConfig | Promise<EvalConfig>)(file.recording))).cases);
    const passed = cases.filter((c) => c.status === 'passed').length;
    const failed = cases.filter((c) => c.status === 'failed').length;
    report = { passed, failed, changed: cases.filter((c) => c.status === 'changed').length, passRate: passed + failed ? passed / (passed + failed) : 1, cases };
  } else report = await runRecordingEvals(files, (loaded ?? {}) as EvalConfig);
  const marks = { passed: 'PASS', failed: 'FAIL', changed: 'CHANGED', same: 'same' } as const;
  for (const item of report.cases) {
    console.log(`${marks[item.status].padEnd(8)} ${item.name}`);
    for (const failure of item.failures) console.log(`         ${failure}`);
    if (item.status === 'changed')
      for (const step of item.diff ?? []) console.log(`         step ${step.step + 1}: ${JSON.stringify(step.before)} -> ${JSON.stringify(step.after)}`);
  }
  console.log(`${report.passed} passed, ${report.failed} failed, ${report.changed} changed, out of ${report.cases.length}.`);
  if (values.out) await writeFile(values.out, JSON.stringify(report, null, 2) + '\n');
  if (values.baseline) {
    const baseline = JSON.parse(await readFile(values.baseline, 'utf8')) as RecordingReport;
    const verdict = compareReports(baseline, report, { maxDrop: Number(values['max-drop'] ?? 0) });
    for (const name of verdict.regressions) console.log(`REGRESSED ${name}`);
    console.log(`Pass rate ${(report.passRate * 100).toFixed(1)}% (baseline ${(baseline.passRate * 100).toFixed(1)}%).`);
    return verdict.ok ? 0 : 1;
  }
  return report.failed ? 1 : 0;
}

async function migrate(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { write: { type: 'boolean' }, 'import-from': { type: 'string' } },
  });
  if (!positionals.length) {
    console.error(USAGE);
    return 1;
  }
  let ts: Parameters<typeof migrateSource>[0];
  try {
    const loaded: any = await import('typescript');
    ts = loaded.default ?? loaded;
  } catch {
    console.error('nitrolus migrate needs the typescript package installed.');
    return 1;
  }
  const files = (await Promise.all(positionals.map(filesUnder))).flat();
  let total = 0;
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    const result = migrateSource(ts, file, text, { importFrom: values['import-from'] });
    for (const note of result.notes) console.log(`${file}:${note.line}  ${note.message}`);
    if (!result.tools) continue;
    total += result.tools;
    if (values.write) await writeFile(file, result.text);
    console.log(`${values.write ? 'Rewrote' : 'Would rewrite'} ${result.tools} tool(s) in ${file}`);
  }
  console.log(total ? `${total} tool(s)${values.write ? ' rewritten' : ' to rewrite; run again with --write'}.` : 'No AI SDK tools found.');
  return 0;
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
  if (command === 'scaffold') return scaffold(rest);
  if (command === 'recordings') return recordingsCommand(rest);
  if (command === 'eval') return evalCommand(rest);
  if (command === 'migrate') return migrate(rest);
  const { values } = parseArgs({
    args: rest,
    options: {
      manifest: { type: 'string' },
      out: { type: 'string' },
      'import-from': { type: 'string' },
      samples: { type: 'string' },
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
  if (values.samples) {
    const { relative, dirname: dir } = await import('node:path');
    let typesFrom = relative(dir(values.samples), values.out).split('\\').join('/').replace(/\.tsx?$/, '');
    if (!typesFrom.startsWith('.')) typesFrom = `./${typesFrom}`;
    await mkdir(dirname(values.samples), { recursive: true });
    try {
      await writeFile(values.samples, generateSamplesModule(manifest, { typesFrom }), { flag: 'wx' });
      console.log(`Wrote samples to ${values.samples}`);
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error;
      console.log(`${values.samples} already exists, so it was kept.`);
    }
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
