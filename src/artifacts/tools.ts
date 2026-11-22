import type { LanguageModel, LanguageModelUsage } from "ai";
import * as z from "zod";
import { defineTool } from "../core/tool.js";
import {
  ArtifactInputLimitError,
  ArtifactOutputLimitError,
  ArtifactTimeoutError,
  generateArtifact,
  type ArtifactFailure,
  type GenerateArtifactOptions,
} from "./generate.js";
import { ArtifactValidationError, dataFromPrepared, templateIdFromRuntime, type ArtifactRuntime } from "./runtime.js";
import { ArtifactConflictError, ArtifactNotFoundError, type ArtifactStore } from "./store.js";
import type { ArtifactFormat } from "./format.js";
import type { ArtifactTemplate } from "./templates.js";

/** Per-turn state: artifact calls run one at a time, and after too many
 * failures the rest are refused. The app can read it to refund a turn that
 * only produced failed artifacts. */
export interface ArtifactTurn {
  attempted: number;
  succeeded: number;
  failures: number;
  queue: Promise<unknown>;
}

export const artifactTurn = (): ArtifactTurn => ({ attempted: 0, succeeded: 0, failures: 0, queue: Promise.resolve() });
export const DEFAULT_MAX_FAILED_ARTIFACT_CALLS = 2;

/** Runs calls sequentially, refusing work after the failure budget is used.
 * A model step can request several calls at once, and withdrawing the tools
 * only affects the next step, so each queued call re-checks the count. */
export async function serializeArtifactCall<Result extends { success: boolean }>(
  turn: ArtifactTurn,
  work: () => Promise<Result & { replay?: true }>,
  refuse: () => Result,
  maxFailedCalls = DEFAULT_MAX_FAILED_ARTIFACT_CALLS,
): Promise<Result> {
  const next = turn.queue.then(async () => {
    if (turn.failures >= maxFailedCalls) return refuse();
    try {
      const { replay, ...result } = await work();
      if (!replay) {
        turn.attempted++;
        if (result.success) turn.succeeded++;
        else turn.failures++;
      }
      return result as Result;
    } catch (error) {
      turn.attempted++;
      turn.failures++;
      throw error;
    }
  });
  turn.queue = next.catch(() => undefined);
  return next;
}

/** What artifact tools need in their context. */
export interface ArtifactToolContext {
  ownerId: string;
  threadId: string;
  artifactTurn: ArtifactTurn;
  /** Context the page should reflect, e.g. the chat's system prompt. */
  context?: string;
  /** Recent conversation, oldest first. */
  conversation?: GenerateArtifactOptions["conversation"];
}

export type ArtifactToolFailure = ArtifactFailure | "stale-revision" | "conflict" | "not-found" | "turn-limit";

export type ArtifactToolOutput =
  | { success: true; artifactId: string; revision: number; name: string }
  | { success: false; failure: ArtifactToolFailure; message: string };

/** The part of `ArtifactStore` the tools use. */
export type ArtifactToolStore = Pick<ArtifactStore, "findOperation" | "create" | "revise" | "get" | "content">;

/** One generation, for `generation`: what is being made and for whom. */
export interface ArtifactCall<CTX> {
  ctx: CTX;
  kind: string;
  template?: ArtifactTemplate<any>;
  size?: string;
  name: string;
  request: string;
  operationId: string;
}

