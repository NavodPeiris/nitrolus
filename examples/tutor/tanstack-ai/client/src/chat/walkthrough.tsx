import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { walkthroughResultSchema, type Walkthrough, type WalkthroughView } from '../../shared/schemas';
import { Icon } from './icons';
import { SpotlightFrame } from './spotlight';

/** What a walkthrough card in the thread can open beside it. */
export interface StageHandle {
  openId?: string;
  open: (id: string, walkthrough: Walkthrough) => void;
  /** On a phone a walkthrough plays in the thread's place. */
  mobile?: boolean;
}
export const StageContext = createContext<StageHandle | undefined>(undefined);

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** A `code-walkthrough` result: a card that opens the player beside the
 * thread. One sent back to the model to fix shows nothing. */
export function WalkthroughCard({ id, output }: { id: string; output: unknown }) {
  const stage = useContext(StageContext);
  const parsed = walkthroughResultSchema.safeParse(output);
  if (!parsed.success || !parsed.data.success) return null;
  const { success: _, ...walkthrough } = parsed.data;
  const isOpen = stage?.openId === id;
  return (
    <SpotlightFrame className={`nl-card nl-card-standalone nl-stage-ref${isOpen ? ' nl-stage-ref-open' : ''}`}>
      <button type="button" onClick={() => stage?.open(id, walkthrough)} aria-pressed={isOpen} className="nl-stage-ref-button">
        <span className="nl-icon-tile nl-tone-success">
          <Icon name="play" className="nl-icon-md" />
        </span>
        <span className="nl-stage-ref-text">
          <span className="nl-stage-ref-title">Walkthrough · {walkthrough.title}</span>
          <span className="nl-stage-ref-detail">{isOpen ? (stage?.mobile ? 'Playing in the chat' : 'Open on the right') : `${plural(walkthrough.steps.length, 'step')}${stage?.mobile ? '' : ' · opens fullscreen'}`}</span>
        </span>
        <Icon name="chevron-right" className="nl-stage-ref-arrow" />
      </button>
    </SpotlightFrame>
  );
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * Plays a walkthrough: the code with the step's lines lit (earlier steps
 * dimmed), the steps to jump between, the note, and the data after the step
 * with the rows it changed. Arrow keys move between steps; `onView` gets the
 * step on screen, which goes to the model with the next message.
 */
export function WalkthroughPlayer({ walkthrough, onClose, onView }: { walkthrough: Walkthrough; onClose: () => void; onView: (view: WalkthroughView) => void }) {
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

  useEffect(() => {
    onView({
      walkthrough: title,
      step: `${step + 1} of ${steps.length}`,
      runs: current.label,
      lines: `${current.fromLine}-${current.toLine}`,
      whatHappens: current.note,
      resultColumns: current.columns,
      resultRows: current.rows.length,
    });
  }, [step, walkthrough]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lines run before this step (dimmed) and by it (lit).
  const states = new Map<number, 'run' | 'current'>();
  steps.forEach((s, index) => {
    if (index > step) return;
    for (let line = s.fromLine; line <= s.toLine; line++) states.set(line, index === step ? 'current' : 'run');
  });
  const lines = code.replace(/\n+$/, '').split('\n');

  return (
    <section className="nl-walkthrough nl-stage-walkthrough" aria-label={`Walkthrough: ${title}`}>
      <div className="nl-walkthrough-top">
        <p className="nl-walkthrough-eyebrow">
          <span className="nl-walkthrough-kind">Walkthrough</span> · {title} · {plural(steps.length, 'step')}
        </p>
        <button type="button" className="nl-walkthrough-close" onClick={onClose} aria-label="Close walkthrough" title="Close walkthrough">
          <Icon name="close" className="nl-icon-sm" />
        </button>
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
                {current.rows.map((row, rowIndex) => (
                  <tr key={rowIndex} data-highlight={row.highlight || undefined}>
                    {row.cells.map((cell, cellIndex) => (
                      <td key={cellIndex} data-null={cell === null || undefined}>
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
