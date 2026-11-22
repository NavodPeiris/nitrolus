// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { action, createLibrary, defineComponent, reactive, useStateField } from '@openuidev/react-lang';
import { MockLanguageModelV4 } from 'ai/test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import * as z from 'zod';
import { artifactRuntime, artifactTools, artifactTurn, generateArtifact, memoryArtifactStore } from '../artifacts/index.js';
import { openuiRuntimePlugin } from './build.js';
import { librarySpec, openuiDocument, openuiFormat, programFromDocument, type OpenUIRuntime } from './index.js';
import { OpenUIArtifact, openuiNative } from './react.js';

afterEach(cleanup);

type Render<P> = (args: { props: P; renderNode: (value: unknown) => ReactNode }) => ReactNode;
const component = <T extends z.ZodObject>(name: string, description: string, props: T, view: Render<z.infer<T>>) =>
  defineComponent({ name, description, props, component: view as never });

const library = createLibrary({
  root: 'Page',
  components: [
    component('Page', 'The page', z.object({ title: z.string(), children: z.array(z.any()) }), ({ props, renderNode }) => (
      <main>
        <h1>{props.title}</h1>
        {renderNode(props.children)}
      </main>
    )),
    component('Text', 'A paragraph', z.object({ text: z.string() }), ({ props }) => <p>{props.text}</p>),
    component('Stat', 'A figure', z.object({ label: z.string(), value: z.union([z.string(), z.number()]) }), ({ props }) => (
      <p>
        {props.label}: {String(props.value)}
      </p>
    )),
    component('Button', 'A button', z.object({ label: z.string(), action: action() }), ({ props }) => <button type="button">{props.label}</button>),
    component('Stepper', 'Changes a number', z.object({ label: z.string(), value: reactive(z.number()) }), function Stepper({ props }) {
      const field = useStateField(props.label, props.value as never);
      return (
        <button type="button" onClick={() => field.setValue((Number(field.value ?? 0) + 1) as never)}>
          {props.label}: {String(field.value)}
        </button>
      );
    }),
  ],
});
const spec = librarySpec(library, { version: 1 });
const runtime: OpenUIRuntime = { runtime: 'openui:1', js: 'window.started = true;', css: 'body{margin:0}' };
const format = openuiFormat({ spec, runtime });

const program = ['root = Page("Totals", [intro, count, double])', 'intro = Text("Count things.")', '$n = 3', 'count = Stepper("Count", $n)', 'double = Stat("Double", $n * 2)'].join('\n');

