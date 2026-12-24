import { readFileSync } from 'node:fs';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { generateArtifact, type ArtifactAttempt, type ArtifactRun, type GenerateArtifactOptions } from './generate.js';
import { artifactIntent, recentUserText } from './intent.js';
import { dataPack } from './kit/core/packs.js';
import { hasSceneScript, isExplainer, kitPage, pageFormat, pageScenes, parseScenes, prettyScenes, sceneReply, withScenes, type SceneScript } from './kit/page.js';
import { createRoadmapTemplate, roadmapSchema, roadmapTemplate } from './roadmap.js';
import { artifactRuntime, dataFromPrepared, prepareArtifact, prepareTemplate, sourceFromPrepared } from './runtime.js';
import { memoryArtifactStore } from './store.js';
import { chartTemplate } from './templates.js';
import { artifactTools, artifactTurn } from './tools.js';
import { themeScript, themeStyle } from './theme.js';
import { defaultArtifactTheme } from './runtime.js';
import { validateArtifact } from './validate.js';
import type { ArtifactFormat } from './format.js';

const fixture = (name: string) => readFileSync(new URL(`./kit/fixtures/${name}.html`, import.meta.url), 'utf8');
const model = new MockLanguageModelV4({});
const runtime = artifactRuntime({ kit: { packs: [dataPack()] } });
const PACKS = runtime.kit!.packs;
const names = runtime.kit!.names;
const block = (search: string, replace: string) => ['<<<<<<< SEARCH', search, '=======', replace, '>>>>>>> REPLACE'].join('\n');
const custom = `<!DOCTYPE html><html lang="en"><head><title>Tool</title></head><body><main class="nl-card"><p>Total</p></main></body></html>`;

const snapshot = pageScenes(fixture('snapshot-sales'))!;
const film = pageScenes(fixture('film-aggregations'))!;
const broken = (script: SceneScript, version: unknown = 9) => ({ ...script, version });

/** Runs a generation on scripted replies, recording what each call was sent. */
async function generate(replies: (string | Error)[], options: Partial<GenerateArtifactOptions> = {}) {
  const calls: { system: string; data: any; providerOptions?: unknown }[] = [];
  const attempts: ArtifactAttempt[] = [];
  let run: ArtifactRun | undefined;
  const result = await generateArtifact({
    model,
    runtime,
    name: 'Sales',
    request: 'Show monthly sales',
    callModel: async ({ system, prompt, providerOptions }) => {
      calls.push({ system, data: JSON.parse(prompt), providerOptions });
      const reply = replies[Math.min(calls.length, replies.length) - 1];
      if (reply instanceof Error) throw reply;
      return { text: reply, finishReason: 'stop' };
    },
    onAttempt: (attempt) => attempts.push(attempt),
    onRun: (value) => (run = value),
    ...options,
  });
  return { result, calls, attempts, run: run! };
}

describe('scene script pages', () => {
  it('writes the page for a bare script, which the validator accepts and reads back', () => {
    const html = kitPage({ ...snapshot, title: 'Sales <b> & "more"' });
    expect(pageScenes(html)).toEqual({ ...snapshot, title: 'Sales <b> & "more"' });
    expect(prepareArtifact(html, runtime, { requireScenes: true, checkShell: true }).runtimeVersion).toContain('kit@1');
    expect(pageFormat(html, names, PACKS)).toBe('snapshot');
  });

  it('takes a fenced or plain script, never other JSON or a page', () => {
    expect(sceneReply('```json\n{"scenes":[]}\n```')).toEqual({ scenes: [] });
    expect(sceneReply('{"compare":{}}')).toEqual({ compare: {} });
    expect(sceneReply('{"title":"x"}')).toBeUndefined();
    expect(sceneReply(custom)).toBeUndefined();
  });

  it('replaces only the script, and lays it out for edits without changing it', () => {
    const page = fixture('film-aggregations');
    const next = withScenes(page, snapshot);
    expect(pageScenes(next)).toEqual(snapshot);
    expect(next.slice(0, 40)).toBe(page.slice(0, 40));
    expect(parseScenes(prettyScenes(film))).toEqual(film);
    expect(prettyScenes(film).split('\n').length).toBeGreaterThan(20);
  });

  it('follows the runtime names, and tells a script from prose about one', () => {
    const app = { global: 'App$', prefix: 'app', namespace: 'app', themeGlobal: 'T' };
    const page = kitPage(snapshot, app);
    expect(isExplainer(page, app)).toBe(true);
    expect(isExplainer(page)).toBe(false);
    expect(pageScenes(page, app)).toEqual(snapshot);
    expect(hasSceneScript('<p>Kit.present( plays id="nl-scenes"</p>')).toBe(false);
  });
});

