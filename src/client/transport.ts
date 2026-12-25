import { DefaultChatTransport, type UIMessage, type UIMessageChunk } from "ai";

type DefaultTransportOptions = NonNullable<
  ConstructorParameters<typeof DefaultChatTransport<UIMessage>>[0]
>;

export interface ChatTransportOptions {
  /** The `createChat` endpoint. */
  api: string;
  /** The page context to send; read on every send, so it can change. */
  context?: unknown | (() => unknown);
  headers?:
    | Record<string, string>
    | (() => Record<string, string> | Promise<Record<string, string>>);
  credentials?: RequestCredentials;
  /** A custom fetch, e.g. for tests. */
  fetch?: typeof fetch;
  /** Additional request data shared by sends. */
  body?: DefaultTransportOptions["body"];
  /** Override how a send is shaped for an existing server contract. */
  prepareSendMessagesRequest?: DefaultTransportOptions["prepareSendMessagesRequest"];
}

/**
 * The transport for `useChat` against a `createChat` endpoint. It sends only
 * the new message (or the answered question) with the thread id and page
 * context, never the history: the server keeps it.
 *
 * `useChat({ id: threadId, transport: chatTransport({ api: '/api/chat' }) })`
 */
export function chatTransport({
  api,
  context,
  headers,
  credentials,
  fetch,
  body,
  prepareSendMessagesRequest,
}: ChatTransportOptions) {
  return new DefaultChatTransport<UIMessage>({
    api,
    headers,
    credentials,
    fetch,
    body,
    prepareSendMessagesRequest:
      prepareSendMessagesRequest ??
      (({ id, messages, body }) => {
        const page =
          typeof context === "function" ? (context as () => unknown)() : context;
        // Without a `context` option, a `context` in `body` stays as it is.
        return {
          body: {
            ...body,
            threadId: id,
            message: messages.at(-1),
            ...(page !== undefined && { context: page }),
          },
        };
      }),
    // Resume a reply after a reload or a dropped connection: `useChat({ resume: true })`.
    prepareReconnectToStreamRequest: ({ id }) => ({
      api: `${api}/stream?threadId=${encodeURIComponent(id)}`,
    }),
  });
}

/**
 * Every reply on a thread as UI message chunks, live, for as long as
 * `signal` allows: another tab of the same user, or an observer watching a
 * shared thread. Turn chunks into messages with the AI SDK's
 * `readUIMessageStream`. New user messages arrive as transient
 * `data-nitrolus-message` chunks.
 */
export async function threadEvents(
  api: string,
  threadId: string,
  init?: RequestInit,
): Promise<ReadableStream<UIMessageChunk>> {
  const response = await fetch(
    `${api}/stream?threadId=${encodeURIComponent(threadId)}&follow=1`,
    init,
  );
  if (!response.ok || !response.body)
    throw new Error(`Couldn't follow the conversation (${response.status})`);
  let buffer = "";
  return response.body.pipeThrough(new TextDecoderStream()).pipeThrough(
    new TransformStream<string, UIMessageChunk>({
      transform(text, controller) {
        buffer += text;
        let end: number;
        while ((end = buffer.indexOf("\n\n")) !== -1) {
          const event = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          for (const line of event.split("\n")) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6);
            if (data !== "[DONE]")
              controller.enqueue(JSON.parse(data) as UIMessageChunk);
          }
        }
      },
    }),
  );
}

/** Loads a stored conversation from `createChat().history`, for
 * `useChat({ messages })`. */
