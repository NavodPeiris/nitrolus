import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ComponentType,
  type ReactNode,
} from 'react';
import { Markdown } from './markdown.js';

export interface QuizQuestion {
  type: 'single-choice' | 'multi-choice' | 'text-input';
  question: string;
  options: string[] | null;
  correctIndex: number | null;
  correctIndices: number[] | null;
  expectedAnswer: string | null;
  hint?: string | null;
  theoryTitle?: string | null;
  theory?: string | null;
}

export interface QuizOutput {
  title: string;
  questions: QuizQuestion[];
}

export type QuizAnswer = string | number[] | undefined;

export interface QuizEvaluationResult {
  results: Array<{ index: number; correct: boolean }>;
  correctCount: number;
  totalGraded: number;
}

export interface QuizGrader {
  gradeAnswer: (index: number, answer: QuizAnswer) => Promise<{ correct: boolean }>;
  gradeQuiz?: (answers: Record<number, QuizAnswer>) => Promise<QuizEvaluationResult>;
  finish?: () => Promise<unknown> | unknown;
  reset?: () => void;
}

export interface QuizTheme {
  background?: string;
  surface?: string;
  surfaceAlt?: string;
  foreground?: string;
  muted?: string;
  border?: string;
  accent?: string;
  accentForeground?: string;
  success?: string;
  danger?: string;
  warning?: string;
  radius?: string;
  font?: string;
  maxWidth?: string;
}

export interface QuizSlots {
  Markdown?: ComponentType<{ value: string }>;
  Button?: ComponentType<{
    children?: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    type?: 'button' | 'submit';
    variant?: 'primary' | 'secondary' | 'ghost';
    'aria-label'?: string;
  }>;
  Textarea?: ComponentType<{
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
  }>;
  CardIcon?: ReactNode;
  PassIllustration?: ReactNode;
  FailIllustration?: ReactNode;
  CloseIcon?: ReactNode;
  BackIcon?: ReactNode;
  NextIcon?: ReactNode;
  ExplanationIcon?: ReactNode;
}

export interface QuizRunnerProps {
  quiz: QuizOutput;
  initialAnswers?: Record<number, QuizAnswer>;
  initialSubmitted?: boolean;
  initialResult?: QuizEvaluationResult;
  grader?: QuizGrader;
  onClose?: () => void;
  onRetry?: () => void;
  onQuestionCorrect?: (correct: boolean, index: number) => void;
  onPassed?: (result: QuizEvaluationResult) => void;
  passThreshold?: number;
  theme?: QuizTheme;
  slots?: QuizSlots;
  className?: string;
  /** Accessible labels can be replaced for localization. */
  labels?: Partial<{
    start: string;
    view: string;
    close: string;
    submit: string;
    next: string;
    results: string;
    retry: string;
    practiceComplete: string;
  }>;
}

export const PASS_THRESHOLD = 70;
export const isAnswered = (question: QuizQuestion, answer: QuizAnswer) =>
  question.type === 'multi-choice'
    ? Array.isArray(answer) && answer.length > 0
    : typeof answer === 'string' && answer.trim().length > 0;

export function toQuizAnswerDto(question: QuizQuestion, answer: QuizAnswer) {
  return {
    type: question.type,
    question: question.question,
    correctIndex: question.correctIndex,
    correctIndices: question.correctIndices,
    expectedAnswer: question.expectedAnswer,
    answer: answer ?? null,
  };
}

function themeStyle(theme?: QuizTheme): CSSProperties | undefined {
  if (!theme) return undefined;
  const values: Record<string, string | undefined> = {
    '--nl-quiz-background': theme.background,
    '--nl-quiz-surface': theme.surface,
    '--nl-quiz-surface-alt': theme.surfaceAlt,
    '--nl-quiz-foreground': theme.foreground,
    '--nl-quiz-muted': theme.muted,
    '--nl-quiz-border': theme.border,
    '--nl-quiz-accent': theme.accent,
    '--nl-quiz-accent-foreground': theme.accentForeground,
    '--nl-quiz-success': theme.success,
    '--nl-quiz-danger': theme.danger,
    '--nl-quiz-warning': theme.warning,
    '--nl-quiz-radius': theme.radius,
    '--nl-quiz-font': theme.font,
    '--nl-quiz-max-width': theme.maxWidth,
  };
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value != null)) as CSSProperties;
}

