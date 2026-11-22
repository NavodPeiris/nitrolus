import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import type { UIMessage } from 'ai';
import * as z from 'zod';
import { generateClientModule } from '../codegen/generate.js';
import { createManifest } from '../core/manifest.js';
import { sealed, withoutSealed } from '../core/sealed.js';
import { defineTool } from '../core/tool.js';
import { createChat, type ToolOutcome } from './chat.js';
import { memoryAttachmentStore } from './attachments.js';
import { memoryThreadStore } from './thread-store.js';

const testEngine = process.env.NITROLUS_TEST_ENGINE as 'single-pass' | undefined;

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
function scriptedModel(...steps: unknown[][]) {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const parts = steps[index++] ?? [];
      const calls = parts.some((p) => (p as { type: string }).type === 'tool-call');
      return {
        stream: new ReadableStream({
          start(controller) {
            [
              { type: 'stream-start', warnings: [] },
              ...parts,
              { type: 'finish', finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined }, usage },
            ].forEach((part) => controller.enqueue(part as never));
            controller.close();
          },
        }),
      };
    },
  });
}
const text = (value: string) => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: value },
  { type: 'text-end', id: 't' },
];
const call = (toolCallId: string, toolName: string, input: unknown) => ({
  type: 'tool-call',
  toolCallId,
  toolName,
  input: JSON.stringify(input),
});
const userMessage = (id: string, value: string, parts: UIMessage['parts'] = []): UIMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text: value }, ...parts],
});

const quizOutput = z.object({
  question: z.string(),
  options: z.array(z.string()),
  correctIndex: sealed(z.number()),
  answered: z.number().optional(),
});
const quiz = defineTool({
  name: 'quiz',
  description: 'Asks a quiz question',
  input: z.object({ topic: z.string() }),
  output: quizOutput,
  outcome: 'execution',
  execute: async () => ({ question: 'Two plus two?', options: ['3', '4'], correctIndex: 1 }),
  actions: {
    grade: {
      input: z.object({ choice: z.number() }),
      output: z.object({ correct: z.boolean(), correctIndex: z.number() }),
      run: async ({ choice }, { output, update }) => {
        expectTypeOf(output.correctIndex).toEqualTypeOf<number>();
        if (output.answered !== undefined) throw new Error('Already answered');
        update({ ...output, answered: choice });
        expectTypeOf(choice).toEqualTypeOf<number>();
        return { correct: choice === output.correctIndex, correctIndex: output.correctIndex };
      },
    },
  },
});

describe('sealed fields', () => {
  it('are removed from values, nested and optional ones too', () => {
    const schema = z.object({
      items: z.array(z.object({ a: z.string(), secret: sealed(z.string()).optional() })),
      key: sealed(z.string()),
    });
    expect(withoutSealed(schema, { items: [{ a: 'x', secret: 's' }], key: 'k' })).toEqual({ items: [{ a: 'x' }] });
  });

  it('are left out of the manifest and the generated client types, with actions typed', () => {
    const manifest = createManifest([quiz]);
    const tool = manifest.tools[0];
    expect(Object.keys((tool.output as { properties: object }).properties)).toEqual(['question', 'options', 'answered']);
    expect(tool.outcome).toBe('execution');
    expect(Object.keys(tool.actions!)).toEqual(['grade']);
    const module = generateClientModule(manifest);
    expect(module).not.toContain('correctIndex: number;\n  answered');
    expect(module).toContain('export interface QuizActions {');
    expect(module).toContain('"grade": { input: QuizGradeInput; output: QuizGradeResult };');
    expect(module).toContain('actions: QuizActions');
  });

  it('never reach the model', async () => {
    const tools = { quiz: quiz.bind({}) };
    const output = await tools.quiz.execute!({ topic: 'math' }, { toolCallId: 'x', messages: [] } as never);
    const forModel = await tools.quiz.toModelOutput!({ toolCallId: 'x', input: { topic: 'math' }, output } as never);
    expect(JSON.stringify(forModel)).not.toContain('correctIndex');
  });
});

