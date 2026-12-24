import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import {
  artifactRuntime,
  ArtifactValidationError,
  fencedDocument,
  formatDiagnostic,
  prepareArtifact,
  sourceFromPrepared,
} from './index.js';

export const validHtml = (
  body = '<h1>Sales</h1><canvas id="chart" aria-label="Sales chart"></canvas>',
  script = 'new Chart(document.getElementById("chart"), {type:"bar",data:{labels:["A"],datasets:[{data:[5]}]}});',
) =>
  `<!DOCTYPE html><html lang="en"><head><title>Sales</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>body {color: black}</style></head><body>${body}<script>${script}</script></body></html>`;

/** A product runtime: its own prefix, script API, viewer namespace,
 * theme layer version and a chart library. */
const runtime = artifactRuntime({
  prefix: 'ex',
  globalName: 'ExampleArtifact',
  namespace: 'example-artifact',
  htmlVersion: 'ex-html-v3',
  libraries: [{ name: 'chart.js@4.5.1', code: 'window.ChartLibrary = true;' }],
});

/** Diagnostics as the model reads them. */
class ReadableError extends ArtifactValidationError {
  constructor(error: ArtifactValidationError) {
    super(error.diagnostics);
    (this as unknown as { diagnostics: string[] }).diagnostics = error.diagnostics.map(formatDiagnostic);
  }
}

const validator = {
  prepare: async (source: string) => {
    try {
      return prepareArtifact(source, runtime);
    } catch (error) {
      throw error instanceof ArtifactValidationError ? new ReadableError(error) : error;
    }
  },
  sourceFromPrepared: (html: string) => sourceFromPrepared(html, 'ex'),
};

