import { createHash } from "node:crypto";
import {
  createParser,
  generateSystemPrompt,
  mergeStatements,
  tokenize,
  type Library,
  type LibraryJSONSchema,
  type LibrarySpec,
  type SystemPromptOptions,
} from "@openuidev/lang-core";
import { extractFenced, type ArtifactFormat } from "../artifacts/format.js";
import {
  isOpenUIRuntime,
  OPENUI_PROGRAM_ELEMENT_ID,
  openuiRuntimeVersion,
  programFromDocument,
} from "./document.js";
import { MAX_RENDER_COST, renderCost, sourceCost, type RenderCostCatalog } from "./cost.js";

export * from "./cost.js";

export {
  isOpenUIRuntime,
  OPENUI_PROGRAM_ELEMENT_ID,
  openuiRuntimeVersion,
  programFromDocument,
};

/**
 * A component catalog as plain JSON (`library.spec.json`): what the model
 * may write, made by `librarySpec(library)` in the app that owns the
 * components and copied to the server. `runtime` (`openui:<version>`) names
 * the catalog version a program was written against.
 */
export interface OpenUISpec extends LibrarySpec {
  version: number;
  runtime: string;
  root: string;
  schema: LibraryJSONSchema;
}

/** The standalone runtime (`runtime.json`): the catalog's renderers built
 * into one script and stylesheet, inlined into every stored page so it
 * works on its own (download, share). Built with `openuiRuntimePlugin`. */
export interface OpenUIRuntime {
  runtime: string;
  js: string;
  css: string;
}

/** The spec for a catalog. Bump `version` when a change isn't additive
 * (props are positional, so reordering them breaks old programs). */
export function librarySpec(
  library: Pick<Library, "toSpec" | "root">,
  { version }: { version: number },
): OpenUISpec {
  const spec = library.toSpec() as LibrarySpec;
  if (!spec.schema) throw new Error("The library has no JSON schema");
  return {
    version,
    runtime: openuiRuntimeVersion(version),
    ...spec,
    root: spec.root ?? library.root ?? "Page",
    schema: spec.schema,
  };
}

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** The CSP of a stored page: only the runtime script, by hash. Inline
 * styles are allowed because components set them; the program is JSON
 * data, never run. */
export const openuiPolicy = (runtime: OpenUIRuntime) =>
  [
    "default-src 'none'",
    `script-src 'sha256-${createHash("sha256").update(runtime.js, "utf8").digest("base64")}'`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "font-src 'none'",
  ].join("; ");

/** A self-contained page for a program: the program as JSON in
 * `#openui-program`, the runtime inlined, and a hash-only CSP. */
export function openuiDocument(
  program: string,
  title: string,
  runtime: OpenUIRuntime,
): string {
  const data = JSON.stringify(program).replace(
    /</g,
    String.fromCharCode(92) + "u003c",
  );
  return [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(openuiPolicy(runtime))}">`,
    `<meta name="generator" content="${escapeHtml(runtime.runtime)}">`,
    `<title>${escapeHtml(title.trim() || "Interactive page")}</title>`,
    `<style>${runtime.css}</style></head><body><div id="root"></div>`,
    `<script type="application/json" id="${OPENUI_PROGRAM_ELEMENT_ID}">${data}</script>`,
    `<script>${runtime.js}</script></body></html>`,
  ].join("");
}

/** A role and output rules for any catalog; pass your own `preamble` for
 * product tone and audience. */
export const DEFAULT_OPENUI_PREAMBLE = `You compose interactive pages from a catalog of components, written in openui-lang.
Output only openui-lang statements: no markdown fences, no prose before or after.
Make pages interactive where it helps understanding: bind controls to $variables and compute what they change with the built-in functions.
Keep the layout shallow and scannable.
The request is JSON. With previousProgram, you are editing that program (Edit Mode). With sourceArtifact, convert it into a program. With invalidProgram and diagnostics, output only the statements that fix the problems.`;

export const DEFAULT_OPENUI_RULES = [
  "The page runs offline: never use Query, Mutation, @OpenUrl, @ToAssistant or @Run. Buttons only use @Set and @Reset.",
  "There is no sqrt, pow or log: precompute values into arrays and index them by the control value, e.g. values[($n - 100) / 100].",
  "Table rows and chart series need exactly one value per column or label.",
  "Do not define functions of your own.",
  "Add a quiz or practice questions only when the user asked for practice; never add one on your own.",
];