describe('explainer generation', () => {
  it('saves a snapshot from its script alone, on the first call', async () => {
    const { result, attempts, run } = await generate([JSON.stringify(snapshot)]);
    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(attempts[0].repair).toBe('shell');
    expect(run).toMatchObject({ firstPass: true, shell: 'server', sceneRepairs: 0 });
  });

  it('repairs the script alone, with edits, without reasoning the first time', async () => {
    const off = { p: { reasoning: false } };
    const low = { p: { reasoning: 'low' } };
    const { result, calls, attempts, run } = await generate([kitPage(broken(film)), block('"version": 9', '"version": 1')], { reasoningOff: off, providerOptions: () => low });
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(calls[1].data).toHaveProperty('invalidScenes');
    expect(calls[1].data).not.toHaveProperty('invalidHtml');
    expect(calls.map((call) => call.providerOptions)).toEqual([low, off]);
    expect(attempts[1].repair).toBe('scenes');
    expect(run).toMatchObject({ sceneRepairs: 1, firstPass: false, shell: 'model' });
  });

  it("falls back to the attempt's own options when a model can't turn reasoning off", async () => {
    const off = { p: { reasoning: false } };
    const refusal = new APICallError({ message: 'Reasoning is mandatory for this endpoint', url: 'u', requestBodyValues: {}, statusCode: 400, isRetryable: false });
    const { result, attempts } = await generate([kitPage(broken(film)), refusal, JSON.stringify(film)], { reasoningOff: off, providerOptions: () => ({}) });
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(attempts.map((a) => a.outcome)).toEqual(['invalid', 'reasoning-rejected', 'saved']);
  });

  it('keeps the page around a revised script', async () => {
    const page = fixture('film-aggregations').replace('</head>', '<style>.mine{color:var(--nl-text)}</style></head>');
    const { result, calls } = await generate([JSON.stringify({ ...film, title: 'New title' })], { previous: { source: page }, request: 'Rename it' });
    expect(calls[0].data.revisionFormat).toContain('replaces only the scene script');
    expect(result.ok && result.html).toContain('.mine{');
    expect(result.ok && pageScenes(result.html)).toMatchObject({ title: 'New title' });
  });

  it('asks for the page of a bare script that draws', async () => {
    const drawing = { ...film, objects: [{ id: 'd', type: 'custom' }] };
    const { calls } = await generate([JSON.stringify(drawing), JSON.stringify(snapshot)]);
    expect(calls[1].data.diagnostics[0]).toContain('Kit.register');
  });

  it('gives up on a draft whose problems come back, leaving calls for the recovery', async () => {
    const { result, calls, run } = await generate([kitPage(broken(film)), JSON.stringify(broken(film)), JSON.stringify(snapshot)]);
    expect(result).toMatchObject({ ok: true });
    expect(calls[2].data).toHaveProperty('recovery');
    expect(run).toMatchObject({ repeats: 1, calls: 3, recovery: true });
  });

  it('requires the kit and its shell only when asked', async () => {
    expect((await generate([custom])).result).toMatchObject({ ok: true });
    const strict = await generate([custom, JSON.stringify(snapshot)], { explainer: true });
    expect(strict.calls[1].data.diagnostics[0]).toContain('scene-kit explainer');
    expect(strict.calls[0].system).toContain('never replace the kit');
    const extra = kitPage(film).replace('</main>', '</main><p>More</p>');
    expect((await generate([extra, JSON.stringify(snapshot)], { explainer: true })).calls[1].data.diagnostics[0]).toContain('Use only <main id="stage">');
  });

  it('holds the page to the requested or kept format', async () => {
    const asked = await generate([JSON.stringify(snapshot), JSON.stringify(film)], { requestedFormat: 'film' });
    expect(asked.calls[1].data.diagnostics).toEqual(['nl-scenes: format: use the requested format "film"']);
    expect(asked.result.ok && pageFormat(sourceFromPrepared(asked.result.html), names, PACKS)).toBe('film');
    const kept = await generate([JSON.stringify(snapshot), JSON.stringify(film)], { keepFormat: true, previous: { source: kitPage(film) } });
    expect(kept.calls).toHaveLength(2);
    // The core kit has no compare: nothing is asked that no page could meet.
    const core = await generate([custom], { requestedFormat: 'compare', runtime: artifactRuntime({ kit: true }) });
    expect(core.result).toMatchObject({ ok: true, attempts: 1 });
  });

  it("sends the kit's reference for a custom page only when the user asks for an explainer", async () => {
    const revise = (latest: string) => generate([custom], { previous: { source: custom }, request: 'Animated, step by step totals', conversation: [`user: ${latest}`] });
    expect((await revise('only show big totals')).calls[0].system).not.toContain('Scene script (JSON)');
    expect((await revise('turn it into an animated walkthrough')).calls[0].system).toContain('Scene script (JSON)');
    // Written with the kit anyway: its repairs get the reference.
    const late = await generate([kitPage(broken(film)), JSON.stringify(film)], { previous: { source: custom }, request: 'Bigger text' });
    expect(late.calls.map((call) => call.system.includes('Scene script (JSON)'))).toEqual([false, true]);
  });
});

