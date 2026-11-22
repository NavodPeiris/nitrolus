import type { CSSProperties, ReactNode } from 'react';

export interface ChatShellSlots {
  header: ReactNode;
  history?: ReactNode;
  conversation: ReactNode;
  emptyState: ReactNode;
  outputs?: ReactNode;
  stage?: ReactNode;
}

export interface ChatShellTheme {
  background?: string;
  surface?: string;
  foreground?: string;
  muted?: string;
  border?: string;
  accent?: string;
  accentForeground?: string;
  danger?: string;
  radius?: string;
  space?: string;
  font?: string;
}

export interface ChatShellLayout {
  fullscreen?: boolean;
  staged?: boolean;
  mobile?: boolean;
  contentMaxWidth?: string;
  threadWidth?: string;
}

type ShellStyle = CSSProperties & {
  [key in `--nl-${string}`]?: string;
};

export interface ChatShellProps {
  slots: ChatShellSlots;
  hasMessages: boolean;
  historyOpen?: boolean;
  outputsOpen?: boolean;
  outputsId?: string;
  theme?: ChatShellTheme;
  layout?: ChatShellLayout;
  classNames?: {
    root?: string;
    content?: string;
    thread?: string;
    threadBody?: string;
    conversation?: string;
    outputs?: string;
  };
}

const join = (...classes: Array<string | undefined>) =>
  classes.filter(Boolean).join(' ');

function themeStyle(theme: ChatShellTheme = {}): ShellStyle {
  return {
    ...(theme.background && { backgroundColor: theme.background }),
    ...(theme.foreground && { color: theme.foreground }),
    ...(theme.background && { '--nl-bg': theme.background }),
    ...(theme.surface && { '--nl-surface': theme.surface }),
    ...(theme.foreground && { '--nl-fg': theme.foreground }),
    ...(theme.muted && { '--nl-muted': theme.muted }),
    ...(theme.border && { '--nl-border': theme.border }),
    ...(theme.accent && { '--nl-accent': theme.accent }),
    ...(theme.accentForeground && { '--nl-accent-fg': theme.accentForeground }),
    ...(theme.danger && { '--nl-danger': theme.danger }),
    ...(theme.radius && { '--nl-radius': theme.radius }),
    ...(theme.space && { '--nl-space': theme.space }),
    ...(theme.font && { '--nl-font': theme.font }),
  };
}

/** Generic chat layout with app-owned header, conversation, history and output slots. */
export function ChatShell({
  slots,
  hasMessages,
  historyOpen = false,
  outputsOpen = false,
  outputsId,
  theme,
  layout = {},
  classNames = {},
}: ChatShellProps) {
  return (
    <div
      className={join('nl-chat-shell', classNames.root)}
      data-fullscreen={layout.fullscreen || undefined}
      style={themeStyle(theme)}
    >
      {slots.header}
      <div
        className={join('nl-chat-shell-content', classNames.content)}
        data-staged={layout.staged || undefined}
        style={{
          ...(layout.contentMaxWidth && {
            '--nl-content-max-width': layout.contentMaxWidth,
          }),
          ...(layout.threadWidth && { '--nl-thread-width': layout.threadWidth }),
        } as ShellStyle}
      >
        <div
          className={join('nl-chat-shell-thread', classNames.thread)}
          data-staged={layout.staged || undefined}
          data-mobile={layout.mobile || undefined}
        >
          {historyOpen && slots.history}
        {/* Preserve transcript component state while another panel is open. */}
          <div
            className={join('nl-chat-shell-thread-body', classNames.threadBody)}
            hidden={historyOpen}
          >
            <div
              className={join(
                'nl-chat-shell-conversation',
                classNames.conversation,
              )}
              hidden={outputsOpen}
            >
              {hasMessages ? slots.conversation : slots.emptyState}
            </div>
            {slots.outputs !== undefined && (
              <div
                id={outputsId}
                className={join('nl-chat-shell-outputs', classNames.outputs)}
                hidden={!outputsOpen}
              >
                {slots.outputs}
              </div>
            )}
          </div>
        </div>
        {slots.stage}
      </div>
    </div>
  );
}