describe('openuiFormat', () => {
  it('builds the prompt from the catalog with Edit Mode on', () => {
    expect(spec).toMatchObject({ version: 1, runtime: 'openui:1', root: 'Page' });
    expect(format.instructions).toContain('Stepper(label: string, value: $binding<number>)');
    expect(format.instructions).toContain('Edit Mode');
    expect(format.instructions).toContain('never use Query, Mutation');
    expect(() => openuiFormat({ spec, runtime: { ...runtime, runtime: 'openui:2' } })).toThrow('rebuild');
  });

  it('lets products supply their own prompt, validation and patch handling', () => {
    const validate = (value: string) => [value];
    const custom = openuiFormat({
      spec,
      runtime,
      instructions: 'Product-specific instructions',
      validate,
      extract: (reply) => reply.trim(),
      merge: (base, patch) => `${base}\n${patch}`,
    });

    expect(custom.instructions).toBe('Product-specific instructions');
    expect(custom.check('product program')).toEqual(['product program']);
    expect(custom.extract?.('  reply  ')).toBe('reply');
    expect(custom.merge?.('base', 'patch')).toBe('base\npatch');
  });

  it('checks programs: unknown components, a missing root, forbidden steps', () => {
    expect(format.check(program)).toEqual([]);
    expect(format.check('')).toEqual(['OpenUI empty: Return an openui-lang program']);
    expect(format.check('root = Page("x", [w])\nw = Widget("y")')[0]).toMatch(/^OpenUI unknown-component: w: Unknown component "Widget"/);
    expect(format.check('intro = Text("x")').join(' ')).toContain('no-root');
    expect(format.check(program.replace('Text("Count things.")', 'Text("Never call @OpenUrl here.")'))).toEqual([]); // only text
    const withButton = (step: string) => program.replace('[intro, count, double]', '[intro, count, double, go]') + `
go = Button("Go", ${step})`;
    expect(format.check(withButton('@Reset($n)'))).toEqual([]);
    expect(format.check(withButton('@OpenUrl("https://x.test")')).join(' ')).toContain('OpenUI forbidden: @OpenUrl');
  });

  it('stores a self-contained page with the program as data and a hash-only policy', () => {
    const tricky = `${program}\nnote = Text("</script><img src=x onerror=alert(1)>")`;
    const html = openuiDocument(tricky, 'Totals <b>', runtime);
    expect(programFromDocument(html)).toBe(tricky);
    expect(html).not.toContain('</script><img');
    expect(html).toContain(`'sha256-${createHash('sha256').update(runtime.js).digest('base64')}'`);
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain('<title>Totals &lt;b&gt;</title>');
    expect(programFromDocument('root = Page("bare", [])')).toBe('root = Page("bare", [])');
  });
});

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const replies = (...texts: string[]) => {
  let i = 0;
  return new MockLanguageModelV4({
    doGenerate: async () =>
      ({ content: [{ type: 'text', text: texts[Math.min(i++, texts.length - 1)] }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] }) as never,
  });
};