describe('fencedDocument', () => {
  const page = validHtml();
  it.each([
    ['a whole-reply fence', `\`\`\`html\n${page}\n\`\`\``, page],
    ['one fenced page in prose', `Intro\n~~~\n${page}\n~~~\nOutro`, page],
    [
      'two fenced pages in prose',
      `Intro\n\`\`\`html\n${page}\n\`\`\`\nor\n\`\`\`html\n${page}\n\`\`\``,
      undefined,
    ],
    [
      'an html opener nested in a javascript fence',
      `Intro\n\`\`\`javascript\n\`\`\`html\n${page}\n\`\`\`\n\`\`\`\nOutro`,
      undefined,
    ],
    [
      'a longer fence around a page with a bare fence line',
      `Intro\n\`\`\`\`html\n${page.replace('<script>', '<script>/*\n```\n*/')}\n\`\`\`\`\nOutro`,
      page.replace('<script>', '<script>/*\n```\n*/'),
    ],
    [
      'CRLF line endings',
      `Intro\r\n\`\`\`html\r\n${page}\r\n\`\`\`\r\nOutro`,
      page,
    ],
    // Starts and ends with a fence, but the prose and the second block
    // between them are not part of the page.
    [
      'a page fence, prose and a shell fence',
      `\`\`\`html\n${page}\n\`\`\`\nThe page shows X.\n\`\`\`\nnpm run dev\n\`\`\``,
      page,
    ],
    [
      'a whole-reply fence with a bare fence line inside',
      `\`\`\`html\n${page.replace('<script>', '<script>/*\n```\n*/')}\n\`\`\``,
      page.replace('<script>', '<script>/*\n```\n*/'),
    ],
    ['an unclosed fence', `Intro\n\`\`\`html\n${page}`, undefined],
    ['a non-html label', `Intro\n\`\`\`js\n${page}\n\`\`\``, undefined],
    ['a fragment', `Intro\n\`\`\`html\n<p>Hi</p>\n\`\`\``, undefined],
    ['no fence', page, undefined],
  ])('returns the document for %s', (_, source, expected) => {
    expect(fencedDocument(source)).toBe(expected);
  });

  // An incomplete page, prose and another fence start and end with a fence;
  // unwrapping them would save the prose into the page.
  it('never unwraps an incomplete page fence followed by prose', async () => {
    const reply =
      '```html\n<!doctype html><html><body><h1>First</h1></body>\n```\nPRIVATE PROSE\n```bash\necho hi\n```';
    expect(fencedDocument(reply)).toBeUndefined();
    const saved = await validator.prepare(reply).then(
      (prepared) => prepared.html,
      () => '',
    );
    expect(saved).not.toContain('PRIVATE PROSE');
    expect(saved).not.toContain('echo hi');
  });

  // Deep nesting cost parse5 seconds (quadratic) and overflowed the stack.
  it.each([
    ['divs', '<div>'.repeat(40_000)],
    ['tables', '<table><tr><td>'.repeat(15_000)],
    ['svg groups', `<svg>${'<g>'.repeat(60_000)}</svg>`],
  ])('rejects deeply nested %s quickly', async (_, markup) => {
    const started = performance.now();
    await expect(validator.prepare(validHtml(markup))).rejects.toMatchObject({
      diagnostics: [expect.stringMatching(/^Markup nests more than 256/)],
    });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  // Depth follows the tree the browser builds, so
  // self-closing syntax, ignored end tags and fake tags inside attribute
  // values can't hide nesting.
  it.each([
    ['self-closing divs', '<div/>'.repeat(40_000)],
    ['divs with mismatched end tags', '<div></span>'.repeat(20_000)],
    ['fake end tags in attributes', '<div title="a></div>">'.repeat(10_000)],
    ['template content', `<template>${'<div>'.repeat(40_000)}</template>`],
  ])('stops parsing %s at the depth limit', async (_, markup) => {
    const started = performance.now();
    await expect(validator.prepare(validHtml(markup))).rejects.toMatchObject({
      diagnostics: [expect.stringMatching(/^Markup nests more than 256/)],
    });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('accepts ordinary nesting, long flat lists and markup inside scripts', async () => {
    const items = '<li>item'.repeat(2_000);
    const script = `const s = "${'<div>'.repeat(1_000)}";`;
    await expect(
      validator.prepare(
        validHtml(`${'<div>'.repeat(200)}<ul>${items}</ul>`, script),
      ),
    ).resolves.toHaveProperty('html');
  });

  it('reports duplicate ids at the later one', async () => {
    await expect(
      validator.prepare(validHtml('<p id="total">1</p>\n<p id="total">2</p>')),
    ).rejects.toMatchObject({
      diagnostics: [
        expect.stringMatching(/^\d+:\d+ Duplicate ID "total" \[no-dup-id\]$/),
      ],
    });
  });

  it('unwraps a reply that is one fence around an incomplete page', () => {
    const body = '<html><body><h1>Sales</h1></body></html>';
    expect(fencedDocument(`\`\`\`html\n${body}\n\`\`\``)).toBe(body);
  });

  // Thresholds are far above a linear scan (a few ms) and far below the
  // quadratic or backtracking cost they guard against (seconds to minutes),
  // so a busy machine doesn't fail them.
  it.each([
    ['unclosed html openers', 'Intro\n' + '```html\nx\n'.repeat(26_000)],
    ['only opener lines', '```html\n'.repeat(32_000)],
    [
      'openers and closers',
      'Intro\n' + '```html\n<!DOCTYPE html>\n```\n'.repeat(9_000),
    ],
    // One long malformed opener line.
    ['a long tilde run ending in a backtick', '~'.repeat(256 * 1024 - 1) + '`'],
    [
      'a long opener info string',
      '```' + ' '.repeat(128 * 1024) + 'x'.repeat(120 * 1024) + '`',
    ],
  ])('scans 256 KiB of %s in linear time', async (_, source) => {
    expect(Buffer.byteLength(source)).toBeLessThanOrEqual(256 * 1024);
    const started = performance.now();
    expect(fencedDocument(source)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(1000);
    await expect(validator.prepare(source)).rejects.toBeInstanceOf(
      ArtifactValidationError,
    );
  });
});

// The prose a model writes around an unfenced page.
describe('prose around an unfenced page', () => {
  it('validates an unfenced page as is when a fenced example sits inside it', async () => {
    const example = validHtml('<h1>Tiny example</h1>');
    const page = validHtml(
      `<h1>Real page</h1><pre><code>\n\`\`\`html\n${example.replaceAll('<', '&lt;')}\n\`\`\`\n</code></pre>`,
    );
    // Escaped in the page, so build the raw fenced example the way a model
    // writes it inside a <pre>: the fence lines are page text.
    const raw = validHtml(
      `<h1>Real page</h1><pre>\n\`\`\`html\n${example}\n\`\`\`\n</pre>`,
    );
    expect(fencedDocument(page)).toBeUndefined();
    expect(fencedDocument(raw)).toBeUndefined();
    const saved = await validator.prepare(page);
    expect(saved.html).toContain('Real page');
  });

  it('drops plain prose after </html>', async () => {
    const reply = `${validHtml()}\n\nThe chart shows **sales** by region.\n- Try the filter`;
    const saved = await validator.prepare(reply);
    expect(saved.html).not.toContain('**sales**');
    expect(saved.html).not.toContain('Try the filter');
    expect(saved.html).toContain('<h1>Sales</h1>');
  });

  it.each([
    ['markup', '<p>Extra</p>'],
    ['a fence', 'Notes:\n```\nnpm run dev\n```'],
  ])(
    'reports %s after </html> instead of moving it into the page',
    async (_, tail) => {
      await expect(
        validator.prepare(`${validHtml()}\n${tail}`),
      ).rejects.toMatchObject({
        diagnostics: [
          expect.stringMatching(/^\d+:\d+ Content after <\/html>: /),
        ],
      });
    },
  );

  // A later </html> moves the html element's end, so content between the
  // two must not pass as page content.
  it.each([
    ['prose and a second </html>', '\nUNEXPECTED-PROSE\n</html>'],
    ['markup and a second </html>', '<p>UNEXPECTED-PROSE</p></html>'],
    ['a reopened body', '</body><p>UNEXPECTED-PROSE</p>'],
    ['a second document', `\n${validHtml('<p>UNEXPECTED-PROSE</p>')}`],
  ])('reports %s after the document', async (_, tail) => {
    await expect(
      validator.prepare(`${validHtml()}${tail}`),
    ).rejects.toMatchObject({
      diagnostics: [expect.stringMatching(/^\d+:\d+ Content after <\/html>: /)],
    });
  });

  it('ends the document at its first real </html>, not one in a comment or attribute', async () => {
    const saved = await validator.prepare(
      `${validHtml('<p title="</html>">A</p><!-- </html> -->')}\nThanks!`,
    );
    expect(saved.html).toContain('title="</html>"');
    expect(saved.html).not.toContain('Thanks!');
  });

  it('keeps a </html> inside a script as script text', async () => {
    const saved = await validator.prepare(
      validHtml(
        '<p id="out"></p>',
        'const end = "</html>"; document.getElementById("out").textContent = end;',
      ),
    );
    expect(saved.html).toContain('const end = "</html>"');
  });
});

describe('prepareArtifact', () => {
  it('injects a pinned runtime and hashes normalized inline scripts after validation', async () => {
    const result = await validator.prepare(validHtml());
    expect(result.runtimeVersion).toBe('chart.js@4.5.1/ex-html-v3');
    expect(result.html.indexOf('data-ex-policy')).toBeLessThan(
      result.html.indexOf('data-ex-runtime'),
    );
    expect(result.html).toContain("connect-src 'none'");
    expect(result.html).not.toContain("script-src 'unsafe-inline'");
    expect(result.html).not.toContain('unsafe-eval');
    const doc = parse(result.html);
    const pending: unknown[] = [doc];
    while (pending.length) {
      const node = pending.pop() as {
        tagName?: string;
        value?: string;
        childNodes?: unknown[];
      };
      if (node.tagName === 'script') {
        const source = (node.childNodes as Array<{ value: string }>)
          .map((child) => child.value)
          .join('');
        expect(result.html).toContain(
          createHash('sha256').update(source).digest('base64'),
        );
      }
      pending.push(...(node.childNodes ?? []));
    }
  });

  it('adds the theme layer before generated head content, so generated CSS overrides it', async () => {
    const { html } = await validator.prepare(validHtml());
    const themeStyle = html.indexOf('<style data-ex-runtime="">');
    const themeScript = html.indexOf('window.ExampleArtifact');
    expect(themeStyle).toBeGreaterThan(html.indexOf('data-ex-policy'));
    expect(themeScript).toBeGreaterThan(themeStyle);
    expect(html.indexOf('body {color: black}')).toBeGreaterThan(themeScript);
    expect(html).toContain(':root[data-ex-theme="dark"]');
    expect(html).toContain(':where(html){background:var(--ex-page)');
  });

  it('recovers generated source for a revision without resending Chart.js or CSP', async () => {
    const result = await validator.prepare(validHtml());
    const source = validator.sourceFromPrepared(result.html);
    expect(source).not.toContain('data-ex-runtime');
    expect(source).not.toContain('data-ex-policy');
    expect(source).not.toContain('ExampleArtifact');
    expect(source).not.toContain('--ex-bg');
    expect(source).toContain('new Chart(');
    await expect(validator.prepare(source)).resolves.toHaveProperty('html');
  });

  it('keeps a whole-reply fence whose script has a bare fence line', async () => {
    const page = validHtml(
      undefined,
      '/*\n```\n*/ new Chart(document.getElementById("chart"), {type:"bar",data:{labels:["A"],datasets:[{data:[5]}]}});',
    );
    expect(await validator.prepare(`\`\`\`html\n${page}\n\`\`\``)).toEqual(
      await validator.prepare(page),
    );
  });

  it.each(['```html', '```', '~~~HTML'])(
    'validates the complete contents of a %s fence',
    async (opening) => {
      const result = await validator.prepare(
        ` ${opening}\n${validHtml()}\n${opening.slice(0, 3)}\n`,
      );
      expect(result).toEqual(await validator.prepare(validHtml()));
    },
  );

  it.each([
    ['an intro', `Here is the chart:\n\`\`\`html\n${validHtml()}\n\`\`\``],
    ['a summary', `\`\`\`html\n${validHtml()}\n\`\`\`\nExtra commentary`],
    [
      // A reply shape seen from a live model: stray markup, an intro, the
      // page, then a markdown explanation and a tip.
      'prose on both sides',
      ` \`<thead><tr>Here's a complete, standalone HTML document.\n\`\`\`html\n${validHtml()}\n\`\`\`\n### How the page works\n\n- **Live controls**: change a value.\n---\n\n**Tip:** use your own data.`,
    ],
    [
      'an unlabelled fence with a closing note',
      `Here is a self-contained page.\n\n\`\`\`\n${validHtml()}\n\`\`\`\n\nChange the data in the script to try more.`,
    ],
  ])('extracts the one complete fenced document from %s', async (_, source) => {
    expect(await validator.prepare(source)).toEqual(
      await validator.prepare(validHtml()),
    );
  });

  it.each([
    `\`\`\`javascript\n${validHtml()}\n\`\`\``,
    `Intro\n\`\`\`javascript\n${validHtml()}\n\`\`\`\nOutro`,
    `Intro\n\`\`\`html\n${validHtml('<p>Hi</p>', 'fetch("https://example.com")')}\n\`\`\``,
    `Two pages:\n\`\`\`html\n${validHtml()}\n\`\`\`\nor\n\`\`\`html\n${validHtml()}\n\`\`\``,
    `Intro\n\`\`\`html\n<p>Hi</p>\n\`\`\``,
    `\`\`\`html\n${validHtml()}\n\`\`\`\n\`\`\`html\n${validHtml()}\n\`\`\``,
    `Intro\n\`\`\`javascript\n\`\`\`html\n${validHtml()}\n\`\`\`\n\`\`\`\nOutro`,
    `Intro\n\`\`\`html\n${validHtml().replace('</html>', '')}\n\`\`\``,
    `Intro\n${validHtml()}`,
    `\`\`\`html\n${validHtml('<p>Hi</p>', 'fetch("https://example.com")')}\n\`\`\``,
    `\`\`\`html\n${validHtml()}\n~~~`,
    `\`\`\`html\n${validHtml(`<p>${'x'.repeat(256 * 1024)}</p>`)}\n\`\`\``,
  ])(
    'does not bypass validation by wrapping invalid output in fences',
    async (source) => {
      await expect(validator.prepare(source)).rejects.toBeInstanceOf(
        ArtifactValidationError,
      );
    },
  );

  it.each([
    ['missing document', '<p>Hi</p>'],
    ['prose instead of a page', 'Here is your artifact: a sales chart.'],
    ['duplicate ids', validHtml('<p id="total">1</p><p id="total">2</p>')],
    ['empty body', validHtml('', '')],
    [
      'external dependency',
      validHtml('<script src="https://cdn.example.com/chart.js"></script>'),
    ],
    ['iframe', validHtml('<iframe title="evil"></iframe>')],
    ['form', validHtml('<form><button type="submit">Send</button></form>')],
    [
      'redirect',
      validHtml(
        '<meta http-equiv="refresh" content="0;url=https://example.com">',
      ),
    ],
    [
      'policy override',
      validHtml(
        '<meta http-equiv="Content-Security-Policy" content="default-src *">',
      ),
    ],
    [
      'inline event',
      validHtml('<button type="button" onclick="alert(1)">Go</button>'),
    ],
    ['invalid JS', validHtml('<p>Hi</p>', 'const = ;')],
    ['network API', validHtml('<p>Hi</p>', 'fetch("https://example.com")')],
    [
      'module import',
      validHtml('<p>Hi</p>', 'import("https://example.com/a.js")'),
    ],
    ['eval', validHtml('<p>Hi</p>', 'eval("1")')],
    ['external anchor', validHtml('<a href="https://example.com">Go</a>')],
    [
      'reserved attributes',
      validHtml('<div data-ex-runtime>Fake runtime</div>'),
    ],
    ['source size', validHtml(`<p>${'x'.repeat(256 * 1024)}</p>`)],
  ])('rejects %s', async (_name, html) => {
    await expect(validator.prepare(html)).rejects.toBeInstanceOf(
      ArtifactValidationError,
    );
  });

  it('normalizes markup slips the browser would fix instead of rejecting them', async () => {
    const { html } = await validator.prepare(
      validHtml(
        '<p><div>Nested</div></p><b><i>Crossed</b></i><table><div>Loose</div><tr><td>1</td></tr></table><div>Unclosed',
      ),
    );
    expect(html).toContain('<p></p><div>Nested</div>');
    expect(html).toContain('<b><i>Crossed</i></b>');
    await expect(
      validator.prepare(validator.sourceFromPrepared(html)),
    ).resolves.toHaveProperty('html');
  });

  it('fills in a missing doctype, lang, title and viewport', async () => {
    const { html } = await validator.prepare(
      '<html><head><title> </title></head><body><h1>Outer <em>joins</em></h1></body></html>',
    );
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<title>Outer joins</title>');
    expect(html).toContain(
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
    );
    expect(html.match(/<title>/g)).toHaveLength(1);
  });

  it('keeps an existing viewport and title', async () => {
    const { html } = await validator.prepare(validHtml());
    expect(html.match(/name="viewport"/g)).toHaveLength(1);
    expect(html).toContain('<title>Sales</title>');
  });

  it('accepts a leading newline in pre, which takes a second pass to settle', async () => {
    await expect(
      validator.prepare(validHtml('<pre>\n\nSELECT 1;</pre>')),
    ).resolves.toHaveProperty('html');
  });

  it('checks markup as the browser will reparse it, catching mutation tricks', async () => {
    await expect(
      validator.prepare(
        validHtml(
          '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
        ),
      ),
    ).rejects.toThrow(/Unsupported attribute: onerror/);
  });

  it('allows chart padding keys and ordinary method names', async () => {
    await expect(
      validator.prepare(
        validHtml(
          '<p>Chart</p>',
          'const options = { padding: { top: 16 }, open: true }; const accordion = { open() {} }; accordion.open();',
        ),
      ),
    ).resolves.toHaveProperty('html');
  });

  it.each([
    'window.open("x")',
    'window["location"].href = "x"',
    'new RTCPeerConnection()',
  ])('rejects direct browser capability %s', async (script) => {
    await expect(
      validator.prepare(validHtml('<p>Hi</p>', script)),
    ).rejects.toBeInstanceOf(ArtifactValidationError);
  });

  it.each([
    'const rect = {top: 16}; const {top} = rect; document.body.textContent = String(top);',
    'function render(parent) { parent.textContent = "Chart"; } render(document.body);',
    'const {open: show} = {open: () => 1}; show();',
    'function render({top = 10}) { return top; } render({});',
    'const window = {location: "local"}; document.body.textContent = window.location;',
  ])('allows local bindings: %s', async (script) => {
    await expect(
      validator.prepare(validHtml('<p>Chart</p>', script)),
    ).resolves.toHaveProperty('html');
  });
  it.each([
    'function render(parent) { return parent; } parent.document;',
    '{ const top = 1; } top.document;',
    'for (let open = 0; open < 1; open++) {} open("external");',
    'const local = {parent};',
    'const {value = parent} = {};',
  ])('still rejects free globals outside local scopes: %s', async (script) => {
    await expect(
      validator.prepare(validHtml('<p>Chart</p>', script)),
    ).rejects.toBeInstanceOf(ArtifactValidationError);
  });

  it('allows offline SVG diagrams and event listeners', async () => {
    await expect(
      validator.prepare(
        validHtml(
          '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="10"></circle></svg><button type="button" id="go">Go</button>',
          'document.getElementById("go").addEventListener("click", () => { document.body.dataset.clicked = "yes"; });',
        ),
      ),
    ).resolves.toHaveProperty('html');
  });
});

describe('theme ownership and component patterns', () => {
  const page = (style: string, body = '<h1>Sales</h1>') =>
    `<!DOCTYPE html><html lang="en"><head><title>Sales</title><meta name="viewport" content="width=device-width"><style>${style}</style></head><body>${body}</body></html>`;
  const diagnostics = async (html: string) =>
    validator.prepare(html).then(
      () => [],
      (error: ArtifactValidationError) => error.diagnostics as unknown as string[],
    );

  it('rejects pages that redefine theme tokens', async () => {
    expect(await diagnostics(page(':root{--ex-bg:#121212}'))).toContainEqual(
      expect.stringContaining('Do not define --ex-* variables'),
    );
    expect(
      await diagnostics(page('', '<h1 style="--ex-text: red">Sales</h1>')),
    ).toContainEqual(expect.stringContaining('Do not define --ex-* variables'));
  });

  it('rejects an OS-theme media query', async () => {
    expect(
      await diagnostics(
        page('@media (prefers-color-scheme: dark){body{color:white}}'),
      ),
    ).toContainEqual(expect.stringContaining('prefers-color-scheme'));
  });

  it('ignores comments and strings that only mention the rules', async () => {
    expect(
      await diagnostics(
        page(
          '/* do not use prefers-color-scheme or --ex-bg: here */ h1::after{content:"--ex-text: x prefers-color-scheme"}',
        ),
      ),
    ).toEqual([]);
  });

  it('sees escaped declarations the way the browser does', async () => {
    expect(
      await diagnostics(page(':root{--\\65 x-text:#ffffff !important}')),
    ).toContainEqual(expect.stringContaining('Do not define --ex-* variables'));
    expect(
      await diagnostics(
        page('@media (prefers-color-sch\\65me: dark){h1{color:red}}'),
      ),
    ).toContainEqual(expect.stringContaining('prefers-color-scheme'));
  });

  it('reads strings and comments in order, as the browser does', async () => {
    const tokenRule = expect.stringContaining('Do not define --ex-* variables');
    // A comment opener inside a string must not hide the real declaration.
    expect(
      await diagnostics(
        page('p::after{content:"/*"}:root{--ex-text:#123456 !important}'),
      ),
    ).toContainEqual(tokenRule);
    expect(
      await diagnostics(
        page("p::after{content:'*/'}/* x */:root{--ex-bg:red}"),
      ),
    ).toContainEqual(tokenRule);
    expect(
      await diagnostics(
        page('@supports (color:red){:root{--e\\78 -text:red}}'),
      ),
    ).toContainEqual(tokenRule);
  });

  it('ends strings at a form feed, as the browser does', async () => {
    expect(
      await diagnostics(
        page('p::after{content:"x\f;--ex-text:#123456!important}'),
      ),
    ).toContainEqual(expect.stringContaining('Do not define --ex-* variables'));
  });

  it('keeps escaped punctuation inside the name it belongs to', async () => {
    expect(
      await diagnostics(page(':root{--example\\3b--ex-text:red}')),
    ).toEqual([]);
  });

  it('sees a declaration after a nested rule', async () => {
    expect(
      await diagnostics(page('main{h1{color:red} --ex-text:red}')),
    ).toContainEqual(expect.stringContaining('Do not define --ex-* variables'));
  });

  it('reads escapes and url() tokens as the browser does', async () => {
    const tokenRule = expect.stringContaining('Do not define --ex-* variables');
    // A hex escape consumes one following newline inside a string.
    expect(
      await diagnostics(
        page('p::after{content:"\\61\nx"}:root{--ex-text:#123456!important}'),
      ),
    ).toContainEqual(tokenRule);
    // `/*` inside an unquoted url() is URL content, not a comment.
    expect(
      await diagnostics(
        page(
          'p{background:url(data:image/gif;base64,R0lGODlhAQABAAAAACw=#/*)}:root{--ex-text:#123456!important}',
        ),
      ),
    ).toContainEqual(tokenRule);
  });

  it('only treats prefers-color-scheme in a media query as one', async () => {
    for (const css of [
      '.prefers-color-scheme-example{color:var(--ex-text)}',
      '@layer prefers-color-scheme{p{color:var(--ex-text)}}',
    ])
      expect(await diagnostics(page(css))).toEqual([]);
    for (const css of [
      '@import url(#x) screen and (prefers-color-scheme:dark);',
      '@custom-media --dark (prefers-color-scheme:dark);',
      '@layer x{@media (prefers-color-scheme:dark){p{color:red}}}',
      // Nested at-keywords and semicolons do not end the media query.
      '@media (unknown: @foo) or (prefers-color-scheme: dark){p{color:#123456}}',
      '@media (unknown: x(;)) or (prefers-color-scheme: dark){p{color:#123456}}',
      '@media (unknown: [@foo;]) or (prefers-color-scheme: dark){p{color:red}}',
    ])
      expect(await diagnostics(page(css))).toContainEqual(
        expect.stringContaining('prefers-color-scheme'),
      );
    expect(
      await diagnostics(
        page(
          'h1{color:var(--ex-text)}@media screen and (PREFERS-color-scheme:dark){h1{color:red}}',
        ),
      ),
    ).toContainEqual(expect.stringContaining('prefers-color-scheme'));
  });

  it('still allows using theme tokens', async () => {
    expect(
      await diagnostics(
        page('h1{color:var(--ex-text);background:var(--ex-surface,#fff)}'),
      ),
    ).toEqual([]);
  });

  it('accepts the quiz pattern the instructions describe', async () => {
    const quiz = validHtml(
      '<h1>Quiz</h1><fieldset class="ex-card"><legend>Which keeps every user?</legend><button type="button" class="ex-option" data-correct="true">LEFT JOIN</button><button type="button" class="ex-option">INNER JOIN</button></fieldset><p id="feedback" aria-live="polite"></p>',
      'document.querySelectorAll(".ex-option").forEach((b) => b.addEventListener("click", () => { const ok = b.dataset.correct === "true"; b.classList.add(ok ? "ex-correct" : "ex-incorrect"); document.getElementById("feedback").textContent = ok ? "Correct" : "Try again"; }));',
    );
    await expect(validator.prepare(quiz)).resolves.toHaveProperty('html');
  });
});
