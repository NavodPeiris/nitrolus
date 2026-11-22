import type { ChatStatus, UIMessage } from "ai";
import { Fragment, type ReactNode } from "react";

export interface ChatTranscriptMessageState {
  index: number;
  isStreaming: boolean;
  isLastUserMessage: boolean;
}

export interface ChatTranscriptProps<UI_MESSAGE extends UIMessage> {
  messages: readonly UI_MESSAGE[];
  status: ChatStatus;
  renderMessage: (
    message: UI_MESSAGE,
    state: ChatTranscriptMessageState,
  ) => ReactNode;
}

/** Maps generic message lifecycle state into app-owned message renderers. */
export function ChatTranscript<UI_MESSAGE extends UIMessage>({
  messages,
  status,
  renderMessage,
}: ChatTranscriptProps<UI_MESSAGE>) {
  const lastMessageIndex = messages.length - 1;
  const lastUserMessageIndex = messages.findLastIndex(
    (message) => message.role === "user",
  );

  return messages.map((message, index) => (
    <Fragment key={message.id}>
      {renderMessage(message, {
        index,
        isStreaming: status === "streaming" && index === lastMessageIndex,
        isLastUserMessage: index === lastUserMessageIndex,
      })}
    </Fragment>
  ));
}
