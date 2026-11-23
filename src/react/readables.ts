import { useEffect, useId } from "react";
import { removeChatReadable, setChatReadable, type ChatReadable } from "../client/readables.js";

/**
 * Tells the chat what this component shows, sent with every message while
 * it's mounted (CopilotKit's `useCopilotReadable`; read them with
 * `getChatReadables`). Pass `undefined` or an empty string while there's
 * nothing to share; it's left out.
 */
export function useChatReadable({ description, value }: ChatReadable) {
  const id = useId();
  useEffect(() => {
    setChatReadable(id, { description, value });
    return () => removeChatReadable(id);
  }, [id, description, value]);
}
