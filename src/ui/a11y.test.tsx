// @vitest-environment jsdom
import axe from 'axe-core';
import { cleanup, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '../client/resolver.js';
import {
  ActivityGroup,
  ActivityLine,
  ApprovalCard,
  Chart,
  Citations,
  CodeDiff,
  DataTable,
  ImageGallery,
  LinkList,
  OptionList,
  Plan,
  QuestionFlow,
  Stats,
  TextPrompt,
  ToolApproval,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  MultiChoiceQuestion,
  ResourceCard,
  ResultTable,
  SingleChoiceQuestion,
  StageReferenceCard,
  StatusLine,
  StepsGroup,
  TextQuestion,
} from './index.js';

const Dot = ({ className }: { className?: string }) => <svg className={className} aria-hidden="true" />;
const OPTIONS = [
  { value: 'a', label: 'Joins' },
  { value: 'b', label: 'Window functions' },
];

afterEach(cleanup);

const call = (overrides: Partial<ToolCall> = {}): ToolCall => ({
  name: 'send-email',
  toolCallId: 'c1',
  status: 'awaiting-approval',
  input: { to: 'team@example.com', subject: 'Notes' } as never,
  output: undefined,
  errorText: undefined,
  label: undefined,
  answer: undefined,
  approve: () => undefined,
  ...overrides,
});

const cases: [string, ReactElement][] = [
  ['OptionList', <OptionList question="Which format?" selectionMode="single" options={[{ id: 'pdf', label: 'PDF' }, { id: 'csv', label: 'CSV', description: 'Spreadsheet' }]} onConfirm={() => undefined} />],
  ['OptionList receipt', <OptionList question="Which format?" selectionMode="multi" options={[{ id: 'pdf', label: 'PDF' }]} selected={['pdf']} />],
  ['TextPrompt', <TextPrompt question="What should we call it?" placeholder="A name" onSubmit={() => undefined} />],
  ['ApprovalCard', <ApprovalCard title="Delete 3 notes" variant="destructive" metadata={[{ key: 'Notes', value: '3' }]} onDecide={() => undefined} />],
  [
    'QuestionFlow',
    <QuestionFlow
      title="Set up"
      steps={[
        { id: 'goal', title: 'Your goal?', selectionMode: 'single', options: [{ id: 'job', label: 'A job' }] },
        { id: 'time', title: 'Time per week?', selectionMode: 'multi', options: [{ id: '5', label: '5 hours' }] },
      ]}
      onComplete={() => undefined}
    />,
  ],
  ['Plan', <Plan title="Study plan" todos={[{ id: '1', label: 'Basics', status: 'completed' }, { id: '2', label: 'Joins', status: 'in-progress', href: '/joins' }]} />],
  ['LinkList', <LinkList title="Lessons" items={[{ href: 'https://example.com/a', title: 'Joins', image: '/a.png', meta: 'Lesson · 12 min' }]} />],
  ['DataTable', <DataTable caption="Results" columns={[{ key: 'name', label: 'Name' }, { key: 'score', label: 'Score', format: { kind: 'number' } }]} rows={[{ name: 'Ada', score: 9 }]} />],
  ['Stats', <Stats title="This week" stats={[{ key: 'm', label: 'Minutes', value: 120, diff: { value: 10 } }]} />],
  ['Chart', <Chart title="Minutes" kind="bar" data={[{ label: 'Mon', value: 3 }, { label: 'Tue', value: 5 }]} />],
  ['Citations', <Citations items={[{ id: '1', title: 'Docs', href: 'https://example.com', quote: 'A join combines rows.' }]} />],
  ['CodeDiff', <CodeDiff filename="q.sql" before={'select *'} after={'select id'} />],
  ['ImageGallery', <ImageGallery title="Diagrams" images={[{ src: '/a.png', alt: 'Schema', caption: 'Tables' }]} />],
  ['ToolApproval', <ToolApproval call={call()} />],
  ['ActivityLine', <ActivityLine call={call({ status: 'running', label: 'Searching joins', approve: undefined })} />],
  ['StatusLine', <StatusLine icon={Dot} label="Searching lessons" pending />],
  [
    'StepsGroup',
    <StepsGroup
      entries={[{ idx: 0, part: 'a' }, { idx: 1, part: 'b' }]}
      keyOf={(entry) => String(entry.idx)}
      isRunning={() => false}
      renderLine={(entry) => <StatusLine icon={Dot} label={`Step ${entry.part}`} />}
    />,
  ],
  [
    'Card',
    <Card linked>
      <CardBody>
        <CardHeader label="Lesson" tone="brand" context="SQL basics" />
        <CardTitle href="https://example.com/joins">Joins</CardTitle>
      </CardBody>
    </Card>,
  ],
  [
    'ResourceCard',
    <ResourceCard
      title="Joins"
      href="https://example.com/joins"
      kind={{ label: 'Lesson', icon: Dot }}
      context="SQL basics"
      reason="Covers outer joins · Short"
      completedLabel="Completed"
      topics={['joins']}
    />,
  ],
  ['StageReferenceCard', <StageReferenceCard icon={Dot} tone="info" title="Walkthrough" detail="5 steps" isOpen={false} onOpen={() => undefined} />],
  [
    'ResultTable',
    <ResultTable
      table={{
        title: 'Scores',
        columns: [{ label: 'Name' }, { label: 'Score', type: 'number' }, { label: 'Status', type: 'badge' }],
        rows: [{ cells: [{ value: 'Ada' }, { value: 9 }, { value: 'Passed', tone: 'success' }] }],
      }}
    />,
  ],
  ['SingleChoiceQuestion', <SingleChoiceQuestion question="Which topic?" options={OPTIONS} index={1} total={2} onAnswer={() => undefined} onSkip={() => undefined} />],
  ['MultiChoiceQuestion', <MultiChoiceQuestion question="Which topics?" options={OPTIONS} index={2} total={2} onAnswer={() => undefined} onSkip={() => undefined} />],
  ['TextQuestion', <TextQuestion question="What do you want to learn?" index={1} total={1} onAnswer={() => undefined} onSkip={() => undefined} />],
];

describe('built-in UIs pass axe', () => {
  it.each(cases)('%s', async (_, element) => {
    const { container } = render(<main>{element}</main>);
    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`)).toEqual([]);
  });

  it('ActivityGroup', async () => {
    const { container } = render(
      <main>
        <ActivityGroup calls={[call({ status: 'done', label: 'Searched', approve: undefined }), call({ status: 'running', label: 'Reading', approve: undefined })]}>
          <ActivityLine call={call({ status: 'done', label: 'Searched', approve: undefined })} />
          <ActivityLine call={call({ status: 'running', label: 'Reading', approve: undefined })} />
        </ActivityGroup>
      </main>,
    );
    const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });
});
