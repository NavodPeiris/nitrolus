import { asSchema } from 'ai';
import * as z from 'zod';
import { jsonSchemaToTs } from '../codegen/json-schema-to-ts.js';
import { createManifest } from '../core/manifest.js';
import { hasSealed, withoutSealed } from '../core/sealed.js';
import { defineTool, taintPolicyOf, type DefinedTool } from '../core/tool.js';

/**
 * Code mode: the model writes a short JavaScript program that calls tools,
 * run in a fresh QuickJS (WebAssembly) sandbox per call. One fixed tool
 * (`run-code`) stands for many: the tool list, and so the cached prompt
 * prefix, never changes, and a step that needs five lookups is one call.
 */

/** Limits for one program run. */
export interface CodeModeLimits {
  /** Total time, waits for tools included. */
  timeoutMs: number;
  /** Time spent running the program's own code, waits excluded. */
  cpuTimeoutMs: number;
  memoryBytes: number;
  stackBytes: number;
  maxSourceBytes: number;
  maxResultBytes: number;
  maxLogBytes: number;
  /** Tool calls in one run. */
  maxCalls: number;
  /** Tool calls running at once. */
  maxInFlight: number;
  maxToolInputBytes: number;
  maxToolOutputBytes: number;
}

export const DEFAULT_CODE_MODE_LIMITS: CodeModeLimits = {
  timeoutMs: 30_000,
  cpuTimeoutMs: 5_000,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 1024 * 1024,
  maxSourceBytes: 64 * 1024,
  maxResultBytes: 256 * 1024,
  maxLogBytes: 16 * 1024,
  maxCalls: 50,
  maxInFlight: 10,
  maxToolInputBytes: 256 * 1024,
  maxToolOutputBytes: 1024 * 1024,
};

/** A tool call a program made, as the chat shows it. */
export interface ProgramCall {
  id: string;
  name: string;
  input: unknown;
  status: 'running' | 'done' | 'failed';
  error?: string;
}

/** What a program run gives back. */
export interface ProgramResult {
  result?: unknown;
  logs?: string[];
  error?: { name: string; message: string };
}

/** The error a program sees, and the model reads. */
export class CodeModeError extends Error {
  constructor(
    readonly code: 'timeout' | 'cpu-timeout' | 'limit' | 'aborted' | 'setup',
    message: string,
  ) {
    super(message);
    this.name = 'CodeModeError';
  }
}

const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

type QuickJSModule = {
  newRuntime: () => {
    setMemoryLimit: (bytes: number) => void;
    setMaxStackSize: (bytes: number) => void;
    setInterruptHandler: (handler: () => boolean) => void;
    newContext: () => any;
    executePendingJobs: () => { error?: { dispose(): void }; dispose?: () => void } | any;
    dispose: () => void;
  };
};

let quickjs: Promise<QuickJSModule> | undefined;
/** The QuickJS module, loaded once, on first use: apps without code mode
 * never load it. */
function loadQuickJS(): Promise<QuickJSModule> {
  quickjs ??= (async () => {
    try {
      const core = await import('quickjs-emscripten-core' as string);
      const variant = (await import('@jitl/quickjs-wasmfile-release-sync' as string)).default;
      return (await core.newQuickJSWASMModuleFromVariant(variant)) as QuickJSModule;
    } catch (error) {
      quickjs = undefined;
      throw new CodeModeError(
        'setup',
        `Code mode needs QuickJS: pnpm add quickjs-emscripten-core @jitl/quickjs-wasmfile-release-sync (${String(error)})`,
      );
    }
  })();
  return quickjs;
}