const FORBIDDEN_STEPS = new Set(["OpenUrl", "ToAssistant", "Run"]);

/**
 * Built-in steps and functions are `{ k: 'Comp', name }` nodes in the parsed
 * tree, so a step named in a string doesn't count. The parser reuses one node
 * wherever a statement is referenced, so the tree is a graph: each node is
 * visited once, or `x2 = x1 + x1` chains would make the walk exponential.
 */
function forbiddenSteps(value: unknown, found = new Set<string>(), seen = new WeakSet<object>()) {
  if (!value || typeof value !== "object" || seen.has(value)) return found;
  seen.add(value);
  if (Array.isArray(value)) value.forEach((item) => forbiddenSteps(item, found, seen));
  else {
    const node = value as Record<string, unknown>;
    if (node.k === "Comp" && FORBIDDEN_STEPS.has(String(node.name))) found.add(String(node.name));
    Object.values(node).forEach((child) => forbiddenSteps(child, found, seen));
  }
  return found;
}

/** Statements called like functions, e.g. `toneFor(r)`. The parser inlines
 * the statement and keeps the arguments without an error, so the call
 * renders as nothing. */
function calledStatements(program: string, components: ReadonlySet<string>) {
  const code = program.replace(/"(?:\\.|[^"\\])*"/g, '""');
  const defined = new Set([...code.matchAll(/^[ \t]*([A-Za-z_]\w*)[ \t]*=/gm)].map((match) => match[1]));
  const called = new Set<string>();
  for (const [, name] of code.matchAll(/(?<![\w$@.])([A-Za-z_]\w*)\s*\(/g)) if (defined.has(name) && !components.has(name)) called.add(name);
  return [...called];
}

/** Applies a patch of changed or new statements to a program. A patch too
 * deep to parse is appended as is, so the check reports it for repair. */
export function mergeProgram(program: string, patch: string) {
  try {
    return mergeStatements(program, patch);
  } catch (error) {
    if (error instanceof RangeError) return `${program}\n${patch}`;
    throw error;
  }
}

/** Whether two programs say the same thing: the same statements in the same
 * order, token for token, so formatting doesn't count as a change but the
 * text inside a string does. */
export function sameProgram(a: string, b: string) {
  const tokens = (program: string) => JSON.stringify(tokenize(mergeProgram(program, program)).map((token) => [token.t, token.v]));
  return tokens(a) === tokens(b);
}

/** A revision or repair reply that left the program as it was. */
export const OPENUI_NO_CHANGE =
  "OpenUI no-change: Your reply changed no statement; output only the changed or new openui-lang statements that make the requested change";

export interface OpenUIFormatOptions {
  spec: OpenUISpec;
  /** Needed to store pages. */
  runtime: OpenUIRuntime;
  /** Replaces the generated prompt for products with a stable existing prompt. */
  instructions?: string;
  /** Product validation that replaces the generic catalog checks. */
  validate?: (program: string) => string[];
  /** Custom reply extraction or patch merge behavior. */
  extract?: (reply: string) => string;
  merge?: (base: string, patch: string) => string;
  preamble?: string;
  /** Replaces `DEFAULT_OPENUI_RULES`; add to them with `[...DEFAULT_OPENUI_RULES, ...]`. */
  rules?: string[];
  /** More `generateSystemPrompt` options (examples, ...). Edit Mode stays
   * on so the prompt is the same for every request and caches. */
  promptOptions?: Omit<SystemPromptOptions, "preamble" | "additionalRules">;
  /** Largest program. Default 64 KiB. */
  maxProgramBytes?: number;
  /** Largest stored page (program and runtime). Default 1 MiB. */
  maxPageBytes?: number;
  /** Refuse programs too costly to render (`renderCost`), with your
   * catalog's components and functions. Off unless given. */
  cost?: RenderCostCatalog;
}

/**
 * OpenUI Lang as an artifact format: the model writes a short program
 * against your component catalog instead of a whole HTML page. Programs are
 * a fraction of the size of HTML for the same page, parse deterministically,
 * and render natively in the app (`nitrolus/openui/react`) or standalone
 * from the stored page. Revisions and repairs are Edit Mode patches merged
 * by statement name.
 */
