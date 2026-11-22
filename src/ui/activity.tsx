import { useEffect, useId, useState, type ReactNode } from 'react';
import { KitIcon, usePart, type IconComponent } from './kit.js';
import type { ToolCall } from '../react/registry.js';

/** One tool call as a status line: spinner while working, a mark when done
 * or failed. Use it as the registry's `Activity`. */
export function ActivityLine({ call }: { call: ToolCall }) {
  return (
    <div className="nl-activity" role="status" data-status={call.status} data-tool={call.name}>
      <span className="nl-activity-mark" aria-hidden="true" />
      <span className="nl-activity-label">{call.label ?? call.name}</span>
    </div>
  );
}

/**
 * Several activity lines folded into one, e.g. "Worked through 4 steps".
 * Open while any step is still working; collapsible once all are done.
 */
export function ActivityGroup({
  calls,
  children,
  summary,
}: {
  calls: ToolCall[];
  /** The lines, usually the parts rendered by the registry. */
  children: ReactNode;
  summary?: (calls: ToolCall[]) => string;
}) {
  const working = calls.some((call) =>
    ['streaming-input', 'running', 'awaiting-answer', 'awaiting-approval'].includes(call.status),
  );
  const failed = calls.filter((call) => call.status === 'failed').length;
  const [open, setOpen] = useState(false);
  const text =
    summary?.(calls) ??
    (working
      ? `Working… (${calls.length} steps)`
      : `Worked through ${calls.length} steps${failed ? `, ${failed} failed` : ''}`);
  const expanded = working || open;
  return (
    <div className="nl-activity-group" data-working={working || undefined}>
      <button
        type="button"
        className="nl-activity-summary"
        aria-expanded={expanded}
        disabled={working}
        onClick={() => setOpen((value) => !value)}
      >
        {text}
      </button>
      {expanded && <div className="nl-activity-steps">{children}</div>}
    </div>
  );
}

/**
 * A single "the assistant just did X" line, e.g. "Bookmarked the lesson" or,
 * while running, "Bookmarking...". Lighter than a card: several often sit in
 * a row for one turn. Pending pulses the icon and sweeps a highlight across
 * the label; failed tints it as a heads-up.
 */
export function StatusLine({
  icon: Icon,
  label,
  pending = false,
  failed = false,
}: {
  icon: IconComponent;
  label: string;
  pending?: boolean;
  failed?: boolean;
}) {
  const part = usePart();
  return (
    <div className={part('status-line', 'nl-status-line')} data-failed={failed || undefined} data-pending={pending || undefined}>
      <Icon className="nl-status-line-icon" />
      <span className="nl-status-line-label">{label}</span>
    </div>
  );
}

/** One entry of a `StepsGroup`. */
export interface StepEntry<PART> {
  idx: number;
  part: PART;
}

/**
 * One entry per line: a repeated call replaces the earlier one and moves to
 * where it ran, so the line shows the latest call; while any repeat still
 * runs, the line shows that one. A failure that was retried isn't shown.
 */
export function uniqueSteps<PART>(
  entries: StepEntry<PART>[],
  {
    keyOf,
    isRunning,
    isRetriedFailure = () => false,
  }: {
    keyOf: (entry: StepEntry<PART>) => string;
    isRunning: (part: PART) => boolean;
    isRetriedFailure?: (part: PART, later: PART[]) => boolean;
  },
): StepEntry<PART>[] {
  const byKey = new Map<string, StepEntry<PART>>();
  for (const [i, entry] of entries.entries()) {
    if (isRetriedFailure(entry.part, entries.slice(i + 1).map((next) => next.part))) continue;
    const key = keyOf(entry);
    const previous = byKey.get(key);
    const keepPrevious = previous && isRunning(previous.part) && !isRunning(entry.part);
    byKey.delete(key);
    byKey.set(key, keepPrevious ? previous : entry);
  }
  return [...byKey.values()];
}

/**
 * A message's tool calls as one line: the latest call, which ticks over as
 * each new one starts. With more than one it expands to every call's line,
 * in order. Pass entries through `uniqueSteps` first.
 */
export function StepsGroup<PART>({
  entries,
  keyOf,
  isRunning,
  renderLine,
  summaryIcon,
  labels,
}: {
  entries: StepEntry<PART>[];
  keyOf: (entry: StepEntry<PART>) => string;
  isRunning: (part: PART) => boolean;
  /** Each renders as a single line. */
  renderLine: (entry: StepEntry<PART>) => ReactNode;
  /** The icon of the "N steps" summary while expanded. */
  summaryIcon?: IconComponent;
  labels?: Partial<{ steps: (count: number) => string; show: (count: number) => string; hide: string }>;
}) {
  const text = {
    steps: (count: number) => `${count} steps`,
    show: (count: number) => `Show all ${count} steps`,
    hide: 'Hide steps',
    ...labels,
  };
  const part = usePart();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const latest = entries.at(-1);
  if (!latest) return null;
  const canExpand = entries.length > 1;
  const expanded = open && canExpand;
  const running = entries.some((entry) => isRunning(entry.part));
  const SummaryIcon = summaryIcon ?? DefaultListIcon;
  return (
    <div className={part('steps', 'nl-steps')}>
      <div className="nl-steps-head" data-expandable={canExpand || undefined}>
        {/* Lines tick upward: the new call slides in from below. */}
        <span className="nl-steps-current" key={expanded ? 'summary' : keyOf(latest)}>
          {expanded ? <StatusLine icon={SummaryIcon} label={text.steps(entries.length)} pending={running} /> : renderLine(latest)}
        </span>
        {canExpand && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            aria-label={expanded ? text.hide : text.show(entries.length)}
            onClick={() => setOpen((value) => !value)}
            className="nl-steps-toggle"
          >
            {!expanded && <span className="nl-steps-more">+{entries.length - 1}</span>}
            <KitIcon name="chevron-down" className="nl-steps-chevron" />
          </button>
        )}
      </div>
      {expanded && (
        <div id={panelId} className="nl-steps-panel">
          <div className="nl-steps-list">
            {entries.map((entry) => (
              <div key={keyOf(entry)}>{renderLine(entry)}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function DefaultListIcon({ className }: { className?: string }) {
  return <KitIcon name="list" className={className} />;
}

const THINKING_WORDS = ['Thinking', 'Cooking', 'Tackling', 'Solving', 'Cracking', 'Persuading', 'Brainstorming'];

/**
 * Shown while a reply is on its way: the assistant's avatar and a rotating
 * word ("Thinking...") with a sweeping shine, or a fixed `label` such as
 * "Invoking /study-plan". Only the avatar while text streams.
 */
export function ThinkingIndicator({
  streaming,
  label,
  avatar,
  words = THINKING_WORDS,
  intervalMs = 2000,
}: {
  streaming: boolean;
  label?: string;
  avatar?: ReactNode;
  words?: string[];
  intervalMs?: number;
}) {
  const [index, setIndex] = useState(() => Math.floor(Math.random() * words.length));
  useEffect(() => {
    if (streaming || label) return;
    const id = setInterval(() => setIndex((i) => (i + 1) % words.length), intervalMs);
    return () => clearInterval(id);
  }, [streaming, label, words.length, intervalMs]);
  const part = usePart();
  return (
    <div className={part('thinking', 'nl-thinking')}>
      {avatar}
      {!streaming && (
        <span key={label ?? index} className="nl-thinking-word">
          <span className="nl-shimmer">{label ?? words[index]}...</span>
        </span>
      )}
    </div>
  );
}

/** Three dots at the tail of a message that isn't finished yet. */
export function TypingDots() {
  return (
    <span className="nl-typing-dots" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}
