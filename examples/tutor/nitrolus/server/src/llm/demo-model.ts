import { MockLanguageModelV4 } from 'ai/test';

/**
 * A stand-in model, so the example runs without an API key. It follows a
 * few keywords: "rows" shows sample rows, "level" asks the learner's level,
 * and anything else answers from the page state it was sent. Set
 * OPENROUTER_API_KEY to use a real model instead.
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

function reply(prompt: Prompt, forced: string | undefined): Part[] {
  const last = prompt.at(-1)!;
  if (last.role === 'tool') {
    const [result] = last.content as { toolName: string }[];
    return say(
      result?.toolName === 'ask-level'
        ? "Thanks! I'll pitch the next explanation at that level. Ask me about your query."
        : 'There they are. Try joining orders to customers on the customer name.',
    );
  }
  const text = textOf(last.content);
  if (forced === 'sample-rows' || /\brows?\b|table/i.test(text))
    return [{ type: 'tool-call', toolCallId: `call-${Date.now()}`, toolName: 'sample-rows', input: JSON.stringify({ table: /customer/i.test(text) ? 'customers' : 'orders' }) }];
  if (/level|quiz/i.test(text))
    return [
      {
        type: 'tool-call',
        toolCallId: `call-${Date.now()}`,
        toolName: 'ask-level',
        input: JSON.stringify({
          question: 'How much SQL do you know?',
          options: [
            { id: 'new', label: 'New to SQL' },
            { id: 'some', label: 'I can write a SELECT' },
            { id: 'pro', label: 'I write joins daily' },
          ],
        }),
      },
    ];
  const code = /### Code in the editor\n([^\n]+)/.exec(text)?.[1];
  const lesson = /lesson "([^"]+)"/.exec(textOf(prompt[0]?.content))?.[1];
  return say(
    `${lesson ? `In "${lesson}": ` : ''}${code ? `I can see \`${code.trim()}\` in your editor. ` : ''}` +
      '(This is the demo model. Set OPENROUTER_API_KEY for real answers, or try "show me rows" or "check my level".)',
  );
}

const say = (text: string): Part[] => [
  { type: 'text-start', id: 't' },
  ...text.split(/(?<= )/).map((delta) => ({ type: 'text-delta', id: 't', delta })),
  { type: 'text-end', id: 't' },
];

export const demoModel = () =>
  new MockLanguageModelV4({
    doStream: async ({ prompt, toolChoice }) => {
      const parts = reply(prompt as Prompt, toolChoice?.type === 'tool' ? toolChoice.toolName : undefined);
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
