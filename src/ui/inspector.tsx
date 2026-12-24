import type { UIMessage } from 'ai';
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import type { ToolDesign } from '../react/registry.js';
import type { RecordedTurn } from '../react/replay.js';
import type { LoggedRequest } from '../react/request-log.js';
import type { Assistant } from '../react/use-assistant.js';
import { InspectorReplay, turnTitle } from './inspector-replay.js';
import { KitIcon } from './kit.js';
import { TraceTimeline, seconds } from './trace-timeline.js';

type Tab = 'state' | 'messages' | 'requests' | 'trace' | 'replay' | 'page';
const TABS: { id: Tab; label: string }[] = [
  { id: 'state', label: 'State' },
  { id: 'messages', label: 'Messages' },
  { id: 'requests', label: 'Requests' },
  { id: 'trace', label: 'Trace' },
  { id: 'replay', label: 'Replay' },
  { id: 'page', label: 'Page' },
];

const json = (value: unknown) => {
  try {
    return JSON.stringify(value, null, 2) ?? 'undefined';
  } catch {
    return String(value);
  }
};

/** A body as JSON when it parses, else as sent. */
const pretty = (body: string) => {
  try {
    return json(JSON.parse(body));
  } catch {
    return body;
  }
};

/** A row that opens to show its details. */
function Row({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <details className="nl-inspector-row">
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

function Code({ children }: { children: string }) {
  return <pre className="nl-inspector-code">{children}</pre>;
}

/** What a part is, in a few words: its type, and a tool's state. */
function partLabel(part: UIMessage['parts'][number]) {
  const state = (part as { state?: string }).state;
  return state ? `${part.type} · ${state}` : part.type;
}

function StateTab({ assistant }: { assistant: Assistant<UIMessage, unknown> }) {
  const facts: [string, unknown][] = [
    ['chat id', assistant.chatId],
    ['chat key', assistant.inspect.chatKey],
    ['title', assistant.title()],
    ['status', assistant.status],
    ['can type', assistant.canType],
    ['can send', assistant.canSend],
    ['refusal', assistant.refusal],
    ['uploading', assistant.uploading],
    ['last tool choice', assistant.lastToolChoice],
    ['messages', assistant.messages.length],
    ['suggestions', assistant.suggestions?.map((s) => s.label)],
    ['commands', assistant.commands.map((c) => c.label)],
    ['tools', assistant.tools?.tools.map((t) => `${t.name} (${t.execution})`)],
    ['history open', assistant.history.open],
    ['outputs open', assistant.outputs.open],
    ['stage', assistant.stage.open?.id],
    ['fullscreen', assistant.stage.fullscreen],
  ];
  return (
    <dl className="nl-inspector-facts">
      {facts.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value === undefined ? '—' : typeof value === 'string' ? value : JSON.stringify(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function MessagesTab({ messages }: { messages: UIMessage[] }) {
  if (!messages.length) return <p className="nl-inspector-empty">No messages yet.</p>;
  return (
    <>
      {messages.map((message) => (
        <Row
          key={message.id}
          summary={
            <>
              <strong>{message.role}</strong> {message.parts.map(partLabel).join(', ')}
            </>
          }
        >
          <Code>{json(message)}</Code>
        </Row>
      ))}
    </>
  );
}

function RequestsTab({ entries }: { entries: readonly LoggedRequest[] }) {
  if (!entries.length) return <p className="nl-inspector-empty">No requests yet.</p>;
  return (
    <>
      {entries.map((entry) => (
        <Row
          key={entry.id}
          summary={
            <>
              <strong>{entry.method}</strong> {new URL(entry.url, 'http://x').pathname}{' '}
              <span data-failed={entry.error || (entry.status ?? 0) >= 400 || undefined}>
                {entry.error ? 'failed' : (entry.status ?? '…')}
              </span>
              {entry.ms !== undefined && ` · ${entry.ms} ms`}
            </>
          }
        >
          {entry.error && <p className="nl-inspector-error">{entry.error}</p>}
          <Code>{entry.body ? pretty(entry.body) : '(no body)'}</Code>
        </Row>
      ))}
    </>
  );
}

type Inspect = Assistant<UIMessage, unknown>['inspect'];

/** Saves a recording as an eval file, which `nitrolus eval` runs. */
function saveAsCheck(recording: RecordedTurn) {
  const file = { version: 1, recording: { ...recording, labels: [...new Set([...recording.labels, 'check'])] } };
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const href = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href, download: `${recording.id}.json` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** The chat's recorded turns, oldest first, or why there are none to show.
 * Loaded while `on`, and again after each reply. */
function useRecordings(assistant: Assistant<UIMessage, unknown>, on: boolean) {
  const [loaded, setLoaded] = useState<{ chatId: string; result: RecordedTurn[] | string }>();
  const { chatId, status } = assistant;
  const load = useRef(assistant.inspect.recordings);
  useEffect(() => {
    load.current = assistant.inspect.recordings;
  });
  const settled = status === 'ready' || status === 'error';
  useEffect(() => {
    if (!on || !settled) return;
    let live = true;
    const show = (result: RecordedTurn[] | string) => live && setLoaded({ chatId, result });
    load.current().then(
      (recordings) => show([...recordings].reverse()),
      (error: Error) => show(error.message),
    );
    return () => {
      live = false;
    };
  }, [on, settled, chatId]);
  return loaded?.chatId === chatId ? loaded.result : undefined;
}

function TraceTab({ inspect, recordings, onReplay }: { inspect: Inspect; recordings: RecordedTurn[] | string | undefined; onReplay: (id: string) => void }) {
  const traces = useSyncExternalStore(inspect.traces.subscribe, inspect.traces.entries, inspect.traces.entries);
  return (
    <>
      {traces.length ? (
        traces.map((trace, index) => (
          <details key={trace.startedAt} className="nl-trace-turn" open={index === 0}>
            <summary>
              <strong>{trace.prompt || 'Turn'}</strong>
              <span className="nl-trace-time">
                {new Date(trace.startedAt).toLocaleTimeString()} · {seconds(trace.durationMs)}
              </span>
            </summary>
            <TraceTimeline trace={trace} />
          </details>
        ))
      ) : (
        <p className="nl-inspector-empty">No traces yet. Turn them on with createChat(&#123; trace: true &#125;).</p>
      )}
      <h4 className="nl-inspector-heading">Recordings of this chat</h4>
      {recordings === undefined ? (
        <p className="nl-inspector-empty">Loading…</p>
      ) : typeof recordings === 'string' ? (
        <p className="nl-inspector-empty">{recordings}</p>
      ) : recordings.length ? (
        recordings.map((recording) => (
          <div key={recording.id} className="nl-inspector-recording">
            <span>
              {turnTitle(recording)}
              <span className="nl-trace-time">
                {' '}
                {new Date(recording.at).toLocaleString()} {recording.labels.length > 0 && `· ${recording.labels.join(', ')}`}
              </span>
            </span>
            <button type="button" className="nl-inspector-button nl-inspector-action" onClick={() => onReplay(recording.id)}>
              Replay
            </button>
            <button type="button" className="nl-inspector-button nl-inspector-action" onClick={() => saveAsCheck(recording)}>
              Keep as check
            </button>
          </div>
        ))
      ) : (
        <p className="nl-inspector-empty">Nothing recorded for this chat.</p>
      )}
    </>
  );
}

export interface AssistantInspectorProps<M extends UIMessage, ITEM> {
  assistant: Assistant<M, ITEM>;
  /** Your tool components, so a replay looks like your chat: what you give
   * `AssistantPanel`. */
  renderers?: Record<string, ToolDesign<any, any>>;
  /** Renders the assistant's text in a replay, as in `AssistantPanel`. */
  Markdown?: ComponentType<{ value: string }>;
}

/**
 * A developer panel for an assistant: its state, each message's parts, the
 * requests it made (with their bodies), how long each stage of a turn took
 * with its tokens, cache use and cost, the chat's recordings (played again in
 * a chat window, or kept as checks for `nitrolus eval`) and the page context
 * it sends. A button in the corner opens it, and it can fill the window.
 * Render it in development only:
 *
 * `{import.meta.env.DEV && <AssistantInspector assistant={assistant} />}`
 */
export function AssistantInspector<M extends UIMessage, ITEM>({ assistant, renderers, Markdown }: AssistantInspectorProps<M, ITEM>) {
  const [open, setOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [replayFrom, setReplayFrom] = useState<string>();
  const [tab, setTab] = useState<Tab>('state');
  const { requests, page } = assistant.inspect;
  const entries = useSyncExternalStore(requests.subscribe, requests.entries, requests.entries);
  const view = assistant as unknown as Assistant<UIMessage, unknown>;
  const recordings = useRecordings(view, open && (tab === 'trace' || tab === 'replay'));
  const show = (next: Tab, from?: string) => {
    setReplayFrom(from);
    setTab(next);
  };

  if (!open)
    return (
      <button type="button" className="nl-inspector-toggle" onClick={() => setOpen(true)}>
        Inspect assistant
      </button>
    );
  return (
    <section className="nl-inspector" aria-label="Assistant inspector" data-maximized={maximized || undefined}>
      <header className="nl-inspector-bar">
        <div role="tablist" className="nl-inspector-tabs">
          {TABS.map(({ id, label }) => (
            <button key={id} type="button" className="nl-inspector-button" role="tab" aria-selected={tab === id} onClick={() => show(id)}>
              {label}
              {id === 'requests' && entries.length > 0 && ` (${entries.length})`}
            </button>
          ))}
        </div>
        <div className="nl-inspector-window">
          <button
            type="button"
            className="nl-inspector-button"
            aria-label={maximized ? 'Restore inspector' : 'Maximize inspector'}
            title={maximized ? 'Restore' : 'Maximize'}
            onClick={() => setMaximized(!maximized)}
          >
            <KitIcon name={maximized ? 'minimize' : 'maximize'} />
          </button>
          <button type="button" className="nl-inspector-button" aria-label="Close inspector" title="Close" onClick={() => setOpen(false)}>
            <KitIcon name="close" />
          </button>
        </div>
      </header>
      <div className="nl-inspector-body" role="tabpanel" data-tab={tab}>
        {tab === 'state' && <StateTab assistant={view} />}
        {tab === 'messages' && <MessagesTab messages={view.messages} />}
        {tab === 'requests' && <RequestsTab entries={entries} />}
        {tab === 'trace' && <TraceTab inspect={view.inspect} recordings={recordings} onReplay={(id) => show('replay', id)} />}
        {tab === 'replay' &&
          (Array.isArray(recordings) && recordings.length ? (
            <InspectorReplay key={view.chatId} assistant={view} turns={recordings} from={replayFrom} renderers={renderers} Markdown={Markdown} />
          ) : (
            <p className="nl-inspector-empty">
              {recordings === undefined ? 'Loading…' : typeof recordings === 'string' ? recordings : 'Nothing recorded for this chat yet. Send a message, then replay it here.'}
            </p>
          ))}
        {tab === 'page' && <Code>{json(page())}</Code>}
      </div>
    </section>
  );
}
