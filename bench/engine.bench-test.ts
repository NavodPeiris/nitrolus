// Server work for a reply that streams a large tool input (e.g. a page or a
// long form), on each engine. Run: npx vitest run --config bench/vitest.config.ts bench/engine.bench-test.ts
import { MockLanguageModelV4 } from 'ai/test';
import { it } from 'vitest';
import * as z from 'zod';
import { defineTool } from '../src/core/tool.js';
import { createChat } from '../src/server/chat.js';
import { memoryThreadStore } from '../src/server/thread-store.js';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const FIELDS = Number(process.env.FIELDS ?? 400);
const model = () => {
  let step = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const first = step++ === 0;
      return {
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'stream-start', warnings: [] } as never);
            if (first) {
              c.enqueue({ type: 'tool-input-start', id: 'f', toolName: 'fill' } as never);
              let json = '{"fields":[';
              for (let i = 0; i < FIELDS; i++) {
                const piece = `${i ? ',' : ''}{"name":"field${i}","value":"${'v'.repeat(40)}"}`;
                json += piece;
                c.enqueue({ type: 'tool-input-delta', id: 'f', delta: piece } as never);
              }
              json += ']}';
              c.enqueue({ type: 'tool-input-delta', id: 'f', delta: ']}' } as never);
              c.enqueue({ type: 'tool-input-end', id: 'f' } as never);
              c.enqueue({ type: 'tool-call', toolCallId: 'f', toolName: 'fill', input: json } as never);
              c.enqueue({ type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage } as never);
            } else {
              c.enqueue({ type: 'text-start', id: 't' } as never);
              c.enqueue({ type: 'text-delta', id: 't', delta: 'Filled.' } as never);
              c.enqueue({ type: 'text-end', id: 't' } as never);
              c.enqueue({ type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage } as never);
            }
            c.close();
          },
        }),
      };
    },
  });
};
const fill = defineTool({ name: 'fill', description: 'Fills a form', input: z.object({ fields: z.array(z.object({ name: z.string(), value: z.string() })) }), execute: async () => ({ ok: true }) });

it('large tool input', async () => {
  for (const engine of ['ai-sdk', 'single-pass', 'ai-sdk', 'single-pass'] as const) {
    const chat = createChat({ authenticate: async () => ({ id: 'u' }), tools: [fill], toolContext: () => ({}), model: model(), system: 's', threads: memoryThreadStore(), engine });
    const started = performance.now();
    const body = await (await chat.handler(new Request('http://b/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId: 't', message: { id: 'm', role: 'user', parts: [{ type: 'text', text: 'go' }] } }) }))).text();
    console.log(engine.padEnd(11), `${FIELDS} fields:`, Math.round(performance.now() - started), 'ms', body.includes('Filled.') ? 'ok' : 'NO REPLY');
  }
}, 120_000);
