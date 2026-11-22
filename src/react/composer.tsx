import type { ChatStatus } from "ai";
import {
  useEffect,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";

export interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onStop?: () => void;
  status: ChatStatus;
  disabled?: boolean;
  placeholder?: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  sendLabel?: string;
  stopLabel?: string;
  sendContent?: ReactNode;
  stopContent?: ReactNode;
  classNames?: {
    form?: string;
    field?: string;
    input?: string;
    sendButton?: string;
    stopButton?: string;
  };
}

const join = (...classes: Array<string | undefined>) =>
  classes.filter(Boolean).join(" ");

/** Controlled text composer with Enter-to-send and a streaming stop action. */
export function ChatComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  status,
  disabled = false,
  placeholder = "Send a message",
  inputRef,
  sendLabel = "Send",
  stopLabel = "Stop generating",
  sendContent = sendLabel,
  stopContent = stopLabel,
  classNames = {},
}: ChatComposerProps) {
  const isStreaming = status === "submitted" || status === "streaming";

  useEffect(() => {
    const textarea = inputRef?.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [inputRef, value]);

  return (
    <form
      className={join("nl-composer", classNames.form)}
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || isStreaming) {
          return;
        }
        onSubmit(event);
      }}
    >
      <div className={join("nl-composer-field", classNames.field)}>
        <textarea
          ref={inputRef}
          aria-label={placeholder}
          className={join("nl-composer-input", classNames.input)}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          rows={1}
          onChange={(event) => {
            onChange(event.target.value);
            event.currentTarget.style.height = "inherit";
            event.currentTarget.style.height = `${event.currentTarget.scrollHeight}px`;
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            if (!disabled && !isStreaming)
              event.currentTarget.form?.requestSubmit();
          }}
        />
        {isStreaming ? (
          <button
            type="button"
            aria-label={stopLabel}
            className={join("nl-composer-action", classNames.stopButton)}
            disabled={!onStop}
            onClick={onStop}
          >
            {stopContent}
          </button>
        ) : (
          <button
            type="submit"
            aria-label={sendLabel}
            className={join(
              "nl-composer-action nl-composer-send",
              classNames.sendButton,
            )}
            disabled={disabled}
          >
            {sendContent}
          </button>
        )}
      </div>
    </form>
  );
}
