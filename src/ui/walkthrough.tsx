import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { walkthroughResultSchema, type Walkthrough } from '../builtins/schemas.js';
import type { ToolCall } from '../react/registry.js';
import { useChatReadable } from '../react/readables.js';
import { StageReferenceCard } from './card.js';
import { KitIcon, type IconComponent } from './kit.js';

/** What a result in the thread can open beside it (`AssistantPanel`
 * provides it from `assistant.stage.context`). */
export interface ChatStageHandle {
  openId?: string;
  open: (id: string, item: unknown) => void;
  /** A result opens in the thread's place (a phone), not beside it. */
  mobile?: boolean;
}
export const ChatStageContext = createContext<ChatStageHandle | undefined>(undefined);

/** A walkthrough opened beside the thread. */
export interface WalkthroughStageItem {
  kind: 'walkthrough';
  walkthrough: Walkthrough;
}
export const isWalkthroughItem = (item: unknown): item is WalkthroughStageItem =>
  !!item && typeof item === 'object' && (item as { kind?: unknown }).kind === 'walkthrough';

const PlayIcon: IconComponent = ({ className }) => <KitIcon name="play" className={className} />;

/** Lines run before the current step (dimmed) and by it (lit). */
function lineStates(walkthrough: Walkthrough, step: number) {
  const states = new Map<number, 'run' | 'current'>();
  walkthrough.steps.forEach((s, index) => {
    if (index > step) return;
    for (let line = s.fromLine; line <= s.toLine; line++) states.set(line, index === step ? 'current' : 'run');
  });
  return states;
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * Plays a code walkthrough step by step, as AB does: the code with the
 * lines the step runs lit (earlier steps dimmed), the steps to jump between,
 * what the step does, and the data after it with the rows it changed. Arrow
 * keys move between steps. The step on screen goes to the model with the
 * next message, so "why did this row go?" is about what the user sees.
 */
export function CodeWalkthrough({
  walkthrough,
  onClose,
  className,
}: {
  walkthrough: Walkthrough;
  /** A close button, e.g. when it's open beside the thread. */
  onClose?: () => void;
  className?: string;
}) {
  const { title, language, code, steps } = walkthrough;
  const [step, setStep] = useState(0);
  const last = steps.length - 1;
  const current = steps[Math.min(step, last)]!;
  const go = (index: number) => setStep(Math.max(0, Math.min(index, last)));

  const keys = useRef((event: KeyboardEvent) => void event);
  keys.current = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isTyping(event.target)) return;
    if (event.key === 'ArrowRight') go(step + 1);
    else if (event.key === 'ArrowLeft') go(step - 1);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useChatReadable({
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

  const states = lineStates(walkthrough, step);
  const lines = code.replace(/\n+$/, '').split('\n');

  return (
    <section className={`nl-walkthrough${className ? ` ${className}` : ''}`} aria-label={`Walkthrough: ${title}`}>
      <div className="nl-walkthrough-top">
        <p className="nl-walkthrough-eyebrow">
          <span className="nl-walkthrough-kind">Walkthrough</span> · {title} · {plural(steps.length, 'step')}
        </p>
        {onClose && (
          <button type="button" className="nl-walkthrough-close" onClick={onClose} aria-label="Close walkthrough" title="Close walkthrough">
            <KitIcon name="close" className="nl-icon-sm" />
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
                  {index < step ? <KitIcon name="check" className="nl-icon-sm" /> : index + 1}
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
          <KitIcon name="chevron-left" className="nl-icon-sm" /> Back
        </button>
        <button type="button" className="nl-walkthrough-button" data-primary onClick={() => go(step + 1)} disabled={step === last}>
          Next <KitIcon name="chevron-right" className="nl-icon-sm" />
        </button>
      </div>
    </section>
  );
}

/**
 * A `walkthrough` tool's result in the thread: a card that opens the player
 * beside the thread, or the player itself where there's no stage. A
 * walkthrough sent back to the model to fix shows nothing.
 */
export function WalkthroughResult({ call }: { call: ToolCall; props: unknown }): ReactNode {
  const stage = useContext(ChatStageContext);
  const parsed = walkthroughResultSchema.safeParse(call.output);
  if (!parsed.success || !parsed.data.success) return null;
  const { success: _, ...walkthrough } = parsed.data;
  if (!stage) return <CodeWalkthrough walkthrough={walkthrough} />;
  return (
    <StageReferenceCard
      icon={PlayIcon}
      tone="success"
      title={`Walkthrough · ${walkthrough.title}`}
      detail={plural(walkthrough.steps.length, 'step')}
      isOpen={stage.openId === call.toolCallId}
      onOpen={() => stage.open(call.toolCallId, { kind: 'walkthrough', walkthrough } satisfies WalkthroughStageItem)}
      // On a phone it plays in the chat, in the thread's place.
      {...(stage.mobile && { openLabel: 'Playing in the chat', closedSuffix: '' })}
    />
  );
}
