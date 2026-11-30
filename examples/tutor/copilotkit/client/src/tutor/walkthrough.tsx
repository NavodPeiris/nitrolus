import { useAgentContext } from '@copilotkit/react-core/v2';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { LitCard } from './cards';
import { Icon } from './icons';

/** A code walkthrough as the `code-walkthrough` tool returns it. */
export interface Walkthrough {
  title: string;
  language: string;
  code: string;
  steps: {
    fromLine: number;
    toLine: number;
    label: string;
    note: string;
    columns: string[];
    rows: { cells: (string | number | null)[]; highlight?: boolean }[];
  }[];
}

/** The stage beside the thread: which walkthrough is open, and how to open one. */
export interface Stage {
  openId?: string;
  open: (id: string, walkthrough: Walkthrough) => void;
  /** On a phone a walkthrough plays in the thread's place. */
  mobile?: boolean;
}
export const StageContext = createContext<Stage | undefined>(undefined);

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/** The tool's result in the thread: a card that opens the player beside it. */
export function WalkthroughCard({ id, walkthrough }: { id: string; walkthrough: Walkthrough }) {
  const stage = useContext(StageContext);
  const open = stage?.openId === id;
  return (
    <LitCard className={`nl-card nl-card-standalone nl-stage-ref${open ? ' nl-stage-ref-open' : ''}`}>
      <button type="button" onClick={() => stage?.open(id, walkthrough)} aria-pressed={open} className="nl-stage-ref-button">
        <span className="nl-icon-tile nl-tone-success">
          <Icon name="play" className="nl-icon-md" />
        </span>
        <span className="nl-stage-ref-text">
          <span className="nl-stage-ref-title">Walkthrough · {walkthrough.title}</span>
          <span className="nl-stage-ref-detail">{open ? (stage?.mobile ? 'Playing in the chat' : 'Open on the right') : `${plural(walkthrough.steps.length, 'step')}${stage?.mobile ? '' : ' · opens fullscreen'}`}</span>
        </span>
        <Icon name="chevron-right" className="nl-stage-ref-arrow" />
      </button>
    </LitCard>
  );
}

/**
 * Plays a walkthrough: the code with the running lines lit (earlier steps
 * dimmed), the steps to jump between, the note, the data after the step
 * with its changed rows, Back/Next and the arrow keys. The step on screen
 * goes to the model with the next message (`useAgentContext`).
 */
export function WalkthroughPlayer({ walkthrough, onClose }: { walkthrough: Walkthrough; onClose: () => void }) {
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

  useAgentContext({
    description: 'The code walkthrough the user is looking at, at the step on screen',
    value: {
      walkthrough: title,
      step: `${step + 1} of ${steps.length}`,
      runs: current.label,
      lines: `${current.fromLine}-${current.toLine}`,
      whatHappens: current.note,
      resultColumns: current.columns,
      resultRows: current.rows.length,
    },
  });

  // Lines run before this step are dimmed, the step's own lit.
  const states = new Map<number, 'run' | 'current'>();
  steps.forEach((s, index) => {
    if (index > step) return;
    for (let line = s.fromLine; line <= s.toLine; line++) states.set(line, index === step ? 'current' : 'run');
  });
  const lines = code.replace(/\n+$/, '').split('\n');

  return (
    // The stage fills the room the thread leaves.
    <section className="nl-walkthrough nl-stage-walkthrough" style={{ flex: 1 }} aria-label={`Walkthrough: ${title}`}>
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
                    {row.cells.map((value, cellIndex) => (
                      <td key={cellIndex} data-null={value === null || undefined}>
                        {value === null ? 'NULL' : String(value)}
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