export async function loadHistory(
  api: string,
  threadId: string,
  init?: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<UIMessage[]> {
  const url = `${api}${api.includes("?") ? "&" : "?"}threadId=${encodeURIComponent(threadId)}`;
  const response = await fetcher(url, init);
  if (!response.ok)
    throw new Error(`Couldn't load the conversation (${response.status})`);
  return ((await response.json()) as { messages: UIMessage[] }).messages;
}

/** A saved conversation, as `createChat().threads` lists it. */
export interface ThreadSummary {
  id: string;
  /** The start of its first message; null when that has no text. */
  title: string | null;
  /** When it was last saved, as an ISO date. */
  updatedAt: string;
}

/** The user's conversations from `createChat` (`GET /threads`), latest
 * first. With `context`, only those begun on that page. */
export async function loadThreads(
  api: string,
  { context, ...init }: RequestInit & { context?: unknown } = {},
  fetcher: typeof fetch = fetch,
): Promise<ThreadSummary[]> {
  const query = context === undefined ? "" : `?context=${encodeURIComponent(JSON.stringify(context))}`;
  const response = await fetcher(`${api.replace(/\/$/, "")}/threads${query}`, init);
  if (!response.ok) throw new Error(`Couldn't load the conversations (${response.status})`);
  return ((await response.json()) as { threads: ThreadSummary[] }).threads;
}

/** Deletes a conversation for good (`DELETE /threads`). One that's already
 * gone is fine. */
export async function deleteThread(
  api: string,
  threadId: string,
  init?: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const response = await fetcher(`${api.replace(/\/$/, "")}/threads?threadId=${encodeURIComponent(threadId)}`, { ...init, method: "DELETE" });
  if (!response.ok && response.status !== 404) throw new Error(`Couldn't delete the conversation (${response.status})`);
}

/** What `@` offers on this page, from `createChat`'s `mentions.list`
 * (`GET /mentions`). Empty when the server lists none. */
export async function loadMentions(
  api: string,
  context: unknown,
  init?: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<{ id: string; title: string; source?: string }[]> {
  const base = api.replace(/\/$/, "");
  const query = context === undefined ? "" : `?context=${encodeURIComponent(JSON.stringify(context))}`;
  const response = await fetcher(`${base}/mentions${query}`, init);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`Couldn't load what @ can add (${response.status})`);
  return ((await response.json()) as { mentions: { id: string; title: string; source?: string }[] }).mentions;
}

type ActionMap = Record<string, { input: unknown; output: unknown }>;
type ToolsWithActions = Record<
  string,
  { input: unknown; output: unknown; actions?: ActionMap }
>;
type ActionsOf<
  TOOLS extends ToolsWithActions,
  NAME extends keyof TOOLS,
> = NonNullable<TOOLS[NAME]["actions"]>;

/**
 * Card actions, typed by the generated `ToolTypes`: each runs on the server
 * against the call's stored output and returns `{ result, output }`, where
 * `output` is the call's output after the action (without sealed fields).
 *
 * `const act = toolActions<ToolTypes>({ api: '/api/chat/action' });`
 * `await act('quiz', 'grade', { threadId, toolCallId, input: { choice: 2 } })`
 */
export function toolActions<TOOLS extends ToolsWithActions>({
  api,
  headers,
  credentials,
  fetch: send = fetch,
}: Omit<ChatTransportOptions, "context">) {
  return async <
    NAME extends keyof TOOLS & string,
    ACTION extends keyof ActionsOf<TOOLS, NAME> & string,
  >(
    _tool: NAME,
    action: ACTION,
    request: {
      threadId: string;
      toolCallId: string;
      input: ActionsOf<TOOLS, NAME>[ACTION]["input"];
      context?: unknown;
    },
  ): Promise<{
    result: ActionsOf<TOOLS, NAME>[ACTION]["output"];
    output: TOOLS[NAME]["output"];
  }> => {
    const extra = typeof headers === "function" ? await headers() : headers;
    const response = await send(api, {
      method: "POST",
      credentials,
      headers: { "content-type": "application/json", ...extra },
      body: JSON.stringify({ ...request, action }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new Error(body.error ?? `The action failed (${response.status})`);
    return body;
  };
}

/** Uploads a file to `createChat().upload` and returns the file part to put
 * in the next message: `sendMessage({ text, files: [part] })`. */
export async function uploadAttachment(
  api: string,
  file: Blob & { name?: string },
  init?: Omit<RequestInit, "method" | "body">,
): Promise<{ type: "file"; mediaType: string; filename: string; url: string }> {
  const form = new FormData();
  form.append("file", file, file.name);
  const response = await fetch(api, { ...init, method: "POST", body: form });
  const body = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(body.error ?? `The upload failed (${response.status})`);
  return body;
}

/**
 * Attachments through a `createChat` endpoint with `attachments` turned on,
 * for `useAssistant({ attachments })`: files upload to `<api>/upload` before
 * the turn goes out, and show from `<api>/file`.
 *
 * ```ts
 * useAssistant({ api: '/api/chat', attachments: chatAttachments('/api/chat') });
 * ```
 */
export function chatAttachments(api: string, init?: Omit<RequestInit, "method" | "body">) {
  const base = api.replace(/\/$/, "");
  return {
    upload: (file: File) => uploadAttachment(`${base}/upload`, file, init),
    fileUrl: (url: string) => attachmentUrl(`${base}/file`, url),
  };
}

/** Where to show an attachment from a message's file part, served by
 * `createChat().file`. Other URLs are returned as they are. */
export function attachmentUrl(api: string, url: string): string {
  if (!url.startsWith("attachment:")) return url;
  return `${api}${api.includes("?") ? "&" : "?"}id=${encodeURIComponent(url.slice("attachment:".length))}`;
}
