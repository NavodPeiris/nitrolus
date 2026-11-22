// @vitest-environment jsdom
import axe from 'axe-core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenUIArtifact } from '../react.js';
import { UiKitProvider } from '../../ui/kit.js';
import { explainerLibrary } from './components.js';
import { OPENUI_CATALOG_VERSION, OPENUI_RUNTIME } from './schema.js';

afterEach(cleanup);

const show = (program: string, kit = {}) =>
  render(
    <UiKitProvider kit={kit}>
      <OpenUIArtifact program={program} runtimeVersion={OPENUI_RUNTIME} library={explainerLibrary as never} catalogVersion={OPENUI_CATALOG_VERSION} />
    </UiKitProvider>,
  );

const program = [
  'root = Page("Joins", [intro, people, venn, check, mode, on], "Pick a join.", "SQL")',
  'intro = Text("A join **combines** rows.")',
  'people = Table(["id", "name"], [[1, "Ana"], [2, "Cara"]], "People", [], ["both", "drop"])',
  'venn = Venn("left", "right", ["overlap"])',
  'check = Quiz("Which keeps every left row?", ["INNER", "LEFT"], 1, "LEFT keeps them.")',
  '$mode = "Sum"',
  'mode = Segmented("Measure", $mode, ["Sum", "Avg"])',
  '$on = false',
  'on = Toggle("Show NULLs", $on)',
].join('\n');

describe('explainer catalog', () => {
  it('renders a page with row tones, a Venn diagram, a quiz and default controls', () => {
    const { container } = show(program);
    expect(screen.getByRole('heading', { name: 'Joins' })).toBeTruthy();
    expect(screen.getByText('combines').tagName).toBe('STRONG');
    const rows = Array.from(container.querySelectorAll('tbody tr')).map((row) => (row as HTMLElement).dataset.tone);
    expect(rows).toEqual(['both', 'drop']);
    expect(screen.getByRole('img', { name: /left and right\. Kept: in both/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^B/ }));
    expect(screen.getByText('Correct.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Avg' }));
    expect(screen.getByRole('button', { name: 'Avg' }).getAttribute('aria-pressed')).toBe('true');
    const toggle = screen.getByRole('switch');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it("uses the app's injected controls and code colouring", () => {
    const { container } = show(['root = Page("Code", [sql])', 'sql = Code("SELECT 1", "sql")'].join('\n'), {
      classNames: { 'explainer.code': 'app-code' },
      explainer: { codeLines: (code: string) => [[{ text: code, className: 'kw' }]] },
    });
    expect(container.querySelector('pre')?.className).toContain('app-code');
    expect(container.querySelector('pre .kw')?.textContent).toBe('SELECT 1');
  });

  it('passes axe', async () => {
    const { container } = show(program);
    const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`)).toEqual([]);
  });
});
