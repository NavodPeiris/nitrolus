import { useId, useState, type ReactNode } from 'react';
import type * as z from 'zod';
import type {
  approvalSchema,
  optionListSchema,
  questionFlowSchema,
  textPromptSchema,
} from '../builtins/schemas.js';
import { Surface, cx } from './shared.js';

type OptionList = z.infer<typeof optionListSchema>;
type TextPrompt = z.infer<typeof textPromptSchema>;
type Approval = z.infer<typeof approvalSchema>;
type QuestionFlow = z.infer<typeof questionFlowSchema>;

function Receipt({ children }: { children: ReactNode }) {
  return (
    <p className="nl-receipt" role="status">
      {children}
    </p>
  );
}

/**
 * Single or multi choice. With `selected` it shows the answer as a receipt
 * instead of the controls.
 */
export function OptionList({
  question,
  options,
  selectionMode = 'single',
  minSelections,
  maxSelections,
  confirmLabel,
  selected,
  onConfirm,
}: OptionList & {
  /** The answer, once given: shown as a receipt. */
  selected?: string[];
  onConfirm?: (selected: string[]) => void;
}) {
  const name = useId();
  const [choice, setChoice] = useState<string[]>([]);
  const multi = selectionMode === 'multi';
  const min = minSelections ?? 1;
  const max = multi ? (maxSelections ?? options.length) : 1;

  if (selected) {
    const labels = options
      .filter((option) => selected.includes(option.id))
      .map((option) => option.label);
    return (
      <Surface kind="option-list" label={question}>
        <p className="nl-question">{question}</p>
        <Receipt>{labels.length ? labels.join(', ') : 'Skipped'}</Receipt>
      </Surface>
    );
  }

  const toggle = (id: string) =>
    setChoice((current) =>
      !multi
        ? [id]
        : current.includes(id)
          ? current.filter((value) => value !== id)
          : current.length < max
            ? [...current, id]
            : current,
    );

  return (
    <Surface kind="option-list">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (choice.length >= min) onConfirm?.(choice);
        }}
      >
        <fieldset className="nl-options" disabled={!onConfirm}>
          <legend className="nl-question">{question}</legend>
          {options.map((option) => (
            <label
              key={option.id}
              className={cx('nl-option', choice.includes(option.id) && 'nl-option-selected')}
            >
              <input
                type={multi ? 'checkbox' : 'radio'}
                name={name}
                value={option.id}
                checked={choice.includes(option.id)}
                disabled={
                  option.disabled ||
                  (multi && !choice.includes(option.id) && choice.length >= max)
                }
                onChange={() => toggle(option.id)}
              />
              <span className="nl-option-text">
                <span className="nl-option-label">{option.label}</span>
                {option.description && (
                  <span className="nl-option-description">{option.description}</span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
        {onConfirm && (
          <div className="nl-actions">
            <button type="submit" className="nl-button nl-button-primary" disabled={choice.length < min}>
              {confirmLabel ?? 'Confirm'}
            </button>
          </div>
        )}
      </form>
    </Surface>
  );
}

/** A short written answer. With `text` it shows the answer as a receipt. */
export function TextPrompt({
  question,
  placeholder,
  multiline,
  maxLength,
  text,
  onSubmit,
}: TextPrompt & { text?: string; onSubmit?: (text: string) => void }) {
  const id = useId();
  const [value, setValue] = useState('');
  if (text !== undefined)
    return (
      <Surface kind="text-prompt" label={question}>
        <p className="nl-question">{question}</p>
        <Receipt>{text || 'Skipped'}</Receipt>
      </Surface>
    );
  const Field = multiline ? 'textarea' : 'input';
  return (
    <Surface kind="text-prompt">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim()) onSubmit?.(value.trim());
        }}
      >
        <label htmlFor={id} className="nl-question">
          {question}
        </label>
        <Field
          id={id}
          className="nl-input"
          value={value}
          placeholder={placeholder}
          maxLength={maxLength}
          disabled={!onSubmit}
          onChange={(event) => setValue(event.target.value)}
        />
        {onSubmit && (
          <div className="nl-actions">
            <button type="submit" className="nl-button nl-button-primary" disabled={!value.trim()}>
              Send
            </button>
          </div>
        )}
      </form>
    </Surface>
  );
}

/** Approve or deny an action before it runs. With `decision` it shows the
 * outcome as a receipt. */
export function ApprovalCard({
  title,
  description,
  metadata,
  variant = 'default',
  confirmLabel,
  cancelLabel,
  decision,
  onDecide,
}: Approval & {
  decision?: 'approved' | 'denied';
  onDecide?: (decision: 'approved' | 'denied') => void;
}) {
  return (
    <Surface kind="approval" label={title} className={variant === 'destructive' ? 'nl-destructive' : undefined}>
      <p className="nl-title">{title}</p>
      {description && <p className="nl-description">{description}</p>}
      {metadata?.length ? (
        <dl className="nl-metadata">
          {metadata.map(({ key, value }) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {decision ? (
        <Receipt>{decision === 'approved' ? 'Approved' : 'Denied'}</Receipt>
      ) : (
        onDecide && (
          <div className="nl-actions">
            <button type="button" className="nl-button" onClick={() => onDecide('denied')}>
              {cancelLabel ?? 'Cancel'}
            </button>
            <button
              type="button"
              className={cx('nl-button', variant === 'destructive' ? 'nl-button-danger' : 'nl-button-primary')}
              onClick={() => onDecide('approved')}
            >
              {confirmLabel ?? 'Approve'}
            </button>
          </div>
        )
      )}
    </Surface>
  );
}

/** Several questions, one step at a time. With `answers` it shows a summary
 * as a receipt. */
export function QuestionFlow({
  title,
  steps,
  answers,
  onComplete,
}: QuestionFlow & {
  answers?: Record<string, string[]>;
  onComplete?: (answers: Record<string, string[]>) => void;
}) {
  const [index, setIndex] = useState(0);
  const [collected, setCollected] = useState<Record<string, string[]>>({});

  if (answers)
    return (
      <Surface kind="question-flow" label={title ?? steps[0].title}>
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

  const step = steps[index];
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