describe('artifactIntent', () => {
  const create = (text: string) => artifactIntent(text, { revision: false });
  const revise = (text: string) => artifactIntent(text, { revision: true });
  it.each([
    ['make a film about compound interest', { kind: 'explainer', format: 'film' }],
    ['show both approaches side by side', { kind: 'explainer', format: 'compare' }],
    ['explain SQL comparison operators', { kind: 'explainer' }],
    ['explain snapshot isolation', { kind: 'explainer' }],
    ['build me a savings calculator', { kind: 'tool' }],
    ['explain how a calculator works', { kind: 'explainer' }],
    ['a roadmap for learning Rust', { kind: 'roadmap' }],
    ['our product roadmap', { kind: 'tool' }],
    ['yes please', undefined],
  ])('a new page: %s', (text, intent) => expect(create(text)).toEqual(intent));
  it.each([
    ['turn this film into a walkthrough and keep the chart', { kind: 'explainer', format: 'walkthrough' }],
    ["Don't keep it as a film. Turn it into a walkthrough.", { kind: 'explainer', format: 'walkthrough' }],
    ['keep it as a film but shorter', { kind: 'keep' }],
    ['keep it a bit shorter', undefined],
    ['make the SQL track step by step', undefined],
  ])('a revision: %s', (text, intent) => expect(revise(text)).toEqual(intent));
  it('reads user messages only, newest last', () => {
    expect(recentUserText(['user: one', 'assistant: a film', 'user: two', 'loose'], 1)).toBe('two');
    expect(recentUserText([{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }, 'assistant: x'], 2)).toBe('hi');
  });
});