export function openuiFormat(
  options: OpenUIFormatOptions,
): ArtifactFormat & { spec: OpenUISpec } {
  const { spec, runtime } = options;
  if (runtime.runtime !== spec.runtime)
    throw new Error(
      `The runtime is for ${runtime.runtime} but the spec is ${spec.runtime}: rebuild one of them`,
    );
  const parser = createParser(spec.schema, spec.root);
  const maxBytes = options.maxProgramBytes ?? 64 * 1024;
  const instructions =
    options.instructions ??
    generateSystemPrompt({
      library: spec,
      promptOptions: {
        bindings: true,
        builtinFunctions: true,
        toolCalls: false,
        ...options.promptOptions,
        editMode: true,
        preamble: options.preamble ?? DEFAULT_OPENUI_PREAMBLE,
        additionalRules: options.rules ?? DEFAULT_OPENUI_RULES,
      },
    });

  const components = new Set(Object.keys(spec.components ?? {}));
  const maxPageBytes = options.maxPageBytes ?? 1024 * 1024;
  const tooCostly = `OpenUI too-costly: Rendering this would evaluate over ${MAX_RENDER_COST.toLocaleString("en-US")} expressions. Refer to each computed value instead of combining a statement with itself repeatedly, and keep @Each templates small, especially inside another @Each or over a long @Range`;

  /** Problems that stop a program rendering as written, phrased for the
   * model to fix. Each starts with `OpenUI <code>` so logs keep the code. */
  function catalogProblems(program: string): string[] {
    if (!program.trim()) return ["OpenUI empty: Return an openui-lang program"];
    if (Buffer.byteLength(program) > maxBytes) return [`OpenUI too-large: The program exceeds ${Math.round(maxBytes / 1024)} KiB; make it smaller`];
    // Before parsing: the parser expands state initial values itself.
    if (options.cost && sourceCost(program) > MAX_RENDER_COST) return [tooCostly];
    let result: ReturnType<typeof parser.parse>;
    try {
      result = parser.parse(program);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return ["OpenUI too-deep: Expressions nest too deeply to parse; flatten them into separate statements"];
    }
    const problems = result.meta.errors
      .filter((error) => error.severity !== "warning")
      .map((error) => `OpenUI ${error.code}: ${error.statementId ? `${error.statementId}: ` : ""}${error.message}`);
    if (!result.root) problems.push(`OpenUI no-root: Define root = ${spec.root}(...) as the first statement`);
    const unresolved = (result.meta as { unresolved?: string[] }).unresolved ?? [];
    if (unresolved.length) problems.push(`OpenUI unresolved: Define every referenced name; missing: ${unresolved.join(", ")}`);
    if (result.queryStatements.length || result.mutationStatements.length)
      problems.push("OpenUI forbidden: Query and Mutation are not available; use literal data");
    const called = calledStatements(program, components);
    if (called.length)
      problems.push(
        `OpenUI called-statement: ${called.join(", ")} ${called.length > 1 ? "are" : "is a"} value${called.length > 1 ? "s" : ""}, not ${called.length > 1 ? "functions" : "a function"}; write the per-item value inline in the @Each template instead of calling it`,
      );
    if (options.cost && renderCost(result, options.cost) > MAX_RENDER_COST) problems.push(tooCostly);
    const steps = forbiddenSteps(result.root);
    if (steps.size) problems.push(`OpenUI forbidden: ${[...steps].map((step) => `@${step}`).join(", ")} cannot be used; buttons only use @Set and @Reset`);
    return problems;
  }

  function check(program: string, context: { previous?: string; title?: string } = {}): string[] {
    const problems = options.validate ? options.validate(program) : catalogProblems(program);
    // A revision or repair must change a statement, not just reformat or repeat it.
    if (context.previous !== undefined && sameProgram(program, context.previous)) problems.unshift(OPENUI_NO_CHANGE);
    if (!problems.length && Buffer.byteLength(openuiDocument(program, context.title ?? "", runtime)) > maxPageBytes)
      problems.push(`OpenUI too-large: The saved page exceeds ${Math.round(maxPageBytes / 1024)} KiB; shorten the program, especially long text and data`);
    return problems.slice(0, 25);
  }

  return {
    id: spec.runtime,
    spec,
    instructions,
    extract: options.extract ?? ((reply) => extractFenced(reply, ["openui", "openui-lang"])),
    merge: options.merge ?? mergeProgram,
    check,
    toDocument: (program, { title }) => ({
      html: openuiDocument(program, title, runtime),
      runtimeVersion: spec.runtime,
    }),
    fromDocument: programFromDocument,
    isVersion: isOpenUIRuntime,
    repairInstruction:
      "Fix only the listed problems: output only the changed or new statements (Edit Mode) against invalidProgram.",
  };
}
