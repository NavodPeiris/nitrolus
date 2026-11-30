import { useId, useState, type ReactNode } from 'react';
import type { OptionList as OptionListProps, QuestionFlow as QuestionFlowProps, SingleChoice, TextInput } from '@server/assistant/schemas';
import { Icon } from './icons';
import { LitFrame, Surface } from './spotlight';

/*
 * The question cards. Each one is a tool call without `execute`: it shows
 * its controls while the call waits (`input-available`), calls `onAnswer`
 * (our `addToolOutput`), and shows the answer once the part has its output.
 */

const Receipt = ({ children }: { children: ReactNode }) => (
  <p className="nl-receipt" role="status">
    {children}
  </p>
);

/** `ask-level`: pick one (or several), then Confirm. */
export function OptionList({
  question,
  options,
  selectionMode = 'single',
  confirmLabel,
  selected,
  onConfirm,
}: OptionListProps & { confirmLabel?: string; selected?: string[]; onConfirm?: (selected: string[]) => void }) {
  const name = useId();
  const [choice, setChoice] = useState<string[]>([]);
  const multi = selectionMode === 'multi';
  if (selected) {
    const labels = options.filter((o) => selected.includes(o.id)).map((o) => o.label);
    return (
      <Surface kind="option-list" label={question}>
        <p className="nl-question">{question}</p>
        <Receipt>{labels.length ? labels.join(', ') : 'Skipped'}</Receipt>
      </Surface>
    );
  }
  const toggle = (id: string) => setChoice((current) => (!multi ? [id] : current.includes(id) ? current.filter((v) => v !== id) : [...current, id]));
  return (
    <Surface kind="option-list">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (choice.length) onConfirm?.(choice);
        }}
      >
        <fieldset className="nl-options" disabled={!onConfirm}>
          <legend className="nl-question">{question}</legend>
          {options.map((option) => (
            <label key={option.id} className={`nl-option${choice.includes(option.id) ? ' nl-option-selected' : ''}`}>
              <input type={multi ? 'checkbox' : 'radio'} name={name} value={option.id} checked={choice.includes(option.id)} onChange={() => toggle(option.id)} />
              <span className="nl-option-text">
                <span className="nl-option-label">{option.label}</span>
                {option.description && <span className="nl-option-description">{option.description}</span>}
              </span>
            </label>
          ))}
        </fieldset>
        {onConfirm && (
          <div className="nl-actions">
            <button type="submit" className="nl-button nl-button-primary" disabled={!choice.length}>
              {confirmLabel ?? 'Confirm'}
            </button>
          </div>
        )}
      </form>
    </Surface>
  );
}

/** `quiz`: one step at a time, then a summary. */
export function QuestionFlow({ title, steps, answers, onComplete }: QuestionFlowProps & { answers?: Record<string, string[]>; onComplete?: (answers: Record<string, string[]>) => void }) {
  const [index, setIndex] = useState(0);
  const [collected, setCollected] = useState<Record<string, string[]>>({});
  if (answers)
    return (
      <Surface kind="question-flow" label={title ?? steps[0]!.title}>
        {title && <p className="nl-title">{title}</p>}
        <dl className="nl-metadata">
          {steps.map((step) => (
            <div key={step.id}>
              <dt>{step.title}</dt>
              <dd>
                {step.options
                  .filter((o) => answers[step.id]?.includes(o.id))
                  .map((o) => o.label)
                  .join(', ') || 'Skipped'}
              </dd>
            </div>
          ))}
        </dl>
      </Surface>
    );
  const step = steps[index]!;
  return (
    <Surface kind="question-flow" label={title ?? step.title}>
      {title && <p className="nl-title">{title}</p>}
      <p className="nl-progress" aria-live="polite">
        Question {index + 1} of {steps.length}
      </p>
      <OptionList
        key={step.id}
        question={step.title}
        options={step.options}
        selectionMode={step.selectionMode}
        confirmLabel={index === steps.length - 1 ? 'Finish' : 'Next'}
        onConfirm={
          onComplete &&
          ((selected) => {
            const next = { ...collected, [step.id]: selected };
            setCollected(next);
            if (index === steps.length - 1) onComplete(next);
            else setIndex(index + 1);
          })
        }
      />
    </Surface>
  );
}

/** The shell the single, multi and text questions share. */
function QuestionCard({ kind, question, index, total, children, footer }: { kind: string; question: string; index: number; total: number; children: ReactNode; footer: ReactNode }) {
  return (
    <LitFrame className="nl-card nl-card-standalone nl-question-card">
      <div className="nl-question-head">
        <span className="nl-chip nl-tone-accent nl-question-kind">
          <span className="nl-truncate">{kind}</span>
        </span>
        {total > 1 && (
          <span className="nl-question-progress">
            <span aria-hidden className="nl-question-bars">
              {Array.from({ length: total }, (_, i) => (
                <span key={i} data-done={i < index || undefined} />
              ))}
            </span>
            <span className="nl-question-count">
              {index}/{total}
              <span className="nl-sr-only"> questions</span>
            </span>
          </span>
        )}
      </div>
      <p className="nl-question-text">{question}</p>
      {children}
      <div className="nl-question-foot">{footer}</div>
    </LitFrame>
  );
}

