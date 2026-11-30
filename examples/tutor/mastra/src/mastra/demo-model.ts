import { MockLanguageModelV4 } from 'ai/test';

/**
 * A stand-in model, so the app runs without an API key (or with
 * TUTOR_DEMO_MODEL=1). It follows a few keywords or the forced tool: rows,
 * run, level, quiz, pick, plan, progress, walk; anything else gets a short
 * answer. It thinks briefly first, so the reasoning step shows too.
 */
type Prompt = Array<{ role: string; content: unknown }>;
type Part = Record<string, unknown>;

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

const textOf = (content: unknown) =>
  typeof content === 'string'
    ? content
    : (content as { type: string; text?: string }[])
        .filter((part) => part.type === 'text')
        .map((part) => part.text ?? '')
        .join('\n');

const say = (text: string): Part[] => [
  { type: 'reasoning-start', id: 'r' },
  { type: 'reasoning-delta', id: 'r', delta: 'Working out what the learner needs.' },
  { type: 'reasoning-end', id: 'r' },
  { type: 'text-start', id: 't' },
  ...text.split(/(?<= )/).map((delta) => ({ type: 'text-delta', id: 't', delta })),
  { type: 'text-end', id: 't' },
];
const call = (toolName: string, input: unknown): Part[] => [
  { type: 'tool-call', toolCallId: `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, toolName, input: JSON.stringify(input) },
];

function reply(prompt: Prompt, forced: string | undefined): Part[] {
  const last = prompt.at(-1)!;
  if (last.role === 'tool') {
    const [result] = last.content as { toolName: string }[];
    const after: Record<string, string> = {
      'ask-level': "Thanks! I'll pitch the next explanation at that level.",
      quiz: 'Nice work. **Q1**: right, an INNER JOIN keeps only matches. **Q2**: LEFT JOIN keeps every order.',
      'run-query': 'That ran. Each row pairs an order with its customer; Mia drops out because she has no customer row.',
      'single-choice-question': "Got it, I'll go with that.",
    };
    return say(after[result?.toolName ?? ''] ?? 'There it is. Try joining `orders` to `customers` on the customer name.');
  }
  const text = textOf(last.content);
  const code = /### Code in the editor\n([\s\S]*?)(?:\n###|$)/.exec(text)?.[1]?.trim() || 'SELECT * FROM orders';
  const asked = text.split('###')[0]!;
  const want = (name: string, pattern: RegExp) => forced === name || (!forced && pattern.test(asked));
  if (want('sample-rows', /\b(rows?|tables?)\b/i)) return call('sample-rows', { table: /customer/i.test(asked) ? 'customers' : 'orders' });
  if (want('run-query', /\brun\b/i)) return call('run-query', { sql: code });
  if (want('ask-level', /level/i))
    return call('ask-level', {
      question: 'How much SQL do you know?',
      options: [
        { id: 'new', label: 'New to SQL' },
        { id: 'some', label: 'I can write a SELECT' },
        { id: 'pro', label: 'I write joins daily' },
      ],
    });
  if (want('quiz', /quiz/i))
    return call('quiz', {
      title: 'Joins quiz',
      steps: [
        { id: 'q1', title: 'Which join keeps only matching rows?', options: [{ id: 'a', label: 'INNER JOIN' }, { id: 'b', label: 'LEFT JOIN' }] },
        { id: 'q2', title: 'Which join keeps every order?', options: [{ id: 'a', label: 'INNER JOIN' }, { id: 'b', label: 'orders LEFT JOIN customers' }] },
      ],
    });
  if (want('single-choice-question', /\bpick\b/i))
    return call('single-choice-question', { question: 'Which table first?', options: [{ value: 'orders', label: 'orders' }, { value: 'customers', label: 'customers' }], index: 1, total: 1 });
  if (want('show-progress', /progress/i)) return call('show-progress', {});
  if (want('code-walkthrough', /walk/i)) return call('code-walkthrough', DEMO_WALKTHROUGH);
  if (forced) return call(forced, {});
  return say(`I can see \`${code}\` in your editor. (This is the demo model: set OPENROUTER_API_KEY for real answers, or try "show me rows", "run it" or "quiz me".)`);
}

const orders = [
  [1, 'Ada', 120.5, 'shipped'],
  [2, 'Grace', 89, 'pending'],
  [3, 'Linus', 42.25, 'shipped'],
  [4, 'Ada', 15, 'shipped'],
  [5, 'Mia', 60, 'cancelled'],
];
const shipped = orders.filter((o) => o[3] === 'shipped');
/** A walkthrough that passes the server's checks. */
const DEMO_WALKTHROUGH = {
  title: 'Shipped orders',
  language: 'sql',
  code: "SELECT customer, total\nFROM orders\nWHERE status = 'shipped'",
  steps: [
    { fromLine: 2, toLine: 2, label: 'FROM orders', note: 'Start with every order.', columns: ['id', 'customer', 'total', 'status'], rows: orders.map((cells) => ({ cells })) },
    { fromLine: 3, toLine: 3, label: "WHERE status = 'shipped'", note: 'Keep the shipped orders only.', columns: ['id', 'customer', 'total', 'status'], rows: shipped.map((cells) => ({ cells, highlight: true })) },
    { fromLine: 1, toLine: 1, label: 'SELECT customer, total', note: 'Keep two columns.', columns: ['customer', 'total'], rows: shipped.map((o) => ({ cells: [o[1], o[2]] })) },
  ],
};

/** The page writer's stand-in: a tiny page with steps. */
const DEMO_PAGE =
  '<!doctype html><html><head><style>body{font:16px system-ui;padding:2rem}button{margin-right:.5rem}</style></head><body>' +
  '<h1>Query walkthrough</h1><p id="s">Step 1: FROM orders, 5 rows.</p><button onclick="s.textContent=\'Step 2: JOIN customers, 4 rows.\'">Next</button></body></html>';

export const demoModel = (kind: 'chat' | 'page' = 'chat') =>
  new MockLanguageModelV4({
    // `generate()` (the page writer) asks for the whole answer at once.
    doGenerate: async () => ({
      content: [{ type: 'text', text: DEMO_PAGE }],
      finishReason: { unified: 'stop', raw: undefined },
      usage,
      warnings: [],
    }),
    doStream: async ({ prompt, toolChoice, tools }) => {
      // A forced tool comes as `required` with it and the question tools active.
      const forced =
        toolChoice?.type === 'tool'
          ? toolChoice.toolName
          : toolChoice?.type === 'required'
            ? tools?.find((tool) => !tool.name.endsWith('-question'))?.name
            : undefined;
      const parts = kind === 'page' ? say(DEMO_PAGE).slice(3) : reply(prompt as Prompt, forced);
      const calls = parts.some((part) => part.type === 'tool-call');
      return {
        stream: new ReadableStream({
          async start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] } as never);
            for (const part of parts) {
              controller.enqueue(part as never);
              await new Promise((resolve) => setTimeout(resolve, 15));
            }
            controller.enqueue({ type: 'finish', finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined }, usage } as never);
            controller.close();
          },
        }),
      };
    },
  });

/** The demo model stands in when there's no key, or on request. */
export const useDemoModel = () => !process.env.OPENROUTER_API_KEY || process.env.TUTOR_DEMO_MODEL === '1';
