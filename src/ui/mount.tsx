import type { UIMessage } from 'ai';
import { createRoot } from 'react-dom/client';
import { useAssistant, type Assistant, type AssistantOptions } from '../react/use-assistant.js';
import { AssistantPanel, type AssistantPanelProps } from './panel.js';
import { AssistantSheet, type AssistantSheetProps } from './sheet.js';

/** What `mountAssistant` shows: `useAssistant`'s options, and the panel's
 * (or, with `sheet`, the sheet's) props that are plain data. */
export interface MountAssistantProps {
  options: AssistantOptions<UIMessage>;
  panel: Omit<AssistantPanelProps<UIMessage, unknown, never>, 'assistant'> &
    Partial<Pick<AssistantSheetProps<UIMessage, unknown, never>, 'open' | 'defaultOpen' | 'onOpenChange' | 'side' | 'modal' | 'label' | 'openOnTurn'>>;
  /** In a sheet a floating button opens, instead of a panel in the element. */
  sheet?: boolean;
  /** Each render's assistant, e.g. to `send` from the page. */
  onAssistant?: (assistant: Assistant<UIMessage, unknown>) => void;
}

function Mounted({ options, panel, sheet, onAssistant }: MountAssistantProps) {
  const assistant = useAssistant(options);
  // Handed over as it renders, so the page can call it at once; it only
  // stores a reference.
  onAssistant?.(assistant);
  return sheet ? <AssistantSheet assistant={assistant} {...panel} /> : <AssistantPanel assistant={assistant} {...panel} />;
}

/**
 * The built-in assistant UI in any page, without writing React: Vue,
 * Svelte, Angular or plain DOM mount it into an element (React runs inside
 * it). `nitrolus/vue`'s `NitrolusAssistant` and `nitrolus/svelte`'s
 * `assistant` action are built on it. Import `nitrolus/ui/styles.css` too.
 *
 * ```ts
 * const chat = mountAssistant(element, {
 *   options: { api: '/api/chat', tools: manifest, context: () => ({ lessonId }) },
 *   panel: { brand: 'Tutor', empty: { title: 'Ask me anything' } },
 * });
 * chat.send('Explain joins');   // from a button on the page
 * chat.unmount();
 * ```
 */
export function mountAssistant(element: Element, props: MountAssistantProps) {
  const root = createRoot(element);
  let current = props;
  let assistant: Assistant<UIMessage, unknown> | undefined;
  const render = () =>
    root.render(
      <Mounted
        {...current}
        onAssistant={(latest) => {
          assistant = latest;
          current.onAssistant?.(latest);
        }}
      />,
    );
  render();
  return {
    /** New props, e.g. when the page changes. */
    update(next: Partial<MountAssistantProps>) {
      current = { ...current, ...next };
      render();
    },
    /** Sends a message, as the message box would. */
    send: (text: string, toolChoice?: string) => assistant?.send(text, { toolChoice }) ?? Promise.resolve(false),
    newChat: () => assistant?.newChat(),
    /** The latest assistant state and actions. */
    get assistant() {
      return assistant;
    },
    unmount: () => root.unmount(),
  };
}

export type MountedAssistant = ReturnType<typeof mountAssistant>;
