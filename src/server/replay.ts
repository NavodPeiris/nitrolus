import { convertToModelMessages, jsonSchema, stepCountIs, streamText, tool, wrapLanguageModel, type LanguageModel, type ToolSet } from 'ai';
import { expectRun, recordFromTape, type Check, type RunRecord } from '../engine/evals.js';
import { diffTapes, emptyTape, recordModel, recordTools, replayModel, replayTools, type Tape, type TapeDiff } from '../engine/tape.js';
import { modelView } from './compact.js';
import type { Recording } from './recorder.js';

export interface RerunOptions {
  /** The model to run with. Without it the recorded replies stand in for
   * the model: no network, no cost, the same result every time, while your
   * tools' current code runs if you pass `tools`. */
  model?: LanguageModel;
  /** With `model`: replay the recorded steps before this one, then go live
   * (rewind to the step that went wrong and try the fix there). */
  forkAt?: number;
  /** A changed system prompt; the recorded one otherwise. */
  system?: string | ((recording: Recording) => string | Promise<string>);
  /** The tools to run, e.g. `toolSet(tools, context)`. Without them, the
   * recorded results answer each call, matched by id or by input. */
  tools?: ToolSet | ((recording: Recording) => ToolSet | Promise<ToolSet>);
  maxSteps?: number;
}

export interface Rerun {
  record: RunRecord;
  tape: Tape;
  /** Where the new run said or did something the recorded one didn't. */
  diff: TapeDiff;
  error?: string;
}

/** Tools rebuilt from the recording: their schemas from the first model
 * call, their results from the tape. Tools that never ran there (questions,
 * browser tools) stay without `execute`, so the run stops on them as it did. */
function recordedTools(recording: Recording): ToolSet {
  const offered = (recording.tape.steps[0]?.request.tools ?? []) as { type: string; name: string; description?: string; inputSchema?: unknown }[];
  const ran = new Set(Object.values(recording.tape.tools).map((call) => call.tool));
  const tools: ToolSet = {};
  for (const offeredTool of offered) {
    if (offeredTool.type !== 'function') continue;
    tools[offeredTool.name] = tool({
      description: offeredTool.description,
      inputSchema: jsonSchema<unknown>((offeredTool.inputSchema ?? { type: 'object' }) as never),
      ...(ran.has(offeredTool.name) && { execute: async () => undefined }),
    } as never) as ToolSet[string];
  }
  return replayTools(tools, recording.tape);
}

/**
 * Runs a recorded turn again: from the tape alone (free and repeatable),
 * with your tools' current code, or with a new model or prompt, from the
 * start or from a step (`forkAt`). Returns what the run did and how it
 * differs from the recording.
 */
export async function rerun(recording: Recording, options: RerunOptions = {}): Promise<Rerun> {
  const tape = emptyTape();
  const base = options.model
    ? options.forkAt !== undefined
      ? replayModel(recording.tape, { atStep: options.forkAt, live: options.model as never })
      : options.model
    : replayModel(recording.tape);
  const model = wrapLanguageModel({ model: base as never, middleware: recordModel(tape) });
  const given = typeof options.tools === 'function' ? await options.tools(recording) : options.tools;
  const tools = recordTools(given ?? recordedTools(recording), tape);
  const system = typeof options.system === 'function' ? await options.system(recording) : (options.system ?? recording.system);
  let error: string | undefined;
  try {
    const result = streamText({
      model,
      system,
      messages: await convertToModelMessages(modelView([...recording.history, recording.message]), { tools }),
      tools,
      stopWhen: stepCountIs(options.maxSteps ?? 10),
      onError: ({ error: failure }) => {
        error = String((failure as Error)?.message ?? failure);
      },
    });
    await result.consumeStream();
  } catch (failure) {
    error = String((failure as Error)?.message ?? failure);
  }
  return { record: recordFromTape(tape), tape, diff: diffTapes(recording.tape, tape), ...(error && { error }) };
}

/** Checks a kept recording must pass, as data (an eval file holds them). */
export interface Expectations {
  calls?: string[];
  neverCalls?: string[];
  callsInOrder?: string[];
  says?: string[];
  neverSays?: string[];
  atMostSteps?: number;
  atMostTokens?: number;
}

