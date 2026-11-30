import type * as z from 'zod';

const sealedSchemas = new WeakSet<object>();
const ticketSchemas = new WeakSet<object>();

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
 *
 * With `ticket`, the model gets a ticket in its place (`sealed:...`) that it
 * can hand to another tool: a tool whose input field is also
 * `sealed(z.string(), { ticket: true })` gets the real value, swapped in on
 * the server, and only for tickets from the same conversation. The browser
 * gets neither. E.g. a card number found by one tool and charged by another.
 */
export function sealed<T extends z.ZodType>(schema: T, { ticket = false }: { ticket?: boolean } = {}): T {
  const described = (schema as unknown as { description?: string }).description;
  const copy = ticket
    ? (schema as unknown as { describe(text: string): T }).describe(
        described ?? 'A sealed ticket (sealed:...) from an earlier tool result. Pass it on as it is.',
      )
    : (schema as unknown as { clone(): T }).clone();
  sealedSchemas.add(copy);
  if (ticket) ticketSchemas.add(copy);
  return copy;
}

/** Whether a sealed field travels as a ticket. */
const isTicketField = (schema: z.ZodType): boolean =>
  ticketSchemas.has(schema) || (!!defOf(schema).innerType && isTicketField(defOf(schema).innerType!));

/** Whether any field of `schema` travels as a ticket. */
export function hasTickets(schema: z.ZodType, seen = new Set<z.ZodType>()): boolean {
  if (seen.has(schema)) return false;
  seen.add(schema);
  if (ticketSchemas.has(schema)) return true;
  const def = defOf(schema);
  const lazy = def.type === 'lazy' && def.getter ? [def.getter()] : [];
  return [...children(schema), ...lazy].some((child) => hasTickets(child, seen));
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

/** What to do with a sealed field's value: drop it, or put this in its place. */
type OnSealed = (field: z.ZodType, value: unknown) => { drop: true } | { value: unknown };

/** `value` with each sealed field handled by `onSealed`, following the schema. */
function mapSealed(schema: z.ZodType, value: unknown, onSealed: OnSealed): unknown {
  if (value === null || value === undefined) return value;
  const def = defOf(schema);
  const map = (inner: z.ZodType, item: unknown) => mapSealed(inner, item, onSealed);
  switch (def.type) {
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) return value;
      const result: Record<string, unknown> = {};
      for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
        const fieldSchema = def.shape?.[key];
        if (fieldSchema && isSealedField(fieldSchema)) {
          const handled = onSealed(fieldSchema, field);
          if ('value' in handled) result[key] = handled.value;
          continue;
        }
        result[key] = fieldSchema ? map(fieldSchema, field) : field;
      }
      return result;
    }
    case 'array':
      return Array.isArray(value) ? value.map((item) => map(def.element!, item)) : value;
    case 'tuple':
      return Array.isArray(value)
        ? value.map((item, index) => {
            const itemSchema = def.items?.[index] ?? def.rest;
            return itemSchema ? map(itemSchema, item) : item;
          })
        : value;
    case 'record':
      return typeof value === 'object'
        ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, map(def.valueType!, item)]))
        : value;
    case 'union': {
      const match = def.options?.find((option) => option.safeParse(value).success);
      return match ? map(match, value) : value;
    }
    case 'lazy':
      return def.getter ? map(def.getter(), value) : value;
    case 'pipe':
      return def.in ? map(def.in, value) : value;
    default:
      return def.innerType ? map(def.innerType, value) : value;
  }
}

/**
 * `value` without its sealed fields: what the model and the browser get.
 * With `ticket`, ticket fields (`sealed(..., { ticket: true })`) get a
 * ticket in their place instead: what the model gets. Values that don't
 * match the schema are returned as they are.
 */
export function withoutSealed(schema: z.ZodType, value: unknown, ticket?: (value: unknown) => string): unknown {
  return mapSealed(schema, value, (field, sealedValue) =>
    ticket && isTicketField(field) ? { value: ticket(sealedValue) } : { drop: true },
  );
}

/** Adds each ticket field's ticket and value in `value` to `into`. */
export function collectTickets(schema: z.ZodType, value: unknown, ticket: (value: unknown) => string, into: Map<string, unknown>) {
  mapSealed(schema, value, (field, sealedValue) => {
    if (isTicketField(field) && sealedValue !== undefined) into.set(ticket(sealedValue), sealedValue);
    return { value: sealedValue };
  });
}

/** `input` with each ticket field's ticket swapped for its value; `open`
 * throws for a ticket it doesn't know. */
export function openTickets(schema: z.ZodType, input: unknown, open: (ticket: string) => unknown): unknown {
  return mapSealed(schema, input, (field, sent) =>
    isTicketField(field) && typeof sent === 'string' ? { value: open(sent) } : { value: sent },
  );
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
