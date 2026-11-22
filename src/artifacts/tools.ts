import type { LanguageModel, LanguageModelUsage } from "ai";
import * as z from "zod";
import { defineTool } from "../core/tool.js";
import {
  generateArtifact,
  type ArtifactFailure,
  type GenerateArtifactOptions,
} from "./generate.js";
import type { ArtifactRuntime } from "./runtime.js";
import {
  ArtifactConflictError,
  ArtifactNotFoundError,
  type ArtifactStore,
} from "./store.js";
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

export const artifactTurn = (): ArtifactTurn => ({
  attempted: 0,
  succeeded: 0,
  failures: 0,
  queue: Promise.resolve(),
});
export const DEFAULT_MAX_FAILED_ARTIFACT_CALLS = 2;

/** Runs calls sequentially, refusing work after the failure budget is used. */
export async function serializeArtifactCall<
  Result extends { success: boolean },
>(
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
  conversation?: string[];
}

export type ArtifactToolOutput =
  | { success: true; artifactId: string; revision: number; name: string }
  | {
      success: false;
      failure:
        | ArtifactFailure
        | "stale-revision"
        | "conflict"
        | "not-found"
        | "turn-limit";
      message: string;
    };

export interface ArtifactToolsOptions {
  store: ArtifactStore;
  runtime: ArtifactRuntime;
  model: LanguageModel;
  templates?: ArtifactTemplate<any>[];
  /** Write `custom` pages in this format (e.g. `openuiFormat(...)` from
   * `nitrolus/openui`) instead of HTML. `html` then stays available for
   * bespoke visuals the format can't compose. */
  format?: ArtifactFormat;
  /** What `custom` means, for the model choosing a kind. */
  customDescription?: string;
  /** Provider options per attempt (1 is the first), e.g. no reasoning on
   * the first try unless `needsCalculation(name + request)`. */
  providerOptions?: (
    attempt: number,
    request: { name: string; request: string; kind: string },
  ) => Record<string, Record<string, unknown>> | undefined;
  /** Product guidance for every page. */
  instructions?: string;
  /** Failed calls per turn before the rest are refused. Default 2. */
  maxFailedCalls?: number;
  /** Budgets and limits passed to `generateArtifact`. */
  limits?: Pick<
    GenerateArtifactOptions,
    "maxOutputTokens" | "timeoutMs" | "maxInputBytes" | "maxConversationBytes"
  >;
  onUsage?: (usage: LanguageModelUsage, context: ArtifactToolContext) => void;
  names?: { create?: string; revise?: string };
}

const MESSAGES: Record<
  Exclude<ArtifactToolOutput, { success: true }>["failure"],
  string
> = {
  "input-limit":
    "The request is too large for a page. Ask the user to narrow it down; do not retry as is.",
  "output-limit":
    "The page came out too long. Make a simpler page with less content.",
  timeout:
    "Making the page took too long. Tell the user and offer a simpler page.",
  invalid:
    "The page could not be made valid. Tell the user it failed; do not retry the same request.",
  unknown: "The page could not be made. Tell the user; do not retry.",
  "stale-revision":
    "That revision is not the latest. Read the latest revision number and revise that.",
  conflict:
    "The artifact was changed at the same time. Read its latest revision and try again once.",
  "not-found": "There is no such artifact. Create a new one instead.",
  "turn-limit": "Too many failed pages in this turn. Stop and tell the user.",
};
const fail = (
  failure: Exclude<ArtifactToolOutput, { success: true }>["failure"],
  detail?: string,
): ArtifactToolOutput => ({
  success: false,
  failure,
  message: detail ? `${MESSAGES[failure]} (${detail})` : MESSAGES[failure],
});

/**
 * `create-artifact` and `revise-artifact`: the model asks for a page (or a
 * template page), the server generates, validates, repairs and stores it as
 * a new revision. Calls are idempotent per thread and tool call, run one at
 * a time per turn, and stop after `maxFailedCalls` failures.
 */