/** Wraps the program: `tools`, `console`, top-level await and return. */
const PRELUDE = `
const tools = new Proxy({}, { get: (_, name) => typeof name !== 'string' || name === 'then' ? undefined :
  (input) => __call(name, JSON.stringify(input === undefined ? {} : input)).then((text) => JSON.parse(text)) });
const __text = (args) => args.map((a) => typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })()).join(' ');
const console = { log: (...a) => __log(__text(a)), info: (...a) => __log(__text(a)), warn: (...a) => __log(__text(a)), error: (...a) => __log(__text(a)), debug: (...a) => __log(__text(a)) };
`;

/**
 * Runs one program in a fresh sandbox. `call` runs a tool for it on the
 * host; inputs and outputs cross as JSON, so no host object gets in. The
 * program can't reach the network, files, timers or modules.
 */
export async function runProgram({
  code,
  call,
  limits: overrides,
  signal,
}: {
  code: string;
  call: (name: string, input: unknown) => Promise<unknown>;
  limits?: Partial<CodeModeLimits>;
  signal?: AbortSignal;
}): Promise<ProgramResult> {
  const limits = { ...DEFAULT_CODE_MODE_LIMITS, ...overrides };
  if (bytes(code) > limits.maxSourceBytes)
    return { error: { name: 'CodeModeError', message: `The program is longer than ${limits.maxSourceBytes} bytes.` } };
  const QuickJS = await loadQuickJS();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(limits.stackBytes);
  const context = runtime.newContext();

  const logs: string[] = [];
  let logBytes = 0;
  let calls = 0;
  let inFlight = 0;
  let finished = false;
  let stopped: CodeModeError | undefined;
  // CPU time: only while the program's own code runs.
  let cpuUsed = 0;
  let sliceStart = 0;
  runtime.setInterruptHandler(() => !!stopped || (sliceStart > 0 && cpuUsed + (Date.now() - sliceStart) > limits.cpuTimeoutMs));
  const runGuest = <T>(work: () => T): T => {
    sliceStart = Date.now();
    try {
      return work();
    } finally {
      cpuUsed += Date.now() - sliceStart;
      sliceStart = 0;
    }
  };
  const pump = () => {
    if (finished) return;
    const jobs = runGuest(() => runtime.executePendingJobs());
    if (jobs?.error) jobs.error.dispose();
    else jobs?.dispose?.();
  };

  let settle!: (outcome: { value?: string; error?: string }) => void;
  const outcome = new Promise<{ value?: string; error?: string }>((resolve) => (settle = resolve));
  const live = new Set<{ dispose(): void }>();

  const define = (name: string, fn: (...args: any[]) => any) => {
    const handle = context.newFunction(name, fn);
    context.setProp(context.global, name, handle);
    handle.dispose();
  };
  define('__log', (textHandle: any) => {
    const text = context.getString(textHandle);
    if (logBytes >= limits.maxLogBytes) return;
    const kept = text.slice(0, limits.maxLogBytes - logBytes);
    logBytes += bytes(kept);
    logs.push(kept);
  });
  define('__done', (valueHandle: any) => settle({ value: context.getString(valueHandle) }));
  define('__fail', (errorHandle: any) => settle({ error: context.getString(errorHandle) }));
  define('__call', (nameHandle: any, inputHandle: any) => {
    const name = context.getString(nameHandle);
    const inputText = context.getString(inputHandle);
    const deferred = context.newPromise();
    live.add(deferred);
    const reject = (message: string) => {
      if (finished) return;
      const error = context.newError(message);
      deferred.reject(error);
      error.dispose();
      deferred.dispose();
      live.delete(deferred);
      pump();
    };
    if (++calls > limits.maxCalls) {
      queueMicrotask(() => reject(`A program may call tools at most ${limits.maxCalls} times.`));
      return deferred.handle;
    }
    if (inFlight >= limits.maxInFlight) {
      queueMicrotask(() => reject(`At most ${limits.maxInFlight} tool calls can run at once; await some first.`));
      return deferred.handle;
    }
    if (bytes(inputText) > limits.maxToolInputBytes) {
      queueMicrotask(() => reject(`The input to ${name} is larger than ${limits.maxToolInputBytes} bytes.`));
      return deferred.handle;
    }
    inFlight++;
    void (async () => {
      try {
        const output = await call(name, JSON.parse(inputText));
        const text = JSON.stringify(output === undefined ? null : output);
        if (bytes(text) > limits.maxToolOutputBytes) throw new Error(`${name} returned more than ${limits.maxToolOutputBytes} bytes.`);
        if (finished) return;
        const value = context.newString(text);
        deferred.resolve(value);
        value.dispose();
        deferred.dispose();
        live.delete(deferred);
        pump();
      } catch (error) {
        reject(error instanceof Error ? error.message : String(error));
      } finally {
        inFlight--;
      }
    })();
    return deferred.handle;
  });

  const source = `${PRELUDE}\n(async () => {\n${code}\n})().then(
    (value) => { const text = JSON.stringify(value === undefined ? null : value); __done(text === undefined ? 'null' : text); },
    (error) => __fail(error && error.stack ? String(error) + '\\n' + error.stack : String(error)));`;

  const stop = (error: CodeModeError) => {
    stopped ??= error;
    settle({ error: error.message });
  };
  const timer = setTimeout(() => stop(new CodeModeError('timeout', `The program ran longer than ${limits.timeoutMs} ms.`)), limits.timeoutMs);
  const onAbort = () => stop(new CodeModeError('aborted', 'The program was stopped.'));
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const evaluated = runGuest(() => context.evalCode(source, 'program.js'));
    if (evaluated.error) {
      const error = context.dump(evaluated.error);
      evaluated.error.dispose();
      const message = cpuUsed > limits.cpuTimeoutMs ? `The program used more than ${limits.cpuTimeoutMs} ms of CPU.` : describe(error);
      return { ...(logs.length && { logs }), error: { name: 'Error', message } };
    }
    evaluated.value.dispose();
    pump();
    const { value, error } = await outcome;
    if (stopped) return { ...(logs.length && { logs }), error: { name: 'CodeModeError', message: stopped.message } };
    if (error !== undefined) {
      const message = cpuUsed > limits.cpuTimeoutMs ? `The program used more than ${limits.cpuTimeoutMs} ms of CPU.` : error;
      return { ...(logs.length && { logs }), error: { name: 'Error', message } };
    }
    if (bytes(value ?? '') > limits.maxResultBytes)
      return { ...(logs.length && { logs }), error: { name: 'CodeModeError', message: `The result is larger than ${limits.maxResultBytes} bytes; return less.` } };
    return { result: JSON.parse(value ?? 'null'), ...(logs.length && { logs }) };
  } finally {
    finished = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    for (const handle of live) handle.dispose();
    try {
      context.dispose();
      runtime.dispose();
    } catch {
      // A run stopped mid-flight can leave QuickJS objects behind; start a
      // fresh module next time rather than reuse a damaged one.
      quickjs = undefined;
    }
  }
}

