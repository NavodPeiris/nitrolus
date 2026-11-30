import { useHumanInTheLoop, useRenderTool } from '@copilotkit/react-core/v2';
import type { ReactElement } from 'react';
import * as z from 'zod';
import {
  ArtifactCard,
  Chart,
  CodeDiff,
  DataTable,
  LinkList,
  Pending,
  Plan,
  Stats,
  type ChartProps,
  type CodeDiffProps,
  type DataTableProps,
  type LinkListProps,
  type PageOutput,
  type PlanProps,
  type StatsProps,
} from './cards';
import { WalkthroughCard, type Walkthrough } from './walkthrough';
import { MultiChoiceQuestion, OptionList, QuestionFlow, SingleChoiceQuestion, TextQuestion } from './questions';

/** A tool result as CopilotKit hands it over (a JSON string), parsed. */
export function parseResult(result: string | undefined): unknown {
  if (result === undefined) return undefined;
  try {
    return JSON.parse(result);
  } catch {
    return result;
  }
}

/** A tool's card, from its output. */
const CARDS: Record<string, (output: any, toolCallId: string) => ReactElement | null> = {
  'sample-rows': (output: DataTableProps) => <DataTable {...output} />,
  'run-query': (output: DataTableProps) => <DataTable {...output} />,
  'fix-query': (output: CodeDiffProps) => <CodeDiff {...output} />,
  'chart-query': (output: ChartProps) => <Chart {...output} />,
  'query-order': (output: PlanProps) => <Plan {...output} />,
  'study-plan': (output: PlanProps) => <Plan {...output} />,
  'find-reading': (output: LinkListProps) => <LinkList {...output} />,
  'show-progress': (output: StatsProps) => <Stats {...output} />,
  'code-walkthrough': (output: { success: boolean } & Walkthrough, id) => (output.success ? <WalkthroughCard id={id} walkthrough={output} /> : null),
  'create-artifact': (output: PageOutput) => <ArtifactCard output={output} />,
  'revise-artifact': (output: PageOutput) => <ArtifactCard output={output} />,
};
const CARD_NAMES = Object.keys(CARDS);

const anyArgs = z.record(z.string(), z.unknown());

/** One server tool's card, registered with CopilotKit (`useRenderTool`). */
function useCard(name: string) {
  useRenderTool(
    {
      name,
      parameters: anyArgs,
      render: ({ status, result, toolCallId }) => {
        if (status !== 'complete') return <Pending kind={name} />;
        const output = parseResult(result);
        return output && typeof output === 'object' ? CARDS[name]!(output, toolCallId) : null;
      },
    },
    [name],
  );
}

// ── The question tools: frontend tools that wait for the learner ─────────

const choiceOption = z.object({ id: z.string().min(1), label: z.string().min(1), description: z.string().optional() });
const questionOption = z.object({ value: z.string().describe('Stable identifier for this option'), label: z.string().describe('Text shown to the user') });
const position = {
  index: z.number().int().min(1).describe('1-based position of this question within its sequence'),
  total: z.number().int().min(1).describe('Total number of questions in the sequence'),
};
const optionList = z.object({
  question: z.string().min(1).describe('What to ask, in one sentence'),
  options: z.array(choiceOption).min(2),
  selectionMode: z.enum(['single', 'multi']).default('single'),
  confirmLabel: z.string().optional(),
});
const questionFlow = z.object({
  title: z.string().optional(),
  steps: z
    .array(z.object({ id: z.string().min(1), title: z.string().min(1), description: z.string().optional(), options: z.array(choiceOption).min(2), selectionMode: z.enum(['single', 'multi']).default('single') }))
    .min(1),
});
const choiceQuestion = z.object({ question: z.string().describe('The question text'), options: z.array(questionOption).min(2).describe('The selectable options'), ...position });
const textQuestion = z.object({
  question: z.string().describe('The question text'),
  ...position,
  placeholder: z.string().optional().describe('Optional placeholder text shown in the answer field'),
});

/** The panel's tool UIs: a card per server tool, and the five question
 * tools (their definitions go to the agent with each run). */
export function useTutorTools() {
  for (const name of CARD_NAMES) useCard(name); // a fixed list: same hooks every render

  useHumanInTheLoop({
    name: 'ask-level',
    description: "Ask the learner how much SQL they know, when it isn't clear yet and it matters for the answer.",
    parameters: optionList,
    render: ({ args, status, respond, result }) => {
      const parsed = optionList.safeParse(args);
      if (!parsed.success) return <Pending kind="option-list" />;
      const answer = parseResult(result) as { selected?: string[] } | undefined;
      return <OptionList {...parsed.data} selected={status === 'complete' ? (answer?.selected ?? []) : undefined} onConfirm={respond && ((selected) => void respond({ selected }))} />;
    },
  });

  useHumanInTheLoop({
    name: 'quiz',
    description:
      'Quiz the learner on the current lesson: 2 to 4 multiple-choice questions about the orders and customers tables, ' +
      'one step each, with a single right option. When the answers come back, say which were right and why, briefly.',
    parameters: questionFlow,
    render: ({ args, status, respond, result }) => {
      const parsed = questionFlow.safeParse(args);
      if (!parsed.success) return <Pending kind="question-flow" />;
      const answer = parseResult(result) as { answers?: Record<string, string[]> } | undefined;
      return <QuestionFlow {...parsed.data} answers={status === 'complete' ? (answer?.answers ?? {}) : undefined} onComplete={respond && ((answers) => void respond({ answers }))} />;
    },
  });

  useHumanInTheLoop({
    name: 'single-choice-question',
    description:
      'Asks the user a single-choice question and waits for their answer. Use this any time you need the user to pick exactly one option from a short list.',
    parameters: choiceQuestion,
    render: ({ args, status, respond, result }) => {
      const parsed = choiceQuestion.safeParse(args);
      if (!parsed.success) return <Pending kind="single-choice" />;
      const answer = parseResult(result) as { value?: string | null } | undefined;
      return <SingleChoiceQuestion {...parsed.data} answer={status === 'complete' ? (answer?.value ?? null) : undefined} onAnswer={respond && ((value) => void respond(value))} />;
    },
  });

  useHumanInTheLoop({
    name: 'multi-choice-question',
    description:
      'Asks the user a multi-choice question and waits for their answer. Use this any time you need the user to pick one or more options from a short list.',
    parameters: choiceQuestion,
    render: ({ args, status, respond, result }) => {
      const parsed = choiceQuestion.safeParse(args);
      if (!parsed.success) return <Pending kind="multi-choice" />;
      const answer = parseResult(result) as { values?: string[] | null } | undefined;
      return <MultiChoiceQuestion {...parsed.data} answer={status === 'complete' ? (answer?.values ?? null) : undefined} onAnswer={respond && ((value) => void respond(value))} />;
    },
  });

  useHumanInTheLoop({
    name: 'text-input-question',
    description: 'Asks the user a free-text question and waits for their answer. Use this when the answer does not fit a short multiple-choice list.',
    parameters: textQuestion,
    render: ({ args, status, respond, result }) => {
      const parsed = textQuestion.safeParse(args);
      if (!parsed.success) return <Pending kind="text-input" />;
      const answer = parseResult(result) as { text?: string | null } | undefined;
      return <TextQuestion {...parsed.data} answer={status === 'complete' ? (answer?.text ?? null) : undefined} onAnswer={respond && ((value) => void respond(value))} />;
    },
  });
}