describe('artifact tools with a kit', () => {
  const format: ArtifactFormat = {
    id: 'test',
    instructions: 'Write a program.',
    extract: (reply) => reply,
    check: () => [],
    toDocument: (program) => ({ html: `<html><body>${program}</body></html>`, runtimeVersion: 'test@1' }),
    fromDocument: (html) => html,
    isVersion: (version) => version === 'test@1',
  };
  /** Calls the tools with a user message and reports what each generation was asked for. */
  function session(options: { format?: ArtifactFormat; intent?: false } = {}) {
    const asked: { kind: string; options: any }[] = [];
    const { create, revise } = artifactTools({
      store: memoryArtifactStore(),
      runtime,
      model,
      templates: [chartTemplate, roadmapTemplate],
      ...options,
      generation: ({ kind, request, template }) => ({
        callModel: async () => ({ text: template ? JSON.stringify(template.sample) : kind === 'custom' ? custom : JSON.stringify(asked.at(-1)!.options.reply), finishReason: 'stop' }),
        prompt: (data) => {
          asked.push({ kind, options: { request, reply: /film/.test(request) || (data as any).previousHtml ? film : snapshot } });
          return JSON.stringify(data);
        },
      }),
    });
    const call = (tool: typeof create | typeof revise, latest: string, input: object) =>
      (tool.bind({ ownerId: 'u', threadId: 't', artifactTurn: artifactTurn(), conversation: [`user: ${latest}`] } as never).execute as any)(
        { name: 'Page', request: 'Do it', ...input },
        { toolCallId: crypto.randomUUID(), messages: [] },
      );
    return { asked, create: (latest: string, input = {}) => call(create, latest, input), revise: (latest: string, input = {}) => call(revise, latest, input) };
  }

  it("follows the user's words over the model's choice", async () => {
    const { asked, create } = session({ format });
    expect(await create('make a film about totals', { template: 'custom' })).toMatchObject({ success: true });
    expect(asked[0]).toMatchObject({ kind: 'html', options: { request: 'Do it\nUse the film format.' } });
    await create('build me a savings calculator', { template: 'html' });
    await create('a roadmap for learning Rust');
    await create('yes please');
    await create('explain totals', { template: 'chart' });
    expect(asked.slice(1).map((a) => a.kind)).toEqual(['custom', 'roadmap', 'html', 'chart']);
  });

  it('leaves the choice to the model with intent off, and lets a tool be a custom page without a format', async () => {
    const off = session({ format, intent: false });
    await off.create('make a film about totals', { template: 'custom' });
    expect(off.asked[0]).toMatchObject({ kind: 'custom', options: { request: 'Do it' } });
    const plain = session();
    expect(await plain.create('build me a savings calculator')).toMatchObject({ success: true });
  });

  it('keeps a revised format when the user says so', async () => {
    const { asked, create, revise } = session({ format });
    const made = await create('make a film about totals');
    const kept = await revise('keep it as a film, but shorter', { artifactId: made.artifactId, baseRevision: 1, template: 'custom' });
    expect(kept).toMatchObject({ success: true, revision: 2 });
    expect(asked[1].kind).toBe('html');
  });
});

describe('roadmap template', () => {
  it('renders without libraries, passes the page rules under any prefix, and keeps resources out of its data', () => {
    const references = { '0.0': [{ title: 'Rows </script>', type: 'Lesson' }] };
    for (const prefix of ['nl', 'app']) {
      const own = artifactRuntime({ prefix, libraries: [{ name: 'lib@1', code: 'window.Lib={};' }] });
      const template = createRoadmapTemplate({ prefix });
      const { html, runtimeVersion } = prepareTemplate(template, template.sample, own, references);
      expect(runtimeVersion).toBe(`template:roadmap@1/${prefix}-html-v1`);
      expect(html).not.toContain('window.Lib');
      expect(html).toContain(`id="${prefix}-resources"`);
      expect(dataFromPrepared(html, prefix)).toEqual(template.sample);
      const source = sourceFromPrepared(html, prefix);
      expect(source).not.toContain('Rows ');
      expect(validateArtifact(source, { prefix })).toEqual([]);
    }
  });

  it('rejects unordered or unlabelled parallel steps', () => {
    const data = structuredClone(roadmapTemplate.sample);
    data.phases[1].steps[1].track = data.phases[1].steps[0].track;
    expect(roadmapSchema.safeParse(data).error?.issues[0].path).toEqual(['phases', 1, 'steps', 1, 'track']);
  });

  it("adds the app's resources, and saves without them when finding them fails", async () => {
    const options = { template: roadmapTemplate, request: 'Learn SQL' };
    const reply = [JSON.stringify(roadmapTemplate.sample)];
    const found = await generate(reply, { ...options, references: async () => ({ project: [{ title: 'Sales brief', type: 'Project' }] }) });
    expect(found.result.ok && found.result.html).toContain('Sales brief');
    const failed = await generate(reply, { ...options, references: async () => Promise.reject(new Error('search down')) });
    expect(failed.result).toMatchObject({ ok: true });
  });
});

describe('theme layer', () => {
  const layer = { prefix: 'nl', globalName: 'Artifact', namespace: 'n', theme: defaultArtifactTheme };
  it('leaves no unfilled name in its CSS or script', () => {
    expect(themeStyle(layer)).not.toContain('${');
    expect(themeScript(layer)).not.toContain('${');
    expect(() => new Function(themeScript(layer))).not.toThrow();
  });
  it('draws one page grid, from the theme', () => {
    expect(themeStyle(layer)).toContain(':where(html){background:var(--nl-page)');
    expect(readFileSync(new URL('./kit/runtime/kit.css', import.meta.url), 'utf8')).not.toContain('--nlk-grid');
  });
});
