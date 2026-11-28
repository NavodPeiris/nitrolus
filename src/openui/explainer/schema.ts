/**
 * The explainer catalog: components for interactive explanations (text,
 * callouts, code, tables, charts, stats, steps, tabs, quizzes and controls),
 * composed from a general core and opt-in packs. `dataExplainerPack` adds
 * what explaining data needs: @Join, @JoinMarks and @GroupBy, a Venn picker
 * for set operations and join row tones. No JSX, so a build script can run
 * it in Node and write the spec a server generates and validates programs
 * with (`librarySpec`). The renderers are attached in `./components.tsx`.
 *
 * Props are POSITIONAL in OpenUI Lang: their order here is the call order, so
 * required props come first and reordering one is a breaking change. Bump
 * OPENUI_CATALOG_VERSION for any change that would make a saved program render
 * differently, and regenerate the spec.
 */
import { z } from 'zod';
import { action, defineComponent, reactive } from '@openuidev/react-lang';
import type { ComponentRenderer, DefinedComponent, DefinedFunction } from '@openuidev/react-lang';
import type { RenderCostCatalog } from '../cost.js';
import { dataFunctions, mathFunctions } from './functions.js';

export const OPENUI_CATALOG_VERSION = 3;
/** Stored as the revision's runtimeVersion; the viewer picks the renderer by it. */
export const OPENUI_RUNTIME = `openui:${OPENUI_CATALOG_VERSION}`;
export const OPENUI_ROOT = 'Page';

/** Any element or value the renderer resolves (children). */
const node = z.any();
const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** Replaced by the real renderer in components.tsx; never rendered. */
const unbound = (() => null) as ComponentRenderer<never>;
const define = <T extends z.ZodObject>(name: string, description: string, props: T) =>
  defineComponent({
    name,
    description,
    props,
    component: unbound as ComponentRenderer<z.infer<T>>,
  });

/** A row tone and what it means, as the Table description tells the model. */
export interface RowTone {
  tone: string;
  meaning: string;
}

/** Tones a table row can take in every catalog. Packs may reword them
 * (`ExplainerPack.toneMeanings`) and add groups of their own. */
export const CORE_ROW_TONES: readonly RowTone[] = [
  { tone: 'match', meaning: 'kept or correct' },
  { tone: 'drop', meaning: 'removed, shown struck through' },
  { tone: 'new', meaning: 'added' },
  { tone: 'warn', meaning: 'suspect or changed' },
];

/** Code languages a core catalog accepts. Colouring comes from the app's kit
 * (`UiKit.explainer.codeLines`), which gets the language name. */
export const CODE_LANGUAGES = [
  'text',
  'javascript',
  'typescript',
  'python',
  'sql',
  'r',
  'excel',
  'json',
  'html',
  'css',
  'bash',
  'java',
  'csharp',
  'go',
  'rust',
  'cpp',
  'ruby',
  'php',
  'kotlin',
  'swift',
  'yaml',
  'markdown',
] as const;

/** Descriptions of core components a pack may replace, by component name. */
export type CoreDescription = 'Page' | 'Section' | 'Card' | 'Columns' | 'Text' | 'Code' | 'Chart' | 'Stat';

/**
 * Adds a subject's components, functions and wording to the core catalog.
 * Packs apply in order; for a description or tone meaning two packs both
 * set, the later pack wins.
 */
export interface ExplainerPack {
  name: string;
  /** Components to add. `after` places one after a core component in the
   * prompt's list (default: at the end); the order doesn't affect parsing. */
  components?: Record<string, { definition: DefinedComponent<any>; after?: string }>;
  /** Functions to add, listed before the core maths helpers. */
  functions?: readonly DefinedFunction[];
  /** Groups of extra row tones, e.g. `{ label: 'for joins', tones: ['left',
   * 'right', 'both'], meaning: '...' }`. */
  toneGroups?: readonly { label: string; tones: readonly string[]; meaning: string }[];
  /** New meanings for core tones, by tone. */
  toneMeanings?: Partial<Record<string, string>>;
  /** What a null table cell stands for. Core: "an empty cell". */
  nullCell?: string;
  /** Replacement descriptions for core components, with examples from the
   * pack's subject. */
  descriptions?: Partial<Record<CoreDescription, string>>;
  /** Languages offered first in Code (added to `CODE_LANGUAGES`). */
  languages?: readonly string[];
  /** Results the render cost estimate must count (`RenderCostCatalog.results`). */
  results?: RenderCostCatalog['results'];
}