/** A recording kept as a check: replayed on every release. */
export interface EvalFile {
  version: 1;
  name?: string;
  recording: Recording;
  /** Without it, the case reports whether the run changed, and never fails. */
  expect?: Expectations;
}

/** A recording as an eval file, with what it must do from now on. */
export const evalFile = (recording: Recording, expect?: Expectations, name?: string): EvalFile => ({
  version: 1,
  ...(name && { name }),
  recording: { ...recording, labels: [...new Set([...recording.labels, 'check'])] },
  ...(expect && { expect }),
});

/** Expectations as checks. */
export function checksFrom(expect: Expectations = {}): Check[] {
  return [
    ...(expect.calls ?? []).map((name) => expectRun.calls(name)),
    ...(expect.neverCalls ?? []).map((name) => expectRun.neverCalls(name)),
    ...(expect.callsInOrder?.length ? [expectRun.callsInOrder(...expect.callsInOrder)] : []),
    ...(expect.says ?? []).map((text) => expectRun.says(text)),
    ...(expect.neverSays ?? []).map((text) => expectRun.neverSays(text)),
    ...(expect.atMostSteps !== undefined ? [expectRun.atMostSteps(expect.atMostSteps)] : []),
    ...(expect.atMostTokens !== undefined ? [expectRun.atMostTokens(expect.atMostTokens)] : []),
  ];
}

export interface RecordingReport {
  passed: number;
  failed: number;
  /** Cases without checks whose run differs from the recording. */
  changed: number;
  /** Passed out of the cases with checks (1 when none have checks). */
  passRate: number;
  cases: {
    name: string;
    id: string;
    status: 'passed' | 'failed' | 'changed' | 'same';
    failures: string[];
    diff?: TapeDiff['steps'];
    error?: string;
  }[];
}

/**
 * Runs kept recordings again and checks them: last week's real
 * conversations against a fix, or every kept bug on every release.
 * `checks` apply to every case on top of each file's own.
 */
export async function runRecordingEvals(
  files: readonly EvalFile[],
  { concurrency = 4, checks = [], ...options }: RerunOptions & { concurrency?: number; checks?: Check[] } = {},
): Promise<RecordingReport> {
  const cases: RecordingReport['cases'] = new Array(files.length);
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const index = next++;
      const file = files[index]!;
      const name = file.name ?? file.recording.message.parts.map((part) => (part as { text?: string }).text ?? '').join(' ').slice(0, 60) ?? file.recording.id;
      const all = [...checksFrom(file.expect), ...checks];
      const run = await rerun(file.recording, options);
      const failures = all.map((check) => check(run.record)).filter((failure): failure is string => !!failure);
      if (run.error && all.length) failures.push(`the run failed: ${run.error}`);
      cases[index] = {
        name,
        id: file.recording.id,
        status: all.length ? (failures.length ? 'failed' : 'passed') : run.diff.same ? 'same' : 'changed',
        failures,
        ...(!run.diff.same && { diff: run.diff.steps }),
        ...(run.error && { error: run.error }),
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  const passed = cases.filter((c) => c.status === 'passed').length;
  const failed = cases.filter((c) => c.status === 'failed').length;
  return { passed, failed, changed: cases.filter((c) => c.status === 'changed').length, passRate: passed + failed ? passed / (passed + failed) : 1, cases };
}

/**
 * Whether a report is good enough to release against a baseline: no case
 * that passed now fails, and the pass rate dropped by at most `maxDrop`
 * (e.g. 0.05). New failures that weren't in the baseline count too.
 */
export function compareReports(baseline: RecordingReport, current: RecordingReport, { maxDrop = 0 }: { maxDrop?: number } = {}) {
  const key = (c: RecordingReport['cases'][number]) => `${c.id} ${c.name}`;
  const before = new Map(baseline.cases.map((c) => [key(c), c.status]));
  const regressions = current.cases.filter((c) => c.status === 'failed' && before.get(key(c)) === 'passed').map((c) => c.name);
  const drop = baseline.passRate - current.passRate;
  return { ok: !regressions.length && drop <= maxDrop + 1e-9, regressions, drop };
}
