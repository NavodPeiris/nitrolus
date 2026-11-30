import type { UIMessage } from 'ai';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import type { LoggedRequest, TurnTraceView } from '../react/request-log.js';
import type { Assistant } from '../react/use-assistant.js';

type Tab = 'state' | 'messages' | 'requests' | 'trace' | 'page';
const TABS: { id: Tab; label: string }[] = [
  { id: 'state', label: 'State' },
  { id: 'messages', label: 'Messages' },
  { id: 'requests', label: 'Requests' },
  { id: 'trace', label: 'Trace' },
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

const seconds = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`);
const dollars = (usd: number) => (usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`);

/** One turn: a bar per model and tool call on one time axis, and its totals. */
function TurnTimeline({ trace }: { trace: TurnTraceView }) {
  const total = Math.max(trace.durationMs, ...trace.spans.map((span) => span.endMs), 1);
  return (
    <div className="nl-inspector-trace">
      <ol className="nl-inspector-timeline">
        {trace.spans.map((span, index) => (
          <li key={index} data-kind={span.kind} data-failed={span.error ? true : undefined}>
            <span className="nl-inspector-span-name">
              {span.kind === 'model' ? 'Model' : span.name}
              {span.tokens && ` · ${span.tokens.input + span.tokens.output} tokens`}
              {span.ttftMs !== undefined && ` · first token ${seconds(span.ttftMs)}`}
            </span>
            <span className="nl-inspector-span-track" aria-hidden="true">
              <span
                className="nl-inspector-span-bar"
                style={{ left: `${(span.startMs / total) * 100}%`, width: `${Math.max(((span.endMs - span.startMs) / total) * 100, 0.5)}%` }}
              />
            </span>
            <span className="nl-inspector-span-time">{seconds(span.endMs - span.startMs)}</span>
          </li>
        ))}
      </ol>
      <dl className="nl-inspector-totals">
        <div>
          <dt>Total</dt>
          <dd>{seconds(trace.durationMs)}</dd>
        </div>
        <div>
          <dt>Tokens</dt>
          <dd>{trace.tokens.total.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Reused from cache</dt>
          <dd>{Math.round(trace.cacheRatio * 100)}%</dd>
        </div>
        {trace.costUsd !== undefined && (
          <div>
            <dt>Cost</dt>
            <dd>{dollars(trace.costUsd)}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

type RecordingRow = { id: string; at: string; labels: string[]; trace?: TurnTraceView };

/** Saves a recording as an eval file, which `nitrolus eval` runs. */
function saveAsCheck(recording: RecordingRow) {
  const file = { version: 1, recording: { ...recording, labels: [...new Set([...recording.labels, 'check'])] } };
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const href = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href, download: `${recording.id}.json` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function TraceTab({ inspect }: { inspect: Assistant<UIMessage, unknown>['inspect'] }) {
  const traces = useSyncExternalStore(inspect.traces.subscribe, inspect.traces.entries, inspect.traces.entries);
  const [recordings, setRecordings] = useState<RecordingRow[] | string>();
  const load = () => {
    setRecordings('Loading…');
    inspect.recordings().then(setRecordings, (error: Error) => setRecordings(error.message));
  };
  return (
    <>
      {traces.length ? (
        traces.map((trace, index) => (
          <Row
            key={trace.startedAt + index}
            summary={
              <>
                <strong>{new Date(trace.startedAt).toLocaleTimeString()}</strong> {seconds(trace.durationMs)} · {trace.tokens.total.toLocaleString()} tokens
                {trace.costUsd !== undefined && ` · ${dollars(trace.costUsd)}`}
              </>
            }
          >
            <TurnTimeline trace={trace} />
          </Row>
        ))
      ) : (
        <p className="nl-inspector-empty">No traces yet. Turn them on with createChat(&#123; trace: true &#125;).</p>
      )}
      <h4 className="nl-inspector-heading">Recordings of this chat</h4>
      {recordings === undefined ? (
        <button type="button" onClick={load}>
          Load recordings
        </button>
      ) : typeof recordings === 'string' ? (
        <p className="nl-inspector-empty">{recordings}</p>
      ) : recordings.length ? (
        recordings.map((recording) => (
          <div key={recording.id} className="nl-inspector-recording">
            <span>
              {new Date(recording.at).toLocaleString()} {recording.labels.length > 0 && `· ${recording.labels.join(', ')}`}
            </span>
            <button type="button" onClick={() => saveAsCheck(recording)}>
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

/**
 * A developer panel for an assistant: its state, each message's parts, the
 * requests it made (with their bodies), each turn's timeline with its
 * tokens, cache use and cost, the chat's recordings (kept as checks for
 * `nitrolus eval`) and the page context it sends. A
 * button in the corner opens it. Render it in development only:
 *
 * `{import.meta.env.DEV && <AssistantInspector assistant={assistant} />}`
 */
export function AssistantInspector<M extends UIMessage, ITEM>({ assistant }: { assistant: Assistant<M, ITEM> }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('state');
  const { requests, page } = assistant.inspect;
  const entries = useSyncExternalStore(requests.subscribe, requests.entries, requests.entries);
  const view = assistant as unknown as Assistant<UIMessage, unknown>;

  if (!open)
    return (
      <button type="button" className="nl-inspector-toggle" onClick={() => setOpen(true)}>
        Inspect assistant
      </button>
    );
  return (
    <section className="nl-inspector" aria-label="Assistant inspector">
      <header className="nl-inspector-bar">
        <div role="tablist" className="nl-inspector-tabs">
          {TABS.map(({ id, label }) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
              {label}
              {id === 'requests' && entries.length > 0 && ` (${entries.length})`}
            </button>
          ))}
        </div>
        <button type="button" aria-label="Close inspector" onClick={() => setOpen(false)}>
          ×
        </button>
      </header>
      <div className="nl-inspector-body" role="tabpanel">
        {tab === 'state' && <StateTab assistant={view} />}
        {tab === 'messages' && <MessagesTab messages={view.messages} />}
        {tab === 'requests' && <RequestsTab entries={entries} />}
        {tab === 'trace' && <TraceTab inspect={view.inspect} />}
        {tab === 'page' && <Code>{json(page())}</Code>}
      </div>
    </section>
  );
}
