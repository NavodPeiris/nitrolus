import { createHash } from 'node:crypto';
import { validateArtifact, type ArtifactPolicy, type Diagnostic } from './validate.js';

/** Theme values by token name (without the prefix), per mode. */
export interface ArtifactTheme {
  light: Record<string, string>;
  dark: Record<string, string>;
  /** The same in both modes: fonts, radius. */
  shared?: Record<string, string>;
}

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
  shared: { font: 'system-ui, sans-serif', mono: 'ui-monospace, Menlo, monospace', radius: '12px' },
};

export interface RuntimeOptions {
  /** Prefix of the theme variables and classes. Default `nl`. */
  prefix?: string;
  theme?: ArtifactTheme;
  /** Product-owned trusted CSS. Replaces the neutral runtime stylesheet. */
  css?: string;
  /** Product-owned trusted script. Replaces the neutral runtime script. */
  script?: string;
  /** The page's script API name: `window.<globalName>`. Default `Artifact`. */
  globalName?: string;
  /** The message type namespace shared with the viewer. Default
   * `nitrolus-artifact`. */
  namespace?: string;
  /** Library code to load before the page's scripts (e.g. a chart
   * library's UMD bundle), named for the runtime version. */
  libraries?: { name: string; code: string }[];
  /** Readability guard: flip the theme when too much text fails contrast.
   * Default on. */
  readabilityGuard?: boolean;
}

const css = (prefix: string, theme: ArtifactTheme) => {
  const vars = (values: Record<string, string>) => Object.entries(values).map(([k, v]) => `--${prefix}-${k}:${v};`).join('');
  const p = prefix;
  return [
    `:root{${vars(theme.shared ?? {})}${vars(theme.light)}color-scheme:light}`,
    `:root[data-theme=dark]{${vars(theme.dark)}color-scheme:dark}`,
    `html,body{background:var(--${p}-bg);color:var(--${p}-text);font-family:var(--${p}-font);margin:0}`,
    `body{padding:16px;line-height:1.5}`,
    `:where(.${p}-card){background:var(--${p}-surface);border:1px solid var(--${p}-border);border-radius:var(--${p}-radius);padding:16px}`,
    `:where(.${p}-stack){display:flex;flex-direction:column;gap:12px}`,
    `:where(.${p}-row){display:flex;flex-wrap:wrap;gap:12px;align-items:center}`,
    `:where(.${p}-grid){display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}`,
    `:where(.${p}-title){font-size:1.4em;font-weight:650;margin:0}`,
    `:where(.${p}-muted){color:var(--${p}-muted)}`,
    `:where(.${p}-kpi){font-size:1.8em;font-weight:650;font-variant-numeric:tabular-nums}`,
    `:where(.${p}-badge){display:inline-block;padding:2px 8px;border-radius:999px;background:var(--${p}-surface-2);font-size:.85em}`,
    `:where(.${p}-button){font:inherit;padding:6px 12px;border-radius:8px;border:1px solid var(--${p}-border);background:var(--${p}-surface);color:var(--${p}-text);cursor:pointer}`,
    `:where(.${p}-button-primary){background:var(--${p}-accent);border-color:var(--${p}-accent);color:var(--${p}-accent-text)}`,
    `:where(.${p}-table){width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}`,
    `:where(.${p}-table) :where(th,td){text-align:left;padding:6px 8px;border-bottom:1px solid var(--${p}-border)}`,
    `:where(.${p}-positive){color:var(--${p}-positive)}:where(.${p}-negative){color:var(--${p}-negative)}`,
    `:where(a){color:var(--${p}-accent)}:where(:focus-visible){outline:2px solid var(--${p}-focus);outline-offset:2px}`,
  ].join('\n');
};

/** The theme runtime script, as source. Runs before the page's scripts. */
const script = (prefix: string, globalName: string, namespace: string, guard: boolean) => `(function(){
var root=document.documentElement,listeners=[],locked=false;
var m=/${namespace}-theme-(light|dark)/.exec(window.name||'');
root.dataset.theme=m?m[1]:'light';
function set(t){if(locked||(t!=='light'&&t!=='dark')||t===root.dataset.theme)return;root.dataset.theme=t;listeners.forEach(function(f){try{f(t)}catch(e){}});}
function report(){try{window.parent.postMessage({type:'${namespace}:theme-state',theme:root.dataset.theme,locked:locked},'*')}catch(e){}}
window.${globalName}={get theme(){return root.dataset.theme},color:function(n){return getComputedStyle(root).getPropertyValue('--${prefix}-'+n).trim()},onThemeChange:function(f){listeners.push(f);return function(){listeners=listeners.filter(function(x){return x!==f})}}};
window.addEventListener('message',function(e){if(e.source===window.parent&&e.data&&e.data.type==='${namespace}:theme'){set(e.data.theme);report()}});
${
  guard
    ? `function rgb(c){var x=/rgba?\\(([^)]+)\\)/.exec(c);if(!x)return null;var v=x[1].split(',').map(parseFloat);return v.length>3&&v[3]===0?null:v}
