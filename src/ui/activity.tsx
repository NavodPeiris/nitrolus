import { useState, type ReactNode } from 'react';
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
