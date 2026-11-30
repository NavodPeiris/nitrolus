import { useState, type ReactNode } from 'react';
import { Chip } from './card.js';
import { KitButton, KitIcon, usePart, useUiKit } from './kit.js';
import { SpotlightFrame } from './spotlight.js';

export interface QuestionLabels {
  pickOne: string;
  pickAny: string;
  yourAnswer: string;
  skip: string;
  submit: string;
  answered: string;
  skipped: string;
  placeholder: string;
  questions: string;
}

const DEFAULT_LABELS: QuestionLabels = {
  pickOne: 'Pick one',
  pickAny: 'Pick any',
  yourAnswer: 'Your answer',
  skip: 'Skip',
  submit: 'Submit',
  answered: 'Answered',
  skipped: 'Skipped',
  placeholder: 'Type your answer...',
  questions: 'questions',
};

const labelsOf = (labels?: Partial<QuestionLabels>) => ({ ...DEFAULT_LABELS, ...labels });

/**
 * The shell every question the assistant asks shares, styled like the chat's
 * cards: what kind of answer it wants, where it is in a run of questions,
 * the question, then the answer area and its actions.
 */
export function QuestionCard({
  kind,
  question,
  index,
  total,
  children,
  footer,
  questionsLabel = DEFAULT_LABELS.questions,
}: {
  kind: string;
  question: string;
  /** 1-based place in a run of questions. */
  index: number;
  total: number;
  children: ReactNode;
  /** Skip and Submit while open; how it was answered once it is. */
  footer: ReactNode;
  questionsLabel?: string;
}) {
  const part = usePart();
  const { CardFrame = SpotlightFrame } = useUiKit();
  const classes = part('question', 'nl-card nl-card-standalone nl-question-card');
  const body = (
    <>
      <div className="nl-question-head">
        <Chip tone="accent" className="nl-question-kind">
          {kind}
        </Chip>
        {total > 1 && (
          <span className="nl-question-progress">
            <span aria-hidden className="nl-question-bars">
              {Array.from({ length: total }, (_, i) => (
                <span key={i} data-done={i < index || undefined} />
              ))}
            </span>
            <span className="nl-question-count">
              {index}/{total}
              <span className="nl-sr-only"> {questionsLabel}</span>
            </span>
          </span>
        )}
      </div>
      <p className="nl-question-text">{question}</p>
      {children}
      <div className="nl-question-foot">{footer}</div>
    </>
  );
  return <CardFrame className={classes}>{body}</CardFrame>;
}

/** How a question was answered, at its foot once it's closed. */
export function AnsweredNote({ skipped, labels }: { skipped: boolean; labels?: Partial<QuestionLabels> }) {
  const text = labelsOf(labels);
  return (
    <span className="nl-answered-note">
      {skipped ? (
        text.skipped
      ) : (
        <>
          <KitIcon name="check" className="nl-answered-icon" />
          {text.answered}
        </>
      )}
    </span>
  );
}

/** Letters for options: A, B, … Z, then AA, AB, … */
export function optionLetter(index: number): string {
  const letter = String.fromCharCode(65 + (index % 26));
  return index < 26 ? letter : optionLetter(Math.floor(index / 26) - 1) + letter;
}

/**
 * One option to choose. A button rather than a native radio or checkbox:
 * picking one answers at once (or toggles it), and `role` says which kind it
 * is. Once answered the picked ones stay lit and the rest fade.
 */
export function OptionButton({
  label,
  marker,
  role,
  selected,
  answered,
  onSelect,
}: {
  label: string;
  marker: { kind: 'letter'; letter: string } | { kind: 'check' };
  role: 'radio' | 'checkbox';
  selected: boolean;
  answered: boolean;
  onSelect: () => void;
}) {
  const part = usePart();
  return (
    <button
      type="button"
      role={role}
      aria-checked={selected}
      aria-disabled={answered || undefined}
      onClick={answered ? undefined : onSelect}
      className={part('option', 'nl-option')}
      data-selected={selected || undefined}
      data-answered={answered || undefined}
    >
      <span aria-hidden className={marker.kind === 'letter' ? 'nl-option-letter' : 'nl-option-check'}>
        {selected ? <KitIcon name="check" className="nl-icon-sm" /> : marker.kind === 'letter' ? marker.letter : null}
      </span>
      <span className="nl-option-label">{label}</span>
    </button>
  );
}

export interface ChoiceOption {
  value: string;
  label: string;
}

interface QuestionProps {
  question: string;
  index: number;
  total: number;
  onSkip: () => void;
  labels?: Partial<QuestionLabels>;
}

/** A single-choice question: picking an option answers it at once. Once
 * answered (`selectedValue` set, or `null` for skipped) it's read-only. */