function describe(error: unknown) {
  if (error && typeof error === 'object') {
    const { name, message, stack } = error as { name?: string; message?: string; stack?: string };
    return [`${name ?? 'Error'}: ${message ?? ''}`, stack].filter(Boolean).join('\n');
  }
  return String(error);
}

// ── Tools ────────────────────────────────────────────────────────────────

/** How a tool is reached: only from programs, also directly, or only directly. */
export type CodeModeRoute = 'code' | 'both' | 'direct';

export interface CodeModeOptions {
  /** Which tools programs can call, and whether the model can still call
   * them directly. Return undefined for the default:
   * - questions, approvals, client tools, page-specific tools and tools
   *   whose tainted calls need approval stay direct;
   * - a tool with a card stays direct, unless it's a `lookup` (then both);
   * - a tool with a `/` command is both, so the command still runs it;
   * - every other server tool is code only. */
  route?: (tool: DefinedTool) => CodeModeRoute | undefined;
  /** Tools listed by name only: the model gets their signatures from
   * `discover-tools` when it needs them. Programs can always call them. */
  lazy?: readonly string[] | ((tool: DefinedTool) => boolean);
  limits?: Partial<CodeModeLimits>;
}

export const RUN_CODE_TOOL = 'run-code';
export const DISCOVER_TOOLS_TOOL = 'discover-tools';

