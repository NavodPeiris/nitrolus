import * as z from 'zod';

/*
 * Props for the built-in tool UIs. They are serializable on purpose: the
 * model fills them in as tool input (decision UIs) or a server tool returns
 * them as output (information UIs), so they're plain JSON, never callbacks.
 * Field names follow assistant-ui's tool-ui where they overlap.
 */

const id = z.string().min(1);

// ── Decisions: the user answers ──────────────────────────────────────────

export const choiceOptionSchema = z.object({
  id,
  label: z.string().min(1),
  description: z.string().optional(),
  disabled: z.boolean().optional(),
});

export const optionListSchema = z.object({
  question: z.string().min(1).describe('What to ask, in one sentence'),
  options: z.array(choiceOptionSchema).min(2),
  selectionMode: z.enum(['single', 'multi']).default('single'),
  minSelections: z.number().int().min(0).optional(),
  maxSelections: z.number().int().min(1).optional(),
  confirmLabel: z.string().optional(),
});
export const optionListResultSchema = z.object({
  /** The chosen option ids. */
  selected: z.array(z.string()),
});

export const textPromptSchema = z.object({
  question: z.string().min(1),
  placeholder: z.string().optional(),
  multiline: z.boolean().optional(),
  maxLength: z.number().int().min(1).optional(),
});
export const textPromptResultSchema = z.object({ text: z.string() });

export const approvalSchema = z.object({
  title: z.string().min(1).describe('The action, e.g. "Delete 3 notes"'),
  description: z.string().optional(),
  metadata: z
    .array(z.object({ key: z.string().min(1), value: z.string() }))
    .optional(),
  variant: z.enum(['default', 'destructive']).optional(),
  confirmLabel: z.string().optional(),
  cancelLabel: z.string().optional(),
});
export const approvalResultSchema = z.object({
  decision: z.enum(['approved', 'denied']),
});

export const questionFlowSchema = z.object({
  title: z.string().optional(),
  steps: z
    .array(
      z.object({
        id,
        title: z.string().min(1),
        description: z.string().optional(),
        options: z.array(choiceOptionSchema).min(2),
        selectionMode: z.enum(['single', 'multi']).default('single'),
      }),
    )
    .min(1),
});
export const questionFlowResultSchema = z.object({
  /** For each step id, the chosen option ids. */
  answers: z.record(z.string(), z.array(z.string())),
});

// ── Information: a server tool's output ──────────────────────────────────

export const valueFormatSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text') }),
  z.object({
    kind: z.literal('number'),
    decimals: z.number().int().min(0).optional(),
    unit: z.string().optional(),
    compact: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('currency'),
    currency: z.string().length(3),
    decimals: z.number().int().min(0).optional(),
  }),
  z.object({
    kind: z.literal('percent'),
    decimals: z.number().int().min(0).optional(),
    /** `fraction`: 0.42 → 42%. `unit`: 42 → 42%. */
    basis: z.enum(['fraction', 'unit']).optional(),
  }),
  z.object({
    kind: z.literal('date'),
    dateFormat: z.enum(['short', 'long']).optional(),
  }),
]);

export const planSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  todos: z
    .array(
      z.object({
        id,
        label: z.string().min(1),
        description: z.string().optional(),
        status: z
          .enum(['pending', 'in-progress', 'completed', 'cancelled'])
          .default('pending'),
        href: z.string().optional(),
      }),
    )
    .min(1),
});

export const linkListSchema = z.object({
  title: z.string().optional(),
  items: z.array(
    z.object({
      id: z.string().optional(),
      href: z.string().min(1),
      title: z.string().min(1),
      description: z.string().optional(),
      /** Short context, e.g. "Lesson · 12 min". */
      meta: z.string().optional(),
      badge: z.string().optional(),
      image: z.string().optional(),
    }),
  ),
  emptyMessage: z.string().optional(),
});

