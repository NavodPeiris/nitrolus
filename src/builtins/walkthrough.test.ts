import { describe, expect, it } from 'vitest';
import { walkthroughProblem, type Walkthrough } from './schemas.js';
import { walkthroughTool } from './tools.js';

const walkthrough: Walkthrough = {
  title: 'Shipped orders',
  language: 'sql',
  code: 'SELECT id\nFROM orders\nWHERE status = \'shipped\'',
  steps: [
    { fromLine: 2, toLine: 2, label: 'FROM orders', note: 'Start with every order.', columns: ['id', 'status'], rows: [{ cells: [1, 'shipped'] }, { cells: [2, 'pending'] }] },
    { fromLine: 3, toLine: 3, label: "WHERE status = 'shipped'", note: 'Keep shipped ones.', columns: ['id', 'status'], rows: [{ cells: [1, 'shipped'], highlight: true }] },
  ],
};

describe('walkthrough', () => {
  it('finds what the schema cannot: lines out of range, rows of the wrong width', () => {
    expect(walkthroughProblem(walkthrough)).toBeUndefined();
    expect(walkthroughProblem({ ...walkthrough, steps: [walkthrough.steps[0]!, { ...walkthrough.steps[1]!, toLine: 9 }] })).toMatch(/lines 3-9, but the code has lines 1-3/);
    expect(
      walkthroughProblem({ ...walkthrough, steps: [walkthrough.steps[0]!, { ...walkthrough.steps[1]!, rows: [{ cells: [1] }] }] }),
    ).toMatch(/row 1 has 1 values for 2 columns/);
  });

  it('plays a good walkthrough and sends a bad one back, with the app check too', async () => {
    const tool = walkthroughTool({ check: async ({ steps }) => (steps.length < 3 ? 'Show at least three steps.' : undefined) });
    expect(tool.name).toBe('code-walkthrough');
    expect(tool.ui).toMatchObject({ kind: 'builtin', component: 'walkthrough' });
    const sent = (await tool.execute!(walkthrough, {} as never)) as { success: boolean; message?: string };
    expect(sent).toEqual({ success: false, message: 'Show at least three steps. Fix it and call code-walkthrough again.' });
    expect(tool.toModel!(sent as never)).toContain('Show at least three steps.');

    // Tries are capped per reply: after two send-backs since the user's
    // message, the third tells the model to stop.
    const sendBack = (id: string) => ({
      role: 'tool' as const,
      content: [{ type: 'tool-result' as const, toolCallId: id, toolName: 'code-walkthrough', output: { type: 'text' as const, value: 'Bad. Fix it and call code-walkthrough again.' } }],
    });
    const messages = [{ role: 'user' as const, content: 'Walk me through it' }, sendBack('a'), sendBack('b')];
    const third = (await tool.execute!(walkthrough, { messages } as never)) as { message: string };
    expect(third.message).toMatch(/last try: don't call code-walkthrough again in this reply/);
    // Earlier replies don't count.
    const fresh = (await tool.execute!(walkthrough, { messages: [...messages, { role: 'user' as const, content: 'Again' }] } as never)) as { message: string };
    expect(fresh.message).toMatch(/Fix it and call code-walkthrough again/);

    const plain = walkthroughTool();
    const played = await plain.execute!(walkthrough, {} as never);
    expect(played).toMatchObject({ success: true, title: 'Shipped orders' });
    expect(plain.toModel!(played as never)).toMatch(/playing for the user \(2 steps\)/);
  });
});
