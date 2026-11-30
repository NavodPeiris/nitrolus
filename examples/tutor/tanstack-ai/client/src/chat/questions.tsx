import { useId, useState, type ReactNode } from 'react';
import type { ChoiceQuestionProps, OptionListProps, QuestionFlowProps, TextQuestionProps } from '../../shared/schemas';
import { Icon } from './icons';
import { SpotlightFrame, Surface } from './spotlight';

/*
 * The question cards. Each shows its controls while the turn waits on it
 * (`onAnswer` set), and the answer once given (`answer` set).
 */

const Receipt = ({ children }: { children: ReactNode }) => (
  <p className="nl-receipt" role="status">
    {children}
  </p>
);

/** `ask-level`: pick one (or several) options, then Confirm. */
export function OptionList({
  question,
  options,
  selectionMode = 'single',
  confirmLabel,
  answer,
  onAnswer,
}: OptionListProps & { answer?: { selected: string[] }; onAnswer?: (result: { selected: string[] }) => void }) {
  const name = useId();
  const [choice, setChoice] = useState<string[]>([]);
  const multi = selectionMode === 'multi';
  if (answer) {
    const labels = options.filter((option) => answer.selected.includes(option.id)).map((option) => option.label);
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
          if (choice.length) onAnswer?.({ selected: choice });
        }}
      >
        <fieldset className="nl-options" disabled={!onAnswer}>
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
        {onAnswer && (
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

/** `quiz`: several questions, one step at a time; a summary once done. */
export function QuestionFlow({
  title,
  steps,
  answer,
  onAnswer,
}: QuestionFlowProps & { answer?: { answers: Record<string, string[]> }; onAnswer?: (result: { answers: Record<string, string[]> }) => void }) {
  const [index, setIndex] = useState(0);
  const [collected, setCollected] = useState<Record<string, string[]>>({});
  if (answer) {
    return (
      <Surface kind="question-flow" label={title ?? steps[0]?.title}>
        {title && <p className="nl-title">{title}</p>}
        <dl className="nl-metadata">
          {steps.map((step) => (
            <div key={step.id}>
              <dt>{step.title}</dt>
              <dd>
                {step.options
                  .filter((option) => answer.answers[step.id]?.includes(option.id))
                  .map((option) => option.label)
                  .join(', ') || 'Skipped'}
              </dd>
            </div>
          ))}
        </dl>
      </Surface>
    );
  }
  const step = steps[index]!;
  const last = index === steps.length - 1;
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
        confirmLabel={last ? 'Finish' : 'Next'}
        onAnswer={
          onAnswer &&
          (({ selected }) => {
            const next = { ...collected, [step.id]: selected };
            setCollected(next);
            if (last) onAnswer({ answers: next });
            else setIndex(index + 1);
          })
        }
      />
    </Surface>
  );
}

/** The shell of the question tools any turn can ask: what kind of answer,
 * where it is in a run, the question, the answer area, then its actions. */
function QuestionCard({ kind, question, index, total, children, footer }: { kind: string; question: string; index: number; total: number; children: ReactNode; footer: ReactNode }) {
  return (
    <SpotlightFrame className="nl-card nl-card-standalone nl-question-card">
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
    </SpotlightFrame>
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

const Button = ({ variant, disabled, onClick, children }: { variant: 'primary' | 'ghost'; disabled?: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" className={`nl-btn nl-btn-${variant}`} disabled={disabled} onClick={onClick}>
    {children}
  </button>
);

const letter = (index: number): string => (index < 26 ? '' : letter(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));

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

type Answerable<R> = { answer?: R; onAnswer?: (result: R) => void };

/** `single-choice-question`: picking an option answers at once. */
export function SingleChoice({ question, options, index, total, answer, onAnswer }: ChoiceQuestionProps & Answerable<{ value: string | null }>) {
  const [picked, setPicked] = useState<{ value: string | null }>();
  const done = answer ?? picked ?? (onAnswer ? undefined : { value: null });
  const send = (value: string | null) => {
    setPicked({ value });
    onAnswer?.({ value });
  };
  return (
    <QuestionCard
      kind="Pick one"
      question={question}
      index={index}
      total={total}
      footer={done ? <Answered skipped={done.value === null} /> : <Button variant="ghost" onClick={() => send(null)}>Skip</Button>}
    >
      <div role="radiogroup" aria-label={question} className="nl-options-list">
        {options.map((option, i) => (
          <OptionButton key={option.value} label={option.label} marker={letter(i)} role="radio" selected={done?.value === option.value} answered={!!done} onSelect={() => send(option.value)} />
        ))}
      </div>
    </QuestionCard>
  );
}

/** `multi-choice-question`: options toggle, then Submit. */
export function MultiChoice({ question, options, index, total, answer, onAnswer }: ChoiceQuestionProps & Answerable<{ values: string[] | null }>) {
  const [pending, setPending] = useState<string[]>([]);
  const [sent, setSent] = useState<{ values: string[] | null }>();
  const done = answer ?? sent ?? (onAnswer ? undefined : { values: null });
  const send = (values: string[] | null) => {
    setSent({ values });
    onAnswer?.({ values });
  };
  const checked = new Set(done ? (done.values ?? []) : pending);
  return (
    <QuestionCard
      kind="Pick any"
      question={question}
      index={index}
      total={total}
      footer={
        done ? (
          <Answered skipped={!done.values?.length} />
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
            answered={!!done}
            onSelect={() => setPending((prev) => (prev.includes(option.value) ? prev.filter((v) => v !== option.value) : [...prev, option.value]))}
          />
        ))}
      </div>
    </QuestionCard>
  );
}

/** `text-input-question`: Enter submits, Shift+Enter is a new line. */
export function TextQuestion({ question, index, total, placeholder, answer, onAnswer }: TextQuestionProps & Answerable<{ text: string | null }>) {
  const [pending, setPending] = useState('');
  const [sent, setSent] = useState<{ text: string | null }>();
  const done = answer ?? sent ?? (onAnswer ? undefined : { text: null });
  const send = (text: string | null) => {
    setSent({ text });
    onAnswer?.({ text });
  };
  return (
    <QuestionCard
      kind="Your answer"
      question={question}
      index={index}
      total={total}
      footer={
        done ? (
          <Answered skipped={!done.text} />
        ) : (
          <>
            <Button variant="ghost" onClick={() => send(null)}>
              Skip
            </Button>
            <Button variant="primary" disabled={!pending.trim()} onClick={() => send(pending.trim())}>
              Submit
            </Button>
          </>
        )
      }
    >
      {done ? (
        done.text && <p className="nl-text-answer">{done.text}</p>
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