function lum(v){var a=v.slice(0,3).map(function(c){c/=255;return c<=0.03928?c/12.92:Math.pow((c+0.055)/1.055,2.4)});return 0.2126*a[0]+0.7152*a[1]+0.0722*a[2]}
function bg(el){for(;el;el=el.parentElement){var b=rgb(getComputedStyle(el).backgroundColor);if(b)return b}return rgb(getComputedStyle(root).backgroundColor)||[255,255,255]}
function failing(){var w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),n,seen=0,bad=0;while((n=w.nextNode())&&seen<80){if(!n.textContent.trim())continue;var el=n.parentElement;if(!el||!el.offsetParent&&el!==document.body)continue;seen++;var f=rgb(getComputedStyle(el).color),b=bg(el);if(!f)continue;var l1=lum(f),l2=lum(b),r=(Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05);if(r<3)bad++}return seen?bad/seen:0}
function check(){if(failing()<=0.2)return report();var before=root.dataset.theme;root.dataset.theme=before==='dark'?'light':'dark';if(failing()<=0.2){locked=true;listeners.forEach(function(f){try{f(root.dataset.theme)}catch(e){}})}else root.dataset.theme=before;report()}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',function(){setTimeout(check,0)});else setTimeout(check,0);`
    : `if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',report);else report();`
}
})();`;

export interface ArtifactRuntime {
  prefix: string;
  namespace: string;
  globalName: string;
  /** Recorded with each revision, so viewers know what a page expects. */
  version: string;
  css: string;
  script: string;
  libraries: { name: string; code: string }[];
  policy: ArtifactPolicy;
}

/** The runtime injected into every page: theme variables and classes,
 * the theme API, libraries, and the content security policy. */
export function artifactRuntime(options: RuntimeOptions & { policy?: ArtifactPolicy } = {}): ArtifactRuntime {
  const prefix = options.prefix ?? 'nl';
  const namespace = options.namespace ?? 'nitrolus-artifact';
  const globalName = options.globalName ?? 'Artifact';
  const libraries = options.libraries ?? [];
  return {
    prefix,
    namespace,
    globalName,
    version: [...libraries.map((l) => l.name), `${prefix}-html-v1`].join('/'),
    css: options.css ?? css(prefix, options.theme ?? defaultArtifactTheme),
    script: options.script ?? script(prefix, globalName, namespace, options.readabilityGuard ?? true),
    libraries,
    policy: { ...options.policy, prefix },
  };
}

const sha256 = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

export class ArtifactValidationError extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super(`The page has ${diagnostics.length} problem(s): ${diagnostics.map((d) => d.message).join('; ')}`);
  }
}

/**
 * Checks a page and makes it safe to show: injects the runtime at the start
 * of `<head>`, then a content security policy that allows only the page's
 * own inline scripts (by hash), inline styles and inline images: no
 * network, frames, forms or workers. Throws `ArtifactValidationError` with
 * diagnostics the model can fix.
 */
export function prepareArtifact(source: string, runtime: ArtifactRuntime, { maxPreparedBytes = 1024 * 1024 } = {}) {
  const diagnostics = validateArtifact(source, runtime.policy);
  if (diagnostics.length) throw new ArtifactValidationError(diagnostics);
  const marker = `data-${runtime.prefix}-runtime`;
  const injected = [
    `<script ${marker}>${runtime.script}</script>`,
    `<style ${marker}>${runtime.css}</style>`,
    ...runtime.libraries.map((library) => `<script ${marker} data-library="${escapeAttr(library.name)}">${library.code}</script>`),
  ];
  const scripts = [runtime.script, ...runtime.libraries.map((l) => l.code)];
  for (const match of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) scripts.push(match[1]);
  const policy = [
    "default-src 'none'",
    `script-src ${[...new Set(scripts.map(sha256))].join(' ')}`,
    "style-src 'unsafe-inline'",
    'img-src data:',
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "font-src 'none'",
  ].join('; ');
  const meta = `<meta data-${runtime.prefix}-policy http-equiv="Content-Security-Policy" content="${escapeAttr(policy)}">`;
  const html = source.replace(/<head\b[^>]*>/i, (head) => `${head}${injected.join('')}${meta}`);
  const bytes = new TextEncoder().encode(html).length;
  if (bytes > maxPreparedBytes)
    throw new ArtifactValidationError([{ rule: 'size', message: `With its runtime the page is ${Math.round(bytes / 1024)} KiB; the limit is ${Math.round(maxPreparedBytes / 1024)} KiB` }]);
  return { html, runtimeVersion: runtime.version, bytes, contentHash: createHash('sha256').update(html).digest('hex') };
}

/** The page as the model wrote it, without the injected runtime: what a
 * revision request starts from. */
export function sourceFromPrepared(html: string, prefix = 'nl'): string {
  return html
    .replace(new RegExp(`<script data-${prefix}-runtime[^>]*>[\\s\\S]*?</script>`, 'g'), '')
    .replace(new RegExp(`<style data-${prefix}-runtime[^>]*>[\\s\\S]*?</style>`, 'g'), '')
    .replace(new RegExp(`<meta data-${prefix}-policy[^>]*>`, 'g'), '');
}
