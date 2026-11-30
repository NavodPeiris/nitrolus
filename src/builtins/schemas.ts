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

/** An option of a single- or multi-choice question. */
const questionOptionSchema = z.object({
  value: z.string().describe('Stable identifier for this option'),
  label: z.string().describe('Text shown to the user'),
});
/** Where a question sits among the ones asked together. */
const questionPosition = {
  index: z.number().int().min(1).describe('1-based position of this question within its sequence'),
  total: z.number().int().min(1).describe('Total number of questions in the sequence'),
};

/** One question with exactly one answer to pick. */
export const singleChoiceQuestionSchema = z.object({
  question: z.string().describe('The question text'),
  options: z.array(questionOptionSchema).min(2).describe('The selectable options'),
  ...questionPosition,
});
/** The picked option's value, or null when skipped. */
export const singleChoiceResultSchema = z.object({ value: z.string().nullable() });

/** One question with one or more answers to pick. */
export const multiChoiceQuestionSchema = singleChoiceQuestionSchema;
/** The picked options' values, or null when skipped. */
export const multiChoiceResultSchema = z.object({ values: z.array(z.string()).nullable() });

/** One question answered in the user's own words. */
export const textInputQuestionSchema = z.object({
  question: z.string().describe('The question text'),
  ...questionPosition,
  placeholder: z.string().optional().describe('Optional placeholder text shown in the answer field'),
});
/** The answer, or null when skipped. */
export const textInputResultSchema = z.object({ text: z.string().nullable() });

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

/** Limits of a walkthrough: short code, a few steps, small tables. */
export const WALKTHROUGH_LIMITS = { codeLines: 30, steps: 8, columns: 6, rows: 8 } as const;

const walkthroughCellSchema = z.union([z.string(), z.number()]).nullable();

/** A step-by-step run of a short piece of data code (SQL, pandas, R...):
 * the lines each step runs, and the data after it. */
export const walkthroughSchema = z.object({
  title: z.string().min(1).describe('What the code does, e.g. "Top customers by revenue"'),
  language: z.string().min(1).describe('The code\'s language, e.g. sql, python or r'),
  code: z.string().min(1).describe(`The code, at most ${WALKTHROUGH_LIMITS.codeLines} lines, one clause or operation per line`),
  steps: z
    .array(
      z.object({
        fromLine: z.number().int().describe('First line (1-based) of the code that runs in this step'),
        toLine: z.number().int().describe('Last line of it'),
        label: z.string().min(1).describe('The step in a few words, e.g. "WHERE amount > 100"'),
        note: z.string().min(1).describe('What happens to the data, in one short sentence'),
        columns: z
          .array(z.string())
          .min(1)
          .max(WALKTHROUGH_LIMITS.columns)
          .describe('The data after this step: every column the real result has, in its order'),
        rows: z
          .array(
            z.object({
              cells: z.array(walkthroughCellSchema).describe('One value per column, in column order'),
              highlight: z.boolean().optional().describe('True for rows this step changed or added'),
            }),
          )
          .max(WALKTHROUGH_LIMITS.rows)
          .describe('The data after this step'),
      }),
    )
    .min(2)
    .max(WALKTHROUGH_LIMITS.steps),
});
export type Walkthrough = z.infer<typeof walkthroughSchema>;

/** What a walkthrough tool returns: the walkthrough to play, or why it was
 * sent back to the model. */
export const walkthroughResultSchema = z.union([
  walkthroughSchema.extend({ success: z.literal(true) }),
  z.object({ success: z.literal(false), message: z.string() }),
]);

/** What's wrong with a walkthrough the schema can't see: line ranges
 * outside the code, rows that don't have one value per column. */
export function walkthroughProblem({ code, steps }: Walkthrough): string | undefined {
  const lineCount = code.replace(/\n+$/, '').split('\n').length;
  if (lineCount > WALKTHROUGH_LIMITS.codeLines) return `The code has ${lineCount} lines; keep it to ${WALKTHROUGH_LIMITS.codeLines}.`;
  for (const [index, step] of steps.entries()) {
    const n = index + 1;
    if (step.fromLine < 1 || step.toLine < step.fromLine || step.toLine > lineCount)
      return `Step ${n} runs lines ${step.fromLine}-${step.toLine}, but the code has lines 1-${lineCount}.`;
    const bad = step.rows.findIndex((row) => row.cells.length !== step.columns.length);
    if (bad !== -1) return `Step ${n}, row ${bad + 1} has ${step.rows[bad]!.cells.length} values for ${step.columns.length} columns.`;
  }
  return undefined;
}
