/**
 * The explainer catalog: components for interactive explanations of data
 * (tables with row tones, charts, Venn diagrams, steps, quizzes and controls).
 * No JSX, so a build script can run it in Node and write the spec a server
 * generates and validates programs with (`librarySpec`). The renderers are
 * attached in `./components.tsx`.
 *
 * Props are POSITIONAL in OpenUI Lang: their order here is the call order, so
 * required props come first and reordering one is a breaking change. Bump
 * OPENUI_CATALOG_VERSION for any change that would make a saved program render
 * differently, and regenerate the spec.
 */
import { z } from 'zod';
import { action, defineComponent, reactive } from '@openuidev/react-lang';
import type { ComponentRenderer } from '@openuidev/react-lang';
import type { RenderCostCatalog } from '../cost.js';

export const OPENUI_CATALOG_VERSION = 3;
/** Stored as the revision's runtimeVersion; the viewer picks the renderer by it. */
export const OPENUI_RUNTIME = `openui:${OPENUI_CATALOG_VERSION}`;
export const OPENUI_ROOT = 'Page';

/** What this catalog renders beyond the interpreter's work, for the render
 * cost estimate (`nitrolus/openui/cost`); the API refuses programs with the
 * same numbers. */
export const OPENUI_COST_CATALOG: RenderCostCatalog = {
  code: { Code: ['code', 0] },
  drawn: {
    Table: { first: ['columns', 0], second: ['rows', 1], unit: 25 },
    Chart: { first: ['labels', 2], second: ['series', 3], unit: 250 },
  },
  results: { Join: 'join', JoinMarks: 'max', GroupBy: 'first' },
  sameLength: ['Sqrt', 'Pow', 'Log', 'Exp'],
};

/** Any element or value the renderer resolves (children). */
const node = z.any();
const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** Replaced by the real renderer in components.tsx; never rendered. */
const unbound = (() => null) as ComponentRenderer<never>;
const define = <T extends z.ZodObject>(
  name: string,
  description: string,
  props: T,
) =>
  defineComponent({
    name,
    description,
    props,
    component: unbound as ComponentRenderer<z.infer<T>>,
  });

const Series = define(
  'Series',
  'One data series of a Chart: one number per label.',
  z.object({ name: z.string(), values: z.array(z.number()) }),
);
const TabItem = define(
  'TabItem',
  'One tab of Tabs: its label and content.',
  z.object({ label: z.string(), children: z.array(node) }),
);
/** States a table row can be in; a Legend explains the ones a page uses. */
export const ROW_TONES = [
  'match',
  'drop',
  'new',
  'warn',
  'left',
  'right',
  'both',
] as const;
export const LEGEND_TONES = [...ROW_TONES, 'selected'] as const;
const LegendItem = define(
  'LegendItem',
  'One entry of a Legend: what a row tone means on this page.',
  z.object({ label: z.string(), tone: z.enum(LEGEND_TONES) }),
);
const Step = define(
  'Step',
  'One step of Steps: a title and its content.',
  z.object({ title: z.string(), children: z.array(node) }),
);

export const openuiComponents = {
  Page: define(
    'Page',
    'The whole artifact: a title, its sections, an optional one-sentence lead, and an optional eyebrow naming the topic (e.g. "SQL joins").',
    z.object({
      title: z.string(),
      children: z.array(node),
      lead: z.string().optional(),
      eyebrow: z.string().optional(),
    }),
  ),
  Section: define(
    'Section',
    'A titled section of the page.',
    z.object({ title: z.string(), children: z.array(node) }),
  ),
  Card: define(
    'Card',
    'Groups a control panel, a source table or a result. description is one muted line under the title (e.g. the key column); badge is a short live value beside the title (e.g. "6 rows"). Never put a card inside a card.',
    z.object({
      children: z.array(node),
      title: z.string().optional(),
      description: z.string().optional(),
      badge: z.union([z.string(), z.number()]).optional(),
    }),
  ),
  Columns: define(
    'Columns',
    'Side-by-side columns on wide screens, stacked on narrow ones: source tables beside each other, or controls beside their output (controls first).',
    z.object({ children: z.array(node) }),
  ),
  Row: define(
    'Row',
    'An inline group that wraps: buttons, badges or stats on one line.',
    z.object({ children: z.array(node) }),
  ),
  Text: define(
    'Text',
    'A short paragraph. **bold**, *italic* and `code` are supported; links are not.',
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
    'A code block. highlightLines marks 1-based lines, e.g. the clause a control just changed.',
    z.object({
      code: z.string(),
      language: z.enum(['sql', 'python', 'r', 'excel', 'text']),
      highlightLines: z.array(z.number()).optional(),
    }),
  ),
  Table: define(
    'Table',
    'Rows of data. Use null for a NULL cell. highlightRows marks rows by 0-based index. rowTones gives one tone per row: "match" (kept or matched), "drop" (removed, shown struck through), "new" (added, e.g. NULL-filled by an outer join), "warn" (suspect or multiplied), or for joins "left", "right" and "both" (only in the left table, only in the right table, matched on both sides; the same colours as the Venn regions), or "" (none). selected binds a number $variable: clicking a row sets it to the row index (0-based), clicking it again sets -1, and the row shows as selected. markCells marks single cells as [row, column] pairs, e.g. values that disagree. reveal shows only the first N rows and greys out the rest, the Nth marked as current, for stepping through a result one row at a time (-1 shows every row).',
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
    'A bar, line or pie chart, titled with its takeaway. Pie charts take one series.',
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
    'One labelled number or short value, with an optional muted detail (e.g. "of 14 orders").',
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
      tone: z
        .enum(['neutral', 'accent', 'positive', 'negative', 'warning'])
        .optional(),
    }),
  ),
  Legend: define(
    'Legend',
    'Explains the row tones a page uses, in the same colours. Put it right after the tables it explains.',
    z.object({ items: z.array(LegendItem.ref) }),
  ),
  LegendItem,
  Venn: define(
    'Venn',
    'Two overlapping circles for joins and set operations. shaded lists the regions kept: "left" (left only), "overlap" and "right" (right only). counts optionally gives the rows in left only, overlap and right only. Bind join to the same $variable as the join control (holding a @Join type) to make the Venn a picker: it then shows the regions of that join, and clicking a region adds or removes it, switching the join; shaded is ignored.',
    z.object({
      left: z.string(),
      right: z.string(),
      shaded: z.array(z.enum(['left', 'overlap', 'right'])),
      counts: z.array(z.number()).optional(),
      join: reactive(z.string().optional()),
    }),
  ),
  Tabs: define(
    'Tabs',
    'Tabbed views of the same idea (before/after, variants).',
    z.object({ items: z.array(TabItem.ref) }),
  ),
  TabItem,
  Steps: define(
    'Steps',
    'A walkthrough shown one step at a time with Previous/Next and progress.',
    z.object({ items: z.array(Step.ref) }),
  ),
  Step,
  Quiz: define(
    'Quiz',
    'A multiple-choice check: the learner picks, then sees right/wrong and the explanation.',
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
  Toggle: define(
    'Toggle',
    'An on/off switch bound to a boolean $variable.',
    z.object({ label: z.string(), value: reactive(z.boolean()) }),
  ),
  Button: define(
    'Button',
    'A button that changes state: @Set($var, value), @Reset($var) or Action([...]) of them.',
    z.object({ label: z.string(), action: action() }),
  ),
};

export type OpenUIComponentName = keyof typeof openuiComponents;
export type OpenUIProps<N extends OpenUIComponentName> = z.infer<
  (typeof openuiComponents)[N]['props']
>;
