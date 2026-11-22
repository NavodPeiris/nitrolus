// @vitest-environment jsdom
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import * as z from 'zod';
import { renderTool } from '../builtins/tools.js';
import { createManifest } from '../core/manifest.js';
import { defineTool } from '../core/tool.js';
import { componentRenderer } from '../react/components.js';
import { createToolRegistry } from '../react/registry.js';
import { checkManifests } from './check.js';
import { extractComponents } from './components.js';

afterEach(cleanup);

const source = `
import type { ReactNode } from 'react';

type Level = 'basic' | 'advanced';
export interface RoadmapStep {
  /** The lesson to take */
  lessonId: string;
  minutes: number;
  level?: Level;
}

/** @nitrolus.render A step-by-step learning roadmap */
export function RoadmapCard(props: { title: string; steps: RoadmapStep[]; done?: boolean; onOpen?: () => void; children?: ReactNode }) {
  return null;
}

/** A score badge.
 * @render */
export const ScoreBadge = ({ score }: { score: number }) => null;

export function NotForTheModel(props: { x: string }) {
  return null;
}
`;

describe('extractComponents', () => {
  it('turns tagged components into JSON Schema, leaving out callbacks and React nodes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nitrolus-'));
    const file = join(dir, 'components.tsx');
    writeFileSync(file, source);
    const catalog = extractComponents(ts, [file]);
    expect(Object.keys(catalog.components)).toEqual(['RoadmapCard', 'ScoreBadge']);
    const roadmap = catalog.components.RoadmapCard;
    expect(roadmap.description).toBe('A step-by-step learning roadmap');
    expect(roadmap.props).toEqual({
      type: 'object',
      properties: {
        title: { type: 'string' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              lessonId: { type: 'string', description: 'The lesson to take' },
              minutes: { type: 'number' },
              level: { type: 'string', enum: ['basic', 'advanced'] },
            },
            required: ['lessonId', 'minutes'],
            additionalProperties: false,
          },
        },
        done: { type: 'boolean' },
      },
      required: ['title', 'steps'],
      additionalProperties: false,
    });
    expect(catalog.components.ScoreBadge.description).toBe('A score badge.');
  });
});

const catalog = {
  version: 1 as const,
  components: {
    RoadmapCard: {
      description: 'A roadmap',
      props: {
        type: 'object',
        properties: { title: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } } },
        required: ['title', 'steps'],
        additionalProperties: false,
      },
    },
    ScoreBadge: { props: { type: 'object', properties: { score: { type: 'number' } }, required: ['score'] } },
  },
};

describe('renderTool and componentRenderer', () => {
  const show = renderTool({ catalog });
  const RoadmapCard = ({ title, steps }: { title?: string; steps?: string[] }) => (
    <section aria-label={title ?? 'roadmap'}>{(steps ?? []).join(' → ')}</section>
  );
  const { ToolPart } = createToolRegistry(createManifest([show]), {}, {
    builtins: { render: componentRenderer({ RoadmapCard }, { streaming: ['RoadmapCard'] }) },
  });

  it('checks props against the catalog on the server', () => {
    expect(show.input.safeParse({ component: 'RoadmapCard', props: { title: 'SQL', steps: ['a'] } }).success).toBe(true);
    expect(show.input.safeParse({ component: 'RoadmapCard', props: { title: 'SQL' } }).success).toBe(false);
    expect(show.input.safeParse({ component: 'Unknown', props: {} }).success).toBe(false);
  });

  it('renders streaming props for components that allow it, and a placeholder or note otherwise', () => {
    const part = (state: string, input: unknown) => ({ type: 'tool-render', toolCallId: 'r1', state, input });
    const { rerender, container } = render(<ToolPart part={part('input-streaming', { component: 'RoadmapCard', props: { title: 'SQL', steps: ['Basics'] } })} />);
    expect(screen.getByLabelText('SQL').textContent).toBe('Basics');
    rerender(<ToolPart part={part('input-available', { component: 'RoadmapCard', props: { title: 'SQL', steps: ['Basics', 'Joins'] } })} />);
    expect(screen.getByLabelText('SQL').textContent).toBe('Basics → Joins');
    rerender(<ToolPart part={part('input-streaming', { component: 'ScoreBadge', props: {} })} />);
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    rerender(<ToolPart part={part('input-available', { component: 'ScoreBadge', props: { score: 3 } })} />);
    expect(screen.getByRole('note').textContent).toContain('ScoreBadge');
  });
});

describe('checkManifests', () => {
  const quiz = (output: z.ZodType, answer: z.ZodType, extra = {}) =>
    createManifest([
      defineTool({ name: 'quiz', description: 'x', input: z.object({ topic: z.string() }), output, execute: async () => ({}) as never, ...extra }),
      defineTool({ name: 'ask', description: 'x', input: z.object({ q: z.string() }), output: answer }),
    ]);

  it('finds removed fields, type changes and new required answers, and passes compatible changes', () => {
    const before = quiz(
      z.object({ question: z.string(), options: z.array(z.string()), level: z.enum(['a', 'b']) }),
      z.object({ text: z.string() }),
    );
    const compatible = quiz(
      z.object({ question: z.string(), options: z.array(z.string()), level: z.enum(['a', 'b']), hint: z.string().optional() }),
      z.object({ text: z.string(), note: z.string().optional() }),
    );
    expect(checkManifests(before, compatible).filter((i) => i.level === 'breaking')).toEqual([]);

    const broken = quiz(z.object({ question: z.number(), level: z.enum(['a', 'b', 'c']) }), z.object({ text: z.string(), mood: z.string() }));
    const issues = checkManifests(before, broken);
    expect(issues.map((i) => [i.level, i.tool, i.path])).toEqual(
      expect.arrayContaining([
        ['breaking', 'quiz', 'output.question'],
        ['breaking', 'quiz', 'output.options'],
        ['warning', 'quiz', 'output.level'],
        ['breaking', 'ask', 'output.mood'],
      ]),
    );
    expect(checkManifests(before, { version: 1, tools: [] }).map((i) => i.message)).toEqual(['the tool was removed', 'the tool was removed']);
  });

  it('matches render components by name, so a removed prop on one is found', () => {
    const before = createManifest([renderTool({ catalog })]);
    const after = createManifest([
      renderTool({
        catalog: {
          ...catalog,
          components: { ...catalog.components, RoadmapCard: { props: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } } },
        },
      }),
    ]);
    expect(checkManifests(before, after).find((i) => i.level === 'breaking')?.path).toBe('input<component=RoadmapCard>.props.steps');
  });
});