export interface ExplainerCatalogOptions {
  packs?: readonly ExplainerPack[];
  /** Who uses the page, as the Quiz description names them. Default "user". */
  audience?: string;
  /** Exactly these Code languages, instead of the packs' then `CODE_LANGUAGES`. */
  languages?: readonly [string, ...string[]];
}

export interface ExplainerCatalog {
  root: string;
  /** Component definitions by name, in prompt order. */
  components: Record<string, DefinedComponent<any>>;
  functions: DefinedFunction[];
  /** For the render cost estimate (`nitrolus/openui/cost`); refuse programs
   * over the same numbers on the server. */
  cost: RenderCostCatalog;
  /** Every tone a Legend may explain, `selected` last. */
  legendTones: string[];
}

const quoted = (items: readonly string[]) =>
  items.length < 2 ? items.map((item) => `"${item}"`).join('') : `${items.slice(0, -1).map((item) => `"${item}"`).join(', ')} and "${items.at(-1)}"`;

/** The core components with the packs' wording. Typed so renderers know
 * every core component's props. */
function coreComponents(options: ExplainerCatalogOptions) {
  const packs = options.packs ?? [];
  const described = (name: CoreDescription, fallback: string) =>
    packs.reduce<string>((text, pack) => pack.descriptions?.[name] ?? text, fallback);
  const meanings = packs.reduce<Record<string, string>>(
    (all, pack) => ({ ...all, ...(pack.toneMeanings as Record<string, string>) }),
    Object.fromEntries(CORE_ROW_TONES.map(({ tone, meaning }) => [tone, meaning])),
  );
  const groups = packs.flatMap((pack) => pack.toneGroups ?? []);
  const legendTones = [...CORE_ROW_TONES.map(({ tone }) => tone), ...groups.flatMap((group) => group.tones), 'selected'];
  const nullCell = packs.reduce<string>((text, pack) => pack.nullCell ?? text, 'an empty cell');
  const languages = options.languages ?? [...new Set([...packs.flatMap((pack) => pack.languages ?? []), ...CODE_LANGUAGES])];
  const toneList = [
    ...CORE_ROW_TONES.map(({ tone }) => `"${tone}" (${meanings[tone]})`),
    ...groups.map((group) => `or ${group.label} ${quoted(group.tones)} (${group.meaning})`),
  ].join(', ');

  const Series = define('Series', 'One data series of a Chart: one number per label.', z.object({ name: z.string(), values: z.array(z.number()) }));
  const TabItem = define('TabItem', 'One tab of Tabs: its label and content.', z.object({ label: z.string(), children: z.array(node) }));
  const LegendItem = define(
    'LegendItem',
    'One entry of a Legend: what a row tone means on this page.',
    z.object({ label: z.string(), tone: z.enum(legendTones as [string, ...string[]]) }),
  );
  const Step = define('Step', 'One step of Steps: a title and its content.', z.object({ title: z.string(), children: z.array(node) }));

  return {
    legendTones,
    components: {
      Page: define(
        'Page',
        described(
          'Page',
          'The whole artifact: a title, its sections, an optional one-sentence lead, and an optional eyebrow naming the topic (e.g. "Compound interest").',
        ),
        z.object({
          title: z.string(),
          children: z.array(node),
          lead: z.string().optional(),
          eyebrow: z.string().optional(),
        }),
      ),
      Section: define('Section', described('Section', 'A titled section of the page.'), z.object({ title: z.string(), children: z.array(node) })),
      Card: define(
        'Card',
        described(
          'Card',
          'Groups a control panel, an input or a result. description is one muted line under the title (e.g. what it shows); badge is a short live value beside the title (e.g. "6 items"). Never put a card inside a card.',
        ),
        z.object({
          children: z.array(node),
          title: z.string().optional(),
          description: z.string().optional(),
          badge: z.union([z.string(), z.number()]).optional(),
        }),
      ),
      Columns: define(
        'Columns',
        described(
          'Columns',
          'Side-by-side columns on wide screens, stacked on narrow ones: inputs beside each other, or controls beside their output (controls first).',
        ),
        z.object({ children: z.array(node) }),
      ),
      Row: define('Row', 'An inline group that wraps: buttons, badges or stats on one line.', z.object({ children: z.array(node) })),
      Text: define(
        'Text',
        described('Text', 'A short paragraph. **bold**, *italic* and `code` are supported; links are not.'),
        z.object({
          text: z.string(),
          tone: z.enum(['normal', 'muted']).optional(),
        }),
      ),
      Callout: define(
        'Callout',
        'A highlighted note: info for tips, positive/negative for right/wrong, warning for gotchas.',
        z.object({
          text: z.string(),
          tone: z.enum(['info', 'positive', 'negative', 'warning']),
          title: z.string().optional(),
        }),
      ),
      Code: define(
        'Code',
        described('Code', 'A code block. highlightLines marks 1-based lines, e.g. the line a control just changed.'),
        z.object({
          code: z.string(),
          language: z.enum(languages as [string, ...string[]]),
          highlightLines: z.array(z.number()).optional(),
        }),
      ),
      Table: define(
        'Table',
        `Rows of data. Use null for ${nullCell}. highlightRows marks rows by 0-based index. rowTones gives one tone per row: ${toneList}, or "" (none). selected binds a number $variable: clicking a row sets it to the row index (0-based), clicking it again sets -1, and the row shows as selected. markCells marks single cells as [row, column] pairs, e.g. values that disagree. reveal shows only the first N rows and greys out the rest, the Nth marked as current, for stepping through a result one row at a time (-1 shows every row).`,
        z.object({
          columns: z.array(z.string()),
          rows: z.array(z.array(cell)),
          caption: z.string().optional(),
          highlightRows: z.array(z.number()).optional(),
          rowTones: z.array(z.string()).optional(),
          selected: reactive(z.number().optional()),
          markCells: z.array(z.array(z.number())).optional(),
          reveal: z.number().optional(),
        }),
      ),
      Chart: define(
        'Chart',
        described('Chart', 'A bar, line or pie chart, titled with its takeaway. Pie charts take one series.'),
        z.object({
          kind: z.enum(['bar', 'line', 'pie']),
          title: z.string(),
          labels: z.array(z.string()),
          series: z.array(Series.ref),
        }),
      ),
      Series,
      Stat: define(
        'Stat',
        described('Stat', 'One labelled number or short value, with an optional muted detail (e.g. "of 12 total").'),
        z.object({
          label: z.string(),
          value: z.union([z.string(), z.number()]),
          detail: z.string().optional(),
        }),
      ),
      Badge: define(
        'Badge',
        'A small pill for a status or count.',
        z.object({
          text: z.union([z.string(), z.number()]),
          tone: z.enum(['neutral', 'accent', 'positive', 'negative', 'warning']).optional(),
        }),
      ),
      Legend: define(
        'Legend',
        'Explains the row tones a page uses, in the same colours. Put it right after the tables it explains.',
        z.object({ items: z.array(LegendItem.ref) }),
      ),
      LegendItem,
      Tabs: define('Tabs', 'Tabbed views of the same idea (before/after, variants).', z.object({ items: z.array(TabItem.ref) })),
      TabItem,
      Steps: define('Steps', 'A walkthrough shown one step at a time with Previous/Next and progress.', z.object({ items: z.array(Step.ref) })),
      Step,
      Quiz: define(
        'Quiz',
        `A multiple-choice check: the ${options.audience ?? 'user'} picks, then sees right/wrong and the explanation.`,
        z.object({
          question: z.string(),
          options: z.array(z.string()),
          answer: z.number().describe('0-based index of the correct option'),
          explanation: z.string(),
        }),
      ),
      Slider: define(
        'Slider',
        'A labelled number slider bound to a $variable.',
        z.object({
          label: z.string(),
          value: reactive(z.number()),
          min: z.number(),
          max: z.number(),
          step: z.number().optional(),
        }),
      ),
      Select: define(
        'Select',
        'A labelled dropdown bound to a $variable.',
        z.object({
          label: z.string(),
          value: reactive(z.string()),
          options: z.array(z.string()),
        }),
      ),
      Segmented: define(
        'Segmented',
        'Two to four mutually exclusive choices shown as buttons, bound to a $variable.',
        z.object({
          label: z.string(),
          value: reactive(z.string()),
          options: z.array(z.string()),
        }),
      ),
      Toggle: define('Toggle', 'An on/off switch bound to a boolean $variable.', z.object({ label: z.string(), value: reactive(z.boolean()) })),
      Button: define(
        'Button',
        'A button that changes state: @Set($var, value), @Reset($var) or Action([...]) of them.',
        z.object({ label: z.string(), action: action() }),
      ),
    },
  };
}

