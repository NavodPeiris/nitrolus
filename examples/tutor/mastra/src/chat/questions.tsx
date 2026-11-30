import { useId, useState, type ReactNode } from 'react';
import type * as z from 'zod';
import type { optionListSchema, questionFlowSchema, singleChoiceSchema, textInputSchema } from '../shared/schemas';
import { Glow, Surface, useSpotlight } from './cards';
import { KitIcon } from './icons';

/*
 * The question cards. Each shows its controls while the run waits for the
 * answer (`onAnswer` set), then the answer, read-only.
 */

const Receipt = ({ children }: { children: ReactNode }) => (
  <p className="nl-receipt" role="status">
    {children}
  </p>
);

type OptionListProps = z.input<typeof optionListSchema> & { selected?: string[]; onConfirm?: (selected: string[]) => void };

/** Pick one (or several) options, then Confirm: `ask-level`. */
export function OptionList({ question, options, selectionMode = 'single', confirmLabel, selected, onConfirm }: OptionListProps) {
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
            <label key={option.id} className={choice.includes(option.id) ? 'nl-option nl-option-selected' : 'nl-option'}>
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

type FlowProps = z.input<typeof questionFlowSchema> & { answers?: Record<string, string[]>; onComplete?: (answers: Record<string, string[]>) => void };

/** Several questions, one step at a time: `quiz`. */
export function QuestionFlow({ title, steps, answers, onComplete }: FlowProps) {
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
              <dd>{step.options.filter((o) => answers[step.id]?.includes(o.id)).map((o) => o.label).join(', ') || 'Skipped'}</dd>
            </div>
          ))}
        </dl>
      </Surface>
    );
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
        onConfirm={
          onComplete &&
          ((selected) => {
            const next = { ...collected, [step.id]: selected };
            setCollected(next);
            if (last) onComplete(next);
            else setIndex(index + 1);
          })
        }
      />
    </Surface>
  );
}

// ── The questions any turn can ask (AB's question cards) ─────────────────

function QuestionCard({ kind, question, index, total, children, footer }: { kind: string; question: string; index: number; total: number; children: ReactNode; footer: ReactNode }) {
  const { ref, style } = useSpotlight<HTMLDivElement>();
  return (
    <div ref={ref} style={style} className="nl-spotlight nl-card nl-card-standalone nl-question-card">
      <Glow />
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
    </div>
  );
}

const Answered = ({ skipped }: { skipped: boolean }) => (
  <span className="nl-answered-note">
    {skipped ? (
      'Skipped'
    ) : (
      <>
        <KitIcon name="check" className="nl-answered-icon" />
        Answered
      </>
    )}
  </span>
);
const Button = ({ variant, disabled, onClick, children }: { variant: 'ghost' | 'primary'; disabled?: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" className={`nl-btn nl-btn-${variant}`} disabled={disabled} onClick={onClick}>
    {children}
  </button>
);
const letter = (i: number) => String.fromCharCode(65 + (i % 26));

function Option({ label, marker, role, selected, answered, onSelect }: { label: string; marker?: string; role: 'radio' | 'checkbox'; selected: boolean; answered: boolean; onSelect: () => void }) {
  return (
    <button type="button" role={role} aria-checked={selected} aria-disabled={answered || undefined} onClick={answered ? undefined : onSelect} className="nl-option" data-selected={selected || undefined} data-answered={answered || undefined}>
      <span aria-hidden className={marker ? 'nl-option-letter' : 'nl-option-check'}>
        {selected ? <KitIcon name="check" className="nl-icon-sm" /> : marker}
      </span>
      <span className="nl-option-label">{label}</span>
    </button>
  );
}

type ChoiceProps = z.infer<typeof singleChoiceSchema>;

/** Picking an option answers at once; Skip answers null. */
export function SingleChoice({ question, options, index, total, value, onAnswer }: ChoiceProps & { value?: string | null; onAnswer?: (result: { value: string | null }) => void }) {
  const [picked, setPicked] = useState<string | null>();
  const answered = value !== undefined || picked !== undefined || !onAnswer;
  const chosen = value ?? picked;
  const answer = (v: string | null) => {
    setPicked(v);
    onAnswer?.({ value: v });
  };
  return (
    <QuestionCard kind="Pick one" question={question} index={index} total={total} footer={answered ? <Answered skipped={!chosen} /> : <Button variant="ghost" onClick={() => answer(null)}>Skip</Button>}>
      <div role="radiogroup" aria-label={question} className="nl-options-list">
        {options.map((option, i) => (
          <Option key={option.value} label={option.label} marker={letter(i)} role="radio" selected={chosen === option.value} answered={answered} onSelect={() => answer(option.value)} />
        ))}
      </div>
    </QuestionCard>
  );
}

/** Options toggle, then Submit. */
export function MultiChoice({ question, options, index, total, values, onAnswer }: ChoiceProps & { values?: string[] | null; onAnswer?: (result: { values: string[] | null }) => void }) {
  const [pending, setPending] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const answered = values !== undefined || done || !onAnswer;
  const checked = new Set(values ?? pending);
  const answer = (v: string[] | null) => {
    setDone(true);
    onAnswer?.({ values: v });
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
            <Button variant="ghost" onClick={() => answer(null)}>
              Skip
            </Button>
            <Button variant="primary" disabled={!pending.length} onClick={() => answer(pending)}>
              Submit{pending.length > 0 && ` (${pending.length})`}
            </Button>
          </>
        )
      }
    >
      <div role="group" aria-label={question} className="nl-options-list">
        {options.map((option) => (
          <Option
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
export function TextQuestion({ question, index, total, placeholder, text, onAnswer }: z.infer<typeof textInputSchema> & { text?: string | null; onAnswer?: (result: { text: string | null }) => void }) {
  const [pending, setPending] = useState('');
  const [done, setDone] = useState<string | null>();
  const answered = text !== undefined || done !== undefined || !onAnswer;
  const shown = text ?? done;
  const answer = (value: string | null) => {
    setDone(value);
    onAnswer?.({ text: value });
  };
  const submit = () => pending.trim() && answer(pending.trim());
  return (
    <QuestionCard
      kind="Your answer"
      question={question}
      index={index}
      total={total}
      footer={
        answered ? (
          <Answered skipped={!shown} />
        ) : (
          <>
            <Button variant="ghost" onClick={() => answer(null)}>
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
        shown && <p className="nl-text-answer">{shown}</p>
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
