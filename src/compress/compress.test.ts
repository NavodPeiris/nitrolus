import { MockLanguageModelV4 } from 'ai/test';
import type { UIMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { inspectTool } from '../core/refs.js';
import { defineTool } from '../core/tool.js';
import { createChat } from '../server/chat.js';
import { memoryThreadStore } from '../server/thread-store.js';
import { compressContent, compressToolResults, contentRef, detectKind, memoryCompressionStore, type CompressionStats } from './index.js';

const orders = Array.from({ length: 1000 }, (_, i) => ({
  id: `ord-${i}`,
  customer: `customer-${i % 40}`,
  status: i === 437 ? 'failed' : 'paid',
  amount: i === 812 ? 98_000 : 40 + (i % 50),
  note: 'Standard delivery to the main warehouse, no special handling required.',
}));

describe('compressContent', () => {
  it('keeps the first and last items, errors, outliers and field stats of a long array', () => {
    const result = compressContent(orders, { ref: 'call_1' });
    expect(result).toMatchObject({ kind: 'json', compressed: true });
    expect(result.after).toBeLessThan(result.before * 0.1);
    const items = JSON.parse(result.text) as Record<string, unknown>[];
    const ids = items.map((item) => item.id).filter(Boolean);
    expect(ids).toEqual(expect.arrayContaining(['ord-0', 'ord-999', 'ord-437', 'ord-812']));
    const note = items.at(-1)!;
    expect(note._omitted).toContain('inspect with ref "call_1"');
    expect(note._fields).toMatchObject({ amount: { min: 40, max: 98000 }, status: { distinct: 2 } });
  });

  it('collapses repeated log lines and keeps errors with context', () => {
    const log = [
      ...Array.from({ length: 300 }, (_, i) => `2026-11-11T10:00:${String(i % 60).padStart(2, '0')}Z INFO request ${i} served in ${i % 9}ms`),
      '2026-11-11T10:05:00Z ERROR database timeout after 30000ms on query orders_by_customer',
      '    at Pool.query (db.js:41)',
      ...Array.from({ length: 300 }, (_, i) => `2026-11-11T10:06:${String(i % 60).padStart(2, '0')}Z DEBUG cache hit key=user:${i}`),
    ].join('\n');
    expect(detectKind(log)).toBe('log');
    const result = compressContent(log, { ref: 'call_2' });
    expect(result.compressed).toBe(true);
    expect(result.text).toContain('ERROR database timeout');
    expect(result.text).toContain('at Pool.query');
    expect(result.text).toMatch(/×299 more like the line above/);
    expect(result.after).toBeLessThan(result.before * 0.05);
  });

  it('groups search results by file, drops unchanged diff context, and reads HTML and tables', () => {
    const search = Array.from({ length: 120 }, (_, i) => `src/file${i % 30}.ts:${i + 1}:  const value${i} = compute(${i}); // some code here`).join('\n');
    const s = compressContent(search);
    expect(s.kind).toBe('search');
    expect(s.text).toContain('src/file0.ts');
    expect(s.text).toContain('more matches');

    const diff = ['diff --git a/x.ts b/x.ts', '--- a/x.ts', '+++ b/x.ts', '@@ -1,80 +1,80 @@', ...Array.from({ length: 60 }, (_, i) => ` unchanged line ${i} with some text to make it longer`), '-old line', '+new line', ...Array.from({ length: 60 }, (_, i) => ` unchanged tail ${i} with some text to make it longer`)].join('\n');
    const d = compressContent(diff);
    expect(d.kind).toBe('diff');
    expect(d.text).toContain('+new line');
    expect(d.text).toContain('unchanged lines');

    const html = `<html><head><style>body{color:red}</style><script>track()</script></head><body>${Array.from({ length: 40 }, (_, i) => `<div class="row"><p>Paragraph ${i} about joins and indexes in SQL databases.</p><a href="/lesson/${i}">Lesson ${i}</a></div>`).join('')}</body></html>`;
    const h = compressContent(html);
    expect(h.kind).toBe('html');
    expect(h.text).toContain('Paragraph 0 about joins');
    expect(h.text).toContain('Lesson 3 (/lesson/3)');
    expect(h.text).not.toContain('track()');

    const csv = ['name,score,city', ...Array.from({ length: 200 }, (_, i) => `student${i},${i === 50 ? 9999 : 60 + (i % 30)},City${i % 5}`)].join('\n');
    const t = compressContent(csv);
    expect(t.kind).toBe('table');
    expect(t.text.split('\n')[0]).toBe('name,score,city');
    expect(t.text).toContain('student50,9999');
  });

  it('leaves small content alone, keeps it when saving too little, and is deterministic', () => {
    expect(compressContent({ ok: true }).compressed).toBe(false);
    const prose = 'Joins combine rows. '.repeat(100);
    expect(compressContent(prose).compressed).toBe(false); // under the text limit
    expect(compressContent(orders, { ref: 'r' }).text).toBe(compressContent(orders, { ref: 'r' }).text);
  });
});

describe('compressToolResults middleware', () => {
  it('compresses tool results in the prompt and keeps originals for inspect', async () => {
    const store = memoryCompressionStore();
    const stats: CompressionStats[] = [];
    const middleware = compressToolResults({ store, onCompress: (s) => stats.push(s) });
    const params = {
      prompt: [
        { role: 'user', content: [{ type: 'text', text: 'Show failed orders' }] },
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'orders', input: {} }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'orders', output: { type: 'json', value: orders } }] },
      ],
    };
    const out = await middleware.transformParams!({ type: 'generate', params: params as never, model: {} as never });
    const result = (out.prompt[2] as { content: { output: { type: string; value: string } }[] }).content[0].output;
    expect(result.type).toBe('text');
    expect(result.value.length).toBeLessThan(JSON.stringify(orders).length / 10);
    expect(stats[0]).toMatchObject({ tool: 'orders', kind: 'json' });

    const inspect = inspectTool((ref) => store.get(ref)).bind({});
    const found = await inspect.execute!({ ref: contentRef(orders), find: 'failed' }, { toolCallId: 'i', messages: [] } as never);
    expect((found as { value: { id: string }[] }).value.map((o) => o.id)).toEqual(['ord-437']);
  });
});

