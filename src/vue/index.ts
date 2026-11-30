import type { UIMessage } from 'ai';
import { defineComponent, h, onBeforeUnmount, onMounted, onScopeDispose, shallowRef, watch, type Component, type PropType } from 'vue';
import type { MountAssistantProps, MountedAssistant } from '../ui/mount.js';
import { subscribeToChat, type ChatSnapshot, type SharedChat } from '../client/chat-store.js';
import { createToolResolver, type OnApprove, type ToolCall, type ToolPartLike } from '../client/resolver.js';
import type { Manifest } from '../core/manifest.js';

export { groupParts, toolNameOf, type ToolCall, type ToolPartLike, type ToolView } from '../client/resolver.js';
export { SharedChat } from '../client/chat-store.js';

export interface VueToolPartOptions {
  /** Components for tools with their own card, by tool name. Each gets `call`. */
  components?: Record<string, Component>;
  /** Components for built-in UIs, by name. Each gets `call` and `props`. */
  builtins?: Record<string, Component>;
  /** A status line for `activity` tools. Gets `call`. */
  Activity?: Component;
  /** A call waiting for approval. Gets `call` (with `call.approve`). */
  Approval?: Component;
  /** Unknown tools. Gets `call`. */
  Fallback?: Component;
}

const line = (call: ToolCall, text: string) => h('div', { role: 'status', 'data-tool': call.name, 'data-status': call.status }, text);

/**
 * A `<ToolPart :part :on-answer :on-approve />` component for Vue, from the
 * manifest: the same decisions as the React registry (custom card, built-in,
 * activity line, approval, fallback, hidden).
 */
export function createToolPart(manifest: Manifest, options: VueToolPartOptions = {}) {
  const components = options.components ?? {};
  const builtins = options.builtins ?? {};
  const resolver = createToolResolver(manifest, {
    hasCustom: (name) => !!components[name],
    hasBuiltin: (component) => !!builtins[component],
  });
  return defineComponent({
    name: 'ToolPart',
    props: {
      part: { type: Object as PropType<ToolPartLike>, required: true },
      onAnswer: Function as PropType<(toolCallId: string, output: unknown) => void>,
      onApprove: Function as PropType<OnApprove>,
    },
    setup(props) {
      return () => {
        const view = resolver.resolve(props.part, props.onAnswer, props.onApprove);
        if (!view) return null;
        const { call } = view;
        switch (view.kind) {
          case 'hidden':
            return null;
          case 'custom':
            return h(components[call.name], { call });
          case 'builtin':
            return h(builtins[view.component], { call, props: view.props });
          case 'activity':
            return options.Activity ? h(options.Activity, { call }) : line(call, view.label);
          case 'approval':
            return options.Approval
              ? h(options.Approval, { call })
              : h('div', { role: 'group', 'aria-label': `Allow ${call.name}?` }, [
                  `Allow ${call.name}?`,
                  h('button', { type: 'button', onClick: () => call.approve?.(false) }, 'Deny'),
                  h('button', { type: 'button', onClick: () => call.approve?.(true) }, 'Approve'),
                ]);
          default:
            return options.Fallback ? h(options.Fallback, { call }) : line(call, `${call.name}: ${call.status}`);
        }
      };
    },
  });
}

/** A `SharedChat` as Vue refs, updated once per (throttled) chunk, with
 * unchanged parts kept identical. Call it inside `setup`. */
export function useSharedChat<UI_MESSAGE extends UIMessage>(chat: SharedChat<UI_MESSAGE>) {
  const state = shallowRef<ChatSnapshot<UI_MESSAGE>>({ messages: chat.messages, status: chat.status, error: chat.error });
  const unsubscribe = subscribeToChat(chat, (snapshot) => {
    state.value = snapshot;
  });
  onScopeDispose(unsubscribe);
  return state;
}

/**
 * The built-in assistant UI (`nitrolus/ui`'s panel, or its sheet with
 * `sheet`) as a Vue component. React runs inside it and loads only when it
 * mounts. Import `nitrolus/ui/styles.css` too.
 *
 * ```vue
 * <NitrolusAssistant ref="chat" :options="{ api: '/api/chat', tools: manifest }"
 *   :panel="{ brand: 'Tutor', empty: { title: 'Ask me anything' } }" />
 * <button @click="chat.send('Explain joins')">Explain</button>
 * ```
 */
export const NitrolusAssistant = defineComponent({
  name: 'NitrolusAssistant',
  props: {
    options: { type: Object as PropType<MountAssistantProps['options']>, required: true },
    panel: { type: Object as PropType<MountAssistantProps['panel']>, required: true },
    sheet: { type: Boolean, default: false },
  },
  emits: ['assistant'],
  setup(props, { emit, expose }) {
    const element = shallowRef<HTMLElement>();
    let mounted: MountedAssistant | undefined;
    let gone = false;
    const current = (): MountAssistantProps => ({
      options: props.options,
      panel: props.panel,
      sheet: props.sheet,
      onAssistant: (assistant) => emit('assistant', assistant),
    });
    onMounted(async () => {
      const { mountAssistant } = await import('../ui/mount.js');
      if (!gone && element.value) mounted = mountAssistant(element.value, current());
    });
    watch(
      () => [props.options, props.panel, props.sheet],
      () => mounted?.update(current()),
    );
    onBeforeUnmount(() => {
      gone = true;
      mounted?.unmount();
    });
    expose({
      send: (text: string, toolChoice?: string) => mounted?.send(text, toolChoice) ?? Promise.resolve(false),
      newChat: () => mounted?.newChat(),
    });
    return () => h('div', { ref: element, class: 'nl-mount' });
  },
});
