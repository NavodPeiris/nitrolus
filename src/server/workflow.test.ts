import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it, vi } from 'vitest';
import { defineWorkflow, memoryRunStore, postgresRunSchema, postgresRunStore, workflowRunner, type RunStore } from './workflow.js';

const effects = { search: vi.fn(), save: vi.fn() };
let flaky = 0;
const roadmap = defineWorkflow({
  name: 'build-roadmap',
  async run(input: { goal: string }, { step, waitFor }) {
    const topics = await step('find-topics', async () => {
      effects.search(input.goal);
      return ['sql', 'joins'];
    });
    const draft = await step(
      'draft',
      async () => {
        if (flaky++ < 1) throw new Error('model timeout');
        return topics.map((topic, i) => ({ order: i + 1, topic }));
      },
      { retries: 2, backoffMs: 1 },
    );
    const approval = await waitFor<{ approved: boolean }>('approve');
    if (!approval.approved) return { saved: false };
    await step('save', async () => {
      effects.save(draft);
    });
    return { saved: true, steps: draft.length };
  },
});

async function scenario(store: RunStore) {
  flaky = 0;
  effects.search.mockClear();
  effects.save.mockClear();
  const runner = workflowRunner(store);
  expect(await runner.start(roadmap, 'r1', { goal: 'data analyst' })).toEqual({ runId: 'r1', status: 'waiting', waitingFor: 'approve' });

  // A restart: a new runner on the same store doesn't redo finished steps.
  const restarted = workflowRunner(store);
  expect((await restarted.start(roadmap, 'r1', { goal: 'data analyst' })).status).toBe('waiting');
  await expect(restarted.resume(roadmap, 'r1', 'other')).rejects.toThrow("isn't waiting");
  expect(await restarted.resume(roadmap, 'r1', 'approve', { approved: true })).toEqual({
    runId: 'r1',
    status: 'done',
    output: { saved: true, steps: 2 },
  });
  expect(effects.search).toHaveBeenCalledOnce();
  expect(effects.save).toHaveBeenCalledOnce();
  expect((await restarted.get('r1'))?.steps.draft).toEqual({ output: [{ order: 1, topic: 'sql' }, { order: 2, topic: 'joins' }] });
}

describe('durable workflows', () => {
  it('stores steps, retries, waits for a person, and survives a restart (memory)', () => scenario(memoryRunStore()));

  it('does the same on Postgres', async () => {
    const db = new PGlite();
    await db.exec(postgresRunSchema());
    await scenario(postgresRunStore(db));
    await db.close();
  });

  it('records a failure once retries run out', async () => {
    const runner = workflowRunner(memoryRunStore());
    const broken = defineWorkflow({
      name: 'broken',
      run: async (_: null, { step }) => step('fail', async () => Promise.reject(new Error('down')), { retries: 1, backoffMs: 1 }),
    });
    expect(await runner.start(broken, 'r2', null)).toEqual({ runId: 'r2', status: 'failed', error: 'down' });
  });
});
