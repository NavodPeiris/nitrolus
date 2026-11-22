import {
  generateText,
  Output,
  type LanguageModel,
  type LanguageModelUsage,
  type ProviderMetadata,
} from "ai";
import { createHash } from "node:crypto";
import { applyEdits, EDIT_BLOCK_FORMAT } from "./edits.js";
import { extractFenced, type ArtifactFormat } from "./format.js";
import * as z from "zod";
import { repairLoop } from "../core/repair.js";
import {
  ArtifactValidationError,
  prepareArtifact,
  sourceFromPrepared,
  type ArtifactRuntime,
} from "./runtime.js";
import { renderTemplate, type ArtifactTemplate } from "./templates.js";
import type { Diagnostic } from "./validate.js";

export type ArtifactFailure =
  | "input-limit"
  | "output-limit"
  | "timeout"
  | "invalid"
  | "unknown";

export interface GeneratedArtifact {
  /** The prepared page, ready to store and show. */
  html: string;
  runtimeVersion: string;
  contentHash: string;
  bytes: number;
  /** For template pages: the data, and the template. */
  templateId?: string;
  data?: unknown;
  /** For format pages (e.g. OpenUI): the format and the program. */
  formatId?: string;
  program?: string;
  attempts: number;
}

export type GenerateArtifactResult =
  | ({ ok: true } & GeneratedArtifact)
  | {
      ok: false;
      failure: ArtifactFailure;
      message: string;
      diagnostics?: Diagnostic[];
    };

export interface ArtifactModelCall {
  model: LanguageModel;
  system: string;
  prompt: string;
  signal: AbortSignal;
  attempt: number;
  maxOutputTokens: number;
  providerOptions?: Record<string, Record<string, unknown>>;
}

export interface ArtifactModelResponse {
  text: string;
  finishReason: string;
  usage?: LanguageModelUsage;
  responseId?: string;
}

export interface ArtifactFormatAttempt {
  attempt: number;
  program: string;
  diagnostics: string[];
  response: ArtifactModelResponse;
}

export interface GenerateArtifactOptions {
  model: LanguageModel;
  /** Required for HTML and templates; formats build their own documents. */
  runtime?: ArtifactRuntime;
  name: string;
  /** What the user asked for. */
  request: string;
  /** Context the page should reflect (e.g. the chat's system prompt or
   * the page the user is on). Always included. */
  context?: string;
  /** Recent conversation, oldest first. Included newest first while it fits. */
  conversation?: string[];
  /** For a revision: the current page's source, or its template data. */
  previous?:
    | { source: string }
    | { templateId: string; data: unknown }
    | { formatId: string; program: string };
  /** Fill this template instead of writing HTML. */
  template?: ArtifactTemplate<any>;
  /** Write in this format (e.g. `openuiFormat(...)`) instead of HTML. */
  format?: ArtifactFormat;
  /** The runtime version of `previous`, to tell its kind. */
  previousRuntimeVersion?: string;
  /** Provider options per attempt (1 is the first), e.g. no reasoning for
   * the first try and a little for repairs. */
  providerOptions?: (
    attempt: number,
  ) => Record<string, Record<string, unknown>> | undefined;
  /** Your product's guidance for pages: tone, layout, what to avoid. */
  instructions?: string;
  /** Attempts: default 3 for HTML, 2 for templates. */
  maxAttempts?: number;
  /** Default 16,000. */
  maxOutputTokens?: number;
  /** Default 180 s. */
  timeoutMs?: number;
  /** The prompt's budget, in bytes. Default 128 KiB. */
  maxInputBytes?: number;
  /** Conversation budget within that. Default 20,000 bytes. */
  maxConversationBytes?: number;
  onUsage?: (usage: LanguageModelUsage) => void;
  /** Custom product model call, retaining its provider, telemetry and policy. */
  callModel?: (request: ArtifactModelCall) => Promise<ArtifactModelResponse>;
  /** Custom prompt serialization for a format; the default is bounded JSON. */
  formatPrompt?: (data: Record<string, unknown>, attempt: number) => string;
  onFormatAttempt?: (attempt: ArtifactFormatAttempt) => void;
  /** Preserve app-specific thrown provider and limit errors instead of mapping them to values. */
  throwOnError?: boolean;
  signal?: AbortSignal;
}

class OutputLimitError extends Error {}
class InputLimitError extends Error {}

const fatal = (error: unknown) =>
  error instanceof OutputLimitError || error instanceof InputLimitError;
const bytesOf = (text: string) => new TextEncoder().encode(text).length;

