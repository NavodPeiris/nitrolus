import { useId, useState, type ReactNode } from 'react';
import { LitCard, Surface } from './cards';
import { Icon } from './icons';

/** The question cards. Each shows its controls while the turn waits
 * (`onAnswer` set), then the answer it got. */

export interface ChoiceOption {
  id: string;
  label: string;
  description?: string;
}

/** `ask-level`: pick one (or several), then Confirm. */
export function OptionList({
  question,
  options,
  selectionMode = 'single',
  confirmLabel,
  selected,
  onConfirm,
}: {
  question: string;
  options: ChoiceOption[];
  selectionMode?: 'single' | 'multi';
  confirmLabel?: string;
  selected?: string[];
  onConfirm?: (selected: string[]) => void;
}) {
  const name = useId();
  const [choice, setChoice] = useState<string[]>([]);
  const multi = selectionMode === 'multi';
  if (selected) {
    const labels = options.filter((option) => selected.includes(option.id)).map((option) => option.label);
    return (
      <Surface kind="option-list" label={question}>
        <p className="nl-question">{question}</p>
        <p className="nl-receipt" role="status">
          {labels.length ? labels.join(', ') : 'Skipped'}
        </p>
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

export interface QuizStep {
  id: string;
  title: string;
  options: ChoiceOption[];
  selectionMode?: 'single' | 'multi';
}

/** `quiz`: questions one step at a time, then a summary. */
export function QuestionFlow({
  title,
  steps,
  answers,
  onComplete,
}: {
  title?: string;
  steps: QuizStep[];
  answers?: Record<string, string[]>;
  onComplete?: (answers: Record<string, string[]>) => void;
}) {
  const [index, setIndex] = useState(0);
  const [collected, setCollected] = useState<Record<string, string[]>>({});
  if (answers)
    return (
      <Surface kind="question-flow" label={title ?? steps[0]?.title}>
        {title && <p className="nl-title">{title}</p>}
        <dl className="nl-metadata">
          {steps.map((step) => (
            <div key={step.id}>
              <dt>{step.title}</dt>
              <dd>
                {step.options
                  .filter((option) => answers[step.id]?.includes(option.id))
                  .map((option) => option.label)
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

/** The shell the question tools share. */
function QuestionCard({ kind, question, index, total, children, footer }: { kind: string; question: string; index: number; total: number; children: ReactNode; footer: ReactNode }) {
  return (
    <LitCard className="nl-card nl-card-standalone nl-question-card">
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
    </LitCard>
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

function OptionButton({ label, letter, role, selected, answered, onSelect }: { label: string; letter?: string; role: 'radio' | 'checkbox'; selected: boolean; answered: boolean; onSelect: () => void }) {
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
      <span aria-hidden className={letter ? 'nl-option-letter' : 'nl-option-check'}>
        {selected ? <Icon name="check" className="nl-icon-sm" /> : letter}
      </span>
      <span className="nl-option-label">{label}</span>
    </button>
  );
}

interface QuestionProps {
  question: string;
  index: number;
  total: number;
  /** Set while the turn waits for this answer. */
  onAnswer?: (value: unknown) => void;
}

/** `single-choice-question`: picking an option answers at once. The answer
 * is `{ value }`, null when skipped. */
export function SingleChoiceQuestion({ question, options, index, total, answer, onAnswer }: QuestionProps & { options: { value: string; label: string }[]; answer?: string | null }) {
  const [picked, setPicked] = useState<string | null>();
  const chosen = answer !== undefined ? answer : picked;
  const answered = chosen !== undefined || !onAnswer;
  const reply = (value: string | null) => {
    setPicked(value);
    onAnswer?.({ value });
  };
  return (
    <QuestionCard kind="Pick one" question={question} index={index} total={total} footer={answered ? <Answered skipped={!chosen} /> : <Button variant="ghost" onClick={() => reply(null)}>Skip</Button>}>
      <div role="radiogroup" aria-label={question} className="nl-options-list">
        {options.map((option, i) => (
          <OptionButton
            key={option.value}
            label={option.label}
            letter={String.fromCharCode(65 + (i % 26))}
            role="radio"
            selected={chosen === option.value}
            answered={answered}
            onSelect={() => reply(option.value)}
          />
        ))}
      </div>
    </QuestionCard>
  );
}

/** `multi-choice-question`: options toggle, then Submit. `{ values }`. */
export function MultiChoiceQuestion({ question, options, index, total, answer, onAnswer }: QuestionProps & { options: { value: string; label: string }[]; answer?: string[] | null }) {
  const [pending, setPending] = useState<string[]>([]);
  const [sent, setSent] = useState<string[] | null>();
  const final = answer !== undefined ? answer : sent;
  const answered = final !== undefined || !onAnswer;
  const checked = new Set(final ?? pending);
  const reply = (values: string[] | null) => {
    setSent(values);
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
          <Answered skipped={!final?.length} />
        ) : (
          <>
            <Button variant="ghost" onClick={() => reply(null)}>
              Skip
            </Button>
            <Button variant="primary" disabled={!pending.length} onClick={() => reply(pending)}>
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

/** `text-input-question`: Enter submits. `{ text }`. */
export function TextQuestion({ question, index, total, placeholder, answer, onAnswer }: QuestionProps & { placeholder?: string; answer?: string | null }) {
  const [pending, setPending] = useState('');
  const [sent, setSent] = useState<string | null>();
  const final = answer !== undefined ? answer : sent;
  const answered = final !== undefined || !onAnswer;
  const reply = (text: string | null) => {
    setSent(text);
    onAnswer?.({ text });
  };
  const submit = () => pending.trim() && reply(pending.trim());
  return (
    <QuestionCard
      kind="Your answer"
      question={question}
      index={index}
      total={total}
      footer={
        answered ? (
          <Answered skipped={!final} />
        ) : (
          <>
            <Button variant="ghost" onClick={() => reply(null)}>
              Skip
            </Button>
            <Button variant="primary" disabled={!pending.trim()} onClick={submit}>
              Submit
            </Button>
          </>
        )
      }
    >
      {answered ? (
        final && <p className="nl-text-answer">{final}</p>
      ) : (
        <textarea
          value={pending}
          onChange={(event) => setPending(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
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
