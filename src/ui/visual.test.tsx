// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { showTool } from '../builtins/index.js';
import { createManifest } from '../core/manifest.js';
import { createToolRegistry } from '../react/registry.js';
import { builtinRenderers, Chart, CodeDiff, diffLines, ImageGallery } from './index.js';

afterEach(cleanup);

describe('Chart', () => {
  it('draws one bar per point and lists the numbers for screen readers', () => {
    const { container } = render(
      <Chart
        title="Minutes studied"
        kind="bar"
        format={{ kind: 'number', unit: 'min' }}
        data={[
          { label: 'Mon', value: 30 },
          { label: 'Tue', value: 45 },
          { label: 'Wed', value: 0 },
        ]}
      />,
    );
    expect(container.querySelectorAll('.nl-chart-bar')).toHaveLength(3);
    expect(screen.getByRole('img', { name: 'Minutes studied' })).toBeTruthy();
    expect(screen.getByRole('table').textContent).toContain('Tue');
  });

  it('draws a line with a point per value', () => {
    const { container } = render(<Chart kind="line" data={[{ label: 'a', value: -2 }, { label: 'b', value: 5 }]} />);
    expect(container.querySelector('.nl-chart-line')?.getAttribute('points')?.split(' ')).toHaveLength(2);
    expect(container.querySelectorAll('.nl-chart-point')).toHaveLength(2);
  });
});

describe('CodeDiff', () => {
  it('diffs by line and counts the changes', () => {
    expect(diffLines('a\nb\nc', 'a\nB\nc\nd')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'B' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
    const { container } = render(<CodeDiff filename="query.sql" before={'select *\nfrom t'} after={'select id\nfrom t'} />);
    expect(container.querySelectorAll('.nl-diff-added')).toHaveLength(1);
    expect(container.querySelectorAll('.nl-diff-removed')).toHaveLength(1);
    expect(screen.getByText('query.sql')).toBeTruthy();
  });
});

describe('ImageGallery', () => {
  it('opens an image large and goes back', () => {
    render(<ImageGallery images={[{ src: '/a.png', alt: 'Schema diagram', caption: 'Tables' }, { src: '/b.png', alt: 'Index' }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show Schema diagram' }));
    expect(screen.getByRole('img', { name: 'Schema diagram' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to all' }));
    expect(screen.getAllByRole('button', { name: /^Show/ })).toHaveLength(2);
  });
});

describe('showTool blocks', () => {
  const show = showTool({ name: 'show', components: ['chart', 'citations', 'stats'] });
  const { ToolPart } = createToolRegistry(createManifest([show]), {}, { builtins: builtinRenderers });

  it('only accepts components from its catalog', () => {
    expect(show.input.safeParse({ blocks: [{ component: 'chart', props: { data: [{ label: 'a', value: 1 }] } }] }).success).toBe(true);
    expect(show.input.safeParse({ blocks: [{ component: 'code-diff', props: { before: '', after: '' } }] }).success).toBe(false);
  });

  it('renders each block, and a bad block alone as invalid', () => {
    const { container } = render(
      <ToolPart
        part={{
          type: 'tool-show',
          toolCallId: 's1',
          state: 'output-available',
          input: {
            blocks: [
              { component: 'chart', props: { title: 'Scores', data: [{ label: 'Quiz 1', value: 80 }] } },
              { component: 'citations', props: { items: [{ id: '1', title: 'Postgres docs', quote: 'A join combines rows.' }] } },
              { component: 'stats', props: { stats: [] } },
            ],
          },
          output: undefined,
        }}
      />,
    );
    expect(screen.getByRole('img', { name: 'Scores' })).toBeTruthy();
    expect(screen.getByText('A join combines rows.')).toBeTruthy();
    expect(container.querySelectorAll('.nl-invalid')).toHaveLength(1);
  });
});