function setup(model: MockLanguageModelV4, extra: { onTurnEnd?: (event: { outcomes: ToolOutcome[] }) => void } = {}) {
  const threads = memoryThreadStore();
  const files = memoryAttachmentStore();
  const chat = createChat({
    engine: testEngine,
    authenticate: async (request) => ({ id: request.headers.get('x-user') ?? 'u1' }),
    tools: [quiz],
    toolContext: () => ({}),
    model,
    system: 'You quiz people.',
    threads,
    attachments: { store: files },
    ...extra,
  });
  const post = (handler: (request: Request) => Promise<Response>, body: unknown, user = 'u1') =>
    handler(
      new Request('http://test/api', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-user': user },
        body: JSON.stringify(body),
      }),
    );
  const stored = async () => (await threads.get('t1', 'u1'))?.messages ?? [];
  return { chat, post, stored, files };
}

describe('createChat with sealed outputs and actions', () => {
  it('stores sealed fields but streams and shows them to nobody, grades on the server, and reports the outcome', async () => {
    const onTurnEnd = vi.fn();
    const { chat, post, stored } = setup(scriptedModel([call('q1', 'quiz', { topic: 'math' })], text('Your question is ready.')), {
      onTurnEnd,
    });
    const streamed = await (await post(chat.handler, { threadId: 't1', message: userMessage('m1', 'Quiz me') })).text();
    expect(streamed).toContain('Two plus two?');
    expect(streamed).not.toContain('correctIndex');

    await vi.waitFor(async () => expect(await stored()).toHaveLength(2));
    expect(JSON.stringify(await stored())).toContain('"correctIndex":1');
    expect(onTurnEnd.mock.calls[0][0].outcomes).toEqual([
      { tool: 'quiz', toolCallId: 'q1', status: 'done', output: expect.objectContaining({ correctIndex: 1 }) },
    ]);

    const history = await (await chat.history(new Request('http://test/api?threadId=t1'))).text();
    expect(history).toContain('Two plus two?');
    expect(history).not.toContain('correctIndex');

    const grade = (choice: unknown, toolCallId = 'q1') =>
      post(chat.action, { threadId: 't1', toolCallId, action: 'grade', input: { choice } });
    expect((await grade('one')).status).toBe(400);
    expect((await grade(1, 'nope')).status).toBe(404);
    expect((await post(chat.action, { threadId: 't1', toolCallId: 'q1', action: 'cheat' })).status).toBe(404);
    expect((await post(chat.action, { threadId: 't1', toolCallId: 'q1', action: 'grade', input: { choice: 1 } }, 'u2')).status).toBe(404);

    const graded = await grade(0);
    expect(graded.status).toBe(200);
    const body = await graded.json();
    expect(body.result).toEqual({ correct: false, correctIndex: 1 });
    expect(body.output).toEqual({ question: 'Two plus two?', options: ['3', '4'], answered: 0 });
    expect(JSON.stringify(await stored())).toContain('"answered":0');
    await expect(grade(1)).rejects.toThrow('Already answered');
  });
});