describe('createChat({ compress })', () => {
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const scripted = (...steps: unknown[][]) => {
    let i = 0;
    return new MockLanguageModelV4({
      doStream: async () => {
        const parts = steps[i++] ?? [];
        const calls = parts.some((p) => (p as { type: string }).type === 'tool-call');
        return {
          stream: new ReadableStream({
            start(c) {
              [{ type: 'stream-start', warnings: [] }, ...parts, { type: 'finish', finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined }, usage }].forEach((p) => c.enqueue(p as never));
              c.close();
            },
          }),
        };
      },
    });
  };
  const call = (id: string, name: string, input: unknown) => ({ type: 'tool-call', toolCallId: id, toolName: name, input: JSON.stringify(input) });
  const text = (value: string) => [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: value }, { type: 'text-end', id: 't' }];

  it.each(['ai-sdk', 'single-pass'] as const)('sends the model a compressed result, the client the full one, and inspect finds the rest (%s)', async (engine) => {
    const listOrders = defineTool({ name: 'list-orders', description: 'Lists orders', input: z.object({}), execute: async () => orders });
    const model = scripted([call('c1', 'list-orders', {})], [call('c2', 'inspect', { ref: 'c1', find: 'failed' })], text('Order ord-437 failed.'));
    const onCompress = vi.fn();
    const threads = memoryThreadStore();
    const chat = createChat({ engine, authenticate: async () => ({ id: 'u1' }), tools: [listOrders], toolContext: () => ({}), model, system: 's', threads, compress: { onCompress } });
    const body = await (await chat.handler(new Request('http://t/api', { method: 'POST', body: JSON.stringify({ threadId: 't1', message: { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Any failed orders?' }] } satisfies UIMessage }) }))).text();
    const second = JSON.stringify(model.doStreamCalls[1].prompt);
    expect(body.match(/ord-\d+/g)!.length).toBeGreaterThanOrEqual(1000); // the client gets everything
    expect(second.match(/ord-\d+/g)!.length).toBeLessThan(25); // the model gets a few
    expect(second).toContain('items not shown');
    expect(second.length).toBeLessThan(JSON.stringify(orders).length / 5);
    expect(JSON.stringify(model.doStreamCalls[2].prompt)).toContain('ord-437');
    expect(onCompress).toHaveBeenCalledWith(expect.objectContaining({ tool: 'list-orders', kind: 'json' }));
    expect(body).toContain('Order ord-437 failed.');
  });
});
