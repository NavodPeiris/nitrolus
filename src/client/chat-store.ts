import {
  AbstractChat,
  type ChatInit,
  type ChatState,
  type ChatStatus,
  type UIMessage,
} from 'ai';

type Part = UIMessage['parts'][number];
type Mark = readonly unknown[];

/** What changes on a part as it streams; parts whose mark is unchanged keep
 * their copy. The SDK mutates text in place and replaces inputs and outputs,
 * so lengths and references are enough. */
const markOf = (part: Part): Mark => {
  const p = part as Record<string, unknown>;
  return [
    p.type,
    p.state,
    typeof p.text === 'string' ? p.text.length : undefined,
    p.input,
    p.output,
    p.errorText,
    p.data,
    p.providerMetadata,
    p.approval,
  ];
};
const sameMark = (a: Mark, b: Mark) => a.length === b.length && a.every((value, i) => value === b[i]);

/**
 * Chat state with structural sharing: each streamed update copies only the
 * parts that changed, not the whole message. The AI SDK's React state deep
 * clones the message on every chunk, so a reply after a 300 KB tool output
 * spends seconds cloning; here an update costs O(parts), and unchanged parts
 * keep their identity, so memoized part components don't re-render.
 */
export class SharedChatState<UI_MESSAGE extends UIMessage> implements ChatState<UI_MESSAGE> {
  status: ChatStatus = 'ready';
  error: Error | undefined = undefined;
  private list: UI_MESSAGE[];
  private marks = new WeakMap<object, { source: Part; mark: Mark; copy: Part }[]>();
  private listeners = new Set<() => void>();
  private scheduled: ReturnType<typeof setTimeout> | undefined;

  constructor(
    messages: UI_MESSAGE[] = [],
    /** Coalesces notifications to at most one per `throttleMs`. */
    private readonly throttleMs = 0,
  ) {
    this.list = messages;
  }

  get messages(): UI_MESSAGE[] {
    return this.list;
  }
  set messages(messages: UI_MESSAGE[]) {
    this.list = [...messages];
    this.notify();
  }

  pushMessage = (message: UI_MESSAGE) => {
    this.list = [...this.list, this.share(message, undefined)];
    this.notify();
  };

  popMessage = () => {
    this.list = this.list.slice(0, -1);
    this.notify();
  };

  replaceMessage = (index: number, message: UI_MESSAGE) => {
    const next = [...this.list];
    next[index] = this.share(message, this.list[index]);
    this.list = next;
    this.notify();
  };

  /** Used for request bodies, once per request: a full copy is fine. */
  snapshot = <T>(thing: T): T => structuredClone(thing);

  /** A new message object whose unchanged parts are the previous copies. */
  private share(message: UI_MESSAGE, previous: UI_MESSAGE | undefined): UI_MESSAGE {
    const before = previous ? this.marks.get(previous) ?? [] : [];
    const entries = message.parts.map((part, index) => {
      const mark = markOf(part);
      const old = before[index];
      if (old && old.source === part && sameMark(old.mark, mark)) return old;
      return { source: part, mark, copy: { ...part } as Part };
    });
    const copy = { ...message, parts: entries.map((entry) => entry.copy) } as UI_MESSAGE;
    this.marks.set(copy, entries);
    return copy;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Status and error changes always notify at once. */
  notifyNow = () => {
    if (this.scheduled) clearTimeout(this.scheduled);
    this.scheduled = undefined;
    this.listeners.forEach((listener) => listener());
  };

  private notify() {
    if (!this.throttleMs) return this.notifyNow();
    this.scheduled ??= setTimeout(this.notifyNow, this.throttleMs);
  }
}

/** A chat backed by `SharedChatState`. Use it with `useSharedChat`. */
export class SharedChat<UI_MESSAGE extends UIMessage = UIMessage> extends AbstractChat<UI_MESSAGE> {
  readonly store: SharedChatState<UI_MESSAGE>;

  constructor({ messages, throttleMs, ...init }: ChatInit<UI_MESSAGE> & { throttleMs?: number }) {
    const state = new SharedChatState<UI_MESSAGE>(messages, throttleMs);
    super({ ...init, state });
    this.store = state;
  }

  protected override setStatus(update: { status: ChatStatus; error?: Error }) {
    super.setStatus(update);
    this.store.notifyNow();
  }
}


/** What a UI binding reads from a `SharedChat`. */
export interface ChatSnapshot<UI_MESSAGE extends UIMessage = UIMessage> {
  messages: UI_MESSAGE[];
  status: ChatStatus;
  error: Error | undefined;
}

/** Calls `listener` with the chat's state now and after every (throttled)
 * update; returns the unsubscribe. The base of the Vue and Svelte bindings. */
export function subscribeToChat<UI_MESSAGE extends UIMessage>(
  chat: SharedChat<UI_MESSAGE>,
  listener: (snapshot: ChatSnapshot<UI_MESSAGE>) => void,
): () => void {
  const read = () => listener({ messages: chat.messages, status: chat.status, error: chat.error });
  read();
  const unsubscribe = chat.store.subscribe(read);
  return () => {
    unsubscribe();
  };
}
