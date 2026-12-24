/**
 * The trusted theme layer injected into every prepared page: theme tokens,
 * base type and a set of ready-made components (`<prefix>-card`,
 * `<prefix>-btn`, `<prefix>-table`...), and a script that applies the
 * viewer's light or dark theme before any generated script runs, follows
 * later changes, themes Chart.js when a page loads it, and switches theme
 * when the page's own colors are unreadable in the requested one.
 *
 * The viewer names the frame `<namespace>-theme-<theme>` before loading it
 * and posts `<namespace>:theme` messages; the page answers with
 * `<namespace>:theme-state`. Generated content reads the tokens, so it never
 * needs regenerating.
 */

/** Theme values by token name (without the prefix), per mode. */
export interface ArtifactTheme {
  light: Record<string, string>;
  dark: Record<string, string>;
  /** The same in both modes: font, mono, radius, spacing. */
  shared?: Record<string, string>;
}

export interface ThemeLayerOptions {
  prefix: string;
  globalName: string;
  namespace: string;
  theme: ArtifactTheme;
}

const SPACING: Record<string, string> = {
  font: 'ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif',
  mono: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
  radius: '12px',
  'space-1': '4px',
  'space-2': '8px',
  'space-3': '12px',
  'space-4': '16px',
  'space-5': '24px',
  'space-6': '32px',
  'space-7': '48px',
  'space-8': '64px',
};

const tokens = (p: string, values: Record<string, string>) =>
  Object.entries(values)
    .map(([name, value]) => `--${p}-${name}:${value};`)
    .join('');

/** The theme stylesheet: tokens per mode, base type, and the components.
 * Zero specificity (:where) lets a page's own rules win; tints use
 * color-mix over theme tokens, so every component follows light and dark.
 * `--<prefix>-page` is the page color with a faint grid and accent glow, html's
 * default background: a page's own background covers it, and one that should
 * keep the grid uses the variable. */