const htmlInstructions = (
  runtime: ArtifactRuntime,
) => `You write one complete, standalone HTML page for the user.
Rules the page must follow (it is checked, and rejected if it breaks one):
- Start with <!DOCTYPE html>; include <html>, <head> and <body> with their end tags, a non-empty <title>, and <meta name="viewport" content="width=device-width, initial-scale=1">.
- Everything inline: no external scripts, styles, fonts or images. Images only as data:image/png|jpeg|gif|webp;base64. Links only to #anchors.
- Scripts: classic inline <script> only. No fetch, XMLHttpRequest, WebSocket, eval, Function, storage, navigator, location, window.open or parent/top. No inline event handlers; use addEventListener.
- No iframe, object, embed, form, base, link, template or meta http-equiv.
- Style with the theme: read the CSS variables --${runtime.prefix}-bg, surface, surface-2, text, muted, border, accent, accent-text, positive, negative, warning, chart-1..6, font, mono and radius, and the classes .${runtime.prefix}-card, -stack, -row, -grid, -title, -muted, -kpi, -badge, -button, -button-primary and -table. Never define --${runtime.prefix}-* variables or use prefers-color-scheme: the theme switches by itself.
- Scripts can read colors with window.${runtime.globalName}.color('chart-1') and redraw on window.${runtime.globalName}.onThemeChange(fn).
Return only the HTML document.

Repairs: when the input has invalidHtml and diagnostics, never resend the page. Reply only with edit blocks that fix
the listed problems, one block per change, in exactly this format and with nothing around them:
${EDIT_BLOCK_FORMAT}`;

/** The page from the answer, even when the model wrapped it in prose. */
const unfence = (text: string) => extractFenced(text, ["html"]);

/** The prompt with as much conversation as fits; the required parts never
 * shrink. */
function boundedPrompt(
  required: Record<string, unknown>,
  conversation: string[],
  maxInputBytes: number,
  maxConversationBytes: number,
) {
  const base = JSON.stringify(required);
  if (bytesOf(base) > maxInputBytes)
    throw new InputLimitError(
      "The request and its context are too large for a page.",
    );
  const kept: string[] = [];
  let used = 0;
  for (const entry of [...conversation].reverse()) {
    const size = bytesOf(entry) + 4;
    if (
      used + size > maxConversationBytes ||
      bytesOf(base) + used + size > maxInputBytes
    )
      break;
    kept.unshift(entry);
    used += size;
  }
  return JSON.stringify({
    ...required,
    ...(kept.length && { conversation: kept }),
  });
}

/**
 * Generate → validate → repair for one artifact. In HTML mode the model
 * writes a whole page, which is validated and prepared; in template mode it
 * writes data for a reviewed template, checked against the template's
 * schema. Problems go back to the model as diagnostics. Failures come back
 * as values with a reason, never as thrown errors.
 */
