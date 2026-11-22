import type { Tape } from './tape.js';

/** What a run said and did, for checks. */
export interface RunRecord {
  text: string;
  toolCalls: { tool: string; input: unknown }[];
  steps: number;
  tokens: number;
}

/** A check on a run: a failure message, or nothing when it passes. */
export type Check = (run: RunRecord) => string | undefined;

/** Ready-made checks: behaviour budgets, not exact wording. */
export const expectRun = {
  calls:
    (tool: string, input?: (input: any) => boolean): Check =>
    (run) =>
      run.toolCalls.some((call) => call.tool === tool && (!input || input(call.input)))
        ? undefined
        : `expected a call to ${tool}${input ? ' with matching input' : ''}; got ${run.toolCalls.map((c) => c.tool).join(', ') || 'none'}`,
  neverCalls:
    (tool: string): Check =>
    (run) =>
      run.toolCalls.some((call) => call.tool === tool) ? `expected no call to ${tool}` : undefined,
  callsInOrder:
    (...tools: string[]): Check =>
    (run) => {
      let at = 0;
      for (const call of run.toolCalls) if (call.tool === tools[at]) at++;
      return at === tools.length ? undefined : `expected calls in order ${tools.join(' → ')}`;
    },
  says:
    (pattern: string | RegExp): Check =>
    (run) =>
      (typeof pattern === 'string' ? run.text.includes(pattern) : pattern.test(run.text))
        ? undefined
        : `expected the reply to match ${pattern}`,
  neverSays:
    (pattern: string | RegExp): Check =>
    (run) =>
      (typeof pattern === 'string' ? run.text.includes(pattern) : pattern.test(run.text))
        ? `expected the reply not to match ${pattern}`
        : undefined,
  atMostSteps:
    (steps: number): Check =>
    (run) =>
      run.steps <= steps ? undefined : `took ${run.steps} steps; the budget is ${steps}`,
  atMostTokens:
    (tokens: number): Check =>
    (run) =>
      run.tokens <= tokens ? undefined : `used ${run.tokens} tokens; the budget is ${tokens}`,
};

/** A run as a record, from a tape. */
export function recordFromTape(tape: Tape): RunRecord {
  let text = '';
  let tokens = 0;
  const toolCalls: RunRecord['toolCalls'] = [];
  for (const step of tape.steps) {
    const parts = step.parts ?? (step.result?.content as { type: string }[] | undefined) ?? [];
    for (const part of parts as any[]) {
      if (part.type === 'text-delta') text += part.delta;
      if (part.type === 'text') text += part.text;
      if (part.type === 'tool-call') {
        let input: unknown = part.input;
        try {
          input = JSON.parse(part.input);
        } catch {
          // Keep the raw text.
        }
        toolCalls.push({ tool: part.toolName, input });
      }
      if (part.type === 'finish') tokens += (part.usage.inputTokens.total ?? 0) + (part.usage.outputTokens.total ?? 0);
    }
    if (step.result) tokens += (step.result.usage.inputTokens.total ?? 0) + (step.result.usage.outputTokens.total ?? 0);
  }
  return { text, toolCalls, steps: tape.steps.length, tokens };
}

/** A run as a record, from a finished `generateText` or awaited `streamText`
 * result's steps. */
export function recordFromSteps(
  steps: readonly { text: string; toolCalls: readonly { toolName: string; input: unknown }[]; usage: { totalTokens?: number } }[],
): RunRecord {
  return {
    text: steps.map((step) => step.text).join(''),
    toolCalls: steps.flatMap((step) => step.toolCalls.map((call) => ({ tool: call.toolName, input: call.input }))),
    steps: steps.length,
    tokens: steps.reduce((sum, step) => sum + (step.usage.totalTokens ?? 0), 0),
  };
}

export interface EvalCase<INPUT> {
  name: string;
  input: INPUT;
  checks: Check[];
}

export interface EvalReport {
  passed: number;
  failed: number;
  cases: { name: string; passed: boolean; failures: string[]; run?: RunRecord; error?: string }[];
}

/**
 * Runs each case and its checks. `run` is the app's own agent call (or a
 * replay of a tape), so the same evals run against live models in CI and
 * against recorded runs offline.
 */
export async function runEvals<INPUT>(
  cases: readonly EvalCase<INPUT>[],
  run: (input: INPUT) => Promise<RunRecord>,
  { concurrency = 4 }: { concurrency?: number } = {},
): Promise<EvalReport> {
  const results: EvalReport['cases'] = new Array(cases.length);
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const index = next++;
      const item = cases[index];
      try {
        const record = await run(item.input);
        const failures = item.checks.map((check) => check(record)).filter((f): f is string => !!f);
        results[index] = { name: item.name, passed: !failures.length, failures, run: record };
      } catch (error) {
        results[index] = { name: item.name, passed: false, failures: ['the run threw'], error: String(error) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, worker));
  const passed = results.filter((result) => result.passed).length;
  return { passed, failed: results.length - passed, cases: results };
}
