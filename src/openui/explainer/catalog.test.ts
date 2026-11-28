import { readFileSync } from 'node:fs';
import { createLibrary } from '@openuidev/react-lang';
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { defineComponent } from '@openuidev/react-lang';
import { createExplainerLibrary } from './components.js';
import {
  CODE_LANGUAGES,
  dataExplainerPack,
  explainerCatalog,
  fullExplainerCatalog,
  LEGEND_TONES,
  OPENUI_COST_CATALOG,
  OPENUI_ROOT,
  openuiComponents,
  ROW_TONES,
  type ExplainerCatalog,
  type ExplainerPack,
} from './schema.js';
import { openuiFunctions } from './functions.js';

/** The spec as the JSON file a server reads. */
const specOf = (catalog: Pick<ExplainerCatalog, 'components' | 'functions'>) =>
  JSON.parse(JSON.stringify(createLibrary({ components: Object.values(catalog.components) as never, functions: catalog.functions as never, root: OPENUI_ROOT }).toSpec()));
const textOf = (catalog: ExplainerCatalog) => JSON.stringify(specOf(catalog));

describe('the explainer catalog', () => {
  it('keeps the original catalog exactly: spec, cost and tones', () => {
    // Written from the catalog before it was split into a core and packs.
    const before = JSON.parse(readFileSync(new URL('./full-catalog.fixture.json', import.meta.url), 'utf8'));
    expect(specOf({ components: openuiComponents, functions: openuiFunctions })).toEqual(before.spec);
    expect(specOf(fullExplainerCatalog)).toEqual(before.spec);
    expect(OPENUI_COST_CATALOG).toEqual(before.cost);
    expect([...ROW_TONES]).toEqual(before.tones);
    expect([...LEGEND_TONES]).toEqual(before.legend);
    expect(fullExplainerCatalog.legendTones).toEqual(before.legend);
  });

  it('has a core with no data or learning vocabulary', () => {
    const core = explainerCatalog();
    expect(Object.keys(core.components)).not.toContain('Venn');
    expect(core.functions.map((fn) => fn.name)).toEqual(['Sqrt', 'Pow', 'Log', 'Exp', 'Range']);
    expect(core.cost.results).toEqual({});
    const text = textOf(core);
    for (const word of ['SQL', 'join', 'NULL', 'learner', 'orders', 'key column']) expect(text).not.toContain(word);
    expect(core.legendTones).toEqual(['match', 'drop', 'new', 'warn', 'selected']);
    // Nothing the original catalog accepted is lost.
    for (const language of ['sql', 'python', 'r', 'excel', 'text', 'javascript']) expect(CODE_LANGUAGES).toContain(language);
  });

  it('adds the data pack: functions first, Venn after the legend, join tones and data examples', () => {
    const data = explainerCatalog({ packs: [dataExplainerPack] });
    const names = Object.keys(data.components);
    expect(names.indexOf('Venn')).toBe(names.indexOf('LegendItem') + 1);
    expect(data.functions.map((fn) => fn.name).slice(0, 3)).toEqual(['Join', 'JoinMarks', 'GroupBy']);
    expect(data.cost.results).toEqual({ Join: 'join', JoinMarks: 'max', GroupBy: 'first' });
    const spec = specOf(data) as { components: Record<string, { description: string; signature: string }> };
    expect(spec.components.Table.description).toContain('or for joins "left", "right" and "both" (only in the left table');
    expect(spec.components.Table.description).toContain('"match" (kept or matched)');
    expect(spec.components.Page.description).toContain('"SQL joins"');
    expect(spec.components.Quiz.description).toContain('the user picks');
    expect(data.legendTones).toEqual([...LEGEND_TONES]);
  });

  it('composes packs of your own: placement, wording and renderers', () => {
    const Formula = defineComponent({
      name: 'Formula',
      description: 'A formula.',
      props: z.object({ tex: z.string() }),
      component: (() => null) as never,
    });
    const physics: ExplainerPack = {
      name: 'physics',
      components: { Formula: { definition: Formula as never } },
      descriptions: { Page: 'A page about physics.' },
      toneMeanings: { warn: 'unstable' },
      languages: ['matlab'],
    };
    const catalog = explainerCatalog({ packs: [dataExplainerPack, physics], audience: 'student' });
    expect(Object.keys(catalog.components).at(-1)).toBe('Formula');
    const spec = specOf(catalog) as { components: Record<string, { description: string; signature: string }> };
    // The later pack wins.
    expect(spec.components.Page.description).toBe('A page about physics.');
    expect(spec.components.Table.description).toContain('"warn" (unstable)');
    expect(spec.components.Quiz.description).toContain('the student picks');
    expect(JSON.stringify(spec)).toContain('matlab');
    expect(() => createExplainerLibrary(catalog)).toThrow(/Formula/);
    const library = createExplainerLibrary(catalog, { renderers: { Formula: (() => null) as never } });
    expect(Object.keys(library.toSpec().components ?? {})).toContain('Formula');
  });
});
