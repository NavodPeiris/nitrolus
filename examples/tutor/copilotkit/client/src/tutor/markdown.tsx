import { createHighlighter } from '@tanstack/highlight/core';
import { sql } from '@tanstack/highlight/languages/sql';
import { createTanStackMarkdownHighlighter } from '@tanstack/highlight/markdown';
import type { BlockNode, ParseOptions } from '@tanstack/markdown';
import { streamingMarkdownExtension } from '@tanstack/markdown/extensions/streaming';
import { parseMarkdown } from '@tanstack/markdown/parser';
import { renderBlockReact, type MarkdownReactOptions } from '@tanstack/markdown/react';
import { memo, useMemo, type ComponentProps } from 'react';

/** Raw HTML stays text; a half-written last block is dropped while streaming. */
const PARSE: ParseOptions = { allowHtml: false, extensions: [streamingMarkdownExtension()] };

const OPTIONS: MarkdownReactOptions = {
  ...PARSE,
  highlighter: createTanStackMarkdownHighlighter(createHighlighter({ languages: [sql] })),
  components: {
    a: (props: ComponentProps<'a'>) => <a {...props} target="_blank" rel="noopener noreferrer" />,
    table: (props: ComponentProps<'table'>) => (
      <div className="nl-markdown-table">
        <table {...props} />
      </div>
    ),
  },
};

/** One block, rendered again only when it changes. */
const Block = memo(
  ({ node }: { node: BlockNode; signature: string }) => renderBlockReact(node, OPTIONS),
  (before, after) => before.signature === after.signature,
);

/** A reply as markdown: tables, code with SQL coloured, lists. */
export function Markdown({ value }: { value: string }) {
  const document = useMemo(() => parseMarkdown(value, PARSE), [value]);
  return (
    <div className="nl-markdown">
      {document.children.map((node, index) => (
        <Block key={index} node={node} signature={JSON.stringify(node)} />
      ))}
    </div>
  );
}
