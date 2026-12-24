import type { CSSProperties } from 'react';
import { turnLength } from '../react/replay.js';
import type { TurnTraceView } from '../react/request-log.js';

export const seconds = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`);
export const dollars = (usd: number) => (usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`);

/** One stage of a turn, in words. */
export interface TraceStage {
  kind: 'setup' | 'model' | 'tool';
  label: string;
  startMs: number;
  endMs: number;
  ttftMs?: number;
  tokens?: { input: number; cached: number; output: number };
  error?: string;
}

/** `product-search` as "Product search". */
const words = (name: string) => {
  const text = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').trim().toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/**
 * A trace's calls as the stages of a turn: a model call that led to tools
 * planned them, one that didn't wrote the answer. Time before the first call
 * (the page context, the tools, condensing the thread) is a stage too, once
 * it's long enough to matter.
 */
export function traceStages(trace: TurnTraceView): TraceStage[] {
  const spans = [...trace.spans].sort((a, b) => a.startMs - b.startMs);
  const models = spans.filter((span) => span.kind === 'model');
  const stages = spans.map((span): TraceStage => {
    const { kind, startMs, endMs, ttftMs, tokens, error } = span;
    const rest = { kind, startMs, endMs, ttftMs, tokens, error };
    if (kind === 'tool') return { ...rest, label: words(span.name) };
    const index = models.indexOf(span);
    const until = models[index + 1]?.startMs ?? Infinity;
    const planned = spans.some((other) => other.kind === 'tool' && other.startMs >= startMs && other.startMs < until);
    return { ...rest, label: error ? 'AI call failed' : !planned ? 'AI writes the answer' : index ? 'AI plans the next step' : 'AI reads and plans' };
  });
  const first = spans[0]?.startMs ?? 0;
  if (first >= Math.max(30, turnLength(trace) * 0.02)) stages.unshift({ kind: 'setup', label: 'Getting ready', startMs: 0, endMs: first });
  return stages;
}

/** Round marks for a time axis: 1380 ms gives 0, 500, 1000, 1500. */
export function axisTicks(total: number) {
  const rough = Math.max(total, 1) / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough) ?? rough;
  const count = Math.ceil(total / step);
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}

/** What a stage's time was made of, in a line. */
function detailOf({ ttftMs, tokens, error }: TraceStage) {
  return [
    error,
    ttftMs !== undefined && `first token after ${seconds(ttftMs)}`,
    tokens && `${tokens.input.toLocaleString()} tokens in${tokens.cached ? ` (${tokens.cached.toLocaleString()} cached)` : ''}`,
    tokens && `${tokens.output.toLocaleString()} out`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Where a turn's time went: a bar per stage on one time axis, each with how
 * long it took, and the turn's totals. A model call's bar is faint until its
 * first token. `at` draws a playhead; `onSeek` makes each stage a button.
 */
export function TraceTimeline({ trace, at, onSeek }: { trace: TurnTraceView; at?: number; onSeek?: (ms: number) => void }) {
  const stages = traceStages(trace);
  const ticks = axisTicks(turnLength(trace));
  const max = ticks.at(-1)!;
  const inSeconds = max >= 3000;
  const place = (ms: number) => `${(ms / max) * 100}%`;
  const firstToken = trace.spans.find((span) => span.kind === 'model' && span.ttftMs !== undefined);
  const totals: [string, string][] = [
    ['Total', seconds(trace.durationMs)],
    ...(firstToken ? [['First token', seconds(firstToken.startMs + firstToken.ttftMs!)] as [string, string]] : []),
    ['Tokens', trace.tokens.total.toLocaleString()],
    ['Reused from cache', `${Math.round(trace.cacheRatio * 100)}%`],
    ...(trace.costUsd !== undefined ? [['Cost', dollars(trace.costUsd)] as [string, string]] : []),
  ];
  return (
    <div className="nl-trace" style={at === undefined ? undefined : ({ '--nl-trace-at': place(Math.min(at, max)) } as CSSProperties)}>
      <ol className="nl-trace-stages">
        {stages.map((stage, index) => {
          const detail = detailOf(stage);
          const length = Math.max(stage.endMs - stage.startMs, 0);
          const waiting = stage.ttftMs !== undefined && length ? Math.min(stage.ttftMs / length, 1) : 0;
          return (
            <li
              key={index}
              className="nl-trace-stage"
              data-kind={stage.kind}
              data-failed={stage.error ? true : undefined}
              data-active={at !== undefined && at >= stage.startMs && at < stage.endMs ? true : undefined}
              title={detail || undefined}
            >
              <span className="nl-trace-label">
                {onSeek ? (
                  <button type="button" className="nl-inspector-button" onClick={() => onSeek(stage.startMs)}>
                    {stage.label}
                  </button>
                ) : (
                  stage.label
                )}
              </span>
              <span className="nl-trace-track" aria-hidden="true">
                <span
                  className="nl-trace-bar"
                  style={{ left: place(stage.startMs), width: place(length), '--nl-trace-wait': `${waiting * 100}%` } as CSSProperties}
                />
              </span>
              <span className="nl-trace-time">{seconds(length)}</span>
              {detail && <span className="nl-trace-detail">{detail}</span>}
            </li>
          );
        })}
      </ol>
      <div className="nl-trace-axis" aria-hidden="true">
        <span className="nl-trace-ticks">
          {ticks.map((tick, index) => (
            <span key={tick} style={{ left: place(tick) }}>
              {inSeconds ? Number((tick / 1000).toFixed(2)) : Math.round(tick)}
              {index === ticks.length - 1 && (inSeconds ? ' s' : ' ms')}
            </span>
          ))}
        </span>
      </div>
      <dl className="nl-trace-totals">
        {totals.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
