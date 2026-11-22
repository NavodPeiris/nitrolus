import * as z from 'zod';
import { defineTool } from '../core/tool.js';
import type { PostgresQuery } from '../server/postgres.js';

/**
 * Merges `patch` into `base` the JSON Merge Patch way (RFC 7386): objects
 * merge key by key, `null` deletes a key, anything else (arrays included)
 * replaces. Returns a new value; neither input changes.
 */
export function mergePatch<T>(base: T, patch: unknown): T {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch as T;
  const result: Record<string, unknown> =
    base && typeof base === 'object' && !Array.isArray(base) ? { ...(base as Record<string, unknown>) } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) delete result[key];
    else result[key] = mergePatch(result[key], value);
  }
  return result as T;
}

/** A field-preserving object merge that can treat empty strings and arrays
 * as key deletion. This is useful for application memory schemas whose
 * patch contract clears fields instead of replacing objects with empty ones. */
export function mergeMemoryFields<T extends object>(
  current: T,
  patch: T | undefined,
  clearEmpty = false,
): T {
  if (!patch) return current;
  const merged: Record<string, unknown> = {
    ...(current as Record<string, unknown>),
  };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null) continue;
    const isEmpty =
      clearEmpty &&
      ((typeof value === 'string' && value.trim() === '') ||
        (Array.isArray(value) && value.length === 0));
    if (isEmpty) delete merged[key];
    else if (
      clearEmpty &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      merged[key] &&
      typeof merged[key] === 'object' &&
      !Array.isArray(merged[key])
    ) {
      merged[key] = mergeMemoryFields(
        merged[key] as T,
        value as T,
        clearEmpty,
      );
    } else {
      merged[key] = value;
    }
  }
  return merged as T;
}

type Def = { type: string; shape?: Record<string, z.ZodType>; innerType?: z.ZodType };
const defOf = (schema: z.ZodType) => (schema as unknown as { _zod: { def: Def } })._zod.def;

/** The schema of a patch for `schema`: every field optional, `null` to
 * delete it, nested objects patchable the same way. */
export function patchSchema(schema: z.ZodType): z.ZodType {
  let node = schema;
  while (['optional', 'nullable', 'default'].includes(defOf(node).type) && defOf(node).innerType) node = defOf(node).innerType!;
  const def = defOf(node);
  if (def.type !== 'object' || !def.shape) return node.nullable().optional();
  return z
    .object(Object.fromEntries(Object.entries(def.shape).map(([key, field]) => [key, patchSchema(field)])))
    .nullable()
    .optional();
}

/** Where memories live, one document per owner. */
export interface MemoryStore {
  get(ownerId: string): Promise<{ data: unknown; version: number } | undefined>;
  /** Saves `data` if the stored version is still `expectedVersion` (0 for
   * none); returns false when someone saved in between. */
  put(ownerId: string, data: unknown, expectedVersion: number): Promise<boolean>;
  delete(ownerId: string): Promise<void>;
}