const venn = define(
  'Venn',
  'Two overlapping circles for joins and set operations. shaded lists the regions kept: "left" (left only), "overlap" and "right" (right only). counts optionally gives the rows in left only, overlap and right only. Bind join to the same $variable as the join control (holding a @Join type) to make the Venn a picker: it then shows the regions of that join, and clicking a region adds or removes it, switching the join; shaded is ignored.',
  z.object({
    left: z.string(),
    right: z.string(),
    shaded: z.array(z.enum(['left', 'overlap', 'right'])),
    counts: z.array(z.number()).optional(),
    join: reactive(z.string().optional()),
  }),
);

/**
 * Explaining data: SQL-style joins and grouping computed by functions (so
 * results are never written by hand), a Venn picker for set operations, row
 * tones for the two sides of a join, and examples about tables and keys.
 */
export const dataExplainerPack: ExplainerPack = {
  name: 'data',
  components: { Venn: { definition: venn, after: 'LegendItem' } },
  functions: dataFunctions,
  toneGroups: [
    {
      label: 'for joins',
      tones: ['left', 'right', 'both'],
      meaning: 'only in the left table, only in the right table, matched on both sides; the same colours as the Venn regions',
    },
  ],
  toneMeanings: {
    match: 'kept or matched',
    new: 'added, e.g. NULL-filled by an outer join',
    warn: 'suspect or multiplied',
  },
  nullCell: 'a NULL cell',
  descriptions: {
    Page: 'The whole artifact: a title, its sections, an optional one-sentence lead, and an optional eyebrow naming the topic (e.g. "SQL joins").',
    Card: 'Groups a control panel, a source table or a result. description is one muted line under the title (e.g. the key column); badge is a short live value beside the title (e.g. "6 rows"). Never put a card inside a card.',
    Columns:
      'Side-by-side columns on wide screens, stacked on narrow ones: source tables beside each other, or controls beside their output (controls first).',
    Code: 'A code block. highlightLines marks 1-based lines, e.g. the clause a control just changed.',
    Stat: 'One labelled number or short value, with an optional muted detail (e.g. "of 14 orders").',
  },
  languages: ['sql', 'python', 'r', 'excel'],
  results: { Join: 'join', JoinMarks: 'max', GroupBy: 'first' },
};

