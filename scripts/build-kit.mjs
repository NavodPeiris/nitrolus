/**
 * Builds the scene kit's browser bundles that `prepareArtifact` injects into
 * pages that use the kit:
 *   src/artifacts/kit/kit.generated.json    { version, global, js, css }
 *   src/artifacts/kit/three.generated.json  { version, global, js }
 * Each bundle is an IIFE assigning `global` with an `install(names)`
 * function; the injector wraps it in a function so that name stays local.
 * Run `pnpm build:kit` after changing anything under kit/core, kit/runtime or
 * kit/three; a unit test fails while the committed output is stale.
 *
 * `--check` rebuilds in memory and exits non-zero if the committed files differ.
 */
import { build } from 'vite';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { relative, resolve } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const kitDir = resolve(root, 'src/artifacts/kit');
const check = process.argv.includes('--check');

/** The bundler's own syntax helpers (e.g. `typeof` for older targets). */
const helpers = /(^|\/)@oxc-project\+runtime@[^/]+\/helpers\//;
/** Inputs allowed in each bundle: browser-safe code only, never server modules. */
const allowed = {
  kit: [/^src\/artifacts\/kit\/(core|runtime)\//, helpers],
  three: [/^src\/artifacts\/kit\/three\//, /^src\/artifacts\/kit\/core\/names\.ts$/, /node_modules\/.*\/three\//, helpers],
};
const globals = { kit: 'SceneKitBundle', three: 'SceneKitThreeBundle' };

async function bundle(name, entry) {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    root,
    build: {
      write: false,
      minify: true,
      target: ['es2020', 'safari15'],
      reportCompressedSize: false,
      lib: { entry: resolve(kitDir, entry), formats: ['iife'], name: globals[name], fileName: () => `${name}.js` },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output);
  const chunk = outputs.find((o) => o.type === 'chunk');
  for (const id of Object.keys(chunk.modules)) {
    const path = relative(root, id.replace(/^\0/, '').split('?')[0]).replaceAll('\\', '/');
    if (!allowed[name].some((pattern) => pattern.test(path))) throw new Error(`${name} bundle includes a module outside its boundary: ${path}`);
  }
  // The bundle is inlined into <script>; it must not be able to close it.
  return chunk.code.replace(/<\/(script)/gi, '<\\/$1').trim();
}

const css = (await readFile(resolve(kitDir, 'runtime/kit.css'), 'utf8'))
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')
  .replace(/\s*([{};:,>])\s*/g, '$1')
  .replace(/;}/g, '}')
  .replace(/<\/(style)/gi, '<\\/$1')
  .trim();

const outputs = {
  'kit.generated.json': { version: 'kit@1', global: globals.kit, js: await bundle('kit', 'runtime/index.ts'), css },
  'three.generated.json': { version: 'three@0.186.1', global: globals.three, js: await bundle('three', 'three/index.ts') },
};

let stale = false;
for (const [file, value] of Object.entries(outputs)) {
  const path = resolve(kitDir, file);
  const text = `${JSON.stringify(value)}\n`;
  if (check) {
    const current = await readFile(path, 'utf8').catch(() => '');
    if (current !== text) {
      console.error(`${file} is stale; run pnpm build:kit`);
      stale = true;
    }
  } else await writeFile(path, text);
  const sizes = Object.entries(value)
    .filter(([key]) => key === 'js' || key === 'css')
    .map(([key, v]) => `${key} ${(Buffer.byteLength(v) / 1024).toFixed(1)} KiB`);
  console.log(`${file}: ${sizes.join(', ')}`);
}
if (stale) process.exit(1);