/** The default route for a tool. */
export function defaultCodeModeRoute(tool: DefinedTool): CodeModeRoute {
  if (tool.execution !== 'server' || tool.availableOn || taintPolicyOf(tool) !== 'allow') return 'direct';
  const ui = tool.ui;
  if (ui && (ui.kind === 'builtin' || ui.kind === 'card')) return ui.lookup ? 'both' : 'direct';
  return tool.command ? 'both' : 'code';
}

/** One tool as a TypeScript member of `tools`, with its description. */
function signature(tool: { name: string; description?: string; input: unknown; output?: unknown }) {
  const doc = tool.description ? `  /** ${tool.description.replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim()} */\n` : '';
  const input = jsonSchemaToTs(tool.input as never, '  ');
  const output = tool.output ? jsonSchemaToTs(tool.output as never, '  ') : 'unknown';
  return `${doc}  ${JSON.stringify(tool.name)}: (input: ${input}) => Promise<${output}>;`;
}

const firstSentence = (text = '') => text.split(/(?<=[.!?])\s/)[0]?.slice(0, 140) ?? '';

/** What `run-code` returns: what the program returned or threw, its logs,
 * and the tool calls it made (for the chat; the model gets the rest). */
export type CodeRun = ProgramResult & { calls: ProgramCall[] };

/**
 * The code mode tools for a chat's tools: `run-code`, and `discover-tools`
 * when some are lazy. Returns them with the routing, so `createChat` can
 * leave code-only tools out of the model's tool list.
 */
