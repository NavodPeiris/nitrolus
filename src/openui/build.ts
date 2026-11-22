/** A Rollup/Vite output file, as far as this plugin needs it. */
type OutputFile = { type: 'chunk'; code: string; fileName: string } | { type: 'asset'; source: string | Uint8Array; fileName: string };

const BACKSLASH = String.fromCharCode(92);
/** Text that's safe inside an inline `<script>` or `<style>` element. */
const inlineSafe = (text: string) => text.trim().split('</').join('<' + BACKSLASH + '/');

/**
 * A Vite (or Rollup) plugin that turns the standalone runtime build into
 * `runtime.json` (`{ runtime, js, css }`) for `openuiFormat({ runtime })`.
 * Build the entry (which calls `mountOpenUIStandalone`) as a library in
 * IIFE format with CSS in one file and assets inlined:
 *
 * ```ts
 * build: { lib: { entry: 'src/openui/standalone.tsx', formats: ['iife'], name: 'OpenUIRuntime' },
 *          cssCodeSplit: false, assetsInlineLimit: Infinity, outDir: 'openui', emptyOutDir: false },
 * plugins: [react(), openuiRuntimePlugin({ runtime: 'openui:1' })]
 * ```
 */
export function openuiRuntimePlugin({ runtime, fileName = 'runtime.json' }: { runtime: string; fileName?: string }) {
  return {
    name: 'nitrolus-openui-runtime',
    enforce: 'post' as const,
    generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): void; error(message: string): never }, _options: unknown, bundle: Record<string, OutputFile>) {
      let js = '';
      let css = '';
      for (const [name, file] of Object.entries(bundle)) {
        if (file.type === 'chunk') js += `${file.code}\n`;
        else if (name.endsWith('.css')) css += `${typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source)}\n`;
        else this.error(`The OpenUI runtime must be self-contained, but the build emitted ${name}. Inline it.`);
        delete bundle[name];
      }
      this.emitFile({ type: 'asset', fileName, source: JSON.stringify({ runtime, js: inlineSafe(js), css: inlineSafe(css) }) });
    },
  };
}
