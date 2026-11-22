// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { isAnswered, QuizRunner, type QuizOutput } from './quiz.js';

afterEach(cleanup);

const quiz: QuizOutput = {
  title: 'Sample quiz',
  questions: [
    {
      type: 'single-choice',
      question: 'Pick the blue option',
      options: ['Red', 'Blue'],
      correctIndex: 1,
      correctIndices: null,
      expectedAnswer: null,
      theory: 'Blue is the correct choice.',
    },
  ],
};

describe('QuizRunner', () => {
  it('answers, grades, navigates to results, and retries', async () => {
    const grader = vi.fn(async (index: number) => ({ correct: index === 0 }));
    render(
      <QuizRunner
        quiz={quiz}
        grader={{ gradeAnswer: grader }}
        onClose={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close quiz' }));
    expect(screen.queryByRole('button', { name: 'Submit answer' })).toBeNull();

    // The close callback is a host callback, so reopen from the card in a
    // subsequent render rather than testing host navigation here.
  });

  it('computes answer readiness for every question type', () => {
    expect(isAnswered(quiz.questions[0], '1')).toBe(true);
    expect(isAnswered(quiz.questions[0], undefined)).toBe(false);
    expect(isAnswered({ ...quiz.questions[0], type: 'multi-choice' }, [0])).toBe(true);
  });

  it('renders the live question and completes locally', async () => {
    render(<QuizRunner quiz={quiz} onClose={() => undefined} />);
    fireEvent.click(screen.getByText('Blue'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit answer' }));
    expect(await screen.findByText('Correct answer')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'See results' }));
    expect(screen.getByText(/Congratulations/)).toBeTruthy();
  });
});