export function themeStyle({ prefix: p, theme }: ThemeLayerOptions): string {
  const tint = (token: string, amount: number, base = `var(--${p}-bg)`) =>
    `color-mix(in srgb,var(--${p}-${token}) ${amount}%,${base})`;
  // Prose flow only: grid and flex containers (the layouts, inline styles,
  // and any the runtime marks with data-<prefix>-layout at load) space with gap.
  const LAYOUT = `.${p}-grid,.${p}-row,.${p}-spread,.${p}-split,.${p}-segmented,.${p}-tabs,.${p}-steps,[style*="grid"],[style*="flex"],[data-${p}-layout]`;
  const flow = (containers: string) => `:where(:is(${containers}):not(${LAYOUT}))`;
  // Thin scrollbars in the theme's colours: the standard properties (Firefox,
  // Chromium) inherit from html; the -webkit- rules cover Safari.
  const SCROLLBAR_STYLE = `:where(html){scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--${p}-text) 26%,transparent) transparent}
  ::-webkit-scrollbar{width:10px;height:10px}
  ::-webkit-scrollbar-track{background:transparent}
  ::-webkit-scrollbar-thumb{border:3px solid transparent;border-radius:999px;background:color-mix(in srgb,var(--${p}-text) 26%,transparent) padding-box}
  ::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--${p}-text) 42%,transparent) padding-box}
  ::-webkit-scrollbar-corner{background:transparent}`;
  const BASE_STYLE = `${SCROLLBAR_STYLE}
  :where(h1,h2,h3,h4){margin:0;line-height:1.25;letter-spacing:-.015em}
  :where(h1){font-size:clamp(1.5rem,1.15rem + 1.4vw,2.125rem);font-weight:700;letter-spacing:-.025em;line-height:1.15}
  :where(h2){font-size:1.25rem;font-weight:650}
  :where(h3){font-size:1.0625rem;font-weight:600}
  :where(h4){font-size:.9375rem;font-weight:600}
  :where(p,ul,ol,dl,pre,blockquote,figure){margin:0}
  :where(p,li){max-width:72ch}
  :where(ul,ol){padding-left:1.25em}
  :where(li)+:where(li){margin-top:var(--${p}-space-1)}
  :where(strong,b){font-weight:600}
  :where(small){font-size:.8125rem}
  :where(code,kbd,samp){font-family:var(--${p}-mono);font-size:.875em}
  :where(code){padding:.1em .35em;border-radius:5px;background:var(--${p}-surface-2)}
  :where(pre){padding:12px 14px;border:1px solid var(--${p}-border);border-radius:10px;background:var(--${p}-surface-2);font-family:var(--${p}-mono);font-size:.8125rem;line-height:1.6;overflow-x:auto}
  :where(pre) :where(code){padding:0;background:none;font-size:inherit}
  :where(blockquote){padding-left:14px;border-left:3px solid var(--${p}-border);color:var(--${p}-muted)}
  :where(hr){height:1px;margin:0;border:0;background:var(--${p}-border)}
  :where(figcaption){margin-top:var(--${p}-space-2);font-size:.8125rem;color:var(--${p}-muted)}
  :where(body:not(:has(.${p}-container))){padding:var(--${p}-space-5)}
  @media (max-width:640px){:where(body:not(:has(.${p}-container))){padding:var(--${p}-space-3)}:where(body:has(.nlk)){padding:0}}
  ${flow(`.${p}-container,.${p}-card,section,article,[role="tabpanel"]`)}>:where(*+*){margin-top:var(--${p}-space-4)}
  ${flow(`.${p}-container,section,article`)}>:where(*+h2){margin-top:var(--${p}-space-6)}
  ${flow(`.${p}-container,article`)}>:where(*+section){margin-top:var(--${p}-space-6)}
  ${flow(`.${p}-container,.${p}-card,section,article`)}>:where(*+h3){margin-top:var(--${p}-space-5)}
  :where(input:not([type]),input[type="text"],input[type="number"],input[type="search"],input[type="email"],input[type="url"],input[type="date"],input[type="time"],select,textarea){box-sizing:border-box;width:100%;max-width:100%;min-height:38px;padding:7px 12px;border:1px solid var(--${p}-border);border-radius:8px;background:color-mix(in srgb,currentColor 5%,transparent);color:inherit;font:inherit;font-size:.9375rem;line-height:1.4}
  :where(option,optgroup){background:var(--${p}-bg);color:var(--${p}-text)}
  :where(input,select,textarea):hover:not(:disabled){border-color:var(--${p}-muted)}
  :where(textarea){min-height:88px;resize:vertical}
  :where(input[type="checkbox"],input[type="radio"],input[type="range"],progress){accent-color:var(--${p}-accent)}
  :where(input[type="checkbox"],input[type="radio"]){width:16px;height:16px;margin:0;flex:none}
  :where(input[type="range"]){width:100%;margin:6px 0;cursor:pointer}
  :where(input,select,textarea,button):disabled{opacity:.6;cursor:not-allowed}
  :where(input,textarea)::placeholder{color:currentColor;opacity:.6}
  :where(label){font-size:.875rem;font-weight:500}
  :where(label:has(>input[type="checkbox"],>input[type="radio"])){display:inline-flex;align-items:center;gap:8px;font-weight:400;cursor:pointer}
  :where(fieldset){display:flex;flex-wrap:wrap;gap:8px 16px;min-width:0;margin:0;padding:12px 14px;border:1px solid var(--${p}-border);border-radius:10px}
  :where(legend){padding:0 6px;font-size:.875rem;font-weight:600}
  :where(output){font-weight:600;font-variant-numeric:tabular-nums}
  :where(summary){cursor:pointer}
  :where(table){border-collapse:collapse}`;

  const COMPONENT_STYLE = `:where(.${p}-container){max-width:880px;margin:0 auto;padding:32px 24px}
  :where(.${p}-eyebrow){display:inline-flex;align-items:center;gap:6px;font-size:.75rem;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--${p}-accent)}
  :where(.${p}-title){font-size:clamp(1.5rem,1.15rem + 1.4vw,2.125rem);font-weight:700;letter-spacing:-.025em;line-height:1.15;margin:6px 0 8px}
  :where(.${p}-lead){font-size:1.0625rem;line-height:1.6;color:var(--${p}-muted);margin:0;max-width:68ch}
  :where(.${p}-muted){color:var(--${p}-muted)}
  :where(.${p}-card){background:var(--${p}-surface);border:1px solid var(--${p}-border);border-radius:var(--${p}-radius);padding:20px;box-shadow:0 1px 2px rgb(0 0 0/.04),0 2px 8px -2px rgb(0 0 0/.06)}
  :where(.${p}-card-header){display:flex;flex-direction:column;gap:6px;margin-bottom:16px}
  :where(.${p}-card-title){font-size:1.0625rem;font-weight:600;line-height:1.4;letter-spacing:-.01em;margin:0}
  :where(.${p}-card-description){font-size:.875rem;line-height:1.5;color:var(--${p}-muted);margin:0}
  :where(.${p}-card-footer){display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:20px}
  :where(.${p}-grid){display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))}
  :where(.${p}-stack)>*+*{margin-top:16px}
  :where(.${p}-row){display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  :where(.${p}-spread){display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
  :where(.${p}-separator){height:1px;border:0;background:var(--${p}-border);margin:20px 0}
  :where(.${p}-btn){display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:38px;padding:0 16px;border:1px solid var(--${p}-border);border-radius:8px;background:var(--${p}-surface-2);color:var(--${p}-text);font-size:.875rem;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;transition:background-color .15s,border-color .15s,color .15s,box-shadow .15s,transform .1s}
  :where(.${p}-btn:hover:not(:disabled)){border-color:var(--${p}-muted)}
  :where(.${p}-btn:active:not(:disabled)){transform:translateY(1px)}
  :where(.${p}-btn:disabled){opacity:.5;cursor:not-allowed}
  :where(.${p}-btn-primary,.${p}-btn[aria-pressed="true"]){background:var(--${p}-accent);border-color:var(--${p}-accent);color:var(--${p}-accent-text);box-shadow:0 1px 2px rgb(0 0 0/.12)}
  :where(.${p}-btn-primary:hover:not(:disabled),.${p}-btn[aria-pressed="true"]:hover:not(:disabled)){border-color:var(--${p}-accent);background:${tint('accent', 88, `var(--${p}-text)`)}}
  :where(.${p}-btn-outline){background:transparent}
  :where(.${p}-btn-ghost){background:transparent;border-color:transparent}
  :where(.${p}-btn-outline:hover:not(:disabled),.${p}-btn-ghost:hover:not(:disabled)){background:var(--${p}-surface-2);border-color:var(--${p}-border)}
  :where(.${p}-btn-sm){min-height:32px;padding:0 12px;font-size:.8125rem}
  :where(.${p}-badge){display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border:1px solid var(--${p}-border);border-radius:999px;background:var(--${p}-surface-2);color:var(--${p}-text);font-size:.75rem;font-weight:600;line-height:1.3;white-space:nowrap}
  :where(.${p}-badge-accent){background:${tint('accent', 12)};border-color:${tint('accent', 35)};color:var(--${p}-text)}
  :where(.${p}-badge-positive){background:${tint('positive', 14)};border-color:${tint('positive', 40)};color:var(--${p}-text)}
  :where(.${p}-progress){height:8px;border-radius:999px;background:var(--${p}-surface-2);overflow:hidden}
  :where(.${p}-progress)>*{display:block;height:100%;width:0;border-radius:inherit;background:var(--${p}-accent);transition:width .35s ease}
  :where(.${p}-option){display:flex;align-items:flex-start;gap:12px;width:100%;margin:10px 0 0;padding:12px 14px;border:1px solid var(--${p}-border);border-radius:10px;background:var(--${p}-bg);color:var(--${p}-text);font-size:.9375rem;line-height:1.5;text-align:left;cursor:pointer;transition:background-color .15s,border-color .15s,box-shadow .15s}
  :where(.${p}-option:hover:not(:disabled)){border-color:var(--${p}-accent);background:${tint('accent', 6)}}
  :where(.${p}-option:disabled){cursor:default}
  :where(.${p}-option-key){flex:none;display:inline-grid;place-items:center;width:26px;height:26px;border:1px solid var(--${p}-border);border-radius:7px;background:var(--${p}-surface);color:var(--${p}-muted);font-size:.75rem;font-weight:700;line-height:1}
  :where(.${p}-correct){border-color:var(--${p}-positive);background:${tint('positive', 12)}}
  :where(.${p}-incorrect){border-color:var(--${p}-negative);background:${tint('negative', 12)}}
  :where(.${p}-correct) :where(.${p}-option-key){background:var(--${p}-positive);border-color:var(--${p}-positive);color:var(--${p}-bg)}
  :where(.${p}-incorrect) :where(.${p}-option-key){background:var(--${p}-negative);border-color:var(--${p}-negative);color:var(--${p}-bg)}
  :where(.${p}-callout){display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border:1px solid var(--${p}-border);border-radius:10px;background:var(--${p}-surface-2);font-size:.875rem;line-height:1.55}
  :where(.${p}-callout) :where(p){margin:0}
  :where(.${p}-callout-positive){border-color:${tint('positive', 40)};background:${tint('positive', 10)}}
  :where(.${p}-callout-negative){border-color:${tint('negative', 40)};background:${tint('negative', 10)}}
  :where(.${p}-callout-icon){flex:none;display:inline-grid;place-items:center;width:20px;height:20px;border-radius:999px;font-size:.75rem;font-weight:700;color:var(--${p}-bg);background:var(--${p}-muted)}
  :where(.${p}-callout-positive) :where(.${p}-callout-icon){background:var(--${p}-positive)}
  :where(.${p}-callout-negative) :where(.${p}-callout-icon){background:var(--${p}-negative)}
  :where(.${p}-stat){display:flex;flex-direction:column;gap:4px}
  :where(.${p}-stat-label){font-size:.8125rem;color:var(--${p}-muted)}
  :where(.${p}-stat-value){font-size:1.5rem;font-weight:700;letter-spacing:-.02em;line-height:1.2;font-variant-numeric:tabular-nums}
  :where(.${p}-table-wrap){overflow-x:auto;border:1px solid var(--${p}-border);border-radius:10px}
  :where(.${p}-table){width:100%;border-collapse:collapse;font-size:.875rem}
  :where(.${p}-table) :where(th,td){padding:10px 14px;border-bottom:1px solid var(--${p}-border);text-align:left;white-space:nowrap}
  :where(.${p}-table) :where(thead th){background:var(--${p}-surface-2);color:var(--${p}-muted);font-size:.75rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase}
  :where(.${p}-table) :where(tbody tr:last-child) :where(th,td){border-bottom:0}
  :where(.${p}-table) :where(.${p}-num){text-align:right;font-variant-numeric:tabular-nums}
  :where(.${p}-kbd){font-family:var(--${p}-mono);font-size:.75rem;padding:1px 6px;border:1px solid var(--${p}-border);border-bottom-width:2px;border-radius:6px;background:var(--${p}-surface-2);color:var(--${p}-text)}
  :where(.${p}-chart){position:relative;height:clamp(240px,42vw,340px)}
  :where(.${p}-callout-warning){border-color:${tint('warning', 40)};background:${tint('warning', 10)}}
  :where(.${p}-callout-warning) :where(.${p}-callout-icon){background:var(--${p}-warning)}
  :where(.${p}-split){display:grid;gap:var(--${p}-space-5);grid-template-columns:minmax(0,1fr);align-items:start}
  @media (min-width:760px){:where(.${p}-split){grid-template-columns:minmax(220px,1fr) minmax(0,2fr)}}
  :where(.${p}-field){display:flex;flex-direction:column;gap:6px;min-width:0}
  :where(.${p}-field)>:where(*+*){margin-top:0}
  :where(.${p}-field-row){display:flex;align-items:baseline;justify-content:space-between;gap:12px}
  :where(.${p}-field-hint){font-size:.8125rem;color:var(--${p}-muted)}
  :where(.${p}-segmented){display:inline-flex;flex-wrap:wrap;gap:4px;padding:4px;border:1px solid var(--${p}-border);border-radius:10px;background:var(--${p}-surface-2)}
  :where(.${p}-segmented)>:where(button){min-height:32px;padding:0 12px;border:0;border-radius:7px;background:transparent;color:var(--${p}-muted);font-size:.875rem;font-weight:500;cursor:pointer;transition:background-color .15s,color .15s}
  :where(.${p}-segmented)>:where(button:hover:not(:disabled)){color:var(--${p}-text)}
  :where(.${p}-segmented)>:where(button[aria-pressed="true"]){background:var(--${p}-bg);color:var(--${p}-text);box-shadow:0 1px 2px rgb(0 0 0/.1)}
  :where(.${p}-tabs){display:flex;gap:2px;border-bottom:1px solid var(--${p}-border);overflow-x:auto}
  :where(.${p}-tabs) :where([role="tab"]){flex:none;padding:10px 14px;border:0;background:none;color:var(--${p}-muted);font-size:.9375rem;font-weight:500;white-space:nowrap;cursor:pointer}
  :where(.${p}-tabs) :where([role="tab"]:hover){color:var(--${p}-text)}
  :where(.${p}-tabs) :where([role="tab"][aria-selected="true"]){color:var(--${p}-text);box-shadow:inset 0 -2px 0 var(--${p}-accent)}
  :where(.${p}-tabs)+:where([role="tabpanel"]),:where([role="tabpanel"])+:where([role="tabpanel"]){margin-top:var(--${p}-space-4)}
  :where(.${p}-accordion){border:1px solid var(--${p}-border);border-radius:10px;overflow:hidden}
  :where(.${p}-accordion)>:where(details)+:where(details){margin-top:0;border-top:1px solid var(--${p}-border)}
  :where(.${p}-accordion) :where(summary){padding:12px 14px;font-weight:600}
  :where(.${p}-accordion) :where(details[open])>:where(summary){border-bottom:1px solid var(--${p}-border)}
  :where(.${p}-accordion) :where(details)>:where(:not(summary)){margin:0;padding:12px 14px 14px}
  :where(.${p}-steps){display:flex;flex-wrap:wrap;gap:8px 16px;padding:0;list-style:none;counter-reset:${p}-step}
  :where(.${p}-steps)>:where(li){display:flex;align-items:center;gap:8px;max-width:none;margin:0;font-size:.8125rem;color:var(--${p}-muted);counter-increment:${p}-step}
  :where(.${p}-steps)>:where(li)::before{content:counter(${p}-step);display:inline-grid;place-items:center;width:24px;height:24px;border:1px solid var(--${p}-border);border-radius:999px;background:var(--${p}-surface);font-size:.75rem;font-weight:600}
  :where(.${p}-steps)>:where(.${p}-step-done)::before{border-color:var(--${p}-positive);color:var(--${p}-positive)}
  :where(.${p}-steps)>:where([aria-current="step"]){color:var(--${p}-text);font-weight:600}
  :where(.${p}-steps)>:where([aria-current="step"])::before{border-color:var(--${p}-accent);background:var(--${p}-accent);color:var(--${p}-accent-text)}
  @media (max-width:640px){:where(.${p}-container){padding:20px 16px}:where(.${p}-card){padding:16px}}
  @media (prefers-reduced-motion:reduce){:where([class*="${p}-"]){transition:none}}
  :where([class*="${p}-"])[hidden]{display:none}`;

  return `:root{color-scheme:light;${tokens(p, { ...SPACING, ...theme.shared, ...theme.light })}}
:root[data-${p}-theme="dark"]{color-scheme:dark;${tokens(p, theme.dark)}}
@media (prefers-color-scheme:dark){:root:not([data-${p}-theme]){color-scheme:dark;${tokens(p, theme.dark)}}}
:where(html){background:var(--${p}-page);color:var(--${p}-text);font-family:var(--${p}-font);line-height:1.5;-webkit-text-size-adjust:100%}
:where(body){margin:0}
:root{--${p}-grid:color-mix(in srgb,var(--${p}-text) 5%,transparent);--${p}-page:radial-gradient(60% 55% at 12% 0%,color-mix(in srgb,var(--${p}-accent) 9%,transparent),transparent 70%) fixed,linear-gradient(var(--${p}-grid) 1px,transparent 1px) 0 0/44px 44px fixed,linear-gradient(90deg,var(--${p}-grid) 1px,transparent 1px) 0 0/44px 44px fixed,var(--${p}-bg)}
:where(a){color:var(--${p}-accent)}
:where(button,input,select,textarea){font:inherit;color:inherit}
:where(:focus-visible){outline:2px solid var(--${p}-focus);outline-offset:2px}
:where(canvas,svg,img){max-width:100%}
${BASE_STYLE}
${COMPONENT_STYLE}`;
}