export function SingleChoiceQuestion({
  question,
  options,
  index,
  total,
  selectedValue,
  onAnswer,
  onSkip,
  labels,
}: QuestionProps & { options: ChoiceOption[]; selectedValue?: string | null; onAnswer: (value: string) => void }) {
  const text = labelsOf(labels);
  const [pendingValue, setPendingValue] = useState<string>();
  const [resolved, setResolved] = useState(false);
  const answered = selectedValue !== undefined || resolved;
  const chosen = selectedValue ?? pendingValue;
  return (
    <QuestionCard
      kind={text.pickOne}
      question={question}
      index={index}
      total={total}
      questionsLabel={text.questions}
      footer={
        answered ? (
          <AnsweredNote skipped={chosen === undefined} labels={labels} />
        ) : (
          <KitButton
            variant="ghost"
            onClick={() => {
              setResolved(true);
              onSkip();
            }}
          >
            {text.skip}
          </KitButton>
        )
      }
    >
      <div role="radiogroup" aria-label={question} className="nl-options-list">
        {options
          .filter((option) => option.label.length > 0)
          .map((option, i) => (
            <OptionButton
              key={option.value}
              label={option.label}
              marker={{ kind: 'letter', letter: optionLetter(i) }}
              role="radio"
              selected={chosen === option.value}
              answered={answered}
              onSelect={() => {
                setPendingValue(option.value);
                setResolved(true);
                onAnswer(option.value);
              }}
            />
          ))}
      </div>
    </QuestionCard>
  );
}

/** A multiple-choice question: options toggle, then Submit. */
export function MultiChoiceQuestion({
  question,
  options,
  index,
  total,
  selectedValues,
  onAnswer,
  onSkip,
  labels,
}: QuestionProps & { options: ChoiceOption[]; selectedValues?: string[] | null; onAnswer: (values: string[]) => void }) {
  const text = labelsOf(labels);
  const [pending, setPending] = useState<string[]>([]);
  const [resolved, setResolved] = useState(false);
  const answered = selectedValues !== undefined || resolved;
  const checked = new Set(selectedValues ?? pending);
  return (
    <QuestionCard
      kind={text.pickAny}
      question={question}
      index={index}
      total={total}
      questionsLabel={text.questions}
      footer={
        answered ? (
          <AnsweredNote skipped={checked.size === 0} labels={labels} />
        ) : (
          <>
            <KitButton
              variant="ghost"
              onClick={() => {
                setPending([]);
                setResolved(true);
                onSkip();
              }}
            >
              {text.skip}
            </KitButton>
            <KitButton
              variant="primary"
              disabled={pending.length === 0}
              onClick={() => {
                setResolved(true);
                onAnswer(pending);
              }}
            >
              {text.submit}
              {pending.length > 0 && ` (${pending.length})`}
            </KitButton>
          </>
        )
      }
    >
      <div role="group" aria-label={question} className="nl-options-list">
        {options
          .filter((option) => option.label.length > 0)
          .map((option) => (
            <OptionButton
              key={option.value}
              label={option.label}
              marker={{ kind: 'check' }}
              role="checkbox"
              selected={checked.has(option.value)}
              answered={answered}
              onSelect={() =>
                setPending((prev) => (prev.includes(option.value) ? prev.filter((v) => v !== option.value) : [...prev, option.value]))
              }
            />
          ))}
      </div>
    </QuestionCard>
  );
}

/** A written answer: Enter submits, Shift+Enter is a new line. */
export function TextQuestion({
  question,
  index,
  total,
  placeholder,
  answerValue,
  onAnswer,
  onSkip,
  labels,
}: QuestionProps & { placeholder?: string; answerValue?: string | null; onAnswer: (value: string) => void }) {
  const text = labelsOf(labels);
  const [pending, setPending] = useState('');
  const [resolved, setResolved] = useState(false);
  const answered = answerValue !== undefined || resolved;
  const submit = () => {
    if (!pending.trim()) return;
    setResolved(true);
    onAnswer(pending.trim());
  };
  return (
    <QuestionCard
      kind={text.yourAnswer}
      question={question}
      index={index}
      total={total}
      questionsLabel={text.questions}
      footer={
        answered ? (
          <AnsweredNote skipped={!answerValue} labels={labels} />
        ) : (
          <>
            <KitButton
              variant="ghost"
              onClick={() => {
                setPending('');
                setResolved(true);
                onSkip();
              }}
            >
              {text.skip}
            </KitButton>
            <KitButton variant="primary" disabled={!pending.trim()} onClick={submit}>
              {text.submit}
            </KitButton>
          </>
        )
      }
    >
      {answered ? (
        answerValue && <p className="nl-text-answer">{answerValue}</p>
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
          placeholder={placeholder ?? text.placeholder}
          aria-label={question}
          rows={3}
          className="nl-text-input"
        />
      )}
    </QuestionCard>
  );
}