export async function generateArtifact(
  options: GenerateArtifactOptions,
): Promise<GenerateArtifactResult> {
  const { runtime, template } = options;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 180_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  const maxInputBytes = options.maxInputBytes ?? 128 * 1024;
  const maxConversationBytes = options.maxConversationBytes ?? 20_000;
  const providerOptions = (attempt: number) => {
    const value = options.providerOptions?.(attempt);
    return value ? { providerOptions: value as ProviderMetadata } : {};
  };
  if (options.format)
    return generateInFormat(
      options,
      options.format,
      signal,
      timeout,
      providerOptions,
    );
  if (!runtime)
    return {
      ok: false,
      failure: "unknown",
      message:
        "An artifact runtime is required for HTML and template generation.",
    };
  const previous =
    options.previous && "source" in options.previous
      ? {
          previousHtml: sourceFromPrepared(
            options.previous.source,
            runtime.prefix,
          ),
        }
      : options.previous && "templateId" in options.previous
        ? { previousData: options.previous.data }
        : {};

  try {
    if (template) {
      const result = await repairLoop<{ data: unknown; problems: string[] }>({
        maxAttempts: options.maxAttempts ?? 2,
        signal,
        fatal,
        generate: async (feedback) => {
          const prompt = boundedPrompt(
            {
              name: options.name,
              request: options.request,
              ...(options.context && { context: options.context }),
              ...previous,
              ...(feedback && {
                diagnostics: feedback.problems.slice(0, 25),
                instruction:
                  "Fix only the listed problems and return the whole corrected data.",
                invalidData: feedback.previous?.data,
              }),
            },
            options.conversation ?? [],
            maxInputBytes,
            maxConversationBytes,
          );
          const response = await generateText({
            model: options.model,
            abortSignal: signal,
            maxOutputTokens: options.maxOutputTokens ?? 16_000,
            output: Output.json(),
            ...providerOptions(feedback?.attempt ?? 1),
            system:
              `You fill the "${template.id}" page template with data. ${template.purpose}\n${template.guidance}\nReturn JSON matching this schema:\n${JSON.stringify(z.toJSONSchema(template.schema))}\n${options.instructions ?? ""}`.trim(),
            prompt,
          });
          options.onUsage?.(response.usage);
          if (response.finishReason === "length")
            throw new OutputLimitError("The data was cut off.");
          const parsed = template.schema.safeParse(response.output);
          return {
            data: parsed.success ? parsed.data : response.output,
            problems: parsed.success
              ? []
              : parsed.error.issues.map(
                  (i) => `${i.path.join(".") || "data"}: ${i.message}`,
                ),
          };
        },
        check: (result) => result.problems,
      });
      if (!result.ok)
        return {
          ok: false,
          failure: "invalid",
          message: `The data didn't fit the template: ${result.problems.slice(0, 3).join("; ")}`,
        };
      const prepared = prepareArtifact(
        renderTemplate(template, result.result.data),
        runtime,
      );
      return {
        ok: true,
        ...prepared,
        runtimeVersion: `template:${template.id}@${template.version}/${prepared.runtimeVersion}`,
        templateId: template.id,
        data: result.result.data,
        attempts: result.attempts.length,
      };
    }

    let diagnostics: Diagnostic[] = [];
    const result = await repairLoop<{
      source: string;
      prepared?: ReturnType<typeof prepareArtifact>;
    }>({
      maxAttempts: options.maxAttempts ?? 3,
      signal,
      fatal,
      generate: async (feedback) => {
        const prompt = boundedPrompt(
          {
            name: options.name,
            request: options.request,
            ...(options.context && { context: options.context }),
            ...previous,
            ...(feedback && {
              diagnostics: feedback.problems.slice(0, 25),
              instruction:
                "Fix only the listed problems with SEARCH/REPLACE edit blocks against invalidHtml",
              invalidHtml: feedback.previous?.source,
            }),
          },
          options.conversation ?? [],
          maxInputBytes,
          maxConversationBytes,
        );
        const response = await generateText({
          model: options.model,
          abortSignal: signal,
          maxOutputTokens: options.maxOutputTokens ?? 16_000,
          system:
            `${htmlInstructions(runtime)}\n${options.instructions ?? ""}`.trim(),
          ...providerOptions(feedback?.attempt ?? 1),
          prompt,
        });
        options.onUsage?.(response.usage);
        if (response.finishReason === "length")
          throw new OutputLimitError("The page was cut off.");
        // A repair's edits apply to the previous attempt's page; a reply
        // without edit blocks is taken as a whole new page.
        const edited = feedback?.previous
          ? applyEdits(feedback.previous.source, response.text)
          : undefined;
        const source = edited?.html ?? unfence(response.text);
        try {
          return { source, prepared: prepareArtifact(source, runtime) };
        } catch (error) {
          if (!(error instanceof ArtifactValidationError)) throw error;
          diagnostics = [
            ...(edited?.problems ?? []).map((message) => ({
              rule: "edit",
              message,
            })),
            ...error.diagnostics,
          ];
          return { source };
        }
      },
      check: (result) =>
        result.prepared
          ? []
          : diagnostics.map((d) =>
              d.line ? `Line ${d.line}: ${d.message}` : d.message,
            ),
    });
    if (!result.ok || !result.result.prepared)
      return {
        ok: false,
        failure: "invalid",
        message: `The page still had problems after ${result.attempts.length} tries.`,
        diagnostics,
      };
    return {
      ok: true,
      ...result.result.prepared,
      attempts: result.attempts.length,
    };
  } catch (error) {
    if (error instanceof InputLimitError)
      return { ok: false, failure: "input-limit", message: error.message };
    if (error instanceof OutputLimitError)
      return {
        ok: false,
        failure: "output-limit",
        message: `${error.message} Ask for a smaller page.`,
      };
    if (timeout.aborted)
      return {
        ok: false,
        failure: "timeout",
        message: "Making the page took too long.",
      };
    if (options.signal?.aborted) throw error;
    const text = error instanceof Error ? error.message : String(error);
    if (
      /context_length_exceeded|prompt_too_long|context length|too many tokens/i.test(
        text,
      )
    )
      return {
        ok: false,
        failure: "input-limit",
        message: "The request is too large for the model.",
      };
    return {
      ok: false,
      failure: "unknown",
      message: "The page could not be made.",
    };
  }
}

/**
 * Generate → check → repair in a format such as OpenUI. A revision of a
 * page in the same format sends the program as `previousProgram`; a page in
 * another kind goes as `sourceArtifact`, to convert. With `merge`, replies
 * to revisions and repairs are patches merged into the base program.
 */
