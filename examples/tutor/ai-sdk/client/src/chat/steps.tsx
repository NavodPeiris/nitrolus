import { useEffect, useId, useState, type ReactNode } from 'react';
import type { IconName } from '../../shared/tools';
import { Icon } from './icons';

/** "Ran the query": spinner-ish pulse while pending, tinted when failed. */
export function StatusLine({ icon, label, pending = false, failed = false }: { icon: IconName; label: string; pending?: boolean; failed?: boolean }) {
  return (
    <div className="nl-status-line" data-failed={failed || undefined} data-pending={pending || undefined}>
      <Icon name={icon} className="nl-status-line-icon" />
      <span className="nl-status-line-label">{label}</span>
    </div>
  );
}

export interface Step {
  key: string;
  running: boolean;
  line: ReactNode;
}

/**
 * A run of steps as one line: the latest step's line, "+N" and a chevron
 * that expands every step's line, in order.
 */
export function StepsGroup({ steps }: { steps: Step[] }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const latest = steps.at(-1);
  if (!latest) return null;
  const canExpand = steps.length > 1;
  const expanded = open && canExpand;
  const running = steps.some((step) => step.running);
  return (
    <div className="nl-steps">
      <div className="nl-steps-head" data-expandable={canExpand || undefined}>
        <span className="nl-steps-current" key={expanded ? 'summary' : latest.key}>
          {expanded ? <StatusLine icon="list" label={`${steps.length} steps`} pending={running} /> : latest.line}
        </span>
        {canExpand && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            aria-label={expanded ? 'Hide steps' : `Show all ${steps.length} steps`}
            onClick={() => setOpen((value) => !value)}
            className="nl-steps-toggle"
          >
            {!expanded && <span className="nl-steps-more">+{steps.length - 1}</span>}
            <Icon name="chevron-down" className="nl-steps-chevron" />
          </button>
        )}
      </div>
      {expanded && (
        <div id={panelId} className="nl-steps-panel">
          <div className="nl-steps-list">
            {steps.map((step) => (
              <div key={step.key}>{step.line}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const WORDS = ['Thinking', 'Cooking', 'Tackling', 'Solving', 'Cracking', 'Persuading', 'Brainstorming'];

/** While a reply is on its way: the avatar and a rotating word, or a fixed
 * label such as "/run" for a forced command. */
export function ThinkingIndicator({ label, avatar }: { label?: string; avatar: ReactNode }) {
  const [index, setIndex] = useState(() => Math.floor(Math.random() * WORDS.length));
  useEffect(() => {
    if (label) return;
    const id = setInterval(() => setIndex((i) => (i + 1) % WORDS.length), 2000);
    return () => clearInterval(id);
  }, [label]);
  return (
    <div className="nl-thinking">
      {avatar}
      <span key={label ?? index} className="nl-thinking-word">
        <span className="nl-shimmer">{label ?? WORDS[index]}...</span>
      </span>
    </div>
  );
}

export function TypingDots() {
  return (
    <span className="nl-typing-dots" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}
