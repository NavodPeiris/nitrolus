/**
 * The scene kit's browser entry. The injected runtime script calls
 * `install(names)`, which defines the page's kit global (`window.<global>`,
 * e.g. `Kit`) that AI-written pages call. It runs after the theme runtime and
 * before the page's own scripts.
 */
import type { KitNames } from '../core/names.js';
import { activeKit, type KitPackConfig } from '../core/packs.js';
import { compileStoredScript } from '../core/scene.js';
import { CompareView, ExplorerView, SnapshotView } from './formats.js';
import { names, setNames } from './names.js';
import { Player, type CustomFn, type Registration, type ThreeExtension } from './player.js';
import { EASE } from './playback.js';
import { setLanguages } from './tokens.js';
import { el } from './views.js';

export const KIT_VERSION = 'kit@1';

type ThemeApi = { color(token: string): string; onThemeChange(listener: () => void): void; theme: string };
const globals = window as unknown as Record<string, unknown>;

const registry = new Map<string, Registration>();
let presented = false;
/** The packs this page was validated with: the browser compiles with the same. */
let packs: KitPackConfig = {};

const color = (token: string) => {
  const viaTheme = (globals[names.themeGlobal] as ThemeApi | undefined)?.color(token);
  if (viaTheme) return viaTheme;
  return getComputedStyle(document.documentElement).getPropertyValue(token).trim();
};

const scenesBlock = () => document.getElementById(`${names.prefix}-scenes`);

function showError(stage: HTMLElement, diagnostics: string[]) {
  const box = el('div', 'nlk-error');
  box.setAttribute('role', 'alert');
  box.append(el('strong', '', 'This presentation can’t be played. '), document.createTextNode('Ask for it to be rebuilt.'));
  const details = el('details');
  details.append(el('summary', '', 'Details'), el('pre', '', diagnostics.slice(0, 5).join('\n')));
  box.append(details);
  stage.replaceChildren(box);
}

const kit = {
  version: KIT_VERSION,
  /** Set by the Three.js extension when the page opts in. */
  three: undefined as ThreeExtension | undefined,
  motion: { ease: EASE },
  color,

  /** Registers a custom function the scene script can `call`. `fallback` draws a 2D version when 3D is unavailable. */
  register(name: string, fn: CustomFn, options?: { fallback?: CustomFn }) {
    if (typeof name !== 'string' || typeof fn !== 'function') throw new TypeError(`${names.global}.register(name, fn)`);
    if (registry.has(name)) throw new Error(`${names.global}.register: "${name}" is already registered`);
    registry.set(name, { fn, ...(typeof options?.fallback === 'function' && { fallback: options.fallback }) });
    // The last drawing the kit waits for: start after this task, so a page that
    // calls present(stage) right after registering claims the player first.
    if (waiting?.delete(name) && !waiting.size) setTimeout(fallback, 0);
  },

  /** Plays the page's `#<prefix>-scenes` script in `stage`. */
  present(stage: HTMLElement | null) {
    if (presented) return;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => kit.present(stage), { once: true });
      return;
    }
    presented = true;
    const host = stage ?? document.body;
    const block = scenesBlock();
    if (!block) return showError(host, [`No <script type="application/json" id="${names.prefix}-scenes"> block found`]);
    const result = compileStoredScript(block.textContent ?? '', packs);
    if ('diagnostics' in result) return showError(host, result.diagnostics);
    // The format suits the request: one result, results side by side, or the stepped walkthrough.
    if (result.compiled.format === 'snapshot') new SnapshotView(host, result.compiled);
    else if (result.compiled.format === 'compare') new CompareView(host, result.compiled);
    else if (result.compiled.format === 'explorer') new ExplorerView(host, result.compiled);
    else new Player(host, result.compiled, registry, { color, three: () => kit.three });
  },
};

// The kit owns startup. A page whose own start never runs (an uncalled start
// function, a call written another way) still plays its scene block. The kit
// starts a task after DOMContentLoaded, so a page's own present (deferred to
// that event while the page loads) comes first with its own stage. When the
// scenes call drawings the page hasn't registered yet (a page that registers
// after an intro), it waits for them, at most START_WAIT, and a name still
// missing then shows its error at its step. present runs once.
const START_WAIT = 10_000;
let waiting: Set<string> | undefined;
const fallback = () => {
  if (!presented) kit.present(document.getElementById('stage'));
};
const start = () =>
  setTimeout(() => {
    const block = scenesBlock();
    if (presented || !block) return;
    const result = compileStoredScript(block.textContent ?? '', packs);
    waiting = new Set('compiled' in result ? [...result.compiled.calls].filter((name) => !registry.has(name)) : []);
    if (!waiting.size) return fallback();
    setTimeout(fallback, START_WAIT);
  }, 0);

let installed = false;
/** Defines the kit global with the page's names and packs, and starts it. Runs once. */
export function install(given?: Partial<KitNames> & { packs?: KitPackConfig }) {
  if (installed) return;
  installed = true;
  setNames(given);
  packs = given?.packs && typeof given.packs === 'object' ? given.packs : {};
  setLanguages(activeKit(packs).languages);
  globals[names.global] = kit;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}

export type SceneKit = typeof kit;
