import type { UIMessage } from 'ai';
import { Fragment, isValidElement, useMemo, type ComponentProps, type ComponentType, type ReactElement, type ReactNode } from 'react';
import type { ToolDesign } from '../react/registry.js';
import { ChatShell, type ChatShellLayout, type ChatShellProps } from '../react/shell.js';
import type { Assistant } from '../react/use-assistant.js';
import { ChatEmptyState, ChatHeader, ChatOutputs, chatHeaderActions } from './chrome.js';
import { MessageComposer } from './composer.js';
import { AssistantHistory } from './history.js';
import { commandItems, mentionLook } from './looks.js';
import { AssistantAvatar, AssistantThread } from './thread.js';
import { ChatStageContext, CodeWalkthrough, isWalkthroughItem, type ChatStageHandle } from './walkthrough.js';

type EmptyStateProps = Omit<ComponentProps<typeof ChatEmptyState>, 'composer' | 'disabled'>;

export interface AssistantPanelProps<M extends UIMessage, ITEM, OUT> {
  assistant: Assistant<M, ITEM>;
  /** Who the assistant is, in the header. */
  brand: ReactNode;
  /** The assistant's picture: beside a text `brand`, on the thinking line,
   * and above the empty state's greeting. A spark by default; `null` for
   * none. */
  avatar?: ReactNode;
  /** Beside the brand, e.g. how many messages are left. */
  meta?: ReactNode;
  /** The header buttons to show: all by default, but fullscreen only off
   * `mobile` (the panel already fills a phone's screen). */
  actions?: { history?: boolean; newChat?: boolean; fullscreen?: boolean };
  /** Adds a close button at the end of the header, e.g. for a sheet the
   * panel opened in (`AssistantSheet` passes it). */
  onClose?: () => void;
  /** The thread. By default each message's text, and its tool calls with
   * the built-in UIs (the hook's `tools` manifest) or `renderers`. */
  conversation?: ReactNode;
  /** Your own components for tools in the default thread, by tool name. */
  renderers?: Record<string, ToolDesign<any, any>>;
  /** Renders the assistant's text in the default thread: the built-in
   * `Markdown` by default. Pass one defined outside render, e.g. to add a
   * `highlighter`. The user's own messages stay plain text. */
  Markdown?: ComponentType<{ value: string }>;
  /** The message box: `MessageComposer` by default, with the hook's `/`
   * commands, attachments, dictation and the reply's suggestions as chips. */
  composer?: ReactNode;
  /** The chat before its first message: `ChatEmptyState`'s props (the
   * composer is added), or an element of its own. */
  empty: EmptyStateProps | ReactElement;
  /** The history panel (the button shows only with one). By default the
   * user's saved chats, when `useAssistant` has `history`; `null` for none. */
  history?: ReactNode;
  /** What the outputs panel lists (the button shows only with it). */
  outputs?: { items: OUT[]; render: (item: OUT, index: number) => ReactNode; empty: ReactNode; title?: string };
  /** A result opened beside the thread. */
  stage?: (item: ITEM, close: () => void) => ReactNode;
  layout?: Omit<ChatShellLayout, 'fullscreen' | 'staged' | 'mobile'>;
  classNames?: ChatShellProps['classNames'];
  theme?: ChatShellProps['theme'];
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
  avatar,
  meta,
  actions = {},
  onClose,
  conversation,
  renderers,
  Markdown: markdown,
  composer,
  empty,
  history = assistant.history.listed ? <AssistantHistory assistant={assistant} /> : undefined,
  outputs,
  stage,
  layout,
  classNames,
  theme,
}: AssistantPanelProps<M, ITEM, OUT>) {
  const { history: withHistory = true, newChat = true, fullscreen = !assistant.mobile } = actions;
  const open = assistant.stage.open;
  const picture = avatar === undefined ? <AssistantAvatar /> : avatar;
  const hero = avatar === undefined ? <AssistantAvatar size="lg" /> : avatar;
  const commands = useMemo(() => commandItems(assistant.commands), [assistant.commands]);
  const box = composer ?? (
    <MessageComposer
      composer={assistant.composer}
      onSubmit={() => void assistant.submit()}
      disabled={!assistant.canType}
      streaming={assistant.isStreaming}
      onStop={assistant.stop}
      commands={commands}
      mentionOptions={assistant.mentionOptions}
      mentionLook={mentionLook}
      attach={assistant.canAttach}
      suggestions={assistant.suggestions?.map((suggestion) => ({
        label: suggestion.label,
        onClick: () => void assistant.send(suggestion.label, suggestion),
      }))}
    />
  );
  const emptyProps = isValidElement(empty) ? undefined : (empty as EmptyStateProps);
  // Results opened beside the thread: yours first, then the built-in ones
  // (a code walkthrough plays in the stage).
  const renderStage = (item: ITEM, close: () => void) =>
    stage?.(item, close) ??
    (isWalkthroughItem(item) ? <CodeWalkthrough walkthrough={item.walkthrough} onClose={close} className="nl-stage-walkthrough" /> : null);

  return (
    <ChatStageContext.Provider value={assistant.stage.context as ChatStageHandle}>
    <ChatShell
      slots={{
        header: (
          <ChatHeader
            brand={
              typeof brand === 'string' && picture ? (
                <span className="nl-brand">
                  {picture}
                  <span className="nl-brand-name">{brand}</span>
                </span>
              ) : (
                brand
              )
            }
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
              close: onClose && { onClick: onClose },
            })}
          />
        ),
        history,
        conversation: (
          <>
            {conversation ?? (
              <AssistantThread assistant={assistant as Assistant<M, unknown>} renderers={renderers} Markdown={markdown} avatar={picture} />
            )}
            {box}
          </>
        ),
        emptyState: emptyProps ? (
          <ChatEmptyState
            {...emptyProps}
            hero={emptyProps.hero ?? (hero && <span className="nl-empty-hero">{hero}</span>)}
            composer={box}
            disabled={!assistant.canType}
          />
        ) : (
          (empty as ReactElement)
        ),
        outputs: outputs && (
          <ChatOutputs title={outputs.title} onClose={assistant.outputs.close} empty={outputs.empty}>
            {outputs.items.map((item, index) => outputs.render(item, index))}
          </ChatOutputs>
        ),
        stage: open && <Fragment key={open.id}>{renderStage(open.item, assistant.stage.close)}</Fragment>,
      }}
      hasMessages={assistant.messages.length > 0}
      historyOpen={assistant.history.open}
      outputsOpen={assistant.outputs.open}
      outputsId={assistant.outputs.id}
      layout={{ ...layout, fullscreen: assistant.stage.fullscreen, staged: !!open, mobile: assistant.mobile }}
      classNames={classNames}
      theme={theme}
    />
    </ChatStageContext.Provider>
  );
}
