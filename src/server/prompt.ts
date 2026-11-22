import Handlebars from 'handlebars';

/**
 * Fills a prompt template with `data` (Handlebars). Placeholders left
 * dangling by an editor, like `{{lesson.}}`, are removed first.
 */
export function renderPromptTemplate(
  template: string,
  data: Record<string, unknown>,
): string {
  let compiled = compiledTemplates.get(template);
  if (!compiled) {
    const cleaned = template.replace(/{{{?\s*[\w.]+\.\s*}?}}/g, '');
    compiled = Handlebars.compile(cleaned);
    if (compiledTemplates.size >= 500) compiledTemplates.delete(compiledTemplates.keys().next().value!);
    compiledTemplates.set(template, compiled);
  }
  return compiled(data);
}

/** Compiled templates by source, so agents' prompts compile once. */
const compiledTemplates = new Map<string, HandlebarsTemplateDelegate>();

/** For each allowed field, its longest length. Nested objects list their
 * own fields. */
export type FieldLimits = { [field: string]: number | FieldLimits };

/**
 * Keeps only the `allowed` string fields of client-sent data, cut to their
 * limits. Use it on anything the client sends that reaches a prompt:
 * unknown keys and non-strings never reach the template.
 */
export function pickFields(
  data: unknown,
  allowed: FieldLimits,
): Record<string, unknown> {
  const raw = (data && typeof data === 'object' ? data : {}) as Record<
    string,
    unknown
  >;
  return Object.fromEntries(
    Object.entries(allowed).map(([field, limit]) => [
      field,
      typeof limit === 'number'
        ? typeof raw[field] === 'string'
          ? (raw[field] as string).slice(0, limit)
          : undefined
        : pickFields(raw[field], limit),
    ]),
  );
}