const Answered = ({ skipped }: { skipped: boolean }) => (
  <span className="nl-answered-note">
    {skipped ? (
      'Skipped'
    ) : (
      <>
        <Icon name="check" className="nl-answered-icon" />
        Answered
      </>
    )}
  </span>
);

const letter = (index: number) => String.fromCharCode(65 + (index % 26));

function OptionButton({ label, marker, role, selected, answered, onSelect }: { label: string; marker?: string; role: 'radio' | 'checkbox'; selected: boolean; answered: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={selected}
      aria-disabled={answered || undefined}
      onClick={answered ? undefined : onSelect}
      className="nl-option"
      data-selected={selected || undefined}
      data-answered={answered || undefined}
    >
      <span aria-hidden className={marker ? 'nl-option-letter' : 'nl-option-check'}>
        {selected ? <Icon name="check" className="nl-icon-sm" /> : marker}
      </span>
      <span className="nl-option-label">{label}</span>
    </button>
  );
}

const Button = ({ variant, disabled, onClick, children }: { variant: 'ghost' | 'primary'; disabled?: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" className={`nl-btn nl-btn-${variant}`} disabled={disabled} onClick={onClick}>
    {children}
  </button>
);

/** Picking an option answers at once (A, B, C...). */
export function SingleChoiceQuestion({ question, options, index, total, answer, onAnswer }: SingleChoice & { answer?: { value: string | null }; onAnswer?: (output: { value: string | null }) => void }) {
  const [picked, setPicked] = useState<string | null>();
  const answered = !!answer || picked !== undefined || !onAnswer;
  const chosen = answer ? answer.value : picked;
  const send = (value: string | null) => {
    setPicked(value);
    onAnswer?.({ value });
  };
  return (
    <QuestionCard kind="Pick one" question={question} index={index} total={total} footer={answered ? <Answered skipped={chosen == null} /> : <Button variant="ghost" onClick={() => send(null)}>Skip</Button>}>
      <div role="radiogroup" aria-label={question} className="nl-options-list">
        {options.map((option, i) => (
          <OptionButton key={option.value} label={option.label} marker={letter(i)} role="radio" selected={chosen === option.value} answered={answered} onSelect={() => send(option.value)} />
        ))}
      </div>
    </QuestionCard>
  );
}

/** Options toggle, then Submit. */
export function MultiChoiceQuestion({ question, options, index, total, answer, onAnswer }: SingleChoice & { answer?: { values: string[] | null }; onAnswer?: (output: { values: string[] | null }) => void }) {
  const [pending, setPending] = useState<string[]>([]);
  const [resolved, setResolved] = useState(false);
  const answered = !!answer || resolved || !onAnswer;
  const checked = new Set(answer ? (answer.values ?? []) : pending);
  const send = (values: string[] | null) => {
    setResolved(true);
    onAnswer?.({ values });
  };
  return (
    <QuestionCard
      kind="Pick any"
      question={question}
      index={index}
      total={total}
      footer={
        answered ? (
          <Answered skipped={checked.size === 0} />
        ) : (
          <>
            <Button variant="ghost" onClick={() => send(null)}>
              Skip
            </Button>
            <Button variant="primary" disabled={!pending.length} onClick={() => send(pending)}>
              Submit{pending.length > 0 && ` (${pending.length})`}
            </Button>
          </>
        )
      }
    >
      <div role="group" aria-label={question} className="nl-options-list">
        {options.map((option) => (
          <OptionButton
            key={option.value}
            label={option.label}
            role="checkbox"
            selected={checked.has(option.value)}
            answered={answered}
            onSelect={() => setPending((prev) => (prev.includes(option.value) ? prev.filter((v) => v !== option.value) : [...prev, option.value]))}
          />
        ))}
      </div>
    </QuestionCard>
  );
}

/** A written answer: Enter submits, Shift+Enter is a new line. */
export function TextQuestion({ question, index, total, placeholder, answer, onAnswer }: TextInput & { answer?: { text: string | null }; onAnswer?: (output: { text: string | null }) => void }) {
  const [pending, setPending] = useState('');
  const [resolved, setResolved] = useState(false);
  const answered = !!answer || resolved || !onAnswer;
  const text = answer ? answer.text : resolved ? pending.trim() || null : null;
  const send = (value: string | null) => {
    setResolved(true);
    onAnswer?.({ text: value });
  };
  return (
    <QuestionCard
      kind="Your answer"
      question={question}
      index={index}
      total={total}
      footer={
        answered ? (
          <Answered skipped={!text} />
        ) : (
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setPending('');
                send(null);
              }}
            >
              Skip
            </Button>
            <Button variant="primary" disabled={!pending.trim()} onClick={() => send(pending.trim())}>
              Submit
            </Button>
          </>
        )
      }
    >
      {answered ? (
        text && <p className="nl-text-answer">{text}</p>
      ) : (
        <textarea
          value={pending}
          onChange={(event) => setPending(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && pending.trim()) {
              event.preventDefault();
              send(pending.trim());
            }
          }}
          placeholder={placeholder ?? 'Type your answer...'}
          aria-label={question}
          rows={3}
          className="nl-text-input"
        />
      )}
    </QuestionCard>
  );
}
