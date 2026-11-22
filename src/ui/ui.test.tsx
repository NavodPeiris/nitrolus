// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as z from 'zod';
import { askTools, builtinUi, dataTableSchema, planSchema } from '../builtins/index.js';
import { createManifest } from '../core/manifest.js';
import { defineTool } from '../core/tool.js';
import { createToolRegistry, type ToolPartLike } from '../react/registry.js';
import { builtinRenderers, formatValue } from './index.js';

afterEach(cleanup);

const tools = [
  askTools.optionList({ name: 'ask-format', description: 'Ask which format' }),
  askTools.textPrompt({ name: 'ask-name', description: 'Ask for a name' }),
  askTools.approval({ name: 'confirm-delete', description: 'Confirm a delete' }),
  askTools.questionFlow({ name: 'onboarding', description: 'Onboarding questions' }),
  defineTool({
    name: 'study-plan',
    description: 'Builds a plan',
    input: z.object({ goal: z.string() }),
    output: planSchema,
    execute: async () => ({ title: 'x', todos: [{ id: '1', label: 'a', status: 'pending' as const }] }),
    ui: builtinUi('plan'),
  }),
  defineTool({
    name: 'run-query',
    description: 'Runs SQL',
    input: z.object({ sql: z.string() }),
    output: z.object({ table: dataTableSchema }),
    execute: async () => ({ table: { columns: [{ key: 'a', label: 'A' }], rows: [] } }),
    ui: builtinUi('data-table', { from: 'output.table' }),
  }),
];
const manifest = createManifest(tools);
const { ToolPart } = createToolRegistry(manifest, {}, { builtins: builtinRenderers });
const show = (part: ToolPartLike, onAnswer = vi.fn()) => {
  render(<ToolPart part={part} onAnswer={onAnswer} />);
  return onAnswer;
};

describe('askTools', () => {
  it('defines human tools shown by a built-in, with no client code', () => {
    expect(tools[0].execution).toBe('human');
    expect(manifest.tools[0].ui).toEqual({ kind: 'builtin', component: 'option-list' });
    expect(manifest.tools[5].ui).toEqual({ kind: 'builtin', component: 'data-table', from: 'output.table' });
  });
});

