import { describe, expect, it } from 'vitest';
import { createVisualTurnGuard, DUPLICATE_VISUAL } from './visual-guard.js';

describe('createVisualTurnGuard', () => {
  it('lets the first visual run and skips the other kind while it is pending', () => {
    const guard = createVisualTurnGuard();
    const first = guard.claim('explainer');
    expect('settle' in first).toBe(true);
    const second = guard.claim('walkthrough');
    expect(second).toEqual({
      skipped: {
        success: false,
        skipped: DUPLICATE_VISUAL,
        message: expect.stringContaining('a visual explainer is already being prepared in this reply'),
      },
    });
    expect((second as { skipped: { message: string } }).skipped.message).toContain('if it fails, explain in text');
  });

  it('says the winner is already shown once it succeeded', () => {
    const guard = createVisualTurnGuard();
    const first = guard.claim('walkthrough') as { settle: (ok: boolean) => void };
    first.settle(true);
    const second = guard.claim('explainer') as { skipped: { message: string } };
    expect(second.skipped.message).toMatch(/^a code walkthrough is already shown above, so create-artifact was not run/);
  });

  it('releases the turn when the winner fails, so the other kind can still run', () => {
    const guard = createVisualTurnGuard();
    const first = guard.claim('explainer') as { settle: (ok: boolean) => void };
    first.settle(false);
    expect('settle' in guard.claim('walkthrough')).toBe(true);
  });

  it('never blocks a second call of the same kind', () => {
    const guard = createVisualTurnGuard();
    guard.claim('explainer');
    expect('settle' in guard.claim('explainer')).toBe(true);
  });
});

describe('createVisualTurnGuard with parallel calls of the winning kind', () => {
  it('keeps the turn when the first explainer fails but a parallel one succeeds', () => {
    const guard = createVisualTurnGuard();
    const first = guard.claim('explainer') as { settle: (ok: boolean) => void };
    const second = guard.claim('explainer') as { settle: (ok: boolean) => void };
    first.settle(false);
    second.settle(true);
    expect(guard.claim('walkthrough')).toMatchObject({ skipped: { skipped: DUPLICATE_VISUAL } });
  });

  it('stays claimed while any call of the winning kind is still pending', () => {
    const guard = createVisualTurnGuard();
    const first = guard.claim('explainer') as { settle: (ok: boolean) => void };
    guard.claim('explainer');
    first.settle(false);
    expect('skipped' in guard.claim('walkthrough')).toBe(true);
  });

  it('releases only after every call of the winning kind failed, and ignores repeated settles', () => {
    const guard = createVisualTurnGuard();
    const first = guard.claim('explainer') as { settle: (ok: boolean) => void };
    const second = guard.claim('explainer') as { settle: (ok: boolean) => void };
    first.settle(false);
    first.settle(false);
    expect('skipped' in guard.claim('walkthrough')).toBe(true);
    second.settle(false);
    expect('settle' in guard.claim('walkthrough')).toBe(true);
  });
});

describe('createVisualTurnGuard with caller-defined kinds', () => {
  it('names the caller’s tools in the skipped message', () => {
    const guard = createVisualTurnGuard({ diagram: { tool: 'draw-diagram', what: 'a diagram' }, page: { tool: 'make-page', what: 'a page' } });
    guard.claim('diagram');
    expect((guard.claim('page') as { skipped: { message: string } }).skipped.message).toMatch(/^a diagram is already being prepared in this reply, so make-page was not run/);
  });
});
