import type * as z from 'zod';

const sealedSchemas = new WeakSet<object>();

type Def = {
  type: string;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  innerType?: z.ZodType;
  valueType?: z.ZodType;
  items?: z.ZodType[];
  rest?: z.ZodType | null;
  options?: z.ZodType[];
  in?: z.ZodType;
  getter?: () => z.ZodType;
};
const defOf = (schema: z.ZodType) => (schema as unknown as { _zod: { def: Def } })._zod.def;

/**
 * A field only server code sees. It's removed from what the model and the
 * browser get (and from the client types `nitrolus generate` writes), but
 * kept in the stored output, so `execute`, tool actions and the app's server
 * code can still read it.
 *
 * `correctIndex: sealed(z.number())`
 */
export function sealed<T extends z.ZodType>(schema: T): T {
  const copy = (schema as unknown as { clone(): T }).clone();
  sealedSchemas.add(copy);
  return copy;
}

export const isSealed = (schema: unknown): boolean =>
  !!schema && typeof schema === 'object' && sealedSchemas.has(schema);

/** Sealed itself, or an optional, nullable or defaulted sealed field. */
const isSealedField = (schema: z.ZodType): boolean =>
  isSealed(schema) || (!!defOf(schema).innerType && isSealedField(defOf(schema).innerType!));

/** The schemas `schema` wraps or contains, one level down. */
function children(schema: z.ZodType): z.ZodType[] {
  const def = defOf(schema);
  return [
    ...Object.values(def.shape ?? {}),
    ...(def.items ?? []),
    ...(def.options ?? []),
    ...[def.element, def.innerType, def.valueType, def.rest, def.in].filter(
      (child): child is z.ZodType => !!child,
    ),
  ];
}

/** Whether any field of `schema` is sealed. */
export function hasSealed(schema: z.ZodType, seen = new Set<z.ZodType>()): boolean {
  if (seen.has(schema)) return false;
  seen.add(schema);
  if (isSealed(schema)) return true;
  const def = defOf(schema);
  const lazy = def.type === 'lazy' && def.getter ? [def.getter()] : [];
  return [...children(schema), ...lazy].some((child) => hasSealed(child, seen));
}

/**
 * `value` without its sealed fields: what the model and the browser get.
 * Values that don't match the schema are returned as they are.
 */
export function withoutSealed(schema: z.ZodType, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  const def = defOf(schema);
  switch (def.type) {
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) return value;
      const result: Record<string, unknown> = {};
      for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
        const fieldSchema = def.shape?.[key];
        if (fieldSchema && isSealedField(fieldSchema)) continue;
        result[key] = fieldSchema ? withoutSealed(fieldSchema, field) : field;
      }
      return result;
    }
    case 'array':
      return Array.isArray(value) ? value.map((item) => withoutSealed(def.element!, item)) : value;
    case 'tuple':
      return Array.isArray(value)
        ? value.map((item, index) => {
            const itemSchema = def.items?.[index] ?? def.rest;
            return itemSchema ? withoutSealed(itemSchema, item) : item;
          })
        : value;
    case 'record':
      return typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>).map(([key, item]) => [
              key,
              withoutSealed(def.valueType!, item),
            ]),
          )
        : value;
    case 'union': {
      const match = def.options?.find((option) => option.safeParse(value).success);
      return match ? withoutSealed(match, value) : value;
    }
    case 'lazy':
      return def.getter ? withoutSealed(def.getter(), value) : value;
    case 'pipe':
      return def.in ? withoutSealed(def.in, value) : value;
    default:
      return def.innerType ? withoutSealed(def.innerType, value) : value;
  }
}

/** A `z.toJSONSchema` override that leaves sealed fields out. */
export function omitSealedFromJsonSchema(ctx: {
  zodSchema: unknown;
  jsonSchema: { properties?: Record<string, unknown>; required?: string[] };
}) {
  const def = (ctx.zodSchema as { _zod: { def: Def } })._zod.def;
  if (def.type !== 'object' || !def.shape) return;
  for (const [key, field] of Object.entries(def.shape)) {
    if (!isSealedField(field)) continue;
    delete ctx.jsonSchema.properties?.[key];
    if (ctx.jsonSchema.required)
      ctx.jsonSchema.required = ctx.jsonSchema.required.filter((name) => name !== key);
  }
}