export interface ArtifactToolsOptions<CTX extends ArtifactToolContext = ArtifactToolContext> {
  store: ArtifactToolStore;
  runtime: ArtifactRuntime;
  model: LanguageModel;
  templates?: ArtifactTemplate<any>[];
  /** Write `custom` pages in this format (e.g. `openuiFormat(...)` from
   * `nitrolus/openui`) instead of HTML. `html` then stays available for
   * bespoke visuals the format can't compose. */
  format?: ArtifactFormat;
  /** What `custom` means, for the model choosing a kind. */
  customDescription?: string;
  /** Sizes the model may pick, with the scope each sends to the generator.
   * Adds a `size` input; `defaultSize` applies to new custom and html pages. */
  sizes?: Record<string, string>;
  defaultSize?: string;
  /** Provider options per attempt (1 is the first), e.g. no reasoning on
   * the first try unless `needsCalculation(name + request)`. */
  providerOptions?: (
    attempt: number,
    request: { name: string; request: string; kind: string; size?: string },
  ) => Record<string, Record<string, unknown>> | undefined;
  /** Product guidance for every page. */
  instructions?: string;
  /** Per call: more generation options (your model, `callModel`, `prompt`,
   * `system`, page data...), resolved when the call runs. */
  generation?: (call: ArtifactCall<CTX>) => Partial<GenerateArtifactOptions> | Promise<Partial<GenerateArtifactOptions>>;
  /** Failed calls per turn before the rest are refused. Default 2. */
  maxFailedCalls?: number;
  /** Budgets and limits passed to `generateArtifact`. */
  limits?: Pick<GenerateArtifactOptions, "maxOutputTokens" | "timeoutMs" | "maxInputBytes" | "maxConversationBytes">;
  onUsage?: (usage: LanguageModelUsage, context: CTX) => void;
  /** Each call's result as it runs, e.g. to decide a refund from executions. */
  onExecution?: (toolCallId: string, execution: Promise<ArtifactToolOutput>, context: CTX) => void;
  /** Your own failure messages for the model. */
  messages?: Partial<Record<ArtifactToolFailure, string>>;
  /** Your own failure kinds for errors your store or hooks throw. */
  classifyError?: (error: unknown) => ArtifactToolFailure | undefined;
  /** Your own tool and field descriptions. */
  descriptions?: {
    create?: string;
    revise?: string;
    name?: string;
    request?: string;
    template?: { create?: string; revise?: string };
    size?: { create?: string; revise?: string };
  };
  /** How the model sees a result: a sentence (default) or the output as is. */
  modelOutput?: "text" | "json";
  /** `custom` on an HTML revision keeps it HTML, for apps where `custom`
   * meant free-form HTML before they adopted a format: older conversations
   * repeat it, and rebuilding such a page from components would drop its
   * canvas, SVG and scripts. */
  keepHtmlOnCustom?: boolean;
  /** Tidies names before they're stored (decodes entities, spaces). Default
   * `plainArtifactName`. */
  normalizeName?: (name: string) => string;
  names?: { create?: string; revise?: string };
  onError?: (failure: ArtifactToolFailure, error: unknown) => void;
}

const STOP = "Do not call an artifact tool again for this request.";

/** Default failure messages, written for the chat model: each says whether
 * one retry can help, so a failure ends in an explanation to the user
 * instead of a loop of paid generations. */
export const ARTIFACT_FAILURE_MESSAGES: Record<ArtifactToolFailure, string> = {
  "input-limit": `The request has too much context to build an artifact. ${STOP} Tell the user and offer a smaller, more focused artifact.`,
  timeout: `Artifact generation timed out. ${STOP} Tell the user and offer a simpler version.`,
  "output-limit": `The artifact was too large to generate. ${STOP} Tell the user and offer a smaller size or a version with fewer sections.`,
  invalid:
    "The generated artifact failed validation three times. You may retry once with a simpler request (fewer sections and interactive parts); if that also fails, tell the user it could not be created.",
  "stale-revision": "Use the artifact ID and revision from its latest successful result to revise it.",
  conflict: "Artifact changed. Ask the user to confirm which newer revision to change before trying again.",
  "not-found": `Artifact or revision not found. ${STOP} Tell the user.`,
  unknown: `Artifact could not be created because of a service error. ${STOP} Tell the user to try again later.`,
  "turn-limit": `Artifact creation already failed twice in this reply, so this call was not run. ${STOP} Tell the user what went wrong and offer a simpler version.`,
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Models writing HTML sometimes escape the plain-text name ("Filtering
 * &amp; Sorting"); names are shown as text, so decode entities and tidy
 * spaces. A name that decodes to nothing keeps its original text. */
export function plainArtifactName(name: string) {
  const decoded = name
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
      const lower = code.toLowerCase();
      const point = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : lower.startsWith("#") ? parseInt(lower.slice(1), 10) : undefined;
      if (point === undefined) return Object.hasOwn(ENTITIES, lower) ? ENTITIES[lower] : entity;
      return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : entity;
    })
    .replace(/\s+/g, " ")
    .trim();
  return decoded || name;
}

class FailedCall extends Error {
  constructor(readonly failure: ArtifactToolFailure) {
    super(failure);
  }
}

const BUILTIN_ERRORS: [abstract new (...args: never[]) => Error, ArtifactToolFailure][] = [
  [ArtifactInputLimitError, "input-limit"],
  [ArtifactTimeoutError, "timeout"],
  [ArtifactOutputLimitError, "output-limit"],
  [ArtifactValidationError, "invalid"],
  [ArtifactConflictError, "conflict"],
  [ArtifactNotFoundError, "not-found"],
];

/**
 * `create-artifact` and `revise-artifact`: the model asks for a page (or a
 * template page), the server generates, validates, repairs and stores it as
 * a new revision. Calls are idempotent per thread and tool call, run one at
 * a time per turn, and stop after `maxFailedCalls` failures. A revision
 * keeps its kind unless another one is asked for, and always gets the base
 * revision's content: the same kind edits it, another converts it.
 */
