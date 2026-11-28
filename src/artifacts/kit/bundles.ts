/**
 * The kit's prebuilt browser bundles (`pnpm build:kit`), read once, and the
 * markup that installs them with a page's names and packs.
 */
import { readFileSync } from 'node:fs';
import type { KitNames } from './core/names.js';
import type { KitPackConfig } from './core/packs.js';

export type KitBundle = { version: string; global: string; js: string; css?: string };

let cache: { kit: KitBundle; three: KitBundle } | undefined;
const read = (file: string): KitBundle => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));

export function kitBundles() {
  return (cache ??= { kit: read('./kit.generated.json'), three: read('./three.generated.json') });
}

/** JSON that cannot end its <script> element or be read as HTML. */
const UNSAFE = new RegExp(`[<>&${String.fromCharCode(0x2028, 0x2029)}]`, 'g');
const scriptJson = (value: unknown) =>
  JSON.stringify(value).replace(UNSAFE, (char) => `${String.fromCharCode(92)}u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** The bundle wrapped so its global stays local, installed with the page's names and packs. */
export const kitScript = (bundle: KitBundle, names: KitNames, packs: KitPackConfig = {}) =>
  `(function(){${bundle.js}\n${bundle.global}.install(${scriptJson({ ...names, packs })})})()`;

/** The kit's stylesheet on the page's theme prefix (written for `nl`). */
export const kitCss = (css: string, prefix: string) => (prefix === 'nl' ? css : css.replace(/(--|\.)nl-/g, `$1${prefix}-`));