async function generateInFormat(
  options: GenerateArtifactOptions,
  format: ArtifactFormat,
  signal: AbortSignal,
  timeout: AbortSignal,
  providerOptions: (attempt: number) => object,
): Promise<GenerateArtifactResult> {
  const maxInputBytes = options.maxInputBytes ?? 128 * 1024;
  const maxConversationBytes = options.maxConversationBytes ?? 20_000;
  let base: string | undefined;
  let previous: Record<string, unknown> = {};
  if (options.previous && "source" in options.previous) {
    const sameFormat = format.isVersion(options.previousRuntimeVersion);
    if (sameFormat) {
      base = format.fromDocument(options.previous.source);
      previous = { previousProgram: base };
    } else
      previous = {
        sourceArtifact: { kind: "html", html: options.previous.source },
      };
  } else if (options.previous && "formatId" in options.previous) {
    if (options.previous.formatId === format.id) {
      base = options.previous.program;
      previous = { previousProgram: base };
    } else {
      previous = {
        sourceArtifact: {
          kind: options.previous.formatId,
          program: options.previous.program,
        },
      };
    }
  } else if (options.previous)
    previous = {
      sourceArtifact: {
        kind: options.previous.templateId,
        data: options.previous.data,
      },
    };

  try {
    let problems: string[] = [];
    let program = base;
    const result = await repairLoop<{ program: string }>({
      maxAttempts: options.maxAttempts ?? 3,
      signal,
      fatal: (error) => options.throwOnError === true || fatal(error),
      generate: async (feedback) => {
        const attempt = feedback?.attempt ?? 1;
        const promptData = {
          name: options.name,
          request: options.request,
          ...(options.context && { context: options.context }),
          ...previous,
          ...(feedback && {
            diagnostics: feedback.problems.slice(0, 25),
            instruction:
              format.repairInstruction ??
              "Fix only the listed problems and return the corrected program.",
            invalidProgram: feedback.previous?.program,
          }),
        };
        const prompt = options.formatPrompt
          ? options.formatPrompt(promptData, attempt)
          : boundedPrompt(
              promptData,
              options.conversation ?? [],
              maxInputBytes,
              maxConversationBytes,
            );
        const system = [format.instructions, options.instructions]
          .filter(Boolean)
          .join(String.fromCharCode(10));
        const response = options.callModel
          ? await options.callModel({
              model: options.model,
              system,
              prompt,
              signal,
              attempt,
              maxOutputTokens: options.maxOutputTokens ?? 16_000,
              providerOptions: options.providerOptions?.(attempt),
            })
          : await generateText({
              model: options.model,
              abortSignal: signal,
              maxOutputTokens: options.maxOutputTokens ?? 16_000,
              system,
              prompt,
              ...providerOptions(attempt),
            });
        if (response.usage) options.onUsage?.(response.usage);
        if (response.finishReason === "length")
          throw new OutputLimitError("The page was cut off.");
        const reply = format.extract(response.text);
        program =
          program !== undefined && format.merge
            ? format.merge(program, reply)
            : reply;
        problems = format.check(program);
        options.onFormatAttempt?.({
          attempt,
          program,
          diagnostics: problems,
          response,
        });
        return { program };
      },
      check: () => problems,
    });
    if (!result.ok)
      return {
        ok: false,
        failure: "invalid",
        message: `The page still had problems after ${result.attempts.length} tries: ${result.problems.slice(0, 3).join("; ")}`,
        diagnostics: result.problems.map((message) => ({
          rule: "program",
          message,
        })),
      };
    const document = format.toDocument(result.result.program, {
      title: options.name,
    });
    return {
      ok: true,
      html: document.html,
      runtimeVersion: document.runtimeVersion,
      contentHash: createHash("sha256").update(document.html).digest("hex"),
      bytes: bytesOf(document.html),
      formatId: format.id,
      program: result.result.program,
      attempts: result.attempts.length,
    };
  } catch (error) {
    if (options.throwOnError) throw error;
    if (error instanceof InputLimitError)
      return { ok: false, failure: "input-limit", message: error.message };
    if (error instanceof OutputLimitError)
      return {
        ok: false,
        failure: "output-limit",
        message: `${error.message} Ask for a smaller page.`,
      };
    if (timeout.aborted)
      return {
        ok: false,
        failure: "timeout",
        message: "Making the page took too long.",
      };
    if (options.signal?.aborted) throw error;
    return {
      ok: false,
      failure: "unknown",
      message: "The page could not be made.",
    };
  }
}