describe('generating OpenUI artifacts', () => {
  it('takes a fenced program out of prose, and repairs with a merged patch', async () => {
    const broken = program.replace('Stat("Double"', 'Gauge("Double"');
    const model = replies(`Here is your page:\n\`\`\`\n${broken}\n\`\`\`\nEnjoy!`, 'double = Stat("Double", $n * 2)');
    const providerCalls: number[] = [];
    const result = await generateArtifact({
      model,
      runtime: artifactRuntime(),
      format,
      name: 'Totals',
      request: 'Count and double',
      providerOptions: (attempt) => (providerCalls.push(attempt), attempt === 1 ? { openrouter: { reasoning: { enabled: false } } } : undefined),
    });
    expect(result).toMatchObject({ ok: true, formatId: 'openui:1', runtimeVersion: 'openui:1', attempts: 2 });
    expect(result.ok && result.program).toContain('double = Stat("Double", $n * 2)');
    expect(result.ok && programFromDocument(result.html)).toBe(result.ok && result.program);
    const repair = JSON.stringify(model.doGenerateCalls[1].prompt);
    expect(repair).toContain('OpenUI unknown-component');
    expect(repair).toContain('invalidProgram');
    expect(providerCalls).toEqual([1, 2]);
    expect(JSON.stringify(model.doGenerateCalls[0].providerOptions)).toContain('"enabled":false');
  });

  it('makes custom pages in the format, keeps html for bespoke visuals, and revises with patches', async () => {
    const store = memoryArtifactStore();
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Art</title></head><body><p>Art</p></body></html>`;
    const model = replies(program, html, 'intro = Text("Count carefully.")', program);
    const { create, revise } = artifactTools({ store, runtime: artifactRuntime(), model, format });
    const ctx = { ownerId: 'u1', threadId: 't1', artifactTurn: artifactTurn() };
    const run = (tool: { bind: (c: typeof ctx) => { execute?: unknown } }, input: unknown, toolCallId: string) =>
      (tool.bind(ctx).execute as (i: unknown, o: unknown) => Promise<any>)(input, { toolCallId, messages: [] });

    const custom = await run(create, { name: 'Totals', request: 'Count' }, 'c1');
    expect((await store.content('u1', custom.artifactId, 1))?.runtimeVersion).toBe('openui:1');
    const visual = await run(create, { name: 'Art', request: 'A poster', template: 'html' }, 'c2');
    expect((await store.content('u1', visual.artifactId, 1))?.runtimeVersion).toBe('nl-html-v1');

    expect(await run(revise, { artifactId: custom.artifactId, baseRevision: 1, request: 'Reword the intro' }, 'c3')).toMatchObject({ success: true, revision: 2 });
    const revised = programFromDocument((await store.content('u1', custom.artifactId, 2))!.html);
    expect(revised).toContain('Text("Count carefully.")');
    expect(revised).toContain('Stat("Double"'); // the rest of the program kept
    expect(JSON.stringify(model.doGenerateCalls[2].prompt)).toContain('previousProgram');

    await run(revise, { artifactId: visual.artifactId, baseRevision: 1, request: 'Make it interactive', template: 'custom' }, 'c4');
    expect(JSON.stringify(model.doGenerateCalls[3].prompt)).toContain('sourceArtifact');
    expect((await store.content('u1', visual.artifactId, 2))?.runtimeVersion).toBe('openui:1');
  });
});

describe('OpenUIArtifact', () => {
  it('renders a program natively, with working state', () => {
    render(<OpenUIArtifact program={program} runtimeVersion="openui:1" library={library} catalogVersion={1} />);
    expect(screen.getByRole('heading', { name: 'Totals' })).toBeTruthy();
    expect(screen.getByText('Double: 6')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Count: 3' }));
    expect(screen.getByText('Double: 8')).toBeTruthy();
  });

  it('asks for a reload for newer catalogs, and leaves other pages to the frame', () => {
    render(<OpenUIArtifact program={program} runtimeVersion="openui:2" library={library} catalogVersion={1} />);
    expect(screen.getByRole('note').textContent).toContain('newer version');
    const native = openuiNative({ library, catalogVersion: 1 });
    expect(native({ html: '<p>x</p>', runtimeVersion: 'nl-html-v1' })).toBeUndefined();
    expect(native({ html: openuiDocument(program, 'T', runtime), runtimeVersion: 'openui:1' })).toBeTruthy();
  });

  it('adapts root, notice, role and generic theme variables', () => {
    const { container } = render(
      <OpenUIArtifact
        program={program}
        runtimeVersion="openui:2"
        library={library}
        catalogVersion={1}
        noticeRole="alert"
        noticeElement="p"
        classNames={{ root: 'app-page', notice: 'app-notice' }}
        theme={{ muted: 'rebeccapurple' }}
      />,
    );
    expect(container.firstElementChild?.className).toBe('app-page');
    expect((container.firstElementChild as HTMLElement).style.getPropertyValue('--nl-muted')).toBe('rebeccapurple');
    expect(screen.getByRole('alert').tagName).toBe('P');
    expect(screen.getByRole('alert').className).toBe('app-notice');
  });
});

describe('openuiRuntimePlugin', () => {
  it('turns the bundle into runtime.json with inline-safe code, and refuses other assets', () => {
    const emitted: { fileName: string; source: string }[] = [];
    const plugin = openuiRuntimePlugin({ runtime: 'openui:1' });
    const context = { emitFile: (file: { fileName: string; source: string }) => emitted.push(file), error: (m: string): never => { throw new Error(m); } };
    const bundle: Record<string, any> = { 'runtime.js': { type: 'chunk', code: 'document.write("</script>")', fileName: 'runtime.js' }, 'style.css': { type: 'asset', source: 'a::after{content:"</style>"}', fileName: 'style.css' } };
    plugin.generateBundle.call(context, {}, bundle);
    expect(Object.keys(bundle)).toEqual([]);
    const json = JSON.parse(emitted[0].source);
    expect(json.runtime).toBe('openui:1');
    expect(json.js).not.toContain('</script');
    expect(json.css).not.toContain('</style');
    expect(() => plugin.generateBundle.call(context, {}, { 'logo.png': { type: 'asset', source: new Uint8Array(), fileName: 'logo.png' } })).toThrow('self-contained');
  });
});
