import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';
import { artifactRuntime, prepareArtifact, sourceFromPrepared } from '../runtime.js';
import { ArtifactValidationError, type Diagnostic } from '../validate.js';
import { dataPack } from './core/packs.js';
import { sceneRule } from './check.js';
import { kitCss } from './bundles.js';

const KIT = JSON.parse(readFileSync(new URL('./kit.generated.json', import.meta.url), 'utf8'));
const THREE = JSON.parse(readFileSync(new URL('./three.generated.json', import.meta.url), 'utf8'));
const fixtures = new URL('./fixtures/', import.meta.url);
const demo = (file: string) => readFileSync(new URL(file, fixtures), 'utf8');

/** The default Nitrolus names and a chart library, so the demo pages run unchanged. */
const CHART = { name: 'chart.js@4.5.1', code: 'window.Chart = function () {};', global: 'Chart' };
const runtimeFor = (options: { kit?: boolean; three?: boolean; data?: boolean } = {}) =>
  artifactRuntime({
    libraries: [CHART],
    ...(options.kit && { kit: { global: 'Kit', three: !!options.three, packs: options.data === false ? [] : [dataPack()] } }),
  });
const prepare = (html: string, options?: { kit?: boolean; three?: boolean; data?: boolean }) => prepareArtifact(html, runtimeFor(options));

const scenes = (objects: unknown[], scenesList: unknown[]) =>
  `<script type="application/json" id="nl-scenes">${JSON.stringify({ version: 1, title: 'T', takeaway: 'K', objects, scenes: scenesList })}</script>`;
const page = (body: string, head = '') =>
  `<!DOCTYPE html><html lang="en"><head><title>T</title><meta name="viewport" content="width=device-width, initial-scale=1">${head}</head><body><main id="stage">Stage</main>${body}</body></html>`;
const customScenes = (fn = 'draw') =>
  scenes(
    [{ id: 'c', type: 'custom', title: 'Custom' }],
    [
      { caption: 'One', show: ['c'], actions: [{ do: 'call', target: 'c', fn }] },
      { caption: 'Two', show: ['c'], actions: [] },
    ],
  );
const script = (code: string) => `<script>${code}</script>`;
const diagnosticsOf = (html: string, options: { kit?: boolean; three?: boolean; data?: boolean } = { kit: true, three: false }): Diagnostic[] => {
  try {
    prepare(html, options);
    return [];
  } catch (error) {
    if (error instanceof ArtifactValidationError) return error.diagnostics;
    throw error;
  }
};
const errorsOf = async (html: string, options?: { kit?: boolean; three?: boolean; data?: boolean }) => diagnosticsOf(html, options).map((d) => d.message);

type HeadNode = { nodeName: string; attrs?: { name: string; value: string }[]; childNodes?: { value?: string }[] };
const headNodes = (html: string) => {
  const doc = parse(html);
  const htmlNode = doc.childNodes.find((n) => n.nodeName === 'html') as unknown as { childNodes: HeadNode[] };
  const head = htmlNode.childNodes.find((n) => n.nodeName === 'head') as unknown as { childNodes: HeadNode[] };
  return head.childNodes.filter((n) => n.nodeName !== '#text');
};
/** Head children in order, by what they are. */
const headOrder = (html: string) =>
  headNodes(html).map((n) => {
    const content = n.childNodes?.[0]?.value ?? '';
    if (n.attrs?.some((a) => a.name === 'data-nl-policy')) return 'csp';
    if (!n.attrs?.some((a) => a.name === 'data-nl-runtime')) return 'page';
    if (content.includes(`${THREE.global}.install(`)) return 'three';
    if (content.includes(`${KIT.global}.install(`)) return 'kit-js';
    if (content === kitCss(KIT.css, 'nl')) return 'kit-css';
    if (content.includes('Artifact')) return n.nodeName === 'style' ? 'theme-style' : 'theme-script';
    if (n.nodeName === 'style') return 'theme-style';
    return 'chart';
  });