export const dataTableSchema = z.object({
  caption: z.string().optional(),
  columns: z
    .array(
      z.object({
        key: z.string().min(1),
        label: z.string().min(1),
        align: z.enum(['left', 'right', 'center']).optional(),
        format: valueFormatSchema.optional(),
      }),
    )
    .min(1),
  rows: z.array(
    z.record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.null()]),
    ),
  ),
  /** Rows shown before "Show all". */
  maxRows: z.number().int().min(1).optional(),
});

export const statsSchema = z.object({
  title: z.string().optional(),
  stats: z
    .array(
      z.object({
        key: z.string().min(1),
        label: z.string().min(1),
        value: z.union([z.number(), z.string()]),
        format: valueFormatSchema.optional(),
        description: z.string().optional(),
        diff: z
          .object({
            value: z.number(),
            upIsPositive: z.boolean().optional(),
            label: z.string().optional(),
          })
          .optional(),
      }),
    )
    .min(1),
});

export const chartSchema = z.object({
  title: z.string().optional(),
  kind: z.enum(['bar', 'line']).default('bar'),
  /** What the values measure, e.g. "Minutes studied". */
  valueLabel: z.string().optional(),
  format: valueFormatSchema.optional(),
  data: z
    .array(z.object({ label: z.string().min(1), value: z.number() }))
    .min(1)
    .max(60),
});

export const citationsSchema = z.object({
  title: z.string().optional(),
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        href: z.string().optional(),
        /** Where it's from, e.g. "Postgres docs". */
        source: z.string().optional(),
        /** The passage the answer relies on. */
        quote: z.string().optional(),
      }),
    )
    .min(1),
});

export const codeDiffSchema = z.object({
  title: z.string().optional(),
  filename: z.string().optional(),
  language: z.string().optional(),
  before: z.string(),
  after: z.string(),
});

export const imageGallerySchema = z.object({
  title: z.string().optional(),
  images: z
    .array(
      z.object({
        src: z.string().min(1),
        alt: z.string().min(1),
        caption: z.string().optional(),
        href: z.string().optional(),
      }),
    )
    .min(1)
    .max(24),
});

export type OptionListProps = z.input<typeof optionListSchema>;
export type OptionListResult = z.infer<typeof optionListResultSchema>;
export type TextPromptProps = z.input<typeof textPromptSchema>;
export type TextPromptResult = z.infer<typeof textPromptResultSchema>;
export type ApprovalProps = z.input<typeof approvalSchema>;
export type ApprovalResult = z.infer<typeof approvalResultSchema>;
export type QuestionFlowProps = z.input<typeof questionFlowSchema>;
export type QuestionFlowResult = z.infer<typeof questionFlowResultSchema>;
export type ValueFormat = z.infer<typeof valueFormatSchema>;
export type PlanProps = z.input<typeof planSchema>;
export type LinkListProps = z.input<typeof linkListSchema>;
export type DataTableProps = z.input<typeof dataTableSchema>;
export type StatsProps = z.input<typeof statsSchema>;
export type ChartProps = z.input<typeof chartSchema>;
export type CitationsProps = z.input<typeof citationsSchema>;
export type CodeDiffProps = z.input<typeof codeDiffSchema>;
export type ImageGalleryProps = z.input<typeof imageGallerySchema>;

/** The components a `blocks` tool may compose, with their props schemas. */
export const blockSchemas = {
  plan: planSchema,
  'link-list': linkListSchema,
  'data-table': dataTableSchema,
  stats: statsSchema,
  chart: chartSchema,
  citations: citationsSchema,
  'code-diff': codeDiffSchema,
  'image-gallery': imageGallerySchema,
} as const;
export type BlockComponent = keyof typeof blockSchemas;

/** The `blocks` input for a catalog of components: a short list of blocks,
 * each one component and its props. */
export function blocksSchema(components: readonly BlockComponent[], maxBlocks = 6) {
  const options = components.map((component) =>
    z.object({ component: z.literal(component), props: blockSchemas[component] }),
  );
  if (!options.length) throw new Error('A blocks catalog needs at least one component');
  return z.object({
    blocks: z
      .array(options.length === 1 ? options[0] : z.discriminatedUnion('component', options as never))
      .min(1)
      .max(maxBlocks),
  });
}
