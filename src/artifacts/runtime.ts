import { createHash } from 'node:crypto';
import { defaultTreeAdapter, parse, parseFragment, serialize, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { themeScript, themeStyle, type ArtifactTheme } from './theme.js';
import { ArtifactValidationError, elements, parseArtifact, textOf, type ArtifactPolicy } from './validate.js';
import type { ArtifactTemplate } from './templates.js';
import { kitBundles, kitCss, kitScript } from './kit/bundles.js';
import type { KitChecks, KitPlan } from './kit/check.js';
import { DEFAULT_KIT_NAMES, type KitNames } from './kit/core/names.js';
import { packConfig, type KitPack, type KitPackConfig } from './kit/core/packs.js';

export { ArtifactValidationError, type ArtifactTheme };

/** A neutral theme. Pass your design system's values instead. */
export const defaultArtifactTheme: ArtifactTheme = {
  light: {
    bg: '#ffffff', surface: '#f7f7f8', 'surface-2': '#eeeef1', text: '#18181b', muted: '#5f5f6b', border: '#e4e4e9',
    accent: '#2563eb', 'accent-text': '#ffffff', focus: '#93c5fd', positive: '#15803d', negative: '#b91c1c', warning: '#b45309',
    'chart-1': '#2563eb', 'chart-2': '#16a34a', 'chart-3': '#d97706', 'chart-4': '#9333ea', 'chart-5': '#0891b2', 'chart-6': '#e11d48',
  },
  dark: {
    bg: '#18181b', surface: '#232327', 'surface-2': '#2c2c31', text: '#f4f4f5', muted: '#a1a1aa', border: '#34343a',
    accent: '#60a5fa', 'accent-text': '#0b1220', focus: '#1d4ed8', positive: '#4ade80', negative: '#f87171', warning: '#fbbf24',
    'chart-1': '#60a5fa', 'chart-2': '#4ade80', 'chart-3': '#fbbf24', 'chart-4': '#c084fc', 'chart-5': '#22d3ee', 'chart-6': '#fb7185',
  },
};

export interface RuntimeOptions {
  /** Prefix of the theme variables, classes and runtime attributes. Default `nl`. */
  prefix?: string;
  theme?: ArtifactTheme;
  /** Product-owned trusted CSS. Replaces the runtime stylesheet. */
  css?: string;
  /** Product-owned trusted script. Replaces the runtime script. */
  script?: string;
  /** The page's script API name: `window.<globalName>`. Default `Artifact`. */
  globalName?: string;
  /** The message type namespace shared with the viewer. Default
   * `nitrolus-artifact`. */
  namespace?: string;
  /** Library code to load before the page's scripts (e.g. a chart
   * library's UMD bundle), named for the runtime version. A library with a
   * `global` (e.g. `Chart`) is left out of 3D scene-kit pages that don't
   * use it, to keep them under the size limit. */
  libraries?: ArtifactLibrary[];
  /** Let pages use the scene kit: animated, autoplaying explainers from a
   * JSON scene script (`kitInstructions` teaches the model). Injected only
   * into pages that use it. `true` is the core (films, walkthroughs and
   * snapshots of code, charts of declared numbers, custom drawings);
   * `packs: [dataPack()]` adds tables, SQL, datasets and statistics.
   * `global` is the page's kit API (default `Kit`); `three` allows its 3D
   * extension (default true). Off by default. */
  kit?: boolean | { global?: string; three?: boolean; packs?: readonly KitPack[] };
  /** The theme layer's version, recorded with each revision so viewers know
   * what a page expects. Default `<prefix>-html-v1`. */
  htmlVersion?: string;
  /** Largest prepared page, runtime included. Default 1 MiB. */
  maxPreparedBytes?: number;
}

export interface ArtifactRuntime {
  prefix: string;
  namespace: string;
  globalName: string;
  /** The theme layer's version (`htmlVersion`). */
  htmlVersion: string;
  /** Recorded with each free-form revision: the libraries and the theme layer. */
  version: string;
  /** The id of a template page's data element. */
  dataId: string;
  css: string;
  script: string;
  libraries: ArtifactLibrary[];
  maxPreparedBytes: number;
  policy: ArtifactPolicy;
  /** The scene kit, when pages may use it. */
  kit?: { names: KitNames; three: boolean; packs: KitPackConfig };
}

export interface ArtifactLibrary {
  name: string;
  code: string;
  /** The global it defines, e.g. `Chart`. */
  global?: string;
}

const NAME = /^[A-Za-z_$][\w$-]*$/;

/** The runtime injected into every page: theme variables and components,
 * the theme API, libraries, and the content security policy. */
export function artifactRuntime(options: RuntimeOptions & { policy?: ArtifactPolicy } = {}): ArtifactRuntime {
  const prefix = options.prefix ?? 'nl';
  const namespace = options.namespace ?? 'nitrolus-artifact';
  const globalName = options.globalName ?? 'Artifact';
  const libraries = (options.libraries ?? []).map((library) => ({
    ...library,
    // A source map comment would make the browser fetch the map.
    code: library.code.replace(/\/\/# sourceMappingURL=.*$/gm, ''),
  }));
  const htmlVersion = options.htmlVersion ?? `${prefix}-html-v1`;
  const layer = { prefix, globalName, namespace, theme: options.theme ?? defaultArtifactTheme };
  const kitOption = options.kit === true ? {} : options.kit || undefined;
  const kit = kitOption && {
    names: { global: kitOption.global ?? DEFAULT_KIT_NAMES.global, prefix, namespace, themeGlobal: globalName },
    three: kitOption.three ?? true,
    packs: packConfig(kitOption.packs),
  };
  if (kit && !Object.values(kit.names).every((name) => NAME.test(name)))
    throw new Error('Kit names (global, prefix, namespace, globalName) must be plain identifiers');
  return {
    prefix,
    namespace,
    globalName,
    htmlVersion,
    version: [...libraries.map((l) => l.name), htmlVersion].join('/'),
    dataId: `${prefix}-data`,
    css: options.css ?? themeStyle(layer),
    script: options.script ?? themeScript(layer),
    libraries,
    maxPreparedBytes: options.maxPreparedBytes ?? 1024 * 1024,
    policy: { ...options.policy, prefix, ...(kit && { kit }) },
    ...(kit && { kit }),
  };
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('base64');

/** JSON that cannot end its <script> element or be read as HTML. */
const UNSAFE_IN_SCRIPT = new RegExp(`[<>&${String.fromCharCode(0x2028, 0x2029)}]`, 'g');
const scriptSafeJson = (data: unknown) =>
  JSON.stringify(data).replace(UNSAFE_IN_SCRIPT, (char) => `${String.fromCharCode(92)}u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * Injects the runtime at the start of `<head>` (the libraries, the theme
 * stylesheet, the theme script), then a content security policy before them
 * that allows only the page's own scripts by hash (the hashes cover the
 * normalized script text, so neither unsafe-inline nor unsafe-eval is
 * needed), inline styles and inline images: no network, frames, forms or
 * workers.
 */
function injectRuntime(doc: Tree.Document, runtime: ArtifactRuntime, plan?: KitPlan, libraries = libraryPlan(runtime, plan)) {
  const head = elements(doc).find((node) => node.tagName === 'head');
  if (!head) throw new Error('The page has no head');
  const marker = `data-${runtime.prefix}-runtime`;
  // The kit goes after the theme layer, which it reads, and before the
  // page's own scripts, which call it.
  const kit = plan && runtime.kit ? kitMarkup(runtime, plan, marker) : [];
  const markup = [
    ...[...kit].reverse(),
    `<script ${marker}>${runtime.script}</script>`,
    `<style ${marker}>${runtime.css}</style>`,
    ...[...libraries].reverse().map((library) => `<script ${marker}>${library.code}</script>`),
  ];
  // Each is inserted first: the libraries end up first, in order, then the
  // theme stylesheet and the theme script, which themes them.
  for (const item of markup) defaultTreeAdapter.insertBefore(head, parseFragment(item).childNodes[0], head.childNodes[0]);
  const hashes = elements(doc)
    .filter((node) => node.tagName === 'script')
    .map((node) => `'sha256-${sha256(textOf(node))}'`);
  const csp = `default-src 'none'; script-src ${hashes.join(' ')}; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; font-src 'none'`;
  const policy = parseFragment(`<meta data-${runtime.prefix}-policy http-equiv="Content-Security-Policy" content="${csp}">`).childNodes[0];
  defaultTreeAdapter.insertBefore(head, policy, head.childNodes[0]);
  const html = serialize(doc);
  const bytes = Buffer.byteLength(html);
  if (bytes > runtime.maxPreparedBytes)
    throw new ArtifactValidationError([{ rule: 'prepared-too-large', message: `Prepared HTML exceeds ${Math.round(runtime.maxPreparedBytes / 1024)} KiB` }]);
  return { html, bytes, contentHash: createHash('sha256').update(html).digest('hex') };
}

/**
 * Checks a generated page (`parseArtifact`) and makes it safe to show: the
 * normalized document with the runtime and its content security policy.
 * Throws `ArtifactValidationError` with diagnostics the model can fix.
 * `checks` adds what this request asks of a kit page (ignored without the kit).
 */
export function prepareArtifact(source: string, runtime: ArtifactRuntime, checks?: KitChecks) {
  const policy = checks && runtime.policy.kit ? { ...runtime.policy, kit: { ...runtime.policy.kit, checks } } : runtime.policy;
  const { document, diagnostics, kit } = parseArtifact(source, policy);
  if (!document) throw new ArtifactValidationError(diagnostics);
  return { ...injectRuntime(document, runtime, kit), runtimeVersion: kit && runtime.kit ? kitRuntimeVersion(runtime, kit) : runtime.version };
}

/** The libraries a page gets: all of them, except that a 3D kit page leaves
 * out a library whose global it doesn't read. */
function libraryPlan(runtime: ArtifactRuntime, plan?: KitPlan) {
  if (!plan?.three) return runtime.libraries;
  return runtime.libraries.filter((library) => !library.global || plan.globals.has(library.global));
}

function kitMarkup(runtime: ArtifactRuntime, plan: KitPlan, marker: string) {
  const bundles = kitBundles();
  const names = runtime.kit!.names;
  return [
    `<style ${marker}>${kitCss(bundles.kit.css ?? '', names.prefix)}</style>`,
    `<script ${marker}>${kitScript(bundles.kit, names, runtime.kit!.packs)}</script>`,
    ...(plan.three ? [`<script ${marker}>${kitScript(bundles.three, names)}</script>`] : []),
  ];
}

/** A kit page's runtime version: the libraries it got, the kit, 3D if used,
 * then the theme layer, last as always, e.g. `chart.js@4/kit@1/nl-html-v1`. */
function kitRuntimeVersion(runtime: ArtifactRuntime, plan: KitPlan) {
  const bundles = kitBundles();
  return [
    ...libraryPlan(runtime, plan).map((library) => library.name),
    bundles.kit.version,
    ...(plan.three ? [bundles.three.version] : []),
    runtime.htmlVersion,
  ].join('/');
}

/** What your app found for a template's data, by the key its page looks up:
 * a title and a type to label it (e.g. "Lesson"). Shown as text. */
export type TemplateReferences = Record<string, { title: string; type: string }[]>;

/** The runtime version of a page rendered from `template`. */
export const templateRuntimeVersion = (template: Pick<ArtifactTemplate, 'id' | 'version'>, runtime: ArtifactRuntime) =>
  `template:${template.id}@${template.version}/${runtime.htmlVersion}`;

/** The id of the template a saved revision was rendered from, if any, even
 * when that template has since been removed. */
export const templateIdFromRuntime = (runtimeVersion: string) => /^template:([a-z][a-z0-9-]*)@(\d+)\//.exec(runtimeVersion)?.[1];

/**
 * A reviewed template rendered with data checked against its schema. The
 * template is your code and is held to the generated-page rules by its
 * tests, not per request; the data is only ever JSON inside a non-executing
 * data element (`#<prefix>-data`) at the end of the body. `references` (what
 * your app found for the data) goes in `#<prefix>-resources`, apart from the
 * data, so a revision never takes it for the model's own.
 */
export function prepareTemplate<DATA>(template: ArtifactTemplate<DATA>, data: unknown, runtime: ArtifactRuntime, references?: TemplateReferences) {
  const parsed = template.schema.parse(data);
  const doc = parse(template.html);
  const body = elements(doc).find((node) => node.tagName === 'body');
  if (!body) throw new Error(`Template ${template.id} needs a body`);
  const block = parseFragment(`<script type="application/json" id="${runtime.dataId}">${scriptSafeJson(parsed)}</script>`).childNodes[0];
  defaultTreeAdapter.appendChild(body, block);
  if (references && Object.keys(references).length) {
    const marker = `data-${runtime.prefix}-runtime`;
    const resources = parseFragment(`<script ${marker} type="application/json" id="${runtime.prefix}-resources">${scriptSafeJson(references)}</script>`);
    defaultTreeAdapter.appendChild(body, resources.childNodes[0]);
  }
  return { ...injectRuntime(doc, runtime, undefined, template.libraries === false ? [] : runtime.libraries), runtimeVersion: templateRuntimeVersion(template, runtime), data: parsed };
}

const isTemplateData = (node: Tree.Element, dataId: string) =>
  node.tagName === 'script' &&
  node.attrs.some((attr) => attr.name === 'type' && attr.value === 'application/json') &&
  node.attrs.some((attr) => attr.name === 'id' && attr.value === dataId);

/** The data a template revision was rendered with, or undefined for a
 * free-form page. */
export function dataFromPrepared(html: string, prefix = 'nl'): unknown {
  const block = elements(parse(html)).find((node) => isTemplateData(node, `${prefix}-data`));
  if (!block) return undefined;
  try {
    return JSON.parse(textOf(block));
  } catch {
    return undefined;
  }
}

/** The page as the model wrote it, without the injected runtime, policy or
 * template data: what a revision request starts from. */
export function sourceFromPrepared(html: string, prefix = 'nl'): string {
  const doc = parse(html);
  for (const node of elements(doc))
    if (node.attrs.some((attr) => attr.name === `data-${prefix}-runtime` || attr.name === `data-${prefix}-policy`) || isTemplateData(node, `${prefix}-data`))
      defaultTreeAdapter.detachNode(node);
  return serialize(doc);
}
