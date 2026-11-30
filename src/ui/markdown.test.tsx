// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createHighlighter } from '@tanstack/highlight/core';
import { sql } from '@tanstack/highlight/languages/sql';
import { createTanStackMarkdownHighlighter } from '@tanstack/highlight/markdown';
import { Markdown, type MarkdownComponents } from './markdown.js';

afterEach(cleanup);

const REPLY = `## Joins

A **JOIN** matches rows where \`orders.customer_id = customers.id\`.

| order_id | customer | total |
|---|---|---:|
| 101 | Ada | 45.00 |
| 102 | Grace | 120.50 |

\`\`\`sql
SELECT o.id FROM orders o;
\`\`\`

- Inner join keeps matches
- [Docs](https://example.com/joins)
`;

describe('Markdown', () => {
  it('renders headings, emphasis, inline code, tables, code blocks and lists', () => {
    const { container } = render(<Markdown value={REPLY} />);
    expect(container.querySelector('.nl-markdown h2')?.textContent).toBe('Joins');
    expect(container.querySelector('strong')?.textContent).toBe('JOIN');
    expect(container.querySelector('p code')?.textContent).toBe('orders.customer_id = customers.id');
    expect(container.querySelectorAll('.nl-markdown-table table tbody tr')).toHaveLength(2);
    expect(container.querySelector('pre code')?.textContent).toBe('SELECT o.id FROM orders o;');
    expect(container.querySelectorAll('ul li')).toHaveLength(2);
    expect(container.textContent).not.toMatch(/\*\*|\|---/);
  });

  it('opens links in a new tab, drops unsafe protocols and keeps raw HTML as text', () => {
    const { container } = render(<Markdown value={'[a](https://example.com) [b](javascript:alert(1)) <img src=x onerror=alert(1)>'} />);
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute('target')).toBe('_blank');
    expect(links[0]!.getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('shows a half-written reply without placeholders: an open code fence as code, an empty item dropped', () => {
    const fence = render(<Markdown value={'```sql\nSELECT * FR'} />);
    expect(fence.container.querySelector('pre code')?.textContent).toBe('SELECT * FR');
    fence.unmount();
    const list = render(<Markdown value={'- one\n- '} />);
    expect(list.container.querySelectorAll('li')).toHaveLength(1);
  });

  it('colours code with a highlighter', () => {
    const highlighter = createTanStackMarkdownHighlighter(createHighlighter({ languages: [sql] }));
    const { container } = render(<Markdown value={'```sql\nSELECT 1;\n```'} highlighter={highlighter} />);
    expect(container.querySelector('pre .th-keyword')?.textContent).toBe('SELECT');
  });

  it('renders one paragraph inline, and blocks otherwise', () => {
    const one = render(<Markdown value="Pick the **inner** join" inline />);
    expect(one.container.querySelector('p')).toBeNull();
    expect(one.container.querySelector('span.nl-markdown-inline strong')?.textContent).toBe('inner');
    one.unmount();
    const two = render(<Markdown value={'One\n\nTwo'} inline />);
    expect(two.container.querySelectorAll('p')).toHaveLength(2);
  });

  it('takes components for emitted tags in place of the defaults', () => {
    const components: MarkdownComponents = { a: (props) => <a {...props} data-own="yes" /> };
    const { container } = render(<Markdown value="[x](https://example.com)" components={components} />);
    expect(container.querySelector('a')?.getAttribute('data-own')).toBe('yes');
    expect(container.querySelector('a')?.getAttribute('target')).toBeNull();
  });

  it('re-renders only the block that changed while a reply streams', () => {
    const renders: string[] = [];
    const components: MarkdownComponents = {
      h2: (props) => {
        renders.push('h2');
        return <h2 {...props} />;
      },
      p: (props) => {
        renders.push('p');
        return <p {...props} />;
      },
    };
    const { rerender } = render(<Markdown value={'## Title\n\nFirst'} components={components} />);
    expect(renders).toEqual(['h2', 'p']);
    rerender(<Markdown value={'## Title\n\nFirst words'} components={components} />);
    rerender(<Markdown value={'## Title\n\nFirst words and more'} components={components} />);
    expect(renders).toEqual(['h2', 'p', 'p', 'p']);
  });
});
