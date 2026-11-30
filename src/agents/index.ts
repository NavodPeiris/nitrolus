import * as z from 'zod';
import { renderPromptTemplate } from '../server/prompt.js';
import type { PostgresQuery } from '../server/postgres.js';

/** An agent as an admin edits it: its prompt, model and tools, and the
 * pages it serves. */
export const agentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  /** Page kinds this agent serves, e.g. `['lesson', 'question']`. Empty for
   * a general agent. */
  contexts: z.array(z.string()).default([]),
  /** The agent used for its contexts when several match. */
  isDefault: z.boolean().default(false),
  /** A model id the app resolves (e.g. through a provider registry). */
  model: z.string().optional(),
  /** The system prompt, as a Handlebars template filled per turn. */
  system: z.string().min(1),
  /** A second template appended to the system prompt, filled with data the
   * client sends (e.g. the text the user selected). */
  additionalPrompt: z.string().optional(),
  /** Tools this agent may use, by name; all when omitted. */
  tools: z.array(z.string()).optional(),
  /** Free-form settings the app reads (temperature, effort, labels). */
  settings: z.record(z.string(), z.unknown()).default({}),
  enabled: z.boolean().default(true),
  updatedAt: z.string().optional(),
});

export type Agent = z.output<typeof agentSchema>;
export type AgentInput = z.input<typeof agentSchema>;

export interface AgentStore {
  list(): Promise<Agent[]>;
  get(id: string): Promise<Agent | undefined>;
  save(agent: Agent): Promise<Agent>;
  delete(id: string): Promise<boolean>;
}