describe('option list', () => {
  const input = {
    question: 'Which format?',
    options: [
      { id: 'pdf', label: 'PDF' },
      { id: 'docx', label: 'Word', description: 'Editable' },
    ],
  };

  it('answers with the chosen option, then shows it as a receipt', () => {
    const onAnswer = show({ type: 'tool-ask-format', toolCallId: 'q1', state: 'input-available', input });
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByLabelText(/Word/));
    fireEvent.click(confirm);
    expect(onAnswer).toHaveBeenCalledWith('q1', { selected: ['docx'] });
    cleanup();
    show({ type: 'tool-ask-format', toolCallId: 'q1', state: 'output-available', input, output: { selected: ['docx'] } });
    expect(screen.getByRole('status').textContent).toBe('Word');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('caps a multi-select at its maximum', () => {
    show({
      type: 'tool-ask-format',
      toolCallId: 'q2',
      state: 'input-available',
      input: { ...input, options: [...input.options, { id: 'md', label: 'Markdown' }], selectionMode: 'multi', maxSelections: 2 },
    });
    fireEvent.click(screen.getByLabelText('PDF'));
    fireEvent.click(screen.getByLabelText(/Word/));
    expect(screen.getByLabelText('Markdown')).toHaveProperty('disabled', true);
  });

  it('shows a placeholder while the model is still writing the question', () => {
    const { container } = render(
      <ToolPart part={{ type: 'tool-ask-format', toolCallId: 'q3', state: 'input-streaming', input: { question: 'Wh' } }} />,
    );
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });
});

describe('text prompt, approval and question flow', () => {
  it('sends a written answer', () => {
    const onAnswer = show({ type: 'tool-ask-name', toolCallId: 't1', state: 'input-available', input: { question: 'Name the note?' } });
    fireEvent.change(screen.getByLabelText('Name the note?'), { target: { value: ' Joins ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onAnswer).toHaveBeenCalledWith('t1', { text: 'Joins' });
  });

  it('approves or denies, and shows the decision afterwards', () => {
    const input = { title: 'Delete 3 notes', variant: 'destructive', metadata: [{ key: 'Notes', value: '3' }], confirmLabel: 'Delete' };
    const onAnswer = show({ type: 'tool-confirm-delete', toolCallId: 'a1', state: 'input-available', input });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onAnswer).toHaveBeenCalledWith('a1', { decision: 'approved' });
    cleanup();
    show({ type: 'tool-confirm-delete', toolCallId: 'a1', state: 'output-available', input, output: { decision: 'denied' } });
    expect(screen.getByRole('status').textContent).toBe('Denied');
  });

  it('walks through steps and answers once at the end', () => {
    const onAnswer = show({
      type: 'tool-onboarding',
      toolCallId: 'f1',
      state: 'input-available',
      input: {
        steps: [
          { id: 'level', title: 'Your level?', options: [{ id: 'new', label: 'New' }, { id: 'pro', label: 'Pro' }] },
          { id: 'goal', title: 'Your goal?', options: [{ id: 'job', label: 'Job' }, { id: 'fun', label: 'Fun' }] },
        ],
      },
    });
    expect(screen.getByText('Question 1 of 2')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Pro'));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByLabelText('Job'));
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(onAnswer).toHaveBeenCalledWith('f1', { answers: { level: ['pro'], goal: ['job'] } });
  });
});

describe('information built-ins', () => {
  it('shows a plan from the tool output, with progress', () => {
    show({
      type: 'tool-study-plan',
      toolCallId: 'p1',
      state: 'output-available',
      output: {
        title: 'Learn joins',
        todos: [
          { id: '1', label: 'Inner joins', status: 'completed' },
          { id: '2', label: 'Outer joins', status: 'in-progress', href: '/lessons/outer' },
        ],
      },
    });
    expect(screen.getByText('1 of 2 done')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Outer joins' }).getAttribute('href')).toBe('/lessons/outer');
  });

  it('reads props from a nested path, formats and sorts the table', () => {
    show({
      type: 'tool-run-query',
      toolCallId: 'r1',
      state: 'output-available',
      output: {
        table: {
          columns: [
            { key: 'city', label: 'City' },
            { key: 'revenue', label: 'Revenue', format: { kind: 'currency', currency: 'USD', decimals: 0 } },
          ],
          rows: [
            { city: 'Oslo', revenue: 900 },
            { city: 'Lima', revenue: 1200 },
            { city: 'Pune', revenue: null },
          ],
          maxRows: 2,
        },
      },
    });
    const cells = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent);
    expect(cells()).toEqual(['Oslo', 'Lima']);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 3 rows' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revenue' }));
    expect(cells()).toEqual(['Oslo', 'Lima', 'Pune']);
    fireEvent.click(screen.getByRole('button', { name: 'Revenue' }));
    expect(cells()).toEqual(['Lima', 'Oslo', 'Pune']);
    expect(screen.getByText('$1,200')).toBeTruthy();
  });

  it('waits while the tool runs, and says so plainly when it failed or returned bad data', () => {
    const { container } = render(<ToolPart part={{ type: 'tool-study-plan', toolCallId: 'p2', state: 'input-available', input: { goal: 'x' } }} />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    cleanup();
    show({ type: 'tool-study-plan', toolCallId: 'p3', state: 'output-error', errorText: 'Search is down' });
    expect(screen.getByRole('note').textContent).toBe('Search is down');
    cleanup();
    show({ type: 'tool-study-plan', toolCallId: 'p4', state: 'output-available', output: { title: 'x', todos: [] } });
    expect(screen.getByRole('note').textContent).toMatch(/couldn't be shown/);
  });
});

describe('formatValue', () => {
  it('formats by kind and shows missing values as a dash', () => {
    expect(formatValue(0.425, { kind: 'percent', decimals: 1 }, 'en-US')).toBe('42.5%');
    expect(formatValue(42, { kind: 'percent', basis: 'unit' }, 'en-US')).toBe('42%');
    expect(formatValue(1500, { kind: 'number', compact: true }, 'en-US')).toBe('1.5K');
    expect(formatValue(3, { kind: 'number', unit: 'min' }, 'en-US')).toBe('3 min');
    expect(formatValue(null)).toBe('—');
    expect(formatValue(true)).toBe('Yes');
  });
});
