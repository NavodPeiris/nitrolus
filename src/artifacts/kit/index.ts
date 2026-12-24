/**
 * The scene kit: animated, autoplaying explainers a model writes as a JSON
 * scene script plus small registered drawings. The core plays films,
 * walkthroughs and snapshots of charts of declared numbers, code and drawings
 * (any topic); `dataPack()` adds tables computed with a PostgreSQL subset,
 * datasets, distributions and the compare format. The validator compiles the
 * script with the same compiler the browser runs, and the runtime is injected
 * only into pages that use it: `artifactRuntime({ kit: true })` for the core,
 * `artifactRuntime({ kit: { packs: [dataPack()] } })` with the data pack.
 */
export { DEFAULT_KIT_NAMES, scenesId, type KitNames } from './core/names.js';
export { compileScript, compileStoredScript, type CompiledScript, type CompileResult } from './core/scene.js';
export { DATASETS, datasetReference, type Dataset } from './core/datasets.js';
export { dataPack, packConfig, type KitPack, type KitPackConfig } from './core/packs.js';
export { CORE_LANGUAGES, type LanguageDef } from './core/languages.js';
export { kitInstructions, kitDrawingInstructions, kitExplorerInstructions, kitDesignSkill, needsDrawing, needsExplorer, drawsCustom, asksForExplainer, isExplainer } from './prompt.js';
export { hasSceneScript, kitPage, pageFormat, pageScenes, sceneReply, withScenes, type SceneScript } from './page.js';
export type { Format as KitFormat } from './core/formats.js';
export { sceneRule, type KitChecks, type KitPlan } from './check.js';

/** Versions recorded in a kit page's runtime version. */
export const KIT_VERSION = 'kit@1';
export const THREE_VERSION = 'three@0.186.1';

/** The kit names for a runtime's prefix, namespace and theme global. */
export function defaultKitNames(runtime: { prefix?: string; namespace?: string; globalName?: string; kit?: { names: import('./core/names.js').KitNames } } = {}) {
  if (runtime.kit) return runtime.kit.names;
  return {
    global: 'Kit',
    prefix: runtime.prefix ?? 'nl',
    namespace: runtime.namespace ?? 'nitrolus-artifact',
    themeGlobal: runtime.globalName ?? 'Artifact',
  };
}