describe('scene kit off (the default)', () => {
  it('prepares exactly as before: no kit, the existing order', async () => {
    const html = page(script('document.title = "x";'));
    const prepared = prepare(html);
    expect(prepared.runtimeVersion).toBe('chart.js@4.5.1/nl-html-v1');
    expect(prepared.html).not.toContain(KIT.js.slice(0, 200));
    expect(headOrder(prepared.html).slice(0, 4)).toEqual(['csp', 'chart', 'theme-style', 'theme-script']);
    // Kit options on a page that doesn't use the kit change nothing either.
    expect(prepare(html, { kit: true, three: true }).html).toBe(prepared.html);
  });

  it('still rejects the scene block when the kit is not enabled', async () => {
    expect(await errorsOf(page(customScenes()), { kit: false })).toContain('Only classic inline JavaScript scripts are supported');
  });
});

describe('scene kit on', () => {
  it('injects the kit after the theme layer and before the page, with hashed scripts', async () => {
    const prepared = prepare(page(customScenes() + script("Kit.register('draw', async () => {}); Kit.present(document.getElementById('stage'));")), { kit: true });
    expect(prepared.runtimeVersion).toBe('chart.js@4.5.1/kit@1/nl-html-v1');
    expect(headOrder(prepared.html).slice(0, 6)).toEqual(['csp', 'chart', 'theme-style', 'theme-script', 'kit-css', 'kit-js']);
    const kitScript = headNodes(prepared.html).find((n) => n.childNodes?.[0]?.value?.includes(`${KIT.global}.install(`))!.childNodes![0].value!;
    // Installed with the page's names and packs.
    expect(kitScript).toContain('.install({"global":"Kit","prefix":"nl","namespace":"nitrolus-artifact","themeGlobal":"Artifact","packs":{"data":{}}})');
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(prepared.html)![1];
    expect(csp).toContain(`'sha256-${createHash('sha256').update(kitScript).digest('base64')}'`);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("worker-src 'none'");
  });

  it('keeps the scene script but strips the kit when a revision is taken back to source', async () => {
    const prepared = prepare(page(customScenes() + script("Kit.register('draw', async () => {}); Kit.present(null);")), { kit: true });
    const source = sourceFromPrepared(prepared.html, 'nl');
    expect(source).toContain('id="nl-scenes"');
    expect(source).not.toContain(KIT.js.slice(0, 200));
  });

  it('reports scene-script errors with their path', async () => {
    const bad = scenes([{ id: 'c', type: 'custom' }], [{ caption: 'x', show: ['missing'], actions: [] }, { caption: 'y', show: ['c'], actions: [] }]);
    expect(await errorsOf(page(bad + script('Kit.present(null);')))).toEqual([expect.stringMatching(/^nl-scenes: scenes\.0\.show\.0: "missing" is not an object/)]);
  });

  it('requires every called function to be registered with a literal name', async () => {
    expect(await errorsOf(page(customScenes('draw') + script('Kit.present(null);')))).toEqual([expect.stringMatching(/calls "draw", but no Kit.register\('draw'/)]);
    const dynamic = await errorsOf(page(customScenes('draw') + script("var n = 'draw'; Kit.register(n, function () {}); Kit.present(null);")));
    expect(dynamic).toContainEqual(expect.stringMatching(/literal function name/));
    expect(await errorsOf(page(customScenes() + script("Kit.register('draw', function () {}); Kit.register('draw', function () {});")))).toContainEqual(expect.stringMatching(/appears twice/));
  });

  it('rejects loops that can never end, but not bounded ones', async () => {
    const loop = (body: string) => errorsOf(page(customScenes() + script(`Kit.register('draw', function () { ${body} }); Kit.present(null);`)));
    expect(await loop('while (true) { var x = 1; }')).toContainEqual(expect.stringMatching(/constant condition has no break/));
    expect(await loop('for (;;) {}')).toContainEqual(expect.stringMatching(/constant condition/));
    expect(await loop('while (true) { if (Math.abs(1) > 0) break; }')).toEqual([]);
  });

  // An endless loop that awaits or yields doesn't hand control back to the browser for sure:
  // ctx.wait and ctx.tween resolve at once while seeking and an await of a resolved value is a
  // microtask, so the player's 5 s stop timer never runs. A yield returns to its caller.
  it('rejects an endless loop even when it awaits or yields, and accepts bounded async loops', async () => {
    const draw = (body: string) => errorsOf(page(customScenes() + script(`Kit.register('draw', async function (ctx) { ${body} }); Kit.present(null);`)));
    const endless = expect.stringMatching(/constant condition has no break/);
    expect(await draw('while (true) { await ctx.wait(100); }')).toContainEqual(endless);
    expect(await draw('for (;;) { await ctx.tween(500, () => {}); }')).toContainEqual(endless);
    expect(await draw('do { await 0; } while (1);')).toContainEqual(endless);
    expect(await errorsOf(page(customScenes() + script("Kit.register('draw', function () {}); function* ids() { let n = 0; while (true) yield n++; }")))).toContainEqual(endless);
    expect(await draw('for (let i = 0; i < 20; i++) await ctx.wait(100);')).toEqual([]);
    expect(await draw('let left = 5; while (left > 0) { await ctx.wait(100); left--; }')).toEqual([]);
    expect(await draw('let n = 0; while (true) { await ctx.wait(100); if (++n > 50) break; }')).toEqual([]);
    // A page without the kit, with the kit enabled: the same rules.
    const plain = (code: string) => errorsOf(page(script(code)));
    expect(await plain('async function tick() { while (true) { await new Promise((r) => setTimeout(r, 16)); } } tick();')).toContainEqual(endless);
    expect(await plain('while (true) { document.title = "x"; }')).toContainEqual(endless);
  });

  it("requires the scene script; starting it is the kit's", async () => {
    const present = script("Kit.present(document.getElementById('stage'));");
    expect(await errorsOf(page(present))).toEqual([expect.stringMatching(/Kit\.present plays a <script type="application\/json" id="nl-scenes"> block, and the page has none/)]);
    // No present() the validator can see is fine: the kit starts the scene block itself.
    expect(await errorsOf(demo('sql-joins.html').replace(/<script>\s*Kit\.present[^<]*<\/script>/, ''))).toEqual([]);
    expect(await errorsOf(page(customScenes() + script("Kit.register('draw', function () {}); Kit['present'](document.getElementById('stage'));")))).toEqual([]);
  });

  it('allows only one scene block', async () => {
    expect(await errorsOf(page(customScenes() + customScenes() + script("Kit.register('draw', function () {});")))).toContainEqual(expect.stringMatching(/Duplicate ID "nl-scenes"|exactly one/));
  });

  it("keeps every existing rule for the page's own scripts", async () => {
    expect(await errorsOf(page(customScenes() + script("Kit.register('draw', function () { fetch('/x'); });")))).toContainEqual('Unsupported JavaScript capability: fetch');
  });
});

describe('3D opt-in', () => {
  const threeScenes = scenes(
    [{ id: 's', type: 'three', title: '3D' }],
    [
      { caption: 'One', show: ['s'], actions: [{ do: 'call', target: 's', fn: 'draw' }] },
      { caption: 'Two', show: ['s'], actions: [] },
    ],
  );
  const body = threeScenes + script("Kit.register('draw', async (ctx) => { ctx.three.view([0, 0, 0], 10); }, { fallback: async () => {} }); Kit.present(null);");
  const meta = '<meta name="nl-kit" content="three">';

  it('injects Three.js after the kit and leaves the chart library out when the page draws no chart', async () => {
    const prepared = prepare(page(body, meta), { kit: true, three: true });
    expect(prepared.runtimeVersion).toBe('kit@1/three@0.186.1/nl-html-v1');
    expect(headOrder(prepared.html).slice(0, 6)).toEqual(['csp', 'theme-style', 'theme-script', 'kit-css', 'kit-js', 'three']);
    expect(prepared.html.length).toBeLessThan(1024 * 1024);
  });

  it('needs the option, the meta tag, and no direct THREE global', async () => {
    expect(await errorsOf(page(body, meta), { kit: true, three: false })).toContainEqual(expect.stringMatching(/3D artifacts are not enabled/));
    expect(await errorsOf(page(body), { kit: true, three: true })).toContainEqual(expect.stringMatching(/needs <meta name="nl-kit" content="three">/));
    expect(await errorsOf(page(body + script('new THREE.Scene();'), meta), { kit: true, three: true })).toContainEqual(expect.stringMatching(/THREE is not a global/));
  });
});

describe('drawings are checked before saving', () => {
  const meta = '<meta name="nl-kit" content="three">';
  const threePage = (code: string) =>
    page(
      scenes(
        [{ id: 's', type: 'three', title: '3D' }],
        [
          { caption: 'One', show: ['s'], actions: [{ do: 'call', target: 's', fn: 'drawCloud' }] },
          { caption: 'Two', show: ['s'], actions: [] },
        ],
      ) + script(`${code} Kit.present(null);`),
      meta,
    );
  const customPage = (code: string) => page(customScenes() + script(`${code} Kit.present(null);`));
  const three = { kit: true, three: true };

  it('rejects the generated page that failed in the browser: a fake 3D drawing with a 6 s rotation', async () => {
    // Reduced from a real generated page: an SVG projection on a "three" object, spun by a 6 s tween.
    const errors = await errorsOf(
      threePage("Kit.register('drawCloud', async function (ctx) { var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); ctx.stage.appendChild(svg); var dur = 6000; await ctx.tween(dur, function (t) { svg.setAttribute('data-t', t); }); });"),
      three,
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Drawing "drawCloud": tween\(6000\) runs 6 s; one motion may run at most 4 s/),
        expect.stringMatching(/^Drawing "drawCloud" draws a "three" object without ctx\.three/),
      ]),
    );
  });

  it('accepts a real 3D drawing with short motion, with or without a 2D fallback', async () => {
    expect(await errorsOf(threePage("Kit.register('drawCloud', async function (ctx) { ctx.three.points([[0, 0, 0]]); });"), three)).toEqual([]);
    expect(
      await errorsOf(
        threePage("Kit.register('drawCloud', async function (ctx) { var dots = ctx.three.points([[0, 0, 0]]); await dots.moveTo([[1, 1, 1]], 900); }, { fallback: async function () {} });"),
        three,
      ),
    ).toEqual([]);
  });

  it('reads stated durations through constants and arithmetic, and catches endless animations', async () => {
    const errors = await errorsOf(
      customPage(
        "const SECONDS = 5; Kit.register('draw', async function (ctx) { await ctx.wait(SECONDS * 1000); await ctx.animate(ctx.stage, [{ opacity: 0 }, { opacity: 1 }], { duration: 500, iterations: Infinity }); });",
      ),
    );
    expect(errors).toEqual(expect.arrayContaining([expect.stringMatching(/^Drawing "draw": wait\(5000\) runs 5 s/), expect.stringMatching(/^Drawing "draw": animate\(…\) never ends/)]));
  });

  it('leaves durations it cannot know to the player, and short ones alone', async () => {
    expect(await errorsOf(customPage("Kit.register('draw', async function (ctx, args) { await ctx.tween(args.ms, function () {}); await ctx.wait(800); });"))).toEqual([]);
  });

  it('finds a drawing registered by name', async () => {
    const errors = await errorsOf(customPage("async function draw(ctx) { await ctx.tween(9000, function () {}); } Kit.register('draw', draw);"));
    expect(errors).toContainEqual(expect.stringMatching(/^Drawing "draw": tween\(9000\) runs 9 s/));
  });

  it('rejects element.animate in a drawing: only ctx.animate is tracked by the player', async () => {
    const errors = await errorsOf(
      customPage(
        "Kit.register('draw', async function (ctx) { var dot = document.createElement('div'); ctx.stage.append(dot); dot.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 6000, iterations: Infinity }); await ctx.animate(dot, [{ opacity: 0 }, { opacity: 1 }], { duration: 300 }); });",
      ),
    );
    expect(errors).toEqual(['Drawing "draw": element.animate(…) is not tracked by the player (it ignores pause, step jumps and the time limit); use ctx.animate(element, keyframes, options)']);
  });

  it("reads method names written in brackets, so element['animate'] is caught and ctx['wait'] is still timed", async () => {
    for (const call of ["dot['animate']", 'dot[`animate`]']) {
      const errors = await errorsOf(
        customPage(`Kit.register('draw', async function (ctx) { var dot = document.createElement('div'); ctx.stage.append(dot); ${call}([{ opacity: 0 }, { opacity: 1 }], { duration: 600, iterations: Infinity }); });`),
      );
      expect(errors).toContainEqual(expect.stringMatching(/^Drawing "draw": element\.animate\(…\) is not tracked by the player/));
    }
    const errors = await errorsOf(customPage("Kit.register('draw', async function (ctx) { await ctx['wait'](9000); });"));
    expect(errors).toContainEqual(expect.stringMatching(/^Drawing "draw": wait\(9000\) runs 9 s/));
  });

  it('rejects timers reached through window, globalThis or self', async () => {
    for (const call of ['window.setTimeout(f, 6000);', "globalThis['setInterval'](f, 10);", 'self.requestAnimationFrame(f);']) {
      const errors = await errorsOf(customPage(`function f() {} Kit.register('draw', async function (ctx) { ${call} });`));
      expect(errors).toContainEqual(expect.stringMatching(/^Use ctx\.wait or ctx\.tween instead of (setTimeout|setInterval|requestAnimationFrame) in an explainer/));
    }
  });

  it('rejects raw timers in an explainer', async () => {
    const errors = await errorsOf(customPage("Kit.register('draw', async function (ctx) { setTimeout(function () {}, 10); requestAnimationFrame(function () {}); });"));
    expect(errors).toContainEqual('Use ctx.wait or ctx.tween instead of setTimeout, requestAnimationFrame in an explainer: timers ignore pause, step jumps and the drawing time limit');
  });
});

