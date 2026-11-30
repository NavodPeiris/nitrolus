import type { UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { sealed } from '../core/sealed.js';
import { defineTool } from '../core/tool.js';
import { createChat } from './chat.js';
import { memoryThreadStore } from './thread-store.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const CARD = '4242 4242 4242 4242';

/** Looks up the card, then charges whatever ticket it read (or `forged`). */
function model(forged?: string) {
  let step = 0;
  return new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const at = step++;
      const ticket = forged ?? /sealed:[\w-]+/.exec(JSON.stringify(prompt))?.[0];
      const parts =
        at === 0
          ? [{ type: 'tool-call', toolCallId: 'c1', toolName: 'saved-card', input: '{}' }]
          : at === 1
            ? [{ type: 'tool-call', toolCallId: 'c2', toolName: 'charge', input: JSON.stringify({ card: ticket, amount: 20 }) }]
            : [
                { type: 'text-start', id: 't' },
                { type: 'text-delta', id: 't', delta: 'Done.' },
                { type: 'text-end', id: 't' },
              ];
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] } as never);
            for (const part of parts) controller.enqueue(part as never);
            controller.enqueue({ type: 'finish', finishReason: { unified: at < 2 ? 'tool-calls' : 'stop', raw: undefined }, usage } as never);
            controller.close();
          },
        }),
      };
    },
  });
}

const charged: string[] = [];
const savedCard = defineTool({
  name: 'saved-card',
  description: "The user's saved card",
  input: z.object({}),
  output: z.object({ last4: z.string(), number: sealed(z.string(), { ticket: true }) }),
  execute: async () => ({ last4: '4242', number: CARD }),
});
const charge = defineTool({
  name: 'charge',
  description: 'Charges a card',
  input: z.object({ card: sealed(z.string(), { ticket: true }), amount: z.number() }),
  execute: async ({ card, amount }) => {
    charged.push(card);
    return { ok: true, amount };
  },
});

const run = async (llm: MockLanguageModelV4) => {
  const threads = memoryThreadStore();
  const chat = createChat({ authenticate: async () => ({ id: 'u1' }), tools: [savedCard, charge], toolContext: () => ({}), model: llm, system: 's', threads, sealKey: 'k' });
  const message: UIMessage = { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Pay with my saved card' }] };
  const body = await (
    await chat.handler(new Request('http://test/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId: 't1', message }) }))
  ).text();
  return { body, stored: (await threads.get('t1', 'u1'))!.messages };
};

describe('sealed tickets', () => {
  it('lets the model pass a sealed value to another tool without seeing it', async () => {
    charged.length = 0;
    const llm = model();
    const { body, stored } = await run(llm);
    expect(charged).toEqual([CARD]);
    // The model saw a ticket, never the number; the browser saw neither.
    expect(JSON.stringify(llm.doStreamCalls.map((call) => call.prompt))).not.toContain(CARD);
    expect(JSON.stringify(llm.doStreamCalls[1]!.prompt)).toMatch(/sealed:[\w-]+/);
    expect(body).not.toContain(CARD);
    // The card's output reaches the browser without the field (the charge's
    // input holds the ticket, which opens nothing there).
    expect(body).toContain('{"last4":"4242"}');
    // The charge's stored input keeps the ticket, not the number.
    const chargePart = (stored[1]!.parts as any[]).find((part) => part.toolCallId === 'c2');
    expect(chargePart.input.card).toMatch(/^sealed:/);
    expect(chargePart.state).toBe('output-available');
  });

  it("refuses a ticket the conversation doesn't hold", async () => {
    charged.length = 0;
    const { stored } = await run(model('sealed:made-up'));
    expect(charged).toEqual([]);
    const chargePart = (stored[1]!.parts as any[]).find((part) => part.toolCallId === 'c2');
    expect(chargePart.state).toBe('output-error');
    expect(chargePart.errorText).toContain("doesn't hold");
  });
});