export function codeModeTools<CONTEXT>(tools: readonly DefinedTool<any, any, CONTEXT>[], options: CodeModeOptions = {}) {
  const routes = new Map<string, CodeModeRoute>();
  for (const tool of tools) routes.set(tool.name, options.route?.(tool) ?? defaultCodeModeRoute(tool));
  const callable = tools.filter((tool) => routes.get(tool.name) !== 'direct');
  const byName = new Map(callable.map((tool) => [tool.name, tool]));
  const isLazy =
    typeof options.lazy === 'function'
      ? options.lazy
      : (tool: DefinedTool) => (options.lazy as readonly string[] | undefined)?.includes(tool.name) ?? false;
  const manifest = new Map(createManifest(callable, { includeDescriptions: true }).tools.map((tool) => [tool.name, tool]));
  const eager = callable.filter((tool) => !isLazy(tool));
  const lazy = callable.filter((tool) => isLazy(tool));

  const description = [
    'Run a short JavaScript program that calls tools: do several steps in one call, run independent calls in parallel with Promise.all, ' +
      'filter or combine results, and compute exactly instead of by hand.',
    'Write plain JavaScript (no TypeScript types). Top-level await and return work. Return a JSON value: that is what you get back, ' +
      'with any console.log output. Return only what you need, not whole results.',
    'Call a tool through `tools` and await it: `const rows = await tools["run-query"]({ sql: "SELECT 1" })`. A failed call throws; catch it to go on.',
    'There is no network, file system, timers or modules.',
    '',
    '```ts',
    'declare const tools: {',
    ...eager.map((tool) => signature(manifest.get(tool.name)!)),
    '};',
    '```',
    ...(lazy.length
      ? [
          '',
          `More tools are callable the same way. Get their signatures with ${DISCOVER_TOOLS_TOOL} first:`,
          ...lazy.map((tool) => `- ${tool.name}: ${firstSentence(tool.description)}`),
        ]
      : []),
  ].join('\n');

  const runCode = defineTool<{ code: string }, CodeRun, CONTEXT>({
    name: RUN_CODE_TOOL,
    description,
    input: z.object({ code: z.string().min(1).describe('The JavaScript program') }),
    ui: {
      kind: 'activity',
      innerCalls: true,
      labels: { pending: 'Running code...', done: 'Ran code', failed: "The code didn't run." },
    },
    execute: (async function* (input: { code: string }, context: CONTEXT & { signal?: AbortSignal; toolCallId?: string }) {
      const calls: ProgramCall[] = [];
      // Progress for the chat: each call as it starts and ends.
      const updates: CodeRun[] = [];
      let wake: (() => void) | undefined;
      const push = () => {
        updates.push({ calls: calls.map((c) => ({ ...c })) });
        wake?.();
      };
      const run = runProgram({
        code: input.code,
        limits: options.limits,
        signal: context.signal,
        call: async (name, args) => {
          const tool = byName.get(name);
          if (!tool) throw new Error(`There is no tool "${name}". Use the names in the run-code description.`);
          const entry: ProgramCall = { id: `${context.toolCallId ?? 'code'}:${calls.length + 1}`, name, input: args, status: 'running' };
          calls.push(entry);
          push();
          try {
            const schema = asSchema(tool.input);
            const checked = schema.validate ? await schema.validate(args) : { success: true as const, value: args };
            if (!checked.success) throw new Error(`Invalid input for ${name}: ${checked.error.message}`);
            let output = await tool.execute!(checked.value, { ...context, toolCallId: entry.id });
            if (output && typeof (output as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
              let last: unknown;
              for await (const value of output as AsyncIterable<unknown>) last = value;
              output = last;
            }
            entry.status = 'done';
            push();
            // Sealed fields never reach the model, so never the program.
            return tool.output && hasSealed(tool.output) ? withoutSealed(tool.output, output) : output;
          } catch (error) {
            entry.status = 'failed';
            entry.error = error instanceof Error ? error.message : String(error);
            push();
            throw error;
          }
        },
      });
      let done = false;
      let result: ProgramResult = {};
      run.then(
        (value) => {
          result = value;
          done = true;
          wake?.();
        },
        (error) => {
          result = { error: { name: 'CodeModeError', message: error instanceof Error ? error.message : String(error) } };
          done = true;
          wake?.();
        },
      );
      while (!done || updates.length) {
        if (!updates.length) await new Promise<void>((resolve) => (wake = resolve));
        wake = undefined;
        const next = updates.shift();
        if (next && !done) yield next;
        else if (next && done) updates.length = 0;
      }
      yield { ...result, calls };
    }) as never,
    // The model gets what the program returned or threw, and its logs.
    toModel: ({ result, logs, error, calls }) =>
      JSON.stringify({
        ...(error ? { error: error.message } : { result }),
        ...(logs?.length && { logs }),
        toolCalls: calls.length,
      }),
  });

  const discover = lazy.length
    ? defineTool<{ names: string[] }, { declarations: string }, CONTEXT>({
        name: DISCOVER_TOOLS_TOOL,
        description: `Get the TypeScript signatures of tools that ${RUN_CODE_TOOL} programs can call but its description only names.`,
        input: z.object({
          names: z
            .array(z.enum(lazy.map((tool) => tool.name) as [string, ...string[]]))
            .min(1)
            .describe('The tools you want to call'),
        }),
        ui: { kind: 'activity', labels: { pending: 'Looking up tools...', done: 'Looked up tools', failed: "Couldn't look up tools." } },
        execute: async ({ names }) => ({
          declarations: ['declare const tools: {', ...names.map((name) => signature(manifest.get(name)!)), '};'].join('\n'),
        }),
        toModel: ({ declarations }) => declarations,
      })
    : undefined;

  return {
    runCode,
    discover,
    /** Tools the model calls directly (the code mode tools not included). */
    direct: tools.filter((tool) => routes.get(tool.name) !== 'code'),
    routes,
  };
}
