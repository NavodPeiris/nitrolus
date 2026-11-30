import { APICallError, type UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { defineTool } from '../core/tool.js';
import { createChat } from './chat.js';
import { memoryThreadStore } from './thread-store.js';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const text = (value: string) => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: value },
  { type: 'text-end', id: 't' },
];
const stream = (parts: unknown[]) =>
  new ReadableStream({
    start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      for (const part of parts) controller.enqueue(part);
      const calls = parts.some((p) => (p as { type: string }).type === 'tool-call');
      controller.enqueue({ type: 'finish', finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined }, usage });
      controller.close();
    },
  });
const scripted = (...steps: unknown[][]) => {
  let index = 0;
  return new MockLanguageModelV4({ doStream: async () => ({ stream: stream(steps[index++] ?? text('(none)')) as never }) });
};

const lookup = defineTool({ name: 'lookup', description: 'Looks up', input: z.object({ q: z.string() }), execute: async ({ q }) => ({ found: q }) });
const fill = defineTool({
  name: 'fill',
  description: 'Fills a form',
  input: z.object({ fields: z.array(z.object({ name: z.string(), value: z.string() })) }),
  execute: async ({ fields }) => ({ filled: fields.length }),
});

function setup(model: MockLanguageModelV4, extra: object = {}) {
  const threads = memoryThreadStore();
  const chat = createChat({ authenticate: async () => ({ id: 'u1' }), tools: [lookup, fill], toolContext: () => ({}), model, system: 's', threads, engine: 'single-pass', ...extra });
  const send = async (id: string, value: string) =>
    (
      await chat.handler(
        new Request('http://test/api/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ threadId: 't1', message: { id, role: 'user', parts: [{ type: 'text', text: value }] } satisfies UIMessage }),
        }),
      )
    ).text();
  return { send, stored: async () => (await threads.get('t1', 'u1'))!.messages };
}

describe('single-pass engine', () => {
  it('keeps provider metadata (thinking and thought signatures) for the next step and the next turn', async () => {
    const model = scripted(
      [
        { type: 'reasoning-start', id: 'r' },
        { type: 'reasoning-delta', id: 'r', delta: 'Let me look.' },
        { type: 'reasoning-delta', id: 'r', delta: '', providerMetadata: { anthropic: { signature: 'sig-1' } } },
        { type: 'reasoning-end', id: 'r' },
        { type: 'tool-call', toolCallId: 'c1', toolName: 'lookup', input: '{"q":"joins"}', providerMetadata: { google: { thoughtSignature: 'ts-1' } } },
      ],
      text('Found it.'),
      text('Again.'),
    );
    const { send, stored } = setup(model);
    const body = await send('m1', 'Look up joins');
    expect(body).toContain('"providerMetadata":{"anthropic":{"signature":"sig-1"}}');

    // The next step sends the signatures back with the reasoning and the call.
    const next = JSON.stringify(model.doStreamCalls[1]!.prompt);
    expect(next).toContain('"signature":"sig-1"');
    expect(next).toContain('"thoughtSignature":"ts-1"');

    // They're stored on the parts, so the next turn sends them too.
    const reply = (await stored())[1]!.parts as any[];
    expect(reply.find((p) => p.type === 'reasoning').providerMetadata).toEqual({ anthropic: { signature: 'sig-1' } });
    expect(reply.find((p) => p.toolCallId === 'c1').callProviderMetadata).toEqual({ google: { thoughtSignature: 'ts-1' } });
    await send('m2', 'And again?');
    expect(JSON.stringify(model.doStreamCalls[2]!.prompt)).toContain('"thoughtSignature":"ts-1"');
  });

  it('tries a rate-limited call again after the provider’s retry-after, and not a bad request', async () => {
    let calls = 0;
    const flaky = new MockLanguageModelV4({
      doStream: async () => {
        if (calls++ === 0)
          throw new APICallError({ message: 'Rate limited', url: 'x', requestBodyValues: {}, statusCode: 429, responseHeaders: { 'retry-after-ms': '5' } });
        return { stream: stream(text('Made it.')) as never };
      },
    });
    expect(await setup(flaky).send('m1', 'Hi')).toContain('Made it.');
    expect(calls).toBe(2);

    let badCalls = 0;
    const bad = new MockLanguageModelV4({
      doStream: async () => {
        badCalls++;
        throw new APICallError({ message: 'Bad request', url: 'x', requestBodyValues: {}, statusCode: 400 });
      },
    });
    expect(await setup(bad).send('m1', 'Hi')).toContain('"type":"error"');
    expect(badCalls).toBe(1);
  });

  it('streams a large tool input without parsing it on every delta, and stores it whole', async () => {
    const fields = Array.from({ length: 300 }, (_, i) => ({ name: `f${i}`, value: 'v'.repeat(30) }));
    const json = JSON.stringify({ fields });
    const pieces = json.match(/.{1,40}/g)!;
    const model = scripted(
      [
        { type: 'tool-input-start', id: 'f', toolName: 'fill' },
        ...pieces.map((delta) => ({ type: 'tool-input-delta', id: 'f', delta })),
        { type: 'tool-input-end', id: 'f' },
        { type: 'tool-call', toolCallId: 'f', toolName: 'fill', input: json },
      ],
      text('Filled.'),
    );
    const { send, stored } = setup(model);
    const body = await send('m1', 'Fill it');
    expect(body.match(/"type":"tool-input-delta"/g)).toHaveLength(pieces.length);
    expect(body).toContain('"type":"finish","finishReason":"stop"');
    const part = ((await stored())[1]!.parts as any[]).find((p) => p.toolCallId === 'f');
    expect(part.input.fields).toHaveLength(300);
    expect(part.output).toEqual({ filled: 300 });
  });
});
