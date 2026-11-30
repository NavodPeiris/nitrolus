import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { defineTool } from '../core/tool.js';
import { codeModeTools, defaultCodeModeRoute, runProgram, type CodeRun } from './code-mode.js';

describe('runProgram', () => {
  it('runs a program that calls tools in parallel and returns JSON', async () => {
    const call = vi.fn(async (name: string, input: unknown) => ({ name, input }));
    const result = await runProgram({
      code: `
        const [a, b] = await Promise.all([tools.first({ n: 1 }), tools['second-one']({ n: 2 })]);
        console.log('got', a.name, b.name);
        return { sum: a.input.n + b.input.n };
      `,
      call,
    });
    expect(result).toEqual({ result: { sum: 3 }, logs: ['got first second-one'] });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('returns a failed call as a catchable error, and an uncaught one as the error', async () => {
    const call = async () => {
      throw new Error('no such row');
    };
    expect(await runProgram({ code: 'try { await tools.x({}); } catch (e) { return e.message; }', call })).toEqual({ result: 'no such row' });
    const failed = await runProgram({ code: 'await tools.x({});', call });
    expect(failed.error?.message).toContain('no such row');
  });

  it('reports syntax errors, and stops endless loops and slow programs', async () => {
    const call = async () => null;
    expect((await runProgram({ code: 'return {', call })).error?.message).toMatch(/SyntaxError/);
    const loop = await runProgram({ code: 'while (true) {}', call, limits: { cpuTimeoutMs: 100 } });
    expect(loop.error?.message).toMatch(/CPU|interrupted/i);
    const slow = await runProgram({ code: 'await tools.wait({}); return 1;', call: () => new Promise(() => {}), limits: { timeoutMs: 100 } });
    expect(slow.error?.message).toMatch(/longer than 100 ms/);
  });

  it('enforces the call limit and has no network or timers', async () => {
    const call = async () => 1;
    const many = await runProgram({ code: 'for (let i = 0; i < 5; i++) await tools.x({}); return "ok";', call, limits: { maxCalls: 3 } });
    expect(many.error?.message).toMatch(/at most 3 times/);
    expect((await runProgram({ code: 'return [typeof fetch, typeof setTimeout, typeof require, typeof process];', call })).result).toEqual([
      'undefined',
      'undefined',
      'undefined',
      'undefined',
    ]);
  });
});

describe('codeModeTools', () => {
  const lookup = defineTool({
    name: 'run-query',
    description: 'Run a query. Read-only.',
    input: z.object({ sql: z.string() }),
    output: z.object({ rows: z.array(z.record(z.string(), z.number())) }),
    execute: async ({ sql }) => ({ rows: [{ n: sql.length }] }),
  });
  const note = defineTool({
    name: 'save-note',
    description: 'Save a note.',
    input: z.object({ text: z.string() }),
    ui: { kind: 'activity', labels: { pending: 'Saving...', done: 'Saved', failed: 'x' } },
    execute: async () => ({ ok: true }),
  });
  const card = defineTool({
    name: 'chart',
    description: 'Chart.',
    input: z.object({ title: z.string() }),
    ui: { kind: 'builtin', component: 'chart' },
    execute: async ({ title }) => ({ title, data: [] }),
  });
  const ask = defineTool({ name: 'ask', description: 'Ask.', input: z.object({ q: z.string() }) });

  it('routes server tools to code, keeps cards, questions and commands direct', () => {
    expect(defaultCodeModeRoute(lookup)).toBe('code');
    expect(defaultCodeModeRoute(note)).toBe('code');
    expect(defaultCodeModeRoute(card)).toBe('direct');
    expect(defaultCodeModeRoute(ask)).toBe('direct');
    expect(defaultCodeModeRoute({ ...card, ui: { kind: 'builtin', component: 'data-table', lookup: true } })).toBe('both');
    expect(defaultCodeModeRoute({ ...note, command: { slash: 'note' } })).toBe('both');
  });

  it('describes callable tools as TypeScript, lists lazy ones by name, and runs a program with validation', async () => {
    const { runCode, discover, direct } = codeModeTools([lookup, note, card, ask], { lazy: ['save-note'] });
    expect(direct.map((t) => t.name)).toEqual(['chart', 'ask']);
    expect(runCode.description).toContain('"run-query": (input: {');
    expect(runCode.description).toContain('Promise<{');
    expect(runCode.description).toContain('- save-note: Save a note.');
    expect(runCode.description).not.toContain('"save-note": (input');
    expect((await discover!.execute!({ names: ['save-note'] }, {} as never) as { declarations: string }).declarations).toContain('"save-note": (input: {');

    const updates: CodeRun[] = [];
    const stream = runCode.execute!(
      { code: 'const { rows } = await tools["run-query"]({ sql: "abc" }); await tools["save-note"]({ text: "hi" }); return rows[0].n;' },
      { toolCallId: 'c1' } as never,
    ) as AsyncIterable<CodeRun>;
    for await (const update of stream) updates.push(update);
    const final = updates.at(-1)!;
    expect(final.result).toBe(3);
    expect(final.calls.map((c) => [c.id, c.name, c.status])).toEqual([
      ['c1:1', 'run-query', 'done'],
      ['c1:2', 'save-note', 'done'],
    ]);
    // Progress came first: a call running before it was done.
    expect(updates.some((u) => u.calls.some((c) => c.status === 'running'))).toBe(true);
    expect(JSON.parse(runCode.toModel!(final))).toEqual({ result: 3, toolCalls: 2 });

    // Bad input is rejected before the tool runs.
    const bad = runCode.execute!({ code: 'return await tools["run-query"]({ sql: 1 });' }, { toolCallId: 'c2' } as never) as AsyncIterable<CodeRun>;
    let last: CodeRun | undefined;
    for await (const update of bad) last = update;
    expect(last!.error?.message).toMatch(/Invalid input for run-query/);
    expect(last!.calls[0]!.status).toBe('failed');
  });
});