/** The theme script (plain ES2020, allowed by hash in the page's CSP). */
export function themeScript({ prefix: p, globalName: g, namespace: ns, theme }: ThemeLayerOptions): string {
  const names = [...Object.keys(theme.light), ...Object.keys(theme.dark)].filter((name, i, all) => all.indexOf(name) === i).map((name) => `--${p}-${name}`);
  return `(() => {
  const root = document.documentElement;
  const listeners = [];
  const fallback = { light: '${theme.light.bg ?? "#ffffff"}', dark: '${theme.dark.bg ?? "#000000"}' };
  let locked = false;
  // The frame name is set by the viewer shell; nothing in the HTML is rewritten.
  const named = /^${ns}-theme-(light|dark)$/.exec(window.name);
  if (named && !root.hasAttribute('data-${p}-theme'))
    root.setAttribute('data-${p}-theme', named[1]);
  const token = (name) => getComputedStyle(root).getPropertyValue(name).trim();
  const current = () =>
    root.getAttribute('data-${p}-theme') ||
    (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  // A missing component ('none') paints as 0; anything else unparseable is
  // unmeasured rather than guessed.
  const channels = (raw, scale) => {
    const parts = raw
      .filter(Boolean)
      .map((part) => (part === 'none' ? 0 : Number(part)));
    const color = [parts[0] * scale, parts[1] * scale, parts[2] * scale, parts.length > 3 ? parts[3] : 1];
    // Out-of-gamut channels are mapped by the browser in ways not reproduced
    // here; leave them unmeasured instead of guessing.
    return parts.length >= 3 &&
      color.every(Number.isFinite) &&
      color.slice(0, 3).every((channel) => channel >= 0 && channel <= 255) &&
      color[3] >= 0 &&
      color[3] <= 1
      ? color
      : undefined;
  };
  const rgb = (value) => {
    const hex = /^#([0-9a-f]{6})$/i.exec(value);
    if (hex) {
      const n = parseInt(hex[1], 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
    }
    // color-mix() computes to color(srgb r g b / a), channels 0 to 1.
    const srgb = /^color\\(srgb ([^)]+)\\)$/.exec(value);
    if (srgb) {
      return channels(srgb[1].split(/[\\s/]+/), 255);
    }
    const m = /rgba?\\(([^)]+)\\)/.exec(value);
    if (!m) return undefined;
    return channels(m[1].split(/[\\s,/]+/), 1);
  };
  const luminance = ([r, g, b]) => {
    const f = (c) => {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const contrast = (a, b) => {
    const [x, y] = [luminance(a), luminance(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  // A color, with its alpha, painted over an opaque color.
  const over = (top, bottom, alpha = top[3]) =>
    [0, 1, 2].map((i) => top[i] * alpha + bottom[i] * (1 - alpha)).concat(1);
  // A theme value in any syntax a canvas reads (#fff, hsl()...), as painted.
  const resolved = (value) => {
    const color = rgb(value);
    if (color) return color;
    const pen = document.createElement('canvas').getContext('2d');
    if (!pen) return undefined;
    pen.fillStyle = value;
    pen.fillRect(0, 0, 1, 1);
    const pixel = pen.getImageData(0, 0, 1, 1).data;
    return [pixel[0], pixel[1], pixel[2], pixel[3] / 255];
  };
  // Whether a computed background is --${p}-page's own: its exact layers (and the
  // color's, 'none') in the theme's exact tints, sized, placed, tiled and
  // blended as it draws them. Resized, the same image can paint a solid tint.
  const isPageGrid = (style) => {
    if (
      style.backgroundSize !== 'auto, 44px 44px, 44px 44px, auto' ||
      style.backgroundPosition !== '0% 0%, 0px 0px, 0px 0px, 0% 0%' ||
      style.backgroundRepeat !== 'repeat, repeat, repeat, repeat' ||
      style.backgroundAttachment !== 'fixed, fixed, fixed, scroll' ||
      style.backgroundOrigin !== 'padding-box, padding-box, padding-box, padding-box' ||
      style.backgroundClip !== 'border-box, border-box, border-box, border-box' ||
      !/^normal(, normal)*$/.test(style.backgroundBlendMode)
    )
      return false;
    const tints = [];
    const layers = style.backgroundImage.replace(/(?:rgba?|color)\\([^()]*\\)|transparent/g, (tint) => {
      tints.push(tint === 'transparent' ? [0, 0, 0, 0] : rgb(tint));
      return 'C';
    });
    const glow = resolved(token('--${p}-accent'));
    const line = resolved(token('--${p}-text'));
    if (!glow || !line) return false;
    const clear = [0, 0, 0, 0];
    const expected = [glow.slice(0, 3).concat(0.09), clear, line.slice(0, 3).concat(0.05), clear, line.slice(0, 3).concat(0.05), clear];
    return (
      layers.replace(/,\\s+/g, ',') ===
        'radial-gradient(60% 55% at 12% 0%,C,C 70%),linear-gradient(C 1px,C 1px),linear-gradient(90deg,C 1px,C 1px),none' &&
      tints.every(
        (tint, i) =>
          tint && tint.every((channel, c) => Math.abs(channel - expected[i][c]) < (c < 3 ? 1 : 0.005)),
      )
    );
  };
  // The opaque color actually painted behind an element: translucent layers
  // composited down to the first opaque one, or the page base. Undefined when
  // an image, gradient or unparseable color makes it unknown.
  const behind = (element) => {
    const layers = [];
    let base;
    let grid = false;
    for (let node = element; node && !base; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== 'none') {
        // The page's own faint grid, once, on html or body: stacked, even
        // faint tints add up and hide the color under them.
        if (grid || (node !== root && node !== document.body) || !isPageGrid(style))
          return undefined;
        grid = true;
      }
      const color = rgb(style.backgroundColor);
      if (!color) return undefined;
      if (color[3] >= 1) base = color;
      else if (color[3] > 0) layers.push(color);
    }
    let painted = base || rgb(fallback[current()]);
    for (let i = layers.length - 1; i >= 0; i--) painted = over(layers[i], painted);
    return painted;
  };
  const opacity = (element) => {
    let value = 1;
    for (let node = element; node; node = node.parentElement)
      value *= Number(getComputedStyle(node).opacity);
    return value;
  };
  // Samples visible text against what is actually painted behind it, weighted
  // by length. 'fail' when over a fifth of the measured text is below 3:1;
  // 'pass' only when that is not so and at most a fifth of the visible text
  // could not be measured; otherwise 'unknown'.
  const readability = () => {
    if (!document.body) return 'unknown';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    let measured = 0;
    let good = 0;
    let bad = 0;
    let unknown = 0;
    const measure = (element, length) => {
      if (!element.getClientRects().length) return;
      const style = getComputedStyle(element);
      if (style.visibility !== 'visible') return;
      // Invisible text is not counted. Partial opacity fades a whole group,
      // background included, over whatever is behind it; treat it as unmeasured.
      const alpha = opacity(element);
      if (alpha <= 0) return;
      const color = rgb(style.color);
      const background = behind(element);
      if (alpha < 1 || !color || !background) {
        unknown += length;
        return;
      }
      measured += 1;
      if (contrast(over(color, background), background) >= 3) good += length;
      else bad += length;
    };
    for (
      let node = walker.nextNode();
      node && measured < 80 && seen.size < 400;
      node = walker.nextNode()
    ) {
      const text = node.nodeValue.trim();
      const element = node.parentElement;
      if (!text || !element || seen.has(element)) continue;
      seen.add(element);
      if (
        /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION)$/.test(element.tagName) ||
        element.closest('svg, select')
      )
        continue;
      measure(element, text.length);
    }
    // Form controls paint their value, not a text node.
    for (const control of document.querySelectorAll(
      'input:not([type]),input[type=text],input[type=number],input[type=search],input[type=email],input[type=url],textarea,select',
    )) {
      if (measured >= 120) break;
      const text = (
        control.tagName === 'SELECT'
          ? control.selectedOptions[0]?.text || ''
          : control.value
      ).trim();
      if (text) measure(control, text.length);
    }
    if (measured && bad > (good + bad) * 0.2) return 'fail';
    if (measured && unknown <= (good + bad + unknown) * 0.2) return 'pass';
    return 'unknown';
  };
  // Chart.js caches resolved scale options, so the defaults are scriptable:
  // functions re-read the current tokens on every chart update.
  const palette = {};
  const refresh = () => {
    for (const name of ${JSON.stringify(names)}) palette[name] = token(name);
  };
  const live = (name) => () => palette[name];
  const themeCharts = () => {
    refresh();
    if (typeof Chart === 'undefined') return;
    const d = Chart.defaults;
    d.color = palette['--${p}-muted'];
    d.borderColor = palette['--${p}-border'];
    d.font.family = token('--${p}-font');
    for (const scale of [d.scale, d.scales.radialLinear]) {
      if (!scale) continue;
      scale.ticks.color = live('--${p}-muted');
      scale.grid.color = live('--${p}-border');
      if (scale.title) scale.title.color = live('--${p}-muted');
      if (scale.border) scale.border.color = live('--${p}-border');
    }
    const radial = d.scales.radialLinear;
    if (radial) {
      radial.angleLines.color = live('--${p}-border');
      radial.pointLabels.color = live('--${p}-muted');
      radial.ticks.backdropColor = live('--${p}-bg');
    }
    d.plugins.legend.labels.color = live('--${p}-text');
    d.plugins.title.color = live('--${p}-text');
    const tooltip = d.plugins.tooltip;
    tooltip.backgroundColor = live('--${p}-surface-2');
    tooltip.titleColor = live('--${p}-text');
    tooltip.bodyColor = live('--${p}-text');
    tooltip.footerColor = live('--${p}-muted');
    tooltip.borderColor = live('--${p}-border');
    tooltip.borderWidth = 1;
  };
  const report = () =>
    window.parent.postMessage(
      { type: '${ns}:theme-state', theme: current(), locked },
      '*',
    );
  const set = (theme) => {
    root.setAttribute('data-${p}-theme', theme);
    themeCharts();
    for (const listener of listeners) {
      try {
        listener(theme);
      } catch (error) {
        console.error(error);
      }
    }
    if (typeof Chart !== 'undefined')
      for (const chart of Object.values(Chart.instances)) chart.update('none');
  };
  // Content that hard-codes colors against one theme stays in the theme where
  // its text is readable, and the viewer disables switching.
  // Authored grid and flex containers get no flow margins (see LAYOUT).
  // Kept in sync with layout: set while a container is grid or flex, removed
  // when it stops being one (responsive CSS), on load, theme and resize, and
  // when the page shows, hides or rebuilds content (a tab panel hidden at
  // load, a grid rebuilt with innerHTML).
  const markLayouts = () => {
    for (const element of document.querySelectorAll('.${p}-container,.${p}-card,section,article,[role="tabpanel"]'))
      element.toggleAttribute(
        'data-${p}-layout',
        /flex|grid/.test(getComputedStyle(element).display),
      );
  };
  // One pending frame at a time, never cancelled: a page animating a style
  // every frame would otherwise push the marking back forever.
  let layoutPending = false;
  const scheduleLayouts = () => {
    if (layoutPending) return;
    layoutPending = true;
    requestAnimationFrame(() => {
      layoutPending = false;
      markLayouts();
    });
  };
  window.addEventListener('resize', scheduleLayouts);
  // data-${p}-layout itself is not watched, so marking never re-triggers it.
  new MutationObserver(scheduleLayouts).observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['hidden', 'class', 'style', 'open', 'aria-selected'],
  });
  const guard = () => {
    markLayouts();
    if (!locked && readability() === 'fail') {
      const previous = current();
      set(previous === 'dark' ? 'light' : 'dark');
      // Lock only onto a theme that measurably passes; otherwise keep the
      // requested theme and leave switching available.
      if (readability() === 'pass') locked = true;
      else set(previous);
    }
    report();
  };
  // An in-page link ("#id") in a srcdoc page resolves against the viewer's
  // address, so following it would navigate the frame away (and the viewer
  // blocks that). Jump to its target instead: on the window, after the page's
  // own handlers (on the link or delegated to the document) had their say.
  const FOCUSABLE = 'a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]';
  window.addEventListener('click', (event) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest('a[href]');
    const href = link && link.getAttribute('href');
    if (!href || href.charAt(0) !== '#') return;
    event.preventDefault();
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch (error) {}
    const target = id ? document.getElementById(id) || document.getElementsByName(id)[0] : undefined;
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    if (!target) {
      if (!id || id.toLowerCase() === 'top') window.scrollTo({ top: 0, behavior });
      return;
    }
    // Focus moves with the view, so the next Tab continues from the section.
    if (!target.matches(FOCUSABLE)) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior, block: 'start' });
  });
  window.${g} = Object.freeze({
    get theme() {
      return current();
    },
    color: (name) => token(String(name).startsWith('--') ? name : '--${p}-' + name),
    onThemeChange(listener) {
      if (typeof listener === 'function') listeners.push(listener);
    },
  });
  themeCharts();
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (
      event.source !== window.parent ||
      !data ||
      data.type !== '${ns}:theme' ||
      (data.theme !== 'light' && data.theme !== 'dark')
    )
      return;
    if (!locked && data.theme !== current()) set(data.theme);
    guard();
  });
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', guard);
  else guard();
})();`;
}