function DefaultMarkdown({ value }: { value: string }) {
  return <Markdown value={value} inline />;
}

function DefaultButton({
  children,
  onClick,
  disabled,
  type = 'button',
  variant = 'primary',
  'aria-label': ariaLabel,
}: {
  children?: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  type?: 'button' | 'submit';
  variant?: 'primary' | 'secondary' | 'ghost';
  'aria-label'?: string;
}) {
  return (
    <button
      type={type}
      className={`nl-quiz-button nl-quiz-button-${variant}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
    >
      {children}
    </button>
  );
}

export function QuizRunner({
  quiz,
  initialAnswers,
  initialSubmitted = false,
  initialResult,
  grader,
  onClose,
  onRetry,
  onQuestionCorrect,
  onPassed,
  passThreshold = PASS_THRESHOLD,
  theme,
  slots,
  className,
  labels,
}: QuizRunnerProps) {
  const [answers, setAnswers] = useState<Record<number, QuizAnswer>>(initialAnswers ?? {});
  const [submitted, setSubmitted] = useState(initialSubmitted);
  const [open, setOpen] = useState(Boolean(onClose));
  const [result, setResult] = useState<QuizEvaluationResult | undefined>(initialResult);
  const [graded, setGraded] = useState<Record<number, boolean>>({});
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState<string>();
  const [currentIndex, setCurrentIndex] = useState(0);
  const restoreStarted = useRef(false);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [open]);

  useEffect(() => {
    if (!open || !submitted || result || restoreStarted.current) return;
    restoreStarted.current = true;
    void (async () => {
      setError(undefined);
      try {
        const restored = grader?.gradeQuiz
          ? await grader.gradeQuiz(answers)
          : undefined;
        if (restored) setResult(restored);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Something went wrong');
      }
    })();
  }, [open, submitted, result, grader, answers]);

  const close = onClose ?? (() => setOpen(false));
  const Button = slots?.Button ?? DefaultButton;
  const Markdown = slots?.Markdown ?? DefaultMarkdown;
  const text = {
    start: labels?.start ?? 'Start quiz',
    view: labels?.view ?? 'View quiz',
    close: labels?.close ?? 'Close quiz',
    submit: labels?.submit ?? 'Submit answer',
    next: labels?.next ?? 'Next',
    results: labels?.results ?? 'See results',
    retry: labels?.retry ?? 'Retry quiz',
    complete: labels?.practiceComplete ?? 'Practice complete',
  };

  const submitQuestion = async (index: number) => {
    if (!grader) {
      const question = quiz.questions[index];
      const correct =
        question.type === 'multi-choice'
          ? Array.isArray(answers[index]) &&
            JSON.stringify([...(answers[index] as number[])].sort()) ===
              JSON.stringify([...(question.correctIndices ?? [])].sort())
          : question.type === 'single-choice'
            ? Number(answers[index]) === question.correctIndex
            : typeof answers[index] === 'string' &&
              (answers[index] as string).trim().toLowerCase() ===
                (question.expectedAnswer ?? '').trim().toLowerCase();
      setGraded((prev) => ({ ...prev, [index]: correct }));
      onQuestionCorrect?.(correct, index);
      return;
    }
    setEvaluating(true);
    setError(undefined);
    try {
      const answer = await grader.gradeAnswer(index, answers[index]);
      setGraded((prev) => ({ ...prev, [index]: answer.correct }));
      onQuestionCorrect?.(answer.correct, index);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setEvaluating(false);
    }
  };

  const finish = async () => {
    const results = quiz.questions.map((_, index) => ({
      index,
      correct: graded[index] ?? false,
    }));
    const next = {
      results,
      correctCount: results.filter((item) => item.correct).length,
      totalGraded: results.length,
    };
    setResult(next);
    setSubmitted(true);
    setCurrentIndex(0);
    const percent = next.totalGraded
      ? Math.round((next.correctCount / next.totalGraded) * 100)
      : 100;
    if (percent >= passThreshold) onPassed?.(next);
    try {
      await grader?.finish?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    }
  };

  const retry = () => {
    grader?.reset?.();
    onRetry?.();
    setAnswers({});
    setGraded({});
    setResult(undefined);
    setSubmitted(false);
    setCurrentIndex(0);
    restoreStarted.current = false;
  };

  if (!open) {
    return (
      <section
        className={`nl-quiz-card ${className ?? ''}`}
        style={themeStyle(theme)}
        aria-label={quiz.title}
      >
        <span className="nl-quiz-card-icon">{slots?.CardIcon ?? '◆'}</span>
        <div className="nl-quiz-card-copy">
          <strong>{quiz.title}</strong>
          <span>{quiz.questions.length} question{quiz.questions.length === 1 ? '' : 's'}{submitted ? ' · Completed' : ''}</span>
        </div>
        <Button onClick={() => setOpen(true)}>{submitted ? text.view : text.start}</Button>
      </section>
    );
  }

  const question = quiz.questions[currentIndex];
  const isLast = currentIndex === quiz.questions.length - 1;
  if (!question) return null;

  return (
    <div className={`nl-quiz-fullscreen ${className ?? ''}`} style={themeStyle(theme)}>
      <header className="nl-quiz-header">
        <span>{submitted ? text.complete : `Question ${currentIndex + 1} of ${quiz.questions.length}`}</span>
        <Button onClick={close} variant="ghost" aria-label={text.close}>{slots?.CloseIcon ?? '×'}</Button>
      </header>
      {!submitted && (
        <div
          className="nl-quiz-progress"
          role="progressbar"
          aria-label="Quiz progress"
          aria-valuemin={0}
          aria-valuemax={quiz.questions.length}
          aria-valuenow={Object.keys(graded).length}
        >
          <span style={{ width: `${((currentIndex + 1) / quiz.questions.length) * 100}%` }} />
          <i style={{ width: `${(Object.keys(graded).length / quiz.questions.length) * 100}%` }} />
        </div>
      )}
      {submitted ? (
        <QuizResults
          quiz={quiz}
          answers={answers}
          result={result}
          passThreshold={passThreshold}
          onRetry={retry}
          onClose={close}
          slots={slots}
          labels={text}
          Markdown={Markdown}
          Button={Button}
          error={error}
        />
      ) : (
        <QuestionView
          key={currentIndex}
          question={question}
          answer={answers[currentIndex]}
          correct={graded[currentIndex]}
          answered={isAnswered(question, answers[currentIndex])}
          isLast={isLast}
          evaluating={evaluating}
          hasBack={currentIndex > 0}
          onAnswer={(value) => setAnswers((prev) => ({ ...prev, [currentIndex]: value }))}
          onSubmit={() => void submitQuestion(currentIndex)}
          onNext={() => isLast ? void finish() : setCurrentIndex((index) => index + 1)}
          onBack={() => setCurrentIndex((index) => Math.max(0, index - 1))}
          slots={slots}
          labels={text}
          Markdown={Markdown}
          Button={Button}
          error={error}
        />
      )}
    </div>
  );
}

export const Quiz = QuizRunner;

function QuestionView({
  question,
  answer,
  correct,
  answered,
  isLast,
  evaluating,
  hasBack,
  onAnswer,
  onSubmit,
  onNext,
  onBack,
  slots,
  labels,
  Markdown,
  Button,
  error,
}: {
  question: QuizQuestion;
  answer: QuizAnswer;
  correct: boolean | undefined;
  answered: boolean;
  isLast: boolean;
  evaluating: boolean;
  hasBack: boolean;
  onAnswer: (answer: QuizAnswer) => void;
  onSubmit: () => void;
  onNext: () => void;
  onBack: () => void;
  slots: QuizSlots | undefined;
  labels: Record<string, string>;
  Markdown: ComponentType<{ value: string }>;
  Button: ComponentType<any>;
  error?: string;
}) {
  const [explanationOpen, setExplanationOpen] = useState(false);
  const graded = correct !== undefined;
  const name = useId();

  return (
    <div className="nl-quiz-question">
      <main className="nl-quiz-question-main">
        {graded && (
          <p className={correct ? 'nl-quiz-correct' : 'nl-quiz-wrong'}>
            {correct ? 'Correct answer' : 'Incorrect answer'}
          </p>
        )}
        <h1 className="nl-quiz-question-title"><Markdown value={question.question} /></h1>
        {question.type === 'text-input' ? (
          graded ? (
            <div className="nl-quiz-text-result">
              <p><small>Your answer</small>{typeof answer === 'string' ? answer : '—'}</p>
              {!correct && question.expectedAnswer && (
                <p className="nl-quiz-correct"><small>Correct answer</small>{question.expectedAnswer}</p>
              )}
            </div>
          ) : slots?.Textarea ? (
            <slots.Textarea value={(answer as string) ?? ''} onChange={onAnswer} placeholder="Type your answer..." />
          ) : (
            <textarea
              className="nl-quiz-textarea"
              value={(answer as string) ?? ''}
              onChange={(event) => onAnswer(event.target.value)}
              placeholder="Type your answer..."
              rows={6}
            />
          )
        ) : graded ? (
          <ChoiceResults question={question} answer={answer} />
        ) : (
          <fieldset className="nl-quiz-options">
            <legend className="nl-sr-only">{question.question}</legend>
            {(question.options ?? []).map((option, index) => {
              if (!option) return null;
              const selected = question.type === 'multi-choice'
                ? ((answer as number[] | undefined) ?? []).includes(index)
                : answer === String(index);
              return (
                <label key={index} className={`nl-quiz-option ${selected ? 'nl-quiz-option-selected' : ''}`}>
                  <span className="nl-quiz-option-letter">{String.fromCharCode(65 + index)}</span>
                  <input
                    type={question.type === 'multi-choice' ? 'checkbox' : 'radio'}
                    name={name}
                    checked={selected}
                    onChange={() => {
                      if (question.type === 'multi-choice') {
                        const current = (answer as number[] | undefined) ?? [];
                        onAnswer(current.includes(index) ? current.filter((value) => value !== index) : [...current, index]);
                      } else {
                        onAnswer(String(index));
                      }
                    }}
                  />
                  <span><Markdown value={option} /></span>
                </label>
              );
            })}
          </fieldset>
        )}
        {graded && question.theory && (
          <div className="nl-quiz-explanation">
            <button type="button" aria-expanded={explanationOpen} onClick={() => setExplanationOpen((open) => !open)}>
              {slots?.ExplanationIcon}{' '}View explanation
            </button>
            {explanationOpen && <div><Markdown value={question.theory} /></div>}
          </div>
        )}
        {error && <p className="nl-quiz-error" role="alert">{error}</p>}
      </main>
      <footer className="nl-quiz-footer">
        <div className="nl-quiz-footer-status">
          {graded ? (correct ? 'Nice work.' : 'The correct answer is highlighted.') : 'Practice at your own pace. Explanations appear after you submit.'}
        </div>
        <div className="nl-quiz-actions">
          {hasBack && <Button onClick={onBack} disabled={evaluating} variant="secondary">← {slots?.BackIcon}</Button>}
          {graded ? (
            <Button onClick={onNext}>{isLast ? labels.results : labels.next} {slots?.NextIcon}</Button>
          ) : answered ? (
            <Button onClick={onSubmit} disabled={evaluating}>{evaluating ? 'Evaluating...' : labels.submit}</Button>
          ) : null}
        </div>
      </footer>
    </div>
  );
}

function ChoiceResults({ question, answer }: { question: QuizQuestion; answer: QuizAnswer }) {
  const selected =
    question.type === 'multi-choice'
      ? new Set((answer as number[] | undefined) ?? [])
      : new Set(typeof answer === 'string' && answer !== '' ? [Number(answer)] : []);
  const correct = new Set(
    question.type === 'multi-choice'
      ? (question.correctIndices ?? [])
      : question.correctIndex != null ? [question.correctIndex] : [],
  );
  return (
    <div className="nl-quiz-options">
      {(question.options ?? []).map((option, index) => {
        if (!option) return null;
        const tone = correct.has(index) ? 'correct' : selected.has(index) ? 'wrong' : 'muted';
        return (
          <div key={index} className={`nl-quiz-option nl-quiz-option-${tone}`}>
            <span className="nl-quiz-option-letter">{String.fromCharCode(65 + index)}</span>
            <span className="nl-quiz-result-mark" aria-hidden="true">{tone === 'correct' ? '✓' : tone === 'wrong' ? '×' : ''}</span>
            <span>{option}</span>
          </div>
        );
      })}
    </div>
  );
}

function QuizResults({
  quiz,
  answers,
  result,
  passThreshold,
  onRetry,
  onClose,
  slots,
  labels,
  Markdown,
  Button,
  error,
}: {
  quiz: QuizOutput;
  answers: Record<number, QuizAnswer>;
  result?: QuizEvaluationResult;
  passThreshold: number;
  onRetry: () => void;
  onClose: () => void;
  slots?: QuizSlots;
  labels: Record<string, string>;
  Markdown: ComponentType<{ value: string }>;
  Button: ComponentType<any>;
  error?: string;
}) {
  if (!result) return <main className="nl-quiz-results"><p>{error ? `Couldn't evaluate answers: ${error}` : 'Evaluating your answers...'}</p></main>;
  const percent = result.totalGraded
    ? Math.round((result.correctCount / result.totalGraded) * 100)
    : 100;
  const passed = percent >= passThreshold;
  const correctness = new Map(result.results.map((item) => [item.index, item.correct]));
  return (
    <main className="nl-quiz-results">
      <section className={`nl-quiz-score ${passed ? 'nl-quiz-score-passed' : ''}`}>
        {passed ? slots?.PassIllustration : slots?.FailIllustration}
        <div>
          <h1>{passed ? 'Congratulations, you passed!' : "You didn't pass this time."}</h1>
          <p>{percent}% · {result.correctCount} correct · {result.totalGraded - result.correctCount} incorrect</p>
          <small>Pass threshold: {passThreshold}%</small>
        </div>
      </section>
      <p className="nl-quiz-review-label">Review your answers</p>
      <div className="nl-quiz-review">
        {quiz.questions.map((question, index) => (
          <article key={index} className="nl-quiz-review-item">
            <strong>Question {index + 1}</strong>
            <h2><Markdown value={question.question} /></h2>
            {question.type === 'text-input' ? (
              <>
                <p>Your answer: {typeof answers[index] === 'string' ? answers[index] : '—'}</p>
                {correctness.get(index) === false && question.expectedAnswer && (
                  <p>Correct answer: {question.expectedAnswer}</p>
                )}
              </>
            ) : (
              <ChoiceResults question={question} answer={answers[index]} />
            )}
            {question.theory && (
              <details>
                <summary>{question.theoryTitle ? `Explanation: ${question.theoryTitle}` : 'Explanation'}</summary>
                <Markdown value={question.theory} />
              </details>
            )}
          </article>
        ))}
      </div>
      <div className="nl-quiz-results-actions">
        <Button onClick={onRetry} variant="secondary">{labels.retry}</Button>
        <Button onClick={onClose}>Close</Button>
      </div>
    </main>
  );
}
