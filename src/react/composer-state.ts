import { useState } from "react";
import {
  messageWithSnippets,
  type ComposerCommand,
  type ComposerMention,
  type PastedSnippet,
} from "./composer-input.js";

/**
 * Everything the message box holds before a turn goes out: the text, the
 * attached files, pasted snippets, the picked `/` command and the `@`
 * mentions. `prefill` puts a text (and its command) in the box and focuses
 * it (`focusRequest`, for `useFocusRequest`); `message()` is the text with
 * its snippets, as it is sent; `reset()` empties all of it.
 */
export function useComposerState<
  C extends ComposerCommand = ComposerCommand,
  M extends ComposerMention = ComposerMention,
>() {
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<Array<File>>([]);
  const [snippets, setSnippets] = useState<Array<PastedSnippet>>([]);
  const [command, setCommand] = useState<C | undefined>();
  const [mentions, setMentions] = useState<Array<M>>([]);
  const [focusRequest, setFocusRequest] = useState(0);

  return {
    input,
    setInput,
    files,
    addFile: (file: File) => setFiles((prev) => [...prev, file]),
    removeFile: (index: number) =>
      setFiles((prev) => prev.filter((_, i) => i !== index)),
    snippets,
    addSnippet: (snippet: PastedSnippet) =>
      setSnippets((prev) => [...prev, snippet]),
    removeSnippet: (id: string) =>
      setSnippets((prev) => prev.filter((s) => s.id !== id)),
    updateSnippet: (id: string, text: string) =>
      setSnippets((prev) => prev.map((s) => (s.id === id ? { ...s, text } : s))),
    command,
    setCommand,
    mentions,
    setMentions,
    focusRequest,
    message: () => messageWithSnippets(input, snippets),
    prefill: (text: string, next?: C) => {
      setInput(text);
      setCommand(next?.comingSoon ? undefined : next);
      setFocusRequest((n) => n + 1);
    },
    reset: () => {
      setInput("");
      setFiles([]);
      setSnippets([]);
      setCommand(undefined);
      setMentions([]);
    },
  };
}

export type ComposerState<
  C extends ComposerCommand = ComposerCommand,
  M extends ComposerMention = ComposerMention,
> = ReturnType<typeof useComposerState<C, M>>;