/**
 * A catalog: the core components and maths functions, plus each pack's.
 * Render it with `createExplainerLibrary` from `nitrolus/openui/explainer/react`
 * and write its spec with `librarySpec`.
 */
export function explainerCatalog(options: ExplainerCatalogOptions = {}): ExplainerCatalog {
  const packs = options.packs ?? [];
  const core = coreComponents(options);
  const components: Record<string, DefinedComponent<any>> = {};
  const added = packs.flatMap((pack) => Object.entries(pack.components ?? {}));
  const place = (name: string) => {
    for (const [extra, { definition, after }] of added) if (after === name) components[extra] = definition;
  };
  for (const [name, definition] of Object.entries(core.components)) {
    components[name] = definition as DefinedComponent<any>;
    place(name);
  }
  for (const [extra, { definition, after }] of added) if (!after || !(after in core.components)) components[extra] = definition;
  return {
    root: OPENUI_ROOT,
    components,
    functions: [...packs.flatMap((pack) => pack.functions ?? []), ...mathFunctions] as DefinedFunction[],
    cost: {
      code: { Code: ['code', 0] },
      drawn: {
        Table: { first: ['columns', 0], second: ['rows', 1], unit: 25 },
        Chart: { first: ['labels', 2], second: ['series', 3], unit: 250 },
      },
      results: Object.assign({}, ...packs.map((pack) => pack.results ?? {})),
      sameLength: ['Sqrt', 'Pow', 'Log', 'Exp'],
    },
    legendTones: core.legendTones,
  };
}

/** The original catalog (`openui:3`): core and data pack, worded for a
 * learner, with the five original code languages. `openuiComponents`,
 * `openuiFunctions`, `OPENUI_COST_CATALOG` and `explainerLibrary` are this
 * catalog, so saved programs and existing specs stay as they are. */
const FULL_OPTIONS: ExplainerCatalogOptions = {
  packs: [dataExplainerPack],
  audience: 'learner',
  languages: ['sql', 'python', 'r', 'excel', 'text'],
};
export const fullExplainerCatalog = explainerCatalog(FULL_OPTIONS);

/** States a table row can be in for the full catalog; a Legend explains the ones a page uses. */
export const ROW_TONES = ['match', 'drop', 'new', 'warn', 'left', 'right', 'both'] as const;
export const LEGEND_TONES = [...ROW_TONES, 'selected'] as const;

/** What the full catalog renders beyond the interpreter's work, for the
 * render cost estimate (`nitrolus/openui/cost`); the API refuses programs
 * with the same numbers. */
export const OPENUI_COST_CATALOG: RenderCostCatalog = fullExplainerCatalog.cost;

type CoreComponents = ReturnType<typeof coreComponents>['components'];
/** The full catalog's components, typed per component. */
export const openuiComponents = fullExplainerCatalog.components as unknown as CoreComponents & { Venn: typeof venn };

export type OpenUIComponentName = keyof typeof openuiComponents;
export type OpenUIProps<N extends OpenUIComponentName> = z.infer<(typeof openuiComponents)[N]['props']>;