describe('demo explainers (data pack on)', () => {
  const pages = ['sql-joins.html', 'query-order.html', 'clt.html', 'kmeans-3d.html', 'snapshot-sales.html', 'compare-joins.html', 'explorer-commission.html', 'excel-bonus.html', 'film-aggregations.html', 'matrix-pivot.html', 'running-total.html', 'sales-chart.html', 'union-all.html'];
  const generated = ['generated/sql-joins.html', 'generated/sql-joins-rev2.html', 'generated/query-order.html', 'generated/clt.html', 'generated/kmeans-3d.html'];
  it.each([...pages, ...generated])('%s passes the real validator', async (file) => {
    const prepared = prepare(demo(file), { kit: true, three: true });
    expect(prepared.runtimeVersion).toMatch(/kit@1.*\/nl-html-v1$/);
    expect(prepared.html.length).toBeLessThan(1024 * 1024);
  });

  it('name the data pack when it is off', async () => {
    // The compiler stops at the first problem: here the "try it" control, a data pack feature.
    expect(await errorsOf(demo('sql-joins.html'), { kit: true, data: false })).toEqual([
      expect.stringMatching(/^nl-scenes: vary: a "try it" control needs the data pack \(tables, SQL and statistics\), which isn't enabled here/),
    ]);
    expect(await errorsOf(demo('snapshot-sales.html'), { kit: true, data: false })).toEqual([
      expect.stringMatching(/^nl-scenes: facts: computed facts needs the data pack/),
    ]);
    expect(await errorsOf(demo('excel-bonus.html'), { kit: true, data: false })).toEqual([
      expect.stringMatching(/^nl-scenes: objects\.0\.type: a "table" object needs the data pack \(tables, SQL and statistics\), which isn't enabled here; for a few numbers use a chart/),
    ]);
  });
});

describe('kit bundles', () => {
  it('are fresh, inside their module boundaries and within budget', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    // Throws (non-zero exit) when the committed bundles are stale or a bundle pulls in a server module.
    execFileSync(process.execPath, ['scripts/build-kit.mjs', '--check'], { cwd: root, stdio: 'pipe' });
    // 155 KiB: the player with narration and notes, packs and code languages, the Explorer format and the Trace Inspector (prototype);
    // 38 KiB of CSS for snapshot and compare in the Notes' card language.
    expect(Buffer.byteLength(KIT.js)).toBeLessThan(155 * 1024);
    expect(Buffer.byteLength(KIT.css)).toBeLessThan(38 * 1024);
    // Theme tokens only: no hard-coded colors in the kit stylesheet.
    expect(KIT.css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  }, 120_000);
});

describe('kit diagnostic rules', () => {
  // An unknown key with a dot in it must not read as schema fields in a log.
  it('keep a key the model wrote out of the rule, even one made of schema words', async () => {
    const dotted = scenes(
      [{ id: 'c', type: 'custom', title: 'Custom' }],
      [{ caption: 'One', show: ['c'], actions: [{ do: 'call', target: 'c', fn: 'draw' }], 'mean.rate.2024': 1 }, { caption: 'Two', show: ['c'], actions: [] }],
    );
    const [diagnostic] = diagnosticsOf(page(dotted + script("Kit.register('draw', function () {}); Kit.present(null);")));
    expect(diagnostic.message).toMatch(/mean\.rate\.2024: unknown field/);
    expect(diagnostic.rule).toBe('kit-scene-shape:unknown-field');
  });

  it('name a category, never the ids or text a diagnostic quotes', async () => {
    const cases: [string, string][] = [
      ['scenes.0.show.1: "secret_table" is not an object; objects are a, b', 'kit-scene-reference:other@scenes.show'],
      ['objects.2.derive.on.0: unknown column "salary"; columns are e.id', 'kit-scene-column:unknown-column@objects.derive.on'],
      ['scenes.3.actions: 17 animation steps; at most 16 per scene', 'kit-scene-limit:limit@scenes.actions'],
      ['objects.0.rows.1.2: expected a int or null for column age', 'kit-scene-shape:other@objects.rows'],
      ['scenes.2.actions.1.where: unknown field; allowed fields are do, target, text', 'kit-scene-shape:unknown-field'],
      ['scenes.0.mean.rate: unknown field; allowed fields are caption, show', 'kit-scene-shape:unknown-field'],
      ['scenes.0.mean.rate.2024: unknown field; allowed fields are caption, show', 'kit-scene-shape:unknown-field'],
      ['scenes.0.2024: unknown field; allowed fields are caption, show', 'kit-scene-shape:unknown-field'],
      ['(root).mean.rate: unknown field; allowed fields are version, title', 'kit-scene-shape'],
      ['vary.mean.rate: unknown field; allowed fields are target, field', 'kit-scene-shape:unknown-field'],
      ['scenes.2.actions.1.secret_key: unknown field; allowed fields are do, target', 'kit-scene-shape:unknown-field'],
      ['objects.4.derive.partitionBy: missing required field', 'kit-scene-shape:missing-field@objects.derive.partitionBy'],
      ['objects.3.id: expected an id matching /^[a-z][a-z0-9_]{0,23}$/', 'kit-scene-shape:id-pattern@objects.id'],
      ['facts.0.text: "Revenue 9" is typed; compute it with a placeholder', 'kit-scene-shape:typed@facts.text'],
    ];
    for (const [diagnostic, rule] of cases) {
      expect(sceneRule(diagnostic)).toBe(rule);
      expect(sceneRule(diagnostic)).not.toMatch(/secret|salary|age/);
    }
    const unregistered = diagnosticsOf(page(customScenes('drawPrivate') + script('Kit.present(null);')));
    expect(unregistered.map((d) => d.rule)).toEqual(['kit-unregistered-function']);
    const loop = diagnosticsOf(page(customScenes() + script("Kit.register('draw', function () { while (true) {} });")));
    expect(loop.map((d) => d.rule)).toContain('kit-unbounded-loop');
  });
});