export function memoryMemoryStore(): MemoryStore {
  const rows = new Map<string, { data: unknown; version: number }>();
  return {
    async get(ownerId) {
      const row = rows.get(ownerId);
      return row && structuredClone(row);
    },
    async put(ownerId, data, expectedVersion) {
      if ((rows.get(ownerId)?.version ?? 0) !== expectedVersion) return false;
      rows.set(ownerId, { data: structuredClone(data), version: expectedVersion + 1 });
      return true;
    },
    async delete(ownerId) {
      rows.delete(ownerId);
    },
  };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

export function postgresMemorySchema(table = 'nitrolus_memory') {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  return `create table if not exists ${table} (
  owner_id text primary key,
  data jsonb not null,
  version integer not null,
  updated_at timestamptz not null default now()
);`;
}

/** Memories in Postgres. Concurrent updates retry on the version, so two
 * turns writing at once both land. */
export function postgresMemoryStore(db: PostgresQuery, { table = 'nitrolus_memory' } = {}): MemoryStore {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  return {
    async get(ownerId) {
      const { rows } = await db.query(`select data, version from ${table} where owner_id = $1`, [ownerId]);
      if (!rows[0]) return undefined;
      return { data: typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data, version: Number(rows[0].version) };
    },
    async put(ownerId, data, expectedVersion) {
      const { rows } =
        expectedVersion === 0
          ? await db.query(
              `insert into ${table} (owner_id, data, version) values ($1, $2::jsonb, 1) on conflict (owner_id) do nothing returning owner_id`,
              [ownerId, JSON.stringify(data)],
            )
          : await db.query(
              `update ${table} set data = $2::jsonb, version = version + 1, updated_at = now() where owner_id = $1 and version = $3 returning owner_id`,
              [ownerId, JSON.stringify(data), expectedVersion],
            );
      return rows.length > 0;
    },
    async delete(ownerId) {
      await db.query(`delete from ${table} where owner_id = $1`, [ownerId]);
    },
  };
}

export interface MemoryNote {
  id: string;
  kind: string;
  text: string;
  createdAt: string;
}

export interface MemoryNoteUpdateOptions {
  max?: number;
  today?: () => string;
  createId?: () => string;
  /** Keep the first note for a text (AB-style) or replace it (the default
   * behavior of generic Nitrolus memory). */
  duplicate?: 'keep-first' | 'replace';
}

/** Applies forget/add/cap operations to a capped note list. */
export function updateMemoryNotes<T extends MemoryNote>(
  current: T[],
  change: Pick<MemoryChange, 'addNotes' | 'forgetNotes'>,
  options: MemoryNoteUpdateOptions = {},
): T[] {
  const forgotten = new Set(change.forgetNotes ?? []);
  let notes: MemoryNote[] = current.filter((note) => !forgotten.has(note.id));
  const known = new Set(notes.map((note) => note.text.trim().toLowerCase()));
  for (const note of change.addNotes ?? []) {
    const text = note.text.trim();
    if (!text) continue;
    const normalized = text.toLowerCase();
    if (options.duplicate === 'keep-first' && known.has(normalized)) continue;
    if (options.duplicate !== 'keep-first') {
      notes = notes.filter((existing) => existing.text.trim().toLowerCase() !== normalized);
    }
    known.add(normalized);
    notes.push({
      id: (options.createId ?? noteId)(),
      kind: note.kind,
      text,
      createdAt: (options.today ?? (() => new Date().toISOString()))(),
    });
  }
  return notes.slice(-(options.max ?? 30)) as T[];
}

export interface MemoryOptions<T> {
  /** What may be remembered. Keep it small and named: the model sees it. */
  schema: z.ZodType<T>;
  store: MemoryStore;
  /** Largest stored memory, as JSON characters. Default 8,000. */
  maxChars?: number;
  /** A capped list of short notes besides the fields: struggles,
   * milestones, facts. The model adds notes and forgets them by id. */
  notes?: { kinds: readonly [string, ...string[]]; max?: number; maxText?: number };
  /** How memory reads in the prompt. Default: a short tagged block. */
  render?: (memory: Partial<T>, notes: MemoryNote[]) => string;
}

export class MemoryError extends Error {}

type Stored<T> = { fields: Partial<T>; notes: MemoryNote[] };

export interface MemoryChange {
  /** A merge patch for the fields: `null` forgets a field. */
  changes?: unknown;
  addNotes?: { kind: string; text: string }[];
  /** Note ids to forget. */
  forgetNotes?: string[];
}

const noteId = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');

/**
 * Working memory defined by a schema, kept per owner (a user) across all
 * their threads. The model updates it with the `remember` tool using merge
 * patches (`null` forgets a field) and, optionally, a capped list of notes;
 * code can update it directly. Updates are checked against the schema and
 * size limit, and retried on concurrent writes.
 */
export function defineMemory<T>(options: MemoryOptions<T>) {
  const maxChars = options.maxChars ?? 8000;
  const maxNotes = options.notes?.max ?? 30;
  const maxText = options.notes?.maxText ?? 200;
  const patch = patchSchema(options.schema);

  const unpack = (data: unknown): Stored<T> => {
    const value = (data ?? {}) as Partial<Stored<T>>;
    return { fields: (value.fields ?? {}) as Partial<T>, notes: value.notes ?? [] };
  };

  async function load(ownerId: string) {
    return unpack((await options.store.get(ownerId))?.data);
  }

  async function update(ownerId: string, change: MemoryChange): Promise<Stored<T>> {
    const checked = patch.safeParse(change.changes ?? {});
    if (!checked.success) throw new MemoryError(`That memory update isn't valid: ${checked.error.issues[0]?.message}`);
    if (change.addNotes?.length && !options.notes) throw new MemoryError('This memory has no notes.');
    for (const note of change.addNotes ?? []) {
      if (!options.notes!.kinds.includes(note.kind)) throw new MemoryError(`Notes can be ${options.notes!.kinds.join(', ')}, not ${note.kind}`);
      if (note.text.trim().length < 3 || note.text.length > maxText) throw new MemoryError(`A note must be 3–${maxText} characters.`);
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await options.store.get(ownerId);
      const before = unpack(current?.data);
      const fields = mergePatch(before.fields, checked.data ?? {});
      const valid = (options.schema as z.ZodType).safeParse(fields);
      if (!valid.success) throw new MemoryError(`Memory would become invalid: ${valid.error.issues[0]?.message}`);
      const notes = updateMemoryNotes(before.notes, change, { max: maxNotes });
      const next: Stored<T> = { fields: valid.data as Partial<T>, notes };
      if (JSON.stringify(next).length > maxChars) throw new MemoryError('Memory is full. Forget something first.');
      if (await options.store.put(ownerId, next, current?.version ?? 0)) return next;
    }
    throw new MemoryError('Memory is busy. Try again.');
  }

  const render =
    options.render ??
    ((fields: Partial<T>, notes: MemoryNote[]) => {
      if (!Object.keys(fields as object).length && !notes.length)
        return 'You know nothing about the user from earlier conversations yet. Save lasting facts with the remember tool.';
      const lines = [
        '<memory>',
        `Known about the user from earlier conversations (use it quietly; update it with the remember tool): ${JSON.stringify(fields)}`,
        ...notes.map((note) => `- [${note.id}] ${note.kind}: ${note.text}`),
        '</memory>',
      ];
      return lines.join('\n');
    });

  const changeSchema = z.object({
    changes: (patch as z.ZodType<Record<string, unknown>>).describe('Only the fields that changed; null forgets a field'),
    ...(options.notes && {
      addNotes: z
        .array(z.object({ kind: z.enum(options.notes.kinds as [string, ...string[]]), text: z.string().min(3).max(maxText) }))
        .optional(),
      forgetNotes: z.array(z.string()).optional().describe('Ids of notes to forget'),
    }),
  });

  return {
    /** The remembered fields. */
    read: async (ownerId: string) => (await load(ownerId)).fields,
    notes: async (ownerId: string) => (await load(ownerId)).notes,
    update,
    forget: (ownerId: string) => options.store.delete(ownerId),
    /** The memory as prompt text, or empty text if it can't be loaded (a
     * turn never fails because memory did). Put it in the messages (or a
     * mid-conversation system message) rather than the system prompt, so
     * the cached prefix doesn't change when memory does. */
    prompt: async (ownerId: string) => {
      try {
        const { fields, notes } = await load(ownerId);
        return render(fields, notes);
      } catch {
        return '';
      }
    },
    patchSchema: patch,
    /**
     * The `remember` tool. Its context needs `ownerId`. Leave it out of an
     * agent's tools to give that agent read-only memory (just `prompt`).
     */
    tool: (name = 'remember', description?: string) =>
      defineTool({
        name,
        description:
          description ??
          'Saves lasting facts about the user for future conversations: goals, preferences, level, background. Send only what changed; set a field to null to forget it. Not for details of this conversation only.',
        input: changeSchema as z.ZodType<MemoryChange>,
        output: z.object({ saved: z.boolean(), error: z.string().optional() }),
        annotations: { idempotent: true },
        ui: { kind: 'activity', labels: { pending: 'Remembering…', done: 'Remembered', failed: "Couldn't remember that" } },
        execute: async (change, { ownerId }: { ownerId: string }) => {
          try {
            await update(ownerId, change);
            return { saved: true };
          } catch (error) {
            if (error instanceof MemoryError) return { saved: false, error: error.message };
            throw error;
          }
        },
      }),
  };
}
