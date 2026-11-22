// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MultiChoiceQuestion, SingleChoiceQuestion, TextQuestion, optionLetter } from './questions.js';

afterEach(cleanup);

const OPTIONS = [
  { value: 'sql', label: 'SQL joins' },
  { value: 'py', label: 'Python pandas' },
  { value: 'both', label: 'Both' },
];

describe('single choice', () => {
  it('answers with the option picked, then stays read-only', () => {
    const onAnswer = vi.fn();
    render(
      <SingleChoiceQuestion
        question="Which direction?"
        options={OPTIONS}
        index={1}
        total={1}
        onAnswer={onAnswer}
        onSkip={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('radio', { name: /Python pandas/ }));
    fireEvent.click(screen.getByRole('radio', { name: /SQL joins/ }));

    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith('py');
    expect(
      screen
        .getByRole('radio', { name: /Python pandas/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.getByText('Answered')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
  });

  it('says it was skipped', () => {
    render(
      <SingleChoiceQuestion
        question="Which direction?"
        options={OPTIONS}
        index={2}
        total={3}
        selectedValue={null}
        onAnswer={vi.fn()}
        onSkip={vi.fn()}
      />,
    );

    expect(screen.getByText('Skipped')).toBeTruthy();
    expect(screen.getByText('2/3')).toBeTruthy();
  });
});

describe('multiple choice', () => {
  it('toggles options and submits the ones picked', () => {
    const onAnswer = vi.fn();
    render(
      <MultiChoiceQuestion
        question="Which topics?"
        options={OPTIONS}
        index={1}
        total={1}
        onAnswer={onAnswer}
        onSkip={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: /SQL joins/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Both/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /SQL joins/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit (1)' }));

    expect(onAnswer).toHaveBeenCalledWith(['both']);
  });
});

describe('text answer', () => {
  it('sends on Enter, and Shift+Enter does not', () => {
    const onAnswer = vi.fn();
    render(
      <TextQuestion
        question="What should the note say?"
        index={1}
        total={1}
        onAnswer={onAnswer}
        onSkip={vi.fn()}
      />,
    );
    const box = screen.getByRole('textbox', {
      name: 'What should the note say?',
    });

    fireEvent.change(box, { target: { value: '  joins recap  ' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(onAnswer).not.toHaveBeenCalled();

    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onAnswer).toHaveBeenCalledWith('joins recap');
  });
});

describe('optionLetter', () => {
  it('runs A to Z, then AA', () => {
    expect([0, 1, 25, 26, 27].map(optionLetter)).toEqual([
      'A',
      'B',
      'Z',
      'AA',
      'AB',
    ]);
  });
});
