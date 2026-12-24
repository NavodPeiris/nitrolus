import type { UIMessage } from 'ai';
import { useEffect, useMemo, useState, type ComponentType } from 'react';
import type { ToolDesign } from '../react/registry.js';
import { messageText, replaySchedule, replayTurn, type RecordedTurn } from '../react/replay.js';
import type { Assistant } from '../react/use-assistant.js';
import { KitIcon } from './kit.js';
import { AssistantThread } from './thread.js';
import { TraceTimeline, seconds } from './trace-timeline.js';
import { ChatStageContext, CodeWalkthrough, isWalkthroughItem, type WalkthroughStageItem } from './walkthrough.js';

const SPEEDS = [0.5, 1, 2, 4, 8];

/** What started a turn, for a list. */
export const turnTitle = (turn: RecordedTurn) =>
  turn.message.role === 'assistant' ? 'Answered a question' : messageText(turn.message) || 'Sent a file';

export interface InspectorReplayProps {
  assistant: Assistant<UIMessage, unknown>;
  /** The conversation's recorded turns, oldest first. */
  turns: RecordedTurn[];
  /** Start playing at this recording. */
  from?: string;
  renderers?: Record<string, ToolDesign<any, any>>;
  Markdown?: ComponentType<{ value: string }>;
}

/**
 * The recorded conversation, played again in a chat window as the user saw
 * it, beside the timeline of the turn that's playing. It's drawn from the
 * recordings: no model or tool runs, and nothing in the open chat changes.
 */
export function InspectorReplay({ assistant, turns, from, renderers, Markdown }: InspectorReplayProps) {
  const schedule = useMemo(() => replaySchedule(turns), [turns]);
  const [position, setPosition] = useState(() => schedule.starts[turns.findIndex((turn) => turn.id === from)] ?? 0);
  const [playing, setPlaying] = useState(!!from);
  const [speed, setSpeed] = useState(1);
  const [walkthrough, setWalkthrough] = useState<{ id: string; item: WalkthroughStageItem }>();
  const { total } = schedule;
  const running = playing && position < total;

  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    let request = requestAnimationFrame(function tick(now) {
      // 30 frames a second: each one draws the thread.
      if (now - last >= 33) {
        const passed = (now - last) * speed;
        last = now;
        setPosition((ms) => Math.min(ms + passed, total));
      }
      request = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(request);
  }, [running, speed, total]);

  const { index, ms } = schedule.at(position);
  const turn = turns[index]!;
  const frameAt = useMemo(() => replayTurn(turn), [turn]);
  const frame = frameAt(ms);
  const seek = (to: number) => {
    setWalkthrough(undefined);
    setPosition(Math.min(Math.max(to, 0), total));
  };
  const toggle = () => {
    if (running) return setPlaying(false);
    if (position >= total) seek(0);
    setPlaying(true);
  };
  // What the thread reads. It's read-only, so it calls none of the actions.
  const view = { ...assistant, messages: frame.messages, status: frame.status, lastToolChoice: turn.toolChoice };
  const stage = useMemo(
    () => ({
      openId: walkthrough?.id,
      open: (id: string, item: unknown) => {
        if (isWalkthroughItem(item)) setWalkthrough({ id, item });
      },
      mobile: true,
    }),
    [walkthrough?.id],
  );

  return (
    <div className="nl-replay">
      <section className="nl-replay-chat" aria-label="Replayed chat">
        <ChatStageContext.Provider value={stage}>
          <AssistantThread assistant={view} renderers={renderers} Markdown={Markdown} readOnly />
        </ChatStageContext.Provider>
        {walkthrough && (
          <div className="nl-replay-stage">
            <CodeWalkthrough walkthrough={walkthrough.item.walkthrough} onClose={() => setWalkthrough(undefined)} className="nl-stage-walkthrough" />
          </div>
        )}
      </section>
      <div className="nl-replay-side">
        <ol className="nl-replay-turns" aria-label="Turns">
          {turns.map((item, at) => (
            <li key={item.id}>
              <button
                type="button"
                className="nl-inspector-button"
                aria-current={at === index || undefined}
                onClick={() => seek(schedule.starts[at]!)}
              >
                <span>{turnTitle(item)}</span>
                <span className="nl-trace-time">{seconds(item.trace.durationMs)}</span>
              </button>
            </li>
          ))}
        </ol>
        <TraceTimeline trace={turn.trace} at={ms} onSeek={(to) => seek(schedule.starts[index]! + to)} />
      </div>
      <div className="nl-replay-controls">
        <button type="button" className="nl-inspector-button nl-replay-play" aria-label={running ? 'Pause' : 'Play'} onClick={toggle}>
          {running ? (
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
              <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
            </svg>
          ) : (
            <KitIcon name="play" />
          )}
        </button>
        <input
          type="range"
          aria-label="Position"
          aria-valuetext={`${seconds(position)} of ${seconds(total)}`}
          min={0}
          max={Math.ceil(total)}
          step={10}
          value={position}
          onChange={(event) => seek(Number(event.target.value))}
        />
        <span className="nl-trace-time">
          {(position / 1000).toFixed(1)} / {(total / 1000).toFixed(1)} s
        </span>
        <select className="nl-inspector-button" aria-label="Speed" value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
          {SPEEDS.map((value) => (
            <option key={value} value={value}>
              {value}×
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