export function artifactTools<CTX extends ArtifactToolContext = ArtifactToolContext>(options: ArtifactToolsOptions<CTX>) {
  const templates = options.templates ?? [];
  const maxFailed = options.maxFailedCalls ?? DEFAULT_MAX_FAILED_ARTIFACT_CALLS;
  const format = options.format;
  const normalize = options.normalizeName ?? plainArtifactName;
  const messages = { ...ARTIFACT_FAILURE_MESSAGES, ...options.messages };
  const d = options.descriptions ?? {};
  const kinds = [...templates.map((t) => t.id), "custom", ...(format ? ["html"] : [])] as [string, ...string[]];
  const kindsText = [
    ...templates.map((t) => `"${t.id}" (${t.purpose})`),
    `"custom": ${options.customDescription ?? (format ? "an interactive page composed from the available components" : "a free-form page")}`,
    ...(format ? ['"html": free-form HTML, only for bespoke visuals the components cannot compose'] : []),
  ].join("; ");
  const template = z.enum(kinds);
  const sizeIds = Object.keys(options.sizes ?? {}) as [string, ...string[]];
  const size = sizeIds.length ? z.enum(sizeIds) : undefined;
  const fail = (failure: ArtifactToolFailure): ArtifactToolOutput => ({ success: false, failure, message: messages[failure] });
  const classify = (error: unknown): ArtifactToolFailure =>
    error instanceof FailedCall
      ? error.failure
      : (options.classifyError?.(error) ?? BUILTIN_ERRORS.find(([type]) => error instanceof type)?.[1] ?? "unknown");

  /** The kind a stored revision was made as. */
  const kindOf = (base: { runtimeVersion: string; templateId?: string }) => {
    const id = base.templateId ?? templateIdFromRuntime(base.runtimeVersion);
    if (id) return templates.some((t) => t.id === id) ? id : "custom";
    return !format || format.isVersion(base.runtimeVersion) ? "custom" : "html";
  };
  /** The kind to build: the one asked for, else the base's. */
  const kindFor = (requested: string | undefined, baseKind: string | undefined) =>
    options.keepHtmlOnCustom && requested === "custom" && baseKind === "html" ? "html" : (requested ?? baseKind ?? "custom");

  function run(ctx: CTX & { toolCallId?: string }, work: (operationId: string) => Promise<ArtifactToolOutput & { replay?: true }>) {
    const toolCallId = ctx.toolCallId ?? crypto.randomUUID();
    const execution = serializeArtifactCall(
      ctx.artifactTurn,
      async () => {
        try {
          return await work(`${ctx.threadId}:${toolCallId}`);
        } catch (error) {
          const failure = classify(error);
          options.onError?.(failure, error);
          return fail(failure);
        }
      },
      () => {
        options.onError?.("turn-limit", undefined);
        return fail("turn-limit");
      },
      maxFailed,
    );
    options.onExecution?.(toolCallId, execution, ctx);
    return execution;
  }

  async function generate(
    ctx: CTX,
    operationId: string,
    input: { kind: string; size?: string; name: string; request: string; isNew: boolean },
    extra: Pick<GenerateArtifactOptions, "previous" | "previousRuntimeVersion"> = {},
  ) {
    const selected = templates.find((t) => t.id === input.kind);
    const size = input.size ?? (input.isNew && !selected ? options.defaultSize : undefined);
    const call: ArtifactCall<CTX> = { ctx, kind: input.kind, template: selected, size, name: input.name, request: input.request, operationId };
    const more = (await options.generation?.(call)) ?? {};
    const result = await generateArtifact({
      model: options.model,
      runtime: options.runtime,
      instructions: options.instructions,
      context: ctx.context,
      conversation: ctx.conversation,
      ...options.limits,
      onUsage: options.onUsage && ((usage) => options.onUsage!(usage, ctx)),
      ...(options.providerOptions && {
        providerOptions: (attempt: number) => options.providerOptions!(attempt, { name: input.name, request: input.request, kind: input.kind, size }),
      }),
      ...(size && options.sizes?.[size] && { extra: { scope: options.sizes[size] } }),
      ...(input.kind === "custom" && format && { format }),
      ...(selected && { template: selected }),
      name: input.name,
      request: input.request,
      signal: (ctx as { signal?: AbortSignal }).signal,
      ...extra,
      ...more,
      throwOnError: true,
    });
    if (!result.ok) throw new FailedCall(result.failure);
    return { html: result.html, runtimeVersion: result.runtimeVersion, templateId: result.templateId, data: result.data };
  }

  const output = z.custom<ArtifactToolOutput>();
  const toModel =
    options.modelOutput === "json"
      ? undefined
      : (result: ArtifactToolOutput) =>
          result.success
            ? `Made "${result.name}" (artifact ${result.artifactId}, revision ${result.revision}). The user can see it; don't repeat its content.`
            : result.message;
  const name = z.string().trim().min(1).max(200).describe(d.name ?? "Artifact name");
  const request = z
    .string()
    .min(1)
    .max(8000)
    .describe(d.request ?? "What to explain or visualize, including relevant data; never include HTML");

  const create = defineTool({
    name: options.names?.create ?? "create-artifact",
    description: d.create ?? "Makes an interactive page for the user (a chart, a cheat sheet, a small calculator...) when a page clearly beats a chat reply.",
    input: z.object({
      name,
      request,
      template: template.optional().describe(d.template?.create ?? `The kind of page: ${kindsText}.`),
      ...(size && { size: size.optional().describe(d.size?.create ?? "How much to build.") }),
    }) as z.ZodType<{ name: string; request: string; template?: string; size?: string }>,
    output,
    outcome: "execution",
    ui: { kind: "builtin", component: "artifact", from: "output" },
    ...(toModel && { toModel }),
    execute: async (input: { name: string; request: string; template?: string; size?: string }, ctx: CTX & { toolCallId?: string }) =>
      run(ctx, async (operationId) => {
        const artifactName = normalize(input.name);
        const done = await options.store.findOperation(ctx.ownerId, operationId);
        if (done) return { success: true, artifactId: done.artifactId, revision: done.revision, name: artifactName, replay: true };
        const content = await generate(ctx, operationId, { kind: kindFor(input.template, undefined), size: input.size, name: artifactName, request: input.request, isNew: true });
        const saved = await options.store.create({ ownerId: ctx.ownerId, name: artifactName, threadId: ctx.threadId, operationId, content });
        return { success: true, artifactId: saved.artifact.id, revision: saved.revision, name: saved.artifact.name };
      }),
  });

  const revise = defineTool({
    name: options.names?.revise ?? "revise-artifact",
    description:
      d.revise ??
      "Creates a new revision of an artifact when the user asks for a change. Use the artifact ID and revision from its previous successful result; never guess an artifact ID.",
    input: z.object({
      name: name.optional(),
      request,
      template: template.optional().describe(d.template?.revise ?? `Omit to keep the artifact's current kind. Set only when the user asks for another kind: ${kindsText}.`),
      ...(size && { size: size.optional().describe(d.size?.revise ?? "Set only when the user asks to make it shorter or more detailed.") }),
      artifactId: z.uuid(),
      baseRevision: z.number().int().positive().max(2147483646),
    }) as z.ZodType<{ name?: string; request: string; template?: string; size?: string; artifactId: string; baseRevision: number }>,
    output,
    outcome: "execution",
    ui: { kind: "builtin", component: "artifact", from: "output" },
    ...(toModel && { toModel }),
    execute: async (
      input: { name?: string; request: string; template?: string; size?: string; artifactId: string; baseRevision: number },
      ctx: CTX & { toolCallId?: string },
    ) =>
      run(ctx, async (operationId) => {
        const done = await options.store.findOperation(ctx.ownerId, operationId);
        const artifact = done ? undefined : await options.store.get(ctx.ownerId, input.artifactId);
        const artifactName = input.name ? normalize(input.name) : (artifact?.name ?? "");
        if (done) return { success: true, artifactId: done.artifactId, revision: done.revision, name: artifactName, replay: true };
        if (!artifact) return fail("not-found");
        if (artifact.latestRevision !== input.baseRevision) return fail("stale-revision");
        const base = await options.store.content(ctx.ownerId, input.artifactId, input.baseRevision);
        if (!base) return fail("not-found");
        // A template revision without its data has no content to carry forward.
        const templateId = base.templateId ?? templateIdFromRuntime(base.runtimeVersion);
        const data = templateId && (base.data ?? dataFromPrepared(base.html, options.runtime.prefix));
        if (templateId && data === undefined) return fail("not-found");
        const kind = kindFor(input.template, kindOf(base));
        const previous = templateId ? { templateId, data } : { source: base.html };
        const content = await generate(
          ctx,
          operationId,
          { kind, size: input.size, name: artifactName, request: input.request, isNew: false },
          { previous, previousRuntimeVersion: base.runtimeVersion },
        );
        const saved = await options.store.revise({
          ownerId: ctx.ownerId,
          artifactId: input.artifactId,
          baseRevision: input.baseRevision,
          name: artifactName,
          operationId,
          content,
        });
        return { success: true, artifactId: input.artifactId, revision: saved.revision, name: saved.artifact.name };
      }),
  });

  return { create, revise, tools: [create, revise] };
}
