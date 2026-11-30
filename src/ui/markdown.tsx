import { memo, useMemo, type ComponentProps, type ReactNode } from 'react';
import type { BlockNode, CodeHighlighter, ParseOptions } from '@tanstack/markdown';
import { streamingMarkdownExtension } from '@tanstack/markdown/extensions/streaming';
import { parseMarkdown } from '@tanstack/markdown/parser';
import { renderBlockReact, renderInlineReact, type MarkdownComponents, type MarkdownReactOptions } from '@tanstack/markdown/react';
import { cx } from './shared.js';

export type { CodeHighlighter, MarkdownComponents };

export interface MarkdownProps {
  /** The markdown source; it may still be arriving. */
  value: string;
  /** Colours code blocks: a function from code and language to escaped
   * token markup, e.g. TanStack Highlight's
   * `createTanStackMarkdownHighlighter(highlighter)`. Plain code without one.
   * Its output is inserted as HTML, so it must escape the code. */
  highlighter?: CodeHighlighter;
  /** Your component for an emitted tag (`a`, `pre`, `table`, `code`, ...),
   * in place of the default. */
  components?: MarkdownComponents;
  /** One paragraph renders as its text alone, without a `<p>`: for a title,
   * a label or an option. Anything longer renders as blocks. */
  inline?: boolean;
  className?: string;
}

/** Raw HTML stays text; the streaming profile drops a half-started last
 * block (an empty heading or list item) instead of showing it. */
const PARSE: ParseOptions = { allowHtml: false, extensions: [streamingMarkdownExtension()] };

/** Links open in a new tab, so the chat and the page it's on stay put. */
function NewTabLink(props: ComponentProps<'a'>) {
  return <a {...props} target="_blank" rel="noopener noreferrer" />;
}

/** Wide tables scroll inside the message instead of widening it. */
function ScrollTable(props: ComponentProps<'table'>) {
  return (
    <div className="nl-markdown-table">
      <table {...props} />
    </div>
  );
}

const DEFAULT_COMPONENTS: MarkdownComponents = { a: NewTabLink, table: ScrollTable };

/** One top-level block, re-rendered only when its content changes: while a
 * reply streams, only the block being written renders again. */
const Block = memo(
  ({ node, options }: { node: BlockNode; signature: string; options: MarkdownReactOptions }) => renderBlockReact(node, options),
  (before, after) => before.signature === after.signature && before.options === after.options,
);

/**
 * Markdown as React elements, safe by construction: no `innerHTML` (except
 * a `highlighter`'s output), raw HTML shown as text, unsafe link protocols
 * removed. Built for streamed replies: tables, code, lists, links and GFM
 * basics, with each block memoized.
 *
 * ```tsx
 * <Markdown value={text} />
 * <Markdown value={text} highlighter={createTanStackMarkdownHighlighter(highlighter)} />
 * ```
 */
export function Markdown({ value, highlighter, components, inline = false, className }: MarkdownProps) {
  const options = useMemo<MarkdownReactOptions>(
    () => ({ ...PARSE, highlighter, components: { ...DEFAULT_COMPONENTS, ...components } }),
    [highlighter, components],
  );
  const document = useMemo(() => parseMarkdown(value, PARSE), [value]);
  const [only] = document.children;
  if (inline && document.children.length === 1 && only?.type === 'paragraph') {
    return (
      <span className={cx('nl-markdown nl-markdown-inline', className)}>
        {only.children.map((node, index): ReactNode => renderInlineReact(node, options, String(index)))}
      </span>
    );
  }
  return (
    <div className={cx('nl-markdown', className)}>
      {document.children.map((node, index) => (
        <Block key={index} node={node} signature={JSON.stringify(node)} options={options} />
      ))}
    </div>
  );
}