export function artifactTools(options: ArtifactToolsOptions) {
  const templates = options.templates ?? [];
  const maxFailed = options.maxFailedCalls ?? DEFAULT_MAX_FAILED_ARTIFACT_CALLS;
  const format = options.format;
  const kinds = [
    "custom",
    ...(format ? ["html"] : []),
    ...templates.map((t) => t.id),
  ] as [string, ...string[]];
  const templateField = z
    .enum(kinds)
    .optional()
    .describe(
      [
        `custom: ${options.customDescription ?? (format ? "an interactive page composed from the available components" : "a free-form page")}`,
        ...(format
          ? [
              "html: free-form HTML, only for bespoke visuals the components cannot compose",
            ]
          : []),
        ...templates.map((t) => `${t.id}: ${t.purpose}`),
      ].join("; "),
    );
  /** The kind of a stored revision. */
  const kindOf = (base: { runtimeVersion: string; templateId?: string }) =>
    base.templateId && templates.some((t) => t.id === base.templateId)
      ? base.templateId
      : format?.isVersion(base.runtimeVersion) || !format
        ? "custom"
        : "html";
  const output = z.custom<ArtifactToolOutput>();

  function run(
    ctx: ArtifactToolContext & { toolCallId?: string },
    work: (
      operationId: string,
    ) => Promise<ArtifactToolOutput & { replay?: true }>,
  ) {
    return serializeArtifactCall(
      ctx.artifactTurn,
      () => work(`${ctx.threadId}:${ctx.toolCallId ?? crypto.randomUUID()}`),
      () => fail("turn-limit"),
      maxFailed,
    );
  }

  const generate = (
    ctx: ArtifactToolContext,
    kind: string,
    extra: Pick<
      GenerateArtifactOptions,
      "name" | "request" | "previous" | "previousRuntimeVersion"
    >,
  ) =>
    generateArtifact({
      model: options.model,
      runtime: options.runtime,
      instructions: options.instructions,
      context: ctx.context,
      conversation: ctx.conversation,
      ...options.limits,
      onUsage: options.onUsage && ((usage) => options.onUsage!(usage, ctx)),
      ...(options.providerOptions && {
        providerOptions: (attempt: number) =>
          options.providerOptions!(attempt, {
            name: extra.name,
            request: extra.request,
            kind,
          }),
      }),
      ...(kind === "custom" && format && { format }),
      ...(kind !== "custom" &&
        kind !== "html" && { template: templates.find((t) => t.id === kind) }),
      ...extra,
    });

  const content = (
    result: Extract<Awaited<ReturnType<typeof generateArtifact>>, { ok: true }>,
  ) => ({
    html: result.html,
    runtimeVersion: result.runtimeVersion,
    templateId: result.templateId,
    data: result.data,
  });

  const toModel = (result: ArtifactToolOutput) =>
    result.success
      ? `Made "${result.name}" (artifact ${result.artifactId}, revision ${result.revision}). The user can see it; don't repeat its content.`
      : result.message;

  const create = defineTool({
    name: options.names?.create ?? "create-artifact",
    description:
      "Makes an interactive page for the user (a chart, a cheat sheet, a small calculator...) when a page clearly beats a chat reply.",
    input: z.object({
      name: z.string().min(1).max(200),
      request: z
        .string()
        .min(1)
        .max(8000)
        .describe("What the page should show and do, in detail"),
      template: templateField,
    }),
    output,
    outcome: "execution",
    ui: { kind: "builtin", component: "artifact", from: "output" },
    toModel,
    execute: async (
      { name, request, template },
      ctx: ArtifactToolContext & { toolCallId?: string; signal?: AbortSignal },
    ) =>
      run(ctx, async (operationId) => {
        const done = await options.store.findOperation(
          ctx.ownerId,
          operationId,
        );
        if (done)
          return {
            success: true,
            artifactId: done.artifactId,
            revision: done.revision,
            name,
            replay: true,
          };
        const result = await generate(ctx, template ?? "custom", {
          name,
          request,
        });
        if (!result.ok)
          return fail(
            result.failure,
            result.diagnostics
              ?.slice(0, 3)
              .map((d) => d.message)
              .join("; "),
          );
        const saved = await options.store.create({
          ownerId: ctx.ownerId,
          name,
          threadId: ctx.threadId,
          operationId,
          content: content(result),
        });
        return {
          success: true,
          artifactId: saved.artifact.id,
          revision: saved.revision,
          name,
        };
      }),
  });

  const revise = defineTool({
    name: options.names?.revise ?? "revise-artifact",
    description:
      "Changes a page made earlier, as a new revision. Give the revision you are changing.",
    input: z.object({
      artifactId: z.string().min(1),
      baseRevision: z.number().int().min(1).max(2147483646),
      request: z.string().min(1).max(8000).describe("What to change"),
      name: z.string().min(1).max(200).optional(),
      template: templateField,
    }),
    output,
    outcome: "execution",
    ui: { kind: "builtin", component: "artifact", from: "output" },
    toModel,
    execute: async (
      { artifactId, baseRevision, request, name, template },
      ctx: ArtifactToolContext & { toolCallId?: string },
    ) =>
      run(ctx, async (operationId) => {
        const artifact = await options.store.get(ctx.ownerId, artifactId);
        if (!artifact) return fail("not-found");
        const done = await options.store.findOperation(
          ctx.ownerId,
          operationId,
        );
        if (done)
          return {
            success: true,
            artifactId,
            revision: done.revision,
            name: name ?? artifact.name,
            replay: true,
          };
        if (artifact.latestRevision !== baseRevision)
          return fail("stale-revision", `latest is ${artifact.latestRevision}`);
        const base = await options.store.content(
          ctx.ownerId,
          artifactId,
          baseRevision,
        );
        if (!base) return fail("not-found");
        // A revision keeps its kind unless another one is asked for.
        const baseKind = kindOf(base);
        const kind = template ?? baseKind;
        // A template page is passed as its data, whatever kind it becomes.
        const previous = base.templateId
          ? { templateId: base.templateId, data: base.data }
          : { source: base.html };
        const result = await generate(ctx, kind, {
          name: name ?? artifact.name,
          request,
          previous,
          previousRuntimeVersion: base.runtimeVersion,
        });
        if (!result.ok)
          return fail(
            result.failure,
            result.diagnostics
              ?.slice(0, 3)
              .map((d) => d.message)
              .join("; "),
          );
        try {
          const saved = await options.store.revise({
            ownerId: ctx.ownerId,
            artifactId,
            baseRevision,
            name,
            operationId,
            content: content(result),
          });
          return {
            success: true,
            artifactId,
            revision: saved.revision,
            name: saved.artifact.name,
          };
        } catch (error) {
          if (error instanceof ArtifactConflictError)
            return fail("conflict", `latest is ${error.latestRevision}`);
          if (error instanceof ArtifactNotFoundError) return fail("not-found");
          throw error;
        }
      }),
  });

  return { create, revise, tools: [create, revise] };
}
