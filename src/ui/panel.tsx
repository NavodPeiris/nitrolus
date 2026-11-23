import type { UIMessage } from 'ai';
import { Fragment, isValidElement, useMemo, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { ChatComposer } from '../react/composer.js';
import { createToolRegistry, toolNameOf, type ToolPartLike, type ToolRenderer } from '../react/registry.js';
import { ChatShell, type ChatShellLayout, type ChatShellProps } from '../react/shell.js';
import { ChatTranscript } from '../react/transcript.js';
import type { Assistant } from '../react/use-assistant.js';
import { ChatEmptyState, ChatHeader, ChatOutputs, chatHeaderActions } from './chrome.js';
// A cycle with the index, read only at render time.
import { builtinRenderers, ToolApproval } from './index.js';

type EmptyStateProps = Omit<ComponentProps<typeof ChatEmptyState>, 'composer' | 'disabled'>;

export interface AssistantPanelProps<M extends UIMessage, ITEM, OUT> {
  assistant: Assistant<M, ITEM>;
  /** Who the assistant is, in the header. */
  brand: ReactNode;
  /** Beside the brand, e.g. how many messages are left. */
  meta?: ReactNode;
  /** The header buttons to show (all by default). */
  actions?: { history?: boolean; newChat?: boolean; fullscreen?: boolean };
  /** The thread. By default each message's text, and its tool calls with
   * the built-in UIs (the hook's `tools` manifest) or `renderers`. */
  conversation?: ReactNode;
  /** Your own components for tools in the default thread, by tool name. */
  renderers?: Record<string, ToolRenderer<any, any>>;
  /** The message box; a plain one by default. */
  composer?: ReactNode;
  /** The chat before its first message: `ChatEmptyState`'s props (the
   * composer is added), or an element of its own. */
  empty: EmptyStateProps | ReactElement;
  /** The history panel (the button shows only with one). */
  history?: ReactNode;
  /** What the outputs panel lists (the button shows only with it). */
  outputs?: { items: OUT[]; render: (item: OUT, index: number) => ReactNode; empty: ReactNode; title?: string };
  /** A result opened beside the thread. */
  stage?: (item: ITEM, close: () => void) => ReactNode;
  layout?: Omit<ChatShellLayout, 'fullscreen' | 'staged' | 'mobile'>;
  classNames?: ChatShellProps['classNames'];
  theme?: ChatShellProps['theme'];
}

/** The default thread: each message's text and tool calls. */
function DefaultTranscript<M extends UIMessage>({
  assistant,
  renderers,
}: {
  assistant: Assistant<M, unknown>;
  renderers?: Record<string, ToolRenderer<any, any>>;
}) {
  const { tools } = assistant;
  const registry = useMemo(
    () => createToolRegistry(tools ?? { version: 1, tools: [] }, renderers ?? {}, { builtins: builtinRenderers, Approval: ToolApproval }),
    [tools, renderers],
  );
  return (
    <div className="nl-messages">
      <ChatTranscript
        messages={assistant.messages}
        status={assistant.status}
        renderMessage={(message) => (
          <div className="nl-message" data-role={message.role}>
            {message.parts.map((part, index) => {
              if (part.type === 'text') return <p key={index}>{(part as { text: string }).text}</p>;
              const tool = toolNameOf(part as ToolPartLike);
              if (!tool) return null;
              return (
                <registry.ToolPart
                  key={index}
                  part={part as ToolPartLike}
                  onAnswer={(toolCallId, output) => assistant.answer({ tool, toolCallId, output })}
                  onApprove={(approval) => void assistant.chat.addToolApprovalResponse(approval as never)}
                />
              );
            })}
          </div>
        )}
      />
    </div>
  );
}

/**
 * A whole assistant panel from `useAssistant`: the header and its buttons
 * (history, outputs, new chat, fullscreen), the empty state, the thread and
 * message box, the history and outputs panels, and the stage. Every part
 * has a default; pass your own where the product needs it.
 *
 * ```tsx
 * const assistant = useAssistant({ context: 'docs', api: '/api/chat' });
 * <AssistantPanel assistant={assistant} brand="Helper" empty={{ title: 'Ask me anything' }} />
 * ```
 */
export function AssistantPanel<M extends UIMessage, ITEM = unknown, OUT = never>({
  assistant,
  brand,
  meta,
  actions = {},
  conversation,
  renderers,
  composer,
  empty,
  history,
  outputs,
  stage,
  layout,
  classNames,
  theme,
}: AssistantPanelProps<M, ITEM, OUT>) {
  const { history: withHistory = true, newChat = true, fullscreen = true } = actions;
  const open = assistant.stage.open;
  const box = composer ?? (
    <ChatComposer
      value={assistant.composer.input}
      onChange={assistant.composer.setInput}
      onSubmit={() => void assistant.submit()}
      onStop={assistant.stop}
      status={assistant.status}
      disabled={!assistant.canType}
    />
  );

  return (
    <ChatShell
      slots={{
        header: (
          <ChatHeader
            brand={brand}
            meta={meta}
            actions={chatHeaderActions({
              history: history && withHistory ? { open: assistant.history.open, onToggle: assistant.history.toggle } : undefined,
              outputs: outputs && {
                open: assistant.outputs.open,
                count: outputs.items.length,
                onToggle: assistant.outputs.toggle,
                panelId: assistant.outputs.id,
              },
              newChat: newChat ? assistant.newChat : undefined,
              fullscreen: fullscreen
                ? { active: assistant.stage.fullscreen, onToggle: assistant.stage.toggleFullscreen }
                : undefined,
            })}
          />
        ),
        history,
        conversation: (
          <>
            {conversation ?? <DefaultTranscript assistant={assistant as Assistant<M, unknown>} renderers={renderers} />}
            {box}
          </>
        ),
        emptyState: isValidElement(empty) ? empty : <ChatEmptyState {...empty} composer={box} disabled={!assistant.canType} />,
        outputs: outputs && (
          <ChatOutputs title={outputs.title} onClose={assistant.outputs.close} empty={outputs.empty}>
            {outputs.items.map((item, index) => outputs.render(item, index))}
          </ChatOutputs>
        ),
        stage: open && stage && <Fragment key={open.id}>{stage(open.item, assistant.stage.close)}</Fragment>,
      }}
      hasMessages={assistant.messages.length > 0}
      historyOpen={assistant.history.open}
      outputsOpen={assistant.outputs.open}
      outputsId={assistant.outputs.id}
      layout={{ ...layout, fullscreen: assistant.stage.fullscreen, staged: !!open, mobile: assistant.mobile }}
      classNames={classNames}
      theme={theme}
    />
  );
}