export function memoryAgentStore(initial: AgentInput[] = []): AgentStore {
  const agents = new Map(initial.map((agent) => {
    const parsed = agentSchema.parse({ updatedAt: new Date(0).toISOString(), ...agent });
    return [parsed.id, parsed] as const;
  }));
  return {
    async list() {
      return [...agents.values()].map((agent) => structuredClone(agent));
    },
    async get(id) {
      const agent = agents.get(id);
      return agent && structuredClone(agent);
    },
    async save(agent) {
      const saved = { ...agent, updatedAt: new Date().toISOString() };
      agents.set(agent.id, structuredClone(saved));
      return saved;
    },
    async delete(id) {
      return agents.delete(id);
    },
  };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

export function postgresAgentSchema(table = 'nitrolus_agents') {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  return `create table if not exists ${table} (
  id text primary key,
  config jsonb not null,
  updated_at timestamptz not null default now()
);`;
}

export function postgresAgentStore(db: PostgresQuery, { table = 'nitrolus_agents' } = {}): AgentStore {
  if (!IDENTIFIER.test(table)) throw new Error(`"${table}" isn't a valid table name`);
  const toAgent = (row: { config: unknown; updated_at: Date | string }) =>
    agentSchema.parse({
      ...(typeof row.config === 'string' ? JSON.parse(row.config) : (row.config as object)),
      updatedAt: new Date(row.updated_at).toISOString(),
    });
  return {
    async list() {
      const { rows } = await db.query(`select config, updated_at from ${table} order by updated_at desc`);
      return rows.map(toAgent);
    },
    async get(id) {
      const { rows } = await db.query(`select config, updated_at from ${table} where id = $1`, [id]);
      return rows[0] && toAgent(rows[0]);
    },
    async save(agent) {
      const { updatedAt: _, ...config } = agent;
      const { rows } = await db.query(
        `insert into ${table} (id, config) values ($1, $2::jsonb)
         on conflict (id) do update set config = excluded.config, updated_at = now()
         returning config, updated_at`,
        [agent.id, JSON.stringify(config)],
      );
      return toAgent(rows[0]);
    },
    async delete(id) {
      const { rows } = await db.query(`delete from ${table} where id = $1 returning id`, [id]);
      return rows.length > 0;
    },
  };
}

/** The variables a template uses, e.g. `{{page.title}}` → `page.title`. */
export function templateVariables(template: string): string[] {
  const found = new Set<string>();
  for (const match of template.matchAll(/\{\{\{?\s*(?:#(?:if|unless|each|with)\s+)?([A-Za-z_][\w.]*)\s*\}?\}\}/g))
    if (!['else', 'this'].includes(match[1])) found.add(match[1]);
  return [...found];
}

const readPath = (data: unknown, path: string) =>
  path.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), data);

/**
 * Agents kept in a store and picked per page: the enabled agent marked
 * default for the page kind, else the most recently updated one serving it,
 * else the default general agent. Lookups are cached for `cacheMs`; saving
 * through the registry clears the cache.
 */
export function agentRegistry({
  store,
  cacheMs = 30_000,
  promptCacheMs = 60 * 60_000,
}: {
  store: AgentStore;
  /** How long the agent list is cached. */
  cacheMs?: number;
  /** How long `promptFor` keeps a rendered prompt per page. */
  promptCacheMs?: number;
}) {
  let cached: { at: number; agents: Agent[] } | undefined;
  const prompts = new Map<string, { at: number; agentId: string; system: string }>();
  const all = async () => {
    if (!cached || Date.now() - cached.at > cacheMs) cached = { at: Date.now(), agents: await store.list() };
    return cached.agents;
  };
  const pick = (candidates: Agent[]) =>
    candidates.find((agent) => agent.isDefault) ??
    [...candidates].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0];

  return {
    /** The agent for a page kind (or the general agent). */
    async forContext(kind?: string): Promise<Agent | undefined> {
      const agents = (await all()).filter((agent) => agent.enabled);
      const matching = kind ? agents.filter((agent) => agent.contexts.includes(kind)) : [];
      return pick(matching) ?? pick(agents.filter((agent) => !agent.contexts.length));
    },

    async get(id: string) {
      return (await all()).find((agent) => agent.id === id);
    },

    /** The agent's system prompt for one turn, plus its additional prompt
     * filled with `additional` data when both exist. */
    render(agent: Agent, data: Record<string, unknown>, additional?: Record<string, unknown>): string {
      const system = renderPromptTemplate(agent.system, data);
      return agent.additionalPrompt && additional
        ? `${system}

${renderPromptTemplate(agent.additionalPrompt, additional)}`
        : system;
    },

    /**
     * The agent and rendered system prompt for a page, cached by `key` (e.g.
     * `lesson:<id>`) so the page's data is loaded and rendered once per
     * `promptCacheMs`. `load` fetches the template data on a miss. Saving
     * or removing an agent clears the cache; `invalidate(key)` clears one
     * page (e.g. when its content changes).
     */
    async promptFor(kind: string | undefined, key: string, load: () => Promise<Record<string, unknown>>) {
      const agent = await this.forContext(kind);
      if (!agent) return undefined;
      const hit = prompts.get(key);
      if (hit && hit.agentId === agent.id && Date.now() - hit.at < promptCacheMs) return { agent, system: hit.system };
      const system = this.render(agent, await load());
      if (prompts.size >= 5000) prompts.delete(prompts.keys().next().value!);
      prompts.set(key, { at: Date.now(), agentId: agent.id, system });
      return { agent, system };
    },

    invalidate(key?: string) {
      if (key) prompts.delete(key);
      else prompts.clear();
    },

    /** For an admin editing an agent: the rendered prompt with sample data,
     * and the variables the template uses that the data doesn't have. */
    preview(agent: AgentInput, data: Record<string, unknown>) {
      const parsed = agentSchema.parse(agent);
      const variables = templateVariables(parsed.system);
      return {
        system: renderPromptTemplate(parsed.system, data),
        variables,
        missing: variables.filter((name) => readPath(data, name) === undefined),
      };
    },

    async save(agent: AgentInput) {
      const saved = await store.save(agentSchema.parse(agent));
      cached = undefined;
      prompts.clear();
      return saved;
    },

    async remove(id: string) {
      const removed = await store.delete(id);
      cached = undefined;
      prompts.clear();
      return removed;
    },

    list: all,
    clearCache() {
      cached = undefined;
    },
  };
}

export type AgentRegistry = ReturnType<typeof agentRegistry>;

/**
 * Admin routes for agents, as one Fetch handler: `GET /` lists, `GET /:id`
 * reads, `PUT /:id` saves, `DELETE /:id` removes, `POST /preview` renders
 * a draft with sample data. `authorize` decides who may use them.
 */
export function agentAdminHandler(registry: AgentRegistry, { authorize }: { authorize: (request: Request) => Promise<boolean> }) {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return async (request: Request): Promise<Response> => {
    if (!(await authorize(request))) return json(403, { error: 'Not allowed' });
    const segments = new URL(request.url).pathname.replace(/\/+$/, '').split('/');
    const last = decodeURIComponent(segments.at(-1) ?? '');
    try {
      if (request.method === 'POST' && last === 'preview') {
        const { agent, data } = (await request.json()) as { agent: AgentInput; data?: Record<string, unknown> };
        return json(200, registry.preview(agent, data ?? {}));
      }
      if (request.method === 'GET' && (last === 'agents' || last === '')) return json(200, { agents: await registry.list() });
      if (request.method === 'GET') {
        const agent = await registry.get(last);
        return agent ? json(200, agent) : json(404, { error: 'No such agent' });
      }
      if (request.method === 'PUT') {
        const body = (await request.json()) as AgentInput;
        if (body.id && body.id !== last) return json(400, { error: 'The id in the path and the body differ' });
        return json(200, await registry.save({ ...body, id: last }));
      }
      if (request.method === 'DELETE')
        return (await registry.remove(last)) ? new Response(null, { status: 204 }) : json(404, { error: 'No such agent' });
      return json(405, { error: `${request.method} is not allowed here` });
    } catch (error) {
      if (error instanceof z.ZodError) return json(400, { error: error.issues[0]?.message ?? 'Invalid agent' });
      if (error instanceof SyntaxError) return json(400, { error: 'The body must be JSON' });
      throw error;
    }
  };
}
export { helperAgent, type HelperOptions, type HelperOutput } from './helper.js';
