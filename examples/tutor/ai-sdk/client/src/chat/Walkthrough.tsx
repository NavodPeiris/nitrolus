import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { Walkthrough, WalkthroughResult } from '@server/assistant/schemas';
import { Icon } from './icons';
import { Glow, useSpotlight } from './spotlight';

/** What a walkthrough card in the thread can open beside it (the panel
 * provides it). */
export interface StageHandle {
  openId?: string;
  open: (id: string, walkthrough: Walkthrough) => void;
  /** On a phone a walkthrough plays in the thread's place. */
  mobile?: boolean;
}
export const StageContext = createContext<StageHandle | undefined>(undefined);

/** The step on screen, as it goes to the model with the next message. */
export type WalkthroughView = Record<string, unknown>;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * Plays a walkthrough: the code with the step's lines lit (earlier steps
 * dimmed), the steps to jump between, the note, and the data after the step
 * with its changed rows. Arrow keys and Back/Next move between steps.
 */
export function CodeWalkthrough({
  walkthrough,
  onClose,
  onView,
  className,
}: {
  walkthrough: Walkthrough;
  onClose?: () => void;
  onView?: (view: WalkthroughView | undefined) => void;
  className?: string;
}) {
  const { title, language, code, steps } = walkthrough;
  const [step, setStep] = useState(0);
  const last = steps.length - 1;
  const current = steps[Math.min(step, last)]!;
  const go = (index: number) => setStep(Math.max(0, Math.min(index, last)));

  const keys = useRef((event: KeyboardEvent) => void event);
  keys.current = (event) => {
    if (event.defaultPrevented || isTyping(event.target)) return;
    if (event.key === 'ArrowRight') go(step + 1);
    else if (event.key === 'ArrowLeft') go(step - 1);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The step on screen, for the next message; gone when the player closes.
  useEffect(() => {
    onView?.({
      walkthrough: title,
      step: `${step + 1} of ${steps.length}`,
      runs: current.label,
      lines: `${current.fromLine}-${current.toLine}`,
      whatHappens: current.note,
      resultColumns: current.columns,
      resultRows: current.rows.length,
    });
  }, [onView, title, step, steps.length, current]);
  useEffect(() => () => onView?.(undefined), [onView]);

  const states = new Map<number, 'run' | 'current'>();
  steps.forEach((s, index) => {
    if (index > step) return;
    for (let line = s.fromLine; line <= s.toLine; line++) states.set(line, index === step ? 'current' : 'run');
  });
  const lines = code.replace(/\n+$/, '').split('\n');

  return (
    <section className={`nl-walkthrough${className ? ` ${className}` : ''}`} aria-label={`Walkthrough: ${title}`}>
      <div className="nl-walkthrough-top">
        <p className="nl-walkthrough-eyebrow">
          <span className="nl-walkthrough-kind">Walkthrough</span> · {title} · {plural(steps.length, 'step')}
        </p>
        {onClose && (
          <button type="button" className="nl-walkthrough-close" onClick={onClose} aria-label="Close walkthrough" title="Close walkthrough">
            <Icon name="close" className="nl-icon-sm" />
          </button>
        )}
      </div>
      <div className="nl-walkthrough-head">
        <div className="nl-walkthrough-title">
          <p className="nl-walkthrough-count">
            Step {step + 1} of {steps.length}
          </p>
          <h2 className="nl-walkthrough-label">{current.label}</h2>
        </div>
        <div className="nl-walkthrough-progress" aria-hidden="true">
          {steps.map((_, index) => (
            <span key={index} data-state={index === step ? 'current' : index < step ? 'done' : undefined} />
          ))}
        </div>
      </div>
      <div className="nl-walkthrough-body">
        <div className="nl-walkthrough-left">
          <p className="nl-walkthrough-section">Code</p>
          <pre className="nl-walkthrough-code" data-language={language}>
            <code>
              {lines.map((line, index) => (
                <span key={index} className="nl-walkthrough-line" data-state={states.get(index + 1)}>
                  <span className="nl-walkthrough-line-number" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span className="nl-walkthrough-line-text">{line || ' '}</span>
                </span>
              ))}
            </code>
          </pre>
          <nav className="nl-walkthrough-steps" aria-label="Steps">
            {steps.map((s, index) => (
              <button
                key={index}
                type="button"
                className="nl-walkthrough-step"
                aria-current={index === step ? 'step' : undefined}
                data-done={index < step || undefined}
                onClick={() => go(index)}
              >
                <span className="nl-walkthrough-step-mark" aria-hidden="true">
                  {index < step ? <Icon name="check" className="nl-icon-sm" /> : index + 1}
                </span>
                <span className="nl-walkthrough-step-label">{s.label}</span>
              </button>
            ))}
          </nav>
        </div>
        <div className="nl-walkthrough-right">
          <p className="nl-walkthrough-section">What happens</p>
          <p className="nl-walkthrough-note">{current.note}</p>
          <p className="nl-walkthrough-section">
            Result <span className="nl-walkthrough-size">· {plural(current.rows.length, 'row')} · {plural(current.columns.length, 'column')}</span>
          </p>
          <div className="nl-walkthrough-table">
            <table>
              <thead>
                <tr>
                  {current.columns.map((column, index) => (
                    <th key={index}>{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {current.rows.map((row, r) => (
                  <tr key={r} data-highlight={row.highlight || undefined}>
                    {row.cells.map((cell, c) => (
                      <td key={c} data-null={cell === null || undefined}>
                        {cell === null ? 'NULL' : String(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
                {current.rows.length === 0 && (
                  <tr>
                    <td colSpan={current.columns.length} className="nl-walkthrough-empty">
                      No rows
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <div className="nl-walkthrough-nav">
        <button type="button" className="nl-walkthrough-button" onClick={() => go(step - 1)} disabled={step === 0}>
          <Icon name="chevron-left" className="nl-icon-sm" /> Back
        </button>
        <button type="button" className="nl-walkthrough-button" data-primary onClick={() => go(step + 1)} disabled={step === last}>
          Next <Icon name="chevron-right" className="nl-icon-sm" />
        </button>
      </div>
    </section>
  );
}

/** A walkthrough in the thread: a card that opens the player beside it.
 * One sent back to the model to fix shows nothing. */
export function WalkthroughCard({ toolCallId, output }: { toolCallId: string; output: WalkthroughResult | undefined }) {
  const stage = useContext(StageContext);
  const { ref, style } = useSpotlight<HTMLDivElement>();
  if (!output?.success) return null;
  const { success: _, ...walkthrough } = output;
  const isOpen = stage?.openId === toolCallId;
  return (
    <div ref={ref} style={style} className={`nl-spotlight nl-card nl-card-standalone nl-stage-ref${isOpen ? ' nl-stage-ref-open' : ''}`}>
      <Glow />
      <button type="button" onClick={() => stage?.open(toolCallId, walkthrough)} aria-pressed={isOpen} className="nl-stage-ref-button">
        <span className="nl-icon-tile nl-tone-success">
          <Icon name="play" className="nl-icon-md" />
        </span>
        <span className="nl-stage-ref-text">
          <span className="nl-stage-ref-title">Walkthrough · {walkthrough.title}</span>
          <span className="nl-stage-ref-detail">{isOpen ? (stage?.mobile ? 'Playing in the chat' : 'Open on the right') : `${plural(walkthrough.steps.length, 'step')}${stage?.mobile ? '' : ' · opens fullscreen'}`}</span>
        </span>
        <Icon name="chevron-right" className="nl-stage-ref-arrow" />
      </button>
    </div>
  );
}
