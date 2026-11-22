// @vitest-environment jsdom
import type { ChatTransport, UIMessage, UIMessageChunk } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick } from 'vue';
import * as z from 'zod';
import { askTools, builtinUi, statsSchema } from '../builtins/index.js';
import { createManifest } from '../core/manifest.js';
import { defineTool } from '../core/tool.js';
import { chatStore } from '../svelte/index.js';
import { createToolPart, SharedChat, useSharedChat } from './index.js';

const manifest = createManifest([
  defineTool({
    name: 'search',
    description: 'x',
    input: z.object({ q: z.string() }),
    execute: async () => ({}),
    ui: { kind: 'activity', labels: { pending: 'Searching {{input.q}}', done: 'Searched', failed: 'Failed' } },
  }),
  defineTool({ name: 'score', description: 'x', input: z.object({}), output: statsSchema, execute: async () => ({ stats: [] }) as never, ui: builtinUi('stats') }),
  defineTool({ name: 'send', description: 'x', input: z.object({ to: z.string() }), annotations: { openWorld: true }, execute: async () => ({}) }),
  askTools.textPrompt({ name: 'ask', description: 'x' }),
]);

const mount = (component: ReturnType<typeof defineComponent>, props: Record<string, unknown>) => {
  const element = document.createElement('div');
  createApp({ render: () => h(component, props) }).mount(element);
  return element;
};

describe('Vue ToolPart', () => {
  const Stats = defineComponent({ props: ['call', 'props'], setup: (p) => () => h('p', { class: 'stats' }, `stats:${JSON.stringify(p.props)}`) });
  const Ask = defineComponent({
    props: ['call'],
    setup: (p) => () => h('button', { onClick: () => p.call.answer?.({ text: 'Ada' }) }, p.call.input?.question ?? ''),
  });
  const ToolPart = createToolPart(manifest, { components: { ask: Ask }, builtins: { stats: Stats } });

  it('renders activity lines, built-ins, custom cards and approvals from the manifest', () => {
    expect(mount(ToolPart, { part: { type: 'tool-search', toolCallId: '1', state: 'input-available', input: { q: 'joins' } } }).textContent).toBe('Searching joins');
    expect(mount(ToolPart, { part: { type: 'tool-score', toolCallId: '2', state: 'output-available', output: { stats: [] } } }).textContent).toBe('stats:{"stats":[]}');

    const onAnswer = vi.fn();
    const ask = mount(ToolPart, { part: { type: 'tool-ask', toolCallId: 'q1', state: 'input-available', input: { question: 'Name?' } }, onAnswer });
    ask.querySelector('button')!.click();
    expect(onAnswer).toHaveBeenCalledWith('q1', { text: 'Ada' });

    const onApprove = vi.fn();
    const approval = mount(ToolPart, {
      part: { type: 'tool-send', toolCallId: 's1', state: 'approval-requested', input: { to: 'x' }, approval: { id: 'a1' } },
      onApprove,
    });
    [...approval.querySelectorAll('button')].find((b) => b.textContent === 'Approve')!.click();
    expect(onApprove).toHaveBeenCalledWith({ id: 'a1', approved: true });
  });
});

const transport: ChatTransport<UIMessage> = {
  async sendMessages() {
    return new ReadableStream<UIMessageChunk>({
      start(controller) {
        controller.enqueue({ type: 'start', messageId: 'a1' });
        controller.enqueue({ type: 'text-start', id: 't' });
        controller.enqueue({ type: 'text-delta', id: 't', delta: 'Hello' });
        controller.enqueue({ type: 'text-end', id: 't' });
        controller.enqueue({ type: 'finish' });
        controller.close();
      },
    });
  },
  async reconnectToStream() {
    return null;
  },
};

describe('SharedChat bindings', () => {
  it('drives Vue refs', async () => {
    const chat = new SharedChat({ id: 'v', transport });
    let seen: { messages: UIMessage[] } | undefined;
    const Probe = defineComponent({
      setup() {
        const state = useSharedChat(chat);
        return () => {
          seen = state.value;
          return h('p', state.value.messages.length);
        };
      },
    });
    const element = mount(Probe, {});
    await chat.sendMessage({ text: 'Hi' });
    await nextTick();
    expect(element.textContent).toBe('2');
    expect(seen?.messages[1].parts.some((p) => p.type === 'text' && p.text === 'Hello')).toBe(true);
  });

  it('works as a Svelte store', async () => {
    const chat = new SharedChat({ id: 's', transport });
    const values: number[] = [];
    const unsubscribe = chatStore(chat).subscribe((value) => values.push(value.messages.length));
    await chat.sendMessage({ text: 'Hi' });
    unsubscribe();
    expect(values[0]).toBe(0);
    expect(values.at(-1)).toBe(2);
  });
});
