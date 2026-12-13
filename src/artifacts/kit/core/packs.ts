/**
 * The kit is a core (films, walkthroughs and snapshots of code, charts of
 * declared data, captions and notes, custom drawings and 3D) plus optional
 * packs. A pack adds object types, actions, formats, text features and code
 * languages to the compiler, the matching views in the browser, a prompt
 * section and its diagnostics. The data pack adds tables computed with a
 * PostgreSQL subset, built-in datasets, distributions with seeded sampling
 * and the compare and explorer formats.
 *
 * A page's pack config is plain JSON: the server compiles with it and the
 * injected runtime is installed with the same config, so the browser accepts
 * exactly what the validator accepted.
 */
import { DATASETS, type Dataset } from './datasets.js';
import { CORE_LANGUAGES, DATA_LANGUAGES, type LanguageDef } from './languages.js';

/** Which packs a page may use, with their options (serializable). */
export type KitPackConfig = {
  /** Tables, SQL, built-in datasets, statistics and the compare and explorer formats. */
  data?: { datasets?: Record<string, Dataset> };
};

/** What can be gated: text features a pack adds beyond types and actions. */
export type KitFeature = 'placeholders' | 'vary' | 'answer' | 'facts' | 'chart-source';

/** A pack's contribution to the compiler (its views and prompt live with it). */
interface KitPackDef {
  label: string;
  objectTypes: readonly string[];
  actions: readonly string[];
  formats: readonly string[];
  features: readonly KitFeature[];
  languages: Record<string, LanguageDef>;
}

const CORE: Omit<KitPackDef, 'label'> = {
  objectTypes: ['code', 'custom', 'three', 'chart'],
  actions: ['highlight', 'clear', 'lines', 'note', 'focus', 'call'],
  formats: ['walkthrough', 'film', 'snapshot'],
  features: [],
  languages: CORE_LANGUAGES,
};

const PACKS: Record<keyof KitPackConfig, KitPackDef> = {
  data: {
    label: 'tables, SQL and statistics',
    objectTypes: ['table', 'dist'],
    actions: ['build', 'sample', 'fit'],
    formats: ['compare', 'explorer'],
    features: ['placeholders', 'vary', 'answer', 'facts', 'chart-source'],
    languages: DATA_LANGUAGES,
  },
};

/** The kit as one page may use it. */
export type ActiveKit = {
  packs: ReadonlySet<string>;
  objectTypes: ReadonlySet<string>;
  actions: ReadonlySet<string>;
  formats: ReadonlySet<string>;
  features: ReadonlySet<KitFeature>;
  languages: Record<string, LanguageDef>;
  datasets: Record<string, Dataset>;
  /** "… needs the data pack (…), which isn't enabled here" for what a script used. */
  missing(what: string, kind: { objectType?: string; action?: string; format?: string; feature?: KitFeature }): string;
};

export function activeKit(config: KitPackConfig = {}): ActiveKit {
  const enabled = (Object.keys(PACKS) as (keyof KitPackConfig)[]).filter((id) => config[id]);
  const defs = [CORE, ...enabled.map((id) => PACKS[id])];
  const all = <K extends 'objectTypes' | 'actions' | 'formats' | 'features'>(key: K) => new Set(defs.flatMap((def) => def[key] as readonly string[]));
  const owner = (kind: { objectType?: string; action?: string; format?: string; feature?: KitFeature }) =>
    (Object.keys(PACKS) as (keyof KitPackConfig)[]).find((id) => {
      const def = PACKS[id];
      return (
        (kind.objectType && def.objectTypes.includes(kind.objectType)) ||
        (kind.action && def.actions.includes(kind.action)) ||
        (kind.format && def.formats.includes(kind.format)) ||
        (kind.feature && def.features.includes(kind.feature))
      );
    });
  return {
    packs: new Set(enabled),
    objectTypes: all('objectTypes'),
    actions: all('actions'),
    formats: all('formats'),
    features: all('features') as Set<KitFeature>,
    languages: Object.assign({}, ...defs.map((def) => def.languages)),
    datasets: config.data?.datasets ?? DATASETS,
    missing(what, kind) {
      const id = owner(kind);
      return id ? `${what} needs the ${id} pack (${PACKS[id].label}), which isn't enabled here` : `${what} isn't available here`;
    },
  };
}

/** Every pack on: what the low-level tests and tools use by default. */
export const ALL_PACKS: KitPackConfig = { data: {} };

/** A pack to pass to `artifactRuntime({ kit: { packs: [...] } })`. */
export type KitPack = { readonly id: keyof KitPackConfig; readonly config: NonNullable<KitPackConfig[keyof KitPackConfig]> };

/**
 * The data pack: source and computed tables (join, filter, group, rank,
 * window, pivot, compute, sort, limit, select, union), built-in datasets,
 * distributions with seeded sampling, computed captions and the compare
 * format. `datasets` replaces the built-in tables. Datasets are part of every
 * saved page's config, so a page keeps resolving the rows it was made with;
 * still, never change an entry once pages use it: add a new name instead.
 */
export function dataPack(options: { datasets?: Record<string, Dataset> } = {}): KitPack {
  if (options.datasets)
    for (const [name, dataset] of Object.entries(options.datasets)) {
      if (!/^[a-z][a-z0-9_]{0,23}$/.test(name)) throw new Error(`Dataset name "${name}" must be a lowercase identifier`);
      if (!Array.isArray(dataset.columns) || !dataset.columns.every((c) => /^[a-z_][a-z0-9_]*:(int|number|text|bool)$/.test(c)))
        throw new Error(`Dataset "${name}": columns are "name:type" with type int, number, text or bool`);
      if (!Array.isArray(dataset.rows) || dataset.rows.some((row) => !Array.isArray(row) || row.length !== dataset.columns.length))
        throw new Error(`Dataset "${name}": every row has one cell per column`);
    }
  return { id: 'data', config: options.datasets ? { datasets: options.datasets } : {} };
}

/** The packs as the plain config the compiler and the browser runtime take. */
export const packConfig = (packs: readonly KitPack[] = []): KitPackConfig => Object.fromEntries(packs.map((pack) => [pack.id, pack.config]));
