/**
 * The page around a scene script: telling a kit page, reading and replacing
 * its script, and writing the page for a reply that is only a script, so a
 * model returns (and repairs) the script alone instead of a whole document.
 */
import { parse } from 'parse5';
import { elements } from '../validate.js';
import type { Format } from './core/formats.js';
import { escapedJson } from './core/limits.js';
import { DEFAULT_KIT_NAMES, scenesId, type KitNames } from './core/names.js';
import type { KitPackConfig } from './core/packs.js';
import { compileStoredScript } from './core/scene.js';

/** A scene script as parsed JSON, not yet compiled. */
export type SceneScript = Record<string, unknown>;

const literal = (text: string) => text.replace(/[$\\]/g, '\\$&');

/** The page's scene block: its opening tag, its JSON and its closing tag. */
const scenesBlock = (names: KitNames) =>
  new RegExp(String.raw`(<script\b[^>]*\bid\s*=\s*["']?${literal(scenesId(names))}["']?(?=[\s>])[^>]*>)([\s\S]*?)(<\/script\s*>)`, 'i');

/**
 * A page built with the kit: it has a scene script, presents one, registers
 * drawings or opts into 3D, however its attributes are quoted or spaced.
 */
export const isExplainer = (html: string, names: KitNames = DEFAULT_KIT_NAMES) => {
  const prefix = literal(names.prefix);
  return new RegExp(
    String.raw`\bid\s*=\s*["']?${prefix}-scenes\b|(?:^|[^\w$])${literal(names.global)}\.(?:present|register)\s*\(|<meta\b[^>]*\bname\s*=\s*["']?${prefix}-kit\b`,
    'i',
  ).test(html);
};

/**
 * Whether a page really carries a scene script, read from its parsed
 * document, so a code sample or prose that mentions one doesn't count.
 */
export const hasSceneScript = (html: string, names: KitNames = DEFAULT_KIT_NAMES) =>
  elements(parse(html)).some(
    (node) =>
      node.tagName === 'script' &&
      // The same block the validator accepts: an HTML JSON script.
      node.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
      node.attrs.some((attr) => attr.name === 'type' && attr.value === 'application/json') &&
      node.attrs.some((attr) => attr.name === 'id' && attr.value === scenesId(names)),
  );

/** A JSON object, or undefined: a script from an edited `prettyScenes` layout or a whole-script reply. */
export function parseScenes(text: string): SceneScript | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
const isObject = (value: unknown): value is SceneScript => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * A reply that is only a scene script, fenced or not: a JSON object with any
 * of a script's own fields (a compare may leave out its scenes). The compiler
 * then reports whatever else is missing.
 */
export function sceneReply(text: string) {
  const body = text
    .trim()
    .replace(/^```(?:json)?[ \t]*\n?/i, '')
    .replace(/\n?```$/, '')
    .trim();
  if (!body.startsWith('{')) return undefined;
  const script = parseScenes(body);
  return script && ['scenes', 'compare', 'objects'].some((key) => key in script) ? script : undefined;
}

/** Whether a script has objects drawn by the page's own `register` code, which a bare script can't carry. */
export const drawsItself = (script: SceneScript) =>
  Array.isArray(script.objects) && script.objects.some((item) => isObject(item) && (item.type === 'custom' || item.type === 'three'));

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);

/** The page around a scene script: the shell the kit's instructions describe, with the script escaped as stored scripts are. */
export function kitPage(script: SceneScript, names: KitNames = DEFAULT_KIT_NAMES) {
  const title = escapeHtml(typeof script.title === 'string' && script.title.trim() ? script.title.trim().slice(0, 120) : 'Visual explainer');
  return `<!DOCTYPE html><html lang="en"><head><title>${title}</title></head><body><main id="stage">${title}</main><script type="application/json" id="${scenesId(names)}">${escapedJson(script)}</script><script>${names.global}.present(document.getElementById('stage'));</script></body></html>`;
}

/** The page's scene script; undefined when it has none or it isn't a JSON object. */
export function pageScenes(html: string, names: KitNames = DEFAULT_KIT_NAMES) {
  const match = scenesBlock(names).exec(html);
  return match ? parseScenes(match[2]) : undefined;
}

/** The page with its scene script replaced, everything around it kept. */
export const withScenes = (html: string, script: SceneScript, names: KitNames = DEFAULT_KIT_NAMES) =>
  html.replace(scenesBlock(names), (_, open: string, _old: string, close: string) => `${open}${escapedJson(script)}${close}`);

/**
 * The format a kit page presents, as the compiler reads it (a script saved
 * without a format is a walkthrough). Undefined for a page without a scene
 * script, or with one that no longer compiles.
 */
export function pageFormat(html: string, names: KitNames = DEFAULT_KIT_NAMES, packs: KitPackConfig = {}): Format | undefined {
  if (!hasSceneScript(html, names)) return undefined;
  const scenes = pageScenes(html, names);
  if (!scenes) return undefined;
  const result = compileStoredScript(JSON.stringify(scenes), packs);
  return result.ok ? result.compiled.format : undefined;
}

const flat = (value: unknown): boolean => value === null || typeof value !== 'object' || (Array.isArray(value) && value.every(flat));

/**
 * A scene script laid out for edit blocks: one property per line, with values
 * that fit on a line (rows, column lists, an action) kept whole, so a SEARCH
 * block copies a short unique line instead of a long run of JSON.
 */
export function prettyScenes(value: unknown, indent = ''): string {
  const compact = JSON.stringify(value);
  if (flat(value) || compact.length <= 100) return compact;
  const inner = `${indent}  `;
  if (Array.isArray(value)) return `[\n${value.map((item) => inner + prettyScenes(item, inner)).join(',\n')}\n${indent}]`;
  return `{\n${Object.entries(value as SceneScript)
    .map(([key, item]) => `${inner}${JSON.stringify(key)}: ${prettyScenes(item, inner)}`)
    .join(',\n')}\n${indent}}`;
}
