import type * as z from 'zod';

/** A context key the client sent: `kind` or `kind:resourceId`. */
export interface PageContext {
  kind: string;
  resourceId?: string;
}

/** A context the client sent that fails validation; `message` is safe to show. */
export class ContextError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PageContextConfig {
  /** Kinds that name a resource, as `kind:<uuid>`. */
  resourceKinds: readonly string[];
  maxLength?: number;
}

/**
 * The page a chat is about, as a string key: `kind` for a page-less chat
 * (e.g. a résumé assistant) or `kind:<uuid>` for a resource. Use this when
 * the key format is already part of your client API; prefer
 * `defineContext` for new code.
 */
export function pageContexts({
  resourceKinds,
  maxLength = 200,
}: PageContextConfig) {
  const kinds = new Set(resourceKinds);

  /** Checks a key from the client. A resource key needs a known kind and a
   * UUID; a bare key is returned for the app to check, e.g. against its
   * agents. */
  function validate(key: unknown): { kind: string; resourceId: string | null } {
    if (typeof key !== 'string' || !key || key.length > maxLength)
      throw new ContextError('A valid chat context is required');
    const [kind, resourceId, extra] = key.split(':');
    if (resourceId === undefined) return { kind, resourceId: null };
    if (extra !== undefined || !kinds.has(kind) || !UUID.test(resourceId))
      throw new ContextError(
        'Resource chat contexts require a supported context and UUID resource ID',
      );
    return { kind, resourceId };
  }

  return { validate };
}

/** Splits a context key without checking it; for keys the server already
 * trusts. */
export function parsePageContext(key: string): PageContext {
  const [kind, resourceId] = key.includes(':') ? key.split(':') : [key];
  return { kind, resourceId };
}

export interface ContextDefinition<SENT, RESOLVED, REQUEST> {
  /** What the client may send: ids and editor state, never content. */
  schema: z.ZodType<SENT>;
  /** Keys the server sets from the request; a client value is dropped. */
  reserved?: readonly (keyof SENT & string)[];
  /** Looks up what the prompt and tools need, and checks access. Runs on the
   * server for every request. */
  resolve: (sent: SENT, request: REQUEST) => Promise<RESOLVED>;
}

/**
 * Typed page context: the client sends ids, the server validates them,
 * strips reserved keys, and resolves the rest itself, so a client can't
 * claim to be on a page it can't open or inject content into the prompt.
 */
export function defineContext<SENT, RESOLVED, REQUEST>(
  definition: ContextDefinition<SENT, RESOLVED, REQUEST>,
) {
  return {
    schema: definition.schema,
    /** Validates what the client sent and resolves it for this request. */
    async resolve(sent: unknown, request: REQUEST): Promise<RESOLVED> {
      const raw =
        sent && typeof sent === 'object' ? { ...(sent as object) } : sent;
      for (const key of definition.reserved ?? [])
        if (raw && typeof raw === 'object') delete (raw as never)[key];
      const parsed = definition.schema.safeParse(raw);
      if (!parsed.success)
        throw new ContextError('The chat context is not valid');
      return definition.resolve(parsed.data, request);
    },
  };
}
