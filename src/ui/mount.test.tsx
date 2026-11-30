// @vitest-environment jsdom
import { MockLanguageModelV4 } from 'ai/test';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import { createChat } from '../server/chat.js';
import { memoryThreadStore } from '../server/thread-store.js';
import { assistant as svelteAssistant } from '../svelte/index.js';
import { NitrolusAssistant } from '../vue/index.js';
import { mountAssistant } from './mount.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
function server() {
  const chat = createChat({
    authenticate: async () => ({ id: 'u1' }),
    tools: [],
    toolContext: () => ({}),
    model: new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            for (const part of [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: 'Joins combine rows.' },
              { type: 'text-end', id: 't' },
              { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
            ])
              controller.enqueue(part as never);
            controller.close();
          },
        }),
      }),
    }),
    system: 's',
    threads: memoryThreadStore(),
  });
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => chat.fetch(new Request(new URL(String(input), 'http://app.test'), init)));
}

const props = (chatKey: string) => ({
  options: { api: '/api/chat', persist: false, chatKey },
  panel: { brand: 'Tutor', empty: { title: 'Ask me anything' } },
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it('mounts the built-in panel in any element, and sends from the page', async () => {
  server();
  const element = document.body.appendChild(document.createElement('div'));
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let mounted!: ReturnType<typeof mountAssistant>;
  await act(async () => void (mounted = mountAssistant(element, props('dom'))));
  expect(element.textContent).toContain('Ask me anything');
  await act(async () => expect(await mounted.send('What is a join?')).toBe(true));
  await vi.waitFor(() => expect(element.textContent).toContain('Joins combine rows.'), { timeout: 5000 });
  await act(async () => mounted.unmount());
  expect(element.textContent).toBe('');
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

it('is a Vue component, with send exposed', async () => {
  server();
  const chat = ref<{ send: (text: string) => Promise<boolean> }>();
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({ render: () => h(NitrolusAssistant, { ref: chat, ...props('vue') }) });
  app.mount(host);
  await nextTick();
  await vi.waitFor(() => expect(host.textContent).toContain('Ask me anything'));
  await chat.value!.send('What is a join?');
  await vi.waitFor(() => expect(host.textContent).toContain('Joins combine rows.'), { timeout: 5000 });
  app.unmount();
});

it('is a Svelte action', async () => {
  server();
  const node = document.body.appendChild(document.createElement('div'));
  const action = svelteAssistant(node, props('svelte'));
  await vi.waitFor(() => expect(node.textContent).toContain('Ask me anything'));
  action.destroy();
});