describe('createChat attachments', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const upload = (chat: ReturnType<typeof setup>['chat'], blob: Blob, name: string) => {
    const form = new FormData();
    form.append('file', blob, name);
    return chat.upload(new Request('http://test/api/upload', { method: 'POST', headers: { 'x-user': 'u1' }, body: form }));
  };

  it('stores an upload once by its hash and refuses files that lie about their type', async () => {
    const { chat } = setup(scriptedModel());
    const first = await upload(chat, new Blob([png], { type: 'image/png' }), 'a.png');
    expect(first.status).toBe(201);
    const part = await first.json();
    expect(part).toMatchObject({ type: 'file', mediaType: 'image/png', filename: 'a.png' });
    expect(part.url).toMatch(/^attachment:[a-f0-9]{64}\.png$/);
    expect((await (await upload(chat, new Blob([png], { type: 'image/png' }), 'b.png')).json()).url).toBe(part.url);

    expect((await upload(chat, new Blob(['%PDF-'], { type: 'image/png' }), 'fake.png')).status).toBe(415);
    expect((await upload(chat, new Blob(['hi'], { type: 'text/html' }), 'x.html')).status).toBe(415);

    const file = await chat.file(new Request(`http://test/api/file?id=${encodeURIComponent(part.url)}`, { headers: { 'x-user': 'u1' } }));
    expect(file.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(png);
    const other = await chat.file(new Request(`http://test/api/file?id=${encodeURIComponent(part.url)}`, { headers: { 'x-user': 'u2' } }));
    expect(other.status).toBe(404);
  });

  it("sends the model the file's bytes, keeps only the reference in the thread, and refuses files that weren't uploaded", async () => {
    const model = scriptedModel(text('Nice picture.'));
    const { chat, post, stored } = setup(model);
    const part = await (await upload(chat, new Blob([png], { type: 'image/png' }), 'a.png')).json();

    const forged = { type: 'file' as const, mediaType: 'image/png', url: 'data:image/png;base64,AAAA' };
    expect((await post(chat.handler, { threadId: 't1', message: userMessage('m0', 'Look', [forged]) })).status).toBe(400);
    const notMine = { ...part, url: 'attachment:' + '0'.repeat(64) + '.png' };
    expect((await post(chat.handler, { threadId: 't1', message: userMessage('m0', 'Look', [notMine]) })).status).toBe(400);

    const response = await post(chat.handler, { threadId: 't1', message: userMessage('m1', 'Look', [part]) });
    expect(await response.text()).toContain('Nice picture.');
    const prompt = JSON.stringify(model.doStreamCalls[0].prompt);
    expect(prompt).toContain('"type":"file"');
    expect(prompt).not.toContain('attachment:');
    await vi.waitFor(async () => expect(await stored()).toHaveLength(2));
    expect(JSON.stringify((await stored())[0])).toContain(part.url);
  });
});

describe('createChat outputs by reference', () => {
  it('gives the model a summary and an inspect tool, and the client the whole output', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ id: i, name: `row-${i}` }));
    const runSql = defineTool({
      name: 'run-sql',
      description: 'Runs a query',
      input: z.object({ sql: z.string() }),
      output: z.object({ columns: z.array(z.string()), rows: z.array(z.object({ id: z.number(), name: z.string() })) }),
      byRef: { summary: (o) => `${o.rows.length} rows; columns: ${o.columns.join(', ')}` },
      execute: async () => ({ columns: ['id', 'name'], rows }),
    });
    const model = scriptedModel(
      [call('c1', 'run-sql', { sql: 'select *' })],
      [call('c2', 'inspect', { ref: 'c1', path: 'rows', offset: 10, limit: 2 })],
      text('Row 10 is row-10.'),
    );
    const chat = createChat({
    engine: testEngine,
      authenticate: async () => ({ id: 'u1' }),
      tools: [runSql],
      toolContext: () => ({}),
      model,
      system: 'You run SQL.',
      threads: memoryThreadStore(),
    });
    const response = await chat.handler(
      new Request('http://test/api', {
        method: 'POST',
        body: JSON.stringify({ threadId: 't1', message: userMessage('m1', 'Show rows') }),
      }),
    );
    const streamed = await response.text();
    expect(streamed).toContain('row-99'); // the client gets everything
    expect(streamed).toContain('Row 10 is row-10.');

    const second = JSON.stringify(model.doStreamCalls[1].prompt);
    expect(second).toContain('100 rows; columns: id, name');
    expect(second).not.toContain('row-99');
    const third = JSON.stringify(model.doStreamCalls[2].prompt);
    expect(third).toContain('row-10');
    expect(third).toContain('row-11');
    expect(third).not.toContain('row-12');
    expect(model.doStreamCalls[0].tools?.map((t) => t.name)).toContain('inspect');
  });
});
