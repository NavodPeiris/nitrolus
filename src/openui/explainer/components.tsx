import { Suspense, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createLibrary, useStateField, useTriggerAction, type ComponentRenderer } from '@openuidev/react-lang';
import { INLINE_MARK, inlineMarks } from '../cost.js';
import { KitButton, usePart, useUiKit, type CodeToken, type ExplainerParts } from '../../ui/kit.js';
import { Chart as BuiltinChart } from '../../ui/visual.js';
import { JOIN_TYPES, joinForRegions, joinType } from './functions.js';
import { fullExplainerCatalog, type ExplainerCatalog, type OpenUIComponentName, type OpenUIProps } from './schema.js';

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');
const useParts = (): ExplainerParts => useUiKit().explainer ?? {};

/** Sub-component arguments (a Chart's Series, Tabs' TabItems, Steps' Steps)
 * arrive as parsed element nodes; their props are read, not rendered. */
export function elementProps<P>(items: unknown): P[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) =>
    item && typeof item === 'object' && 'props' in item && item.props && typeof item.props === 'object' ? [item.props as P] : [],
  );
}

/** Row states shared by Table rows and their Legend, so a swatch looks like
 * the rows it explains. Each tone colours the row and draws a bar on its
 * leading edge; "drop" strikes the row's text instead. Join sides use the
 * Venn regions' colours (left info, right accent, both success). */
const ROW_TONES = new Set(['match', 'drop', 'new', 'warn', 'left', 'right', 'both', 'selected']);
const rowTone = (tone: unknown) => (typeof tone === 'string' && ROW_TONES.has(tone) ? tone : undefined);

// ── Inline text and code ──────────────────────────────────────────────────

/** What one mark counts for in the output budget: an element's worth. */
const MARK_UNITS = 20;

/** Output units for the marks InlineText draws from the named props, so the
 * output budget counts those elements before anything renders. */
export const inlineOutputUnits = (names: string[]) => (props: Record<string, unknown>) => {
  let marks = 0;
  for (const name of names) for (const value of [props[name]].flat()) if (typeof value === 'string') marks += inlineMarks(value);
  return marks * MARK_UNITS;
};

/** **bold**, *italic* and `code` in generated text, as React nodes. Nothing
 * else is interpreted: no links, HTML or images, so model text stays text. */
export function InlineText({ text }: { text: string }) {
  const nodes: ReactNode[] = text.split(INLINE_MARK).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4)
      return (
        <strong key={index} className="nl-ou-strong">
          {part.slice(2, -2)}
        </strong>
      );
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2)
      return (
        <code key={index} className="nl-ou-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <em key={index}>{part.slice(1, -1)}</em>;
    return part;
  });
  return <>{nodes}</>;
}

/**
 * How many coloured code tokens one task renders. Each token is a span, so a
 * code block repeated by @Each could make hundreds of thousands of them; past
 * the budget, later blocks render plain, one span per line. Counts start
 * again in the next task.
 */
export const MAX_HIGHLIGHTED_TOKENS = 3_000;
let highlighted = 0;
let resetScheduled = false;
export function mayHighlight(count: number) {
  if (!resetScheduled) {
    resetScheduled = true;
    setTimeout(() => {
      highlighted = 0;
      resetScheduled = false;
    }, 0);
  }
  if (highlighted + count > MAX_HIGHLIGHTED_TOKENS) return false;
  highlighted += count;
  return true;
}

const plainLines = (code: string): CodeToken[][] => code.split('\n').map((line) => [{ text: line }]);

// ── Layout ────────────────────────────────────────────────────────────────

const Page: ComponentRenderer<OpenUIProps<'Page'>> = ({ props, renderNode }) => (
  <article className="nl-ou-page">
    <header className="nl-ou-page-head">
      {props.eyebrow && <p className="nl-ou-eyebrow">{props.eyebrow}</p>}
      <h1 className="nl-ou-page-title">{props.title}</h1>
      {props.lead && (
        <p className="nl-ou-lead">
          <InlineText text={props.lead} />
        </p>
      )}
    </header>
    {renderNode(props.children)}
  </article>
);

const Section: ComponentRenderer<OpenUIProps<'Section'>> = ({ props, renderNode }) => (
  <section className="nl-ou-section">
    <h2 className="nl-ou-section-title">{props.title}</h2>
    {renderNode(props.children)}
  </section>
);

const Card: ComponentRenderer<OpenUIProps<'Card'>> = ({ props, renderNode }) => (
  <div className="nl-ou-card">
    {(props.title || props.description) && (
      <div className="nl-ou-card-head">
        <div className="nl-ou-card-title-row">
          {props.title && <h3 className="nl-ou-card-title">{props.title}</h3>}
          {props.badge !== undefined && props.badge !== '' && (
            <span aria-live="polite">
              <ToneBadge text={props.badge} tone="accent" />
            </span>
          )}
        </div>
        {props.description && (
          <p className="nl-ou-card-description">
            <InlineText text={props.description} />
          </p>
        )}
      </div>
    )}
    {renderNode(props.children)}
  </div>
);

const Row: ComponentRenderer<OpenUIProps<'Row'>> = ({ props, renderNode }) => <div className="nl-ou-row">{renderNode(props.children)}</div>;

const Columns: ComponentRenderer<OpenUIProps<'Columns'>> = ({ props, renderNode }) => <div className="nl-ou-columns">{renderNode(props.children)}</div>;

const Text: ComponentRenderer<OpenUIProps<'Text'>> = ({ props }) => (
  <p className={cx('nl-ou-text', props.tone === 'muted' && 'nl-ou-muted')}>
    <InlineText text={props.text} />
  </p>
);

const Callout: ComponentRenderer<OpenUIProps<'Callout'>> = ({ props }) => (
  <div className="nl-ou-callout" data-tone={['info', 'positive', 'negative', 'warning'].includes(props.tone) ? props.tone : 'info'}>
    {props.title && <p className="nl-ou-callout-title">{props.title}</p>}
    <p className="nl-ou-text">
      <InlineText text={props.text} />
    </p>
  </div>
);

const Code: ComponentRenderer<OpenUIProps<'Code'>> = ({ props }) => {
  const { codeLines } = useParts();
  const part = usePart();
  const marked = new Set(props.highlightLines ?? []);
  const code = String(props.code);
  const coloured = codeLines ? codeLines(code, String(props.language)) : plainLines(code);
  // Past the task's token budget, a block renders plain.
  const lines = mayHighlight(coloured.reduce((total, line) => total + line.length, 0)) ? coloured : plainLines(code);
  return (
    <pre className={part('explainer.code', 'nl-ou-code')} aria-label={`${props.language} code`}>
      <code className="nl-ou-code-lines">
        {lines.map((tokens, index) => (
          <span key={index} className="nl-ou-code-line" data-marked={marked.has(index + 1) || undefined}>
            {tokens.length
              ? tokens.map((token, position) =>
                  token.className ? (
                    <span key={position} className={token.className}>
                      {token.text}
                    </span>
                  ) : (
                    token.text
                  ),
                )
              : ' '}
          </span>
        ))}
      </code>
    </pre>
  );
};

const Stat: ComponentRenderer<OpenUIProps<'Stat'>> = ({ props }) => (
  <div className="nl-ou-stat">
    <span className="nl-ou-small-muted">{props.label}</span>
    <span className="nl-ou-stat-value">{props.value}</span>
    {props.detail && <span className="nl-ou-small-muted">{props.detail}</span>}
  </div>
);

// ── Data ──────────────────────────────────────────────────────────────────

const isNumeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value);

function cellText(value: unknown) {
  if (value === null || value === undefined) return 'NULL';
  // Grouped digits past 1e21 run to hundreds of characters.
  if (typeof value === 'number' && Math.abs(value) >= 1e21) return String(value);
  if (typeof value === 'number') return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return String(value);
}

/** What a table and a chart draw beyond their props, in output units: a
 * table draws every cell, missing ones as NULL, and a chart a shape per
 * label and series. */
const CELL_UNITS = 50;
const POINT_UNITS = 500;
const lengthOf = (value: unknown) => (Array.isArray(value) ? value.length : 0);
export const tableOutputUnits = (props: Partial<OpenUIProps<'Table'>>) => lengthOf(props.rows) * lengthOf(props.columns) * CELL_UNITS;
export const chartOutputUnits = (props: Partial<OpenUIProps<'Chart'>>) => lengthOf(props.labels) * Math.max(1, lengthOf(props.series)) * POINT_UNITS;

const Table: ComponentRenderer<OpenUIProps<'Table'>> = ({ props }) => {
  const rows = Array.isArray(props.rows) ? props.rows : [];
  const columns = Array.isArray(props.columns) ? props.columns : [];
  // Clicking a row writes its index to the bound $variable; unbound tables
  // are not clickable.
  const selection = useStateField(props.caption ?? columns.join(','), props.selected);
  const selectable = selection.isReactive;
  const selected = typeof selection.value === 'number' ? selection.value : -1;
  // A column is numeric when every non-NULL cell in it is a number.
  const numeric = columns.map((_, index) => {
    const values = rows.map((row) => (Array.isArray(row) ? row[index] : undefined)).filter((value) => value !== null && value !== undefined);
    return values.length > 0 && values.every(isNumeric);
  });
  const highlightedRows = new Set(props.highlightRows ?? []);
  // Stepping through a result: rows past the first `reveal` are greyed out.
  const reveal = typeof props.reveal === 'number' && props.reveal >= 0 ? props.reveal : undefined;
  const marked = new Set((props.markCells ?? []).map((pair) => (Array.isArray(pair) ? `${pair[0]}:${pair[1]}` : '')));
  return (
    <figure className="nl-ou-figure">
      <div className="nl-ou-table-wrap">
        <table className="nl-ou-table">
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th key={index} scope="col" data-numeric={numeric[index] || undefined}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => {
              const isSelected = selectable && rowIndex === selected;
              const hidden = reveal !== undefined && rowIndex >= reveal;
              const current = reveal !== undefined && rowIndex === reveal - 1;
              const tone = rowTone(isSelected ? 'selected' : props.rowTones?.[rowIndex]);
              return (
                <tr
                  key={rowIndex}
                  aria-hidden={hidden || undefined}
                  aria-current={current || undefined}
                  data-tone={tone}
                  data-hidden={hidden || undefined}
                  data-highlighted={(!tone && highlightedRows.has(rowIndex)) || undefined}
                  data-selectable={selectable || undefined}
                >
                  {columns.map((_, index) => {
                    const value = Array.isArray(row) ? row[index] : undefined;
                    const text = cellText(value);
                    return (
                      <td key={index} data-numeric={numeric[index] || undefined} data-marked={marked.has(`${rowIndex}:${index}`) || undefined}>
                        {selectable && index === 0 ? (
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            aria-label={`Row ${rowIndex + 1}: ${(Array.isArray(row) ? row : []).map(cellText).join(', ')}`}
                            onClick={() => selection.setValue(isSelected ? -1 : rowIndex)}
                            className="nl-ou-row-button"
                          >
                            {text}
                          </button>
                        ) : value === null || value === undefined ? (
                          <span className="nl-ou-null">NULL</span>
                        ) : (
                          text
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {props.caption && <figcaption className="nl-ou-small-muted">{props.caption}</figcaption>}
    </figure>
  );
};

/** The default plot: the first series with nitrolus's SVG chart. */
function DefaultChartPlot({ kind, data, seriesNames }: { kind: string; data: Record<string, string | number>[]; seriesNames: string[] }) {
  return (
    <BuiltinChart
      title={seriesNames[0] ?? ''}
      kind={kind === 'line' ? 'line' : 'bar'}
      data={data.map((row) => ({ label: String(row.label), value: Number(row.s0) || 0 }))}
    />
  );
}

const Chart: ComponentRenderer<OpenUIProps<'Chart'>> = ({ props }) => {
  const Plot = useParts().ChartPlot ?? DefaultChartPlot;
  const labels = Array.isArray(props.labels) ? props.labels.map(String) : [];
  const series = elementProps<OpenUIProps<'Series'>>(props.series).filter((item) => Array.isArray(item.values));
  const data = labels.map((label, index) => ({
    label,
    ...Object.fromEntries(series.map((item, key) => [`s${key}`, Number(item.values[index]) || 0])),
  }));
  const summary = series.map((item) => `${item.name}: ${labels.map((label, index) => `${label} ${cellText(item.values[index])}`).join(', ')}`).join('; ');
  return (
    <figure className="nl-ou-figure">
      <figcaption className="nl-ou-chart-title">{props.title}</figcaption>
      <div className="nl-ou-chart" role="img" aria-label={`${props.title}. ${summary}`}>
        <Suspense fallback={null}>
          <Plot kind={props.kind} data={data} seriesNames={series.map((item) => item.name)} />
        </Suspense>
      </div>
    </figure>
  );
};

// ── Marks ─────────────────────────────────────────────────────────────────

type Tone = NonNullable<OpenUIProps<'Badge'>['tone']>;

export function ToneBadge({ text, tone = 'neutral' }: { text: string | number; tone?: Tone }) {
  const { Badge } = useParts();
  const content = typeof text === 'number' ? text.toLocaleString() : text;
  if (Badge) return <Badge tone={tone}>{content}</Badge>;
  return (
    <span className="nl-ou-badge" data-tone={tone}>
      {content}
    </span>
  );
}

const Badge: ComponentRenderer<OpenUIProps<'Badge'>> = ({ props }) => <ToneBadge text={props.text} tone={props.tone} />;

const Legend: ComponentRenderer<OpenUIProps<'Legend'>> = ({ props }) => (
  <ul className="nl-ou-legend">
    {elementProps<OpenUIProps<'LegendItem'>>(props.items).map((item) => (
      <li key={`${item.tone}-${item.label}`}>
        <span aria-hidden className="nl-ou-swatch" data-tone={rowTone(item.tone)}>
          {item.tone === 'drop' ? 'abc' : ''}
        </span>
        {item.label}
      </li>
    ))}
  </ul>
);

const LEFT = { cx: 120, cy: 90, r: 70 };
const RIGHT = { cx: 200, cy: 90, r: 70 };
const REGIONS = ['left', 'overlap', 'right'] as const;
type Region = (typeof REGIONS)[number];

/**
 * Two circles; each region is drawn as its own shape so it can be shaded.
 * Bound to a join $variable, the regions follow that join and clicking one
 * adds or removes it, switching the join (the picker in a join explainer).
 */
const Venn: ComponentRenderer<OpenUIProps<'Venn'>> = ({ props }) => {
  const id = useId();
  const field = useStateField(`venn:${props.left}:${props.right}`, props.join);
  const picker = field.isReactive;
  const join = picker ? joinType(field.value) : undefined;
  const shaded = new Set<Region>(
    picker
      ? join
        ? JOIN_TYPES[join]
        : []
      : (Array.isArray(props.shaded) ? props.shaded : []).filter((region): region is Region => (REGIONS as ReadonlyArray<string>).includes(region)),
  );
  const counts = Array.isArray(props.counts) ? props.counts : [];
  const describe = (region: Region) => (region === 'left' ? `only in ${props.left}` : region === 'right' ? `only in ${props.right}` : 'in both');
  const kept = REGIONS.filter((region) => shaded.has(region));
  const label = `${props.left} and ${props.right}. Kept: ${kept.length ? kept.map(describe).join(', ') : 'nothing'}.`;
  const toggle = (region: Region) => {
    // From CROSS JOIN (no regions), a click starts from that region alone.
    const next = new Set(join === 'CROSS JOIN' ? [] : shaded);
    if (next.has(region)) next.delete(region);
    else next.add(region);
    const picked = joinForRegions(next);
    // Removing the last region would leave no join; keep the current one.
    if (picked) field.setValue(picked);
  };
  const shapes: Record<Region, ReactNode> = {
    left: <circle {...LEFT} mask={`url(#${id}-not-r)`} />,
    right: <circle {...RIGHT} mask={`url(#${id}-not-l)`} />,
    overlap: <circle {...RIGHT} clipPath={`url(#${id}-l)`} />,
  };
  return (
    <figure className="nl-ou-venn">
      <svg viewBox="0 0 320 200" className="nl-ou-venn-svg" role={picker ? 'group' : 'img'} aria-label={label}>
        <defs>
          <clipPath id={`${id}-l`}>
            <circle {...LEFT} />
          </clipPath>
          <mask id={`${id}-not-r`}>
            <rect width="320" height="200" fill="white" />
            <circle {...RIGHT} fill="black" />
          </mask>
          <mask id={`${id}-not-l`}>
            <rect width="320" height="200" fill="white" />
            <circle {...LEFT} fill="black" />
          </mask>
        </defs>
        {REGIONS.map((region) => (
          <g
            key={region}
            className="nl-ou-venn-region"
            data-region={region}
            data-shaded={shaded.has(region) || undefined}
            data-picker={picker || undefined}
            {...(picker && {
              role: 'button',
              tabIndex: 0,
              'aria-pressed': shaded.has(region),
              'aria-label': `Rows ${describe(region)}`,
              onClick: () => toggle(region),
              onKeyDown: (event: KeyboardEvent) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                toggle(region);
              },
            })}
          >
            {shapes[region]}
          </g>
        ))}
        <circle {...LEFT} className="nl-ou-venn-outline" pointerEvents="none" />
        <circle {...RIGHT} className="nl-ou-venn-outline" pointerEvents="none" />
        {counts.length === 3 &&
          [85, 160, 235].map((x, index) => (
            <text key={REGIONS[index]} x={x} y="96" textAnchor="middle" pointerEvents="none" className="nl-ou-venn-count">
              {counts[index]}
            </text>
          ))}
        <text x="90" y="185" textAnchor="middle" className="nl-ou-venn-label">
          {props.left}
        </text>
        <text x="230" y="185" textAnchor="middle" className="nl-ou-venn-label">
          {props.right}
        </text>
      </svg>
      {picker && (
        <figcaption className="nl-ou-venn-caption" aria-live="polite">
          {join === 'CROSS JOIN'
            ? 'CROSS JOIN pairs every row with every row, so it has no regions. Click a region to pick a regular join.'
            : `${join ?? 'Pick a join'} keeps the coloured regions. Click a region to add or remove it.`}
        </figcaption>
      )}
    </figure>
  );
};

// ── Interactive ───────────────────────────────────────────────────────────

function DefaultTabs({ items }: { items: { label: string; content: ReactNode }[] }) {
  const [active, setActive] = useState(0);
  const id = useId();
  return (
    <div className="nl-ou-tabs">
      <div role="tablist" className="nl-ou-tablist">
        {items.map((item, index) => (
          <button
            key={index}
            type="button"
            role="tab"
            id={`${id}-tab-${index}`}
            aria-selected={active === index}
            aria-controls={`${id}-panel-${index}`}
            tabIndex={active === index ? 0 : -1}
            onClick={() => setActive(index)}
            onKeyDown={(event) => {
              const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              if (step) setActive((active + step + items.length) % items.length);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel-${active}`} aria-labelledby={`${id}-tab-${active}`} className="nl-ou-tabpanel">
        {items[active]?.content}
      </div>
    </div>
  );
}

const Tabs: ComponentRenderer<OpenUIProps<'Tabs'>> = ({ props, renderNode }) => {
  const TabsPart = useParts().Tabs ?? DefaultTabs;
  const items = elementProps<OpenUIProps<'TabItem'>>(props.items);
  if (!items.length) return null;
  return <TabsPart items={items.map((item) => ({ label: item.label, content: renderNode(item.children) }))} />;
};

function DefaultProgress({ value }: { value: number }) {
  return (
    <div className="nl-ou-progress" role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${value}%` }} />
    </div>
  );
}

const Steps: ComponentRenderer<OpenUIProps<'Steps'>> = ({ props, renderNode }) => {
  const Progress = useParts().Progress ?? DefaultProgress;
  const items = elementProps<OpenUIProps<'Step'>>(props.items);
  const [current, setCurrent] = useState(0);
  const index = Math.min(current, items.length - 1);
  const step = items[index];
  if (!step) return null;
  return (
    <div className="nl-ou-stack">
      <div className="nl-ou-steps-head">
        <p className="nl-ou-small-muted" aria-live="polite">
          Step {index + 1} of {items.length}
        </p>
        <Progress value={((index + 1) / items.length) * 100} />
      </div>
      <h3 className="nl-ou-step-title">{step.title}</h3>
      <div className="nl-ou-stack">{renderNode(step.children)}</div>
      <div className="nl-ou-steps-nav">
        <KitButton variant="outline" size="sm" disabled={index === 0} onClick={() => setCurrent(index - 1)}>
          Previous
        </KitButton>
        <KitButton variant="primary" size="sm" disabled={index === items.length - 1} onClick={() => setCurrent(index + 1)}>
          Next step
        </KitButton>
      </div>
    </div>
  );
};

const Quiz: ComponentRenderer<OpenUIProps<'Quiz'>> = ({ props }) => {
  const [picked, setPicked] = useState<number>();
  const options = Array.isArray(props.options) ? props.options : [];
  const answered = picked !== undefined;
  const correct = picked === props.answer;
  return (
    <fieldset className="nl-ou-quiz">
      <legend className="nl-sr-only">Check your understanding</legend>
      <p className="nl-ou-quiz-question">
        <InlineText text={props.question} />
      </p>
      <div className="nl-ou-quiz-options">
        {options.map((option, index) => (
          <button
            key={index}
            type="button"
            aria-pressed={picked === index}
            disabled={answered}
            onClick={() => setPicked(index)}
            className="nl-ou-quiz-option"
            data-state={answered && index === props.answer ? 'correct' : answered && picked === index && !correct ? 'wrong' : undefined}
          >
            <span className="nl-ou-quiz-letter">{String.fromCharCode(65 + index)}</span>
            <span>
              <InlineText text={option} />
            </span>
          </button>
        ))}
      </div>
      <div aria-live="polite">
        {answered && (
          <div className="nl-ou-quiz-result">
            <p className="nl-ou-quiz-verdict" data-correct={correct || undefined}>
              {correct ? 'Correct.' : 'Not quite.'}
            </p>
            <p className="nl-ou-text">
              <InlineText text={props.explanation} />
            </p>
            <KitButton variant="ghost" size="sm" className="nl-ou-self-start" onClick={() => setPicked(undefined)}>
              Try again
            </KitButton>
          </div>
        )}
      </div>
    </fieldset>
  );
};

function FieldLabel({ htmlFor, label, value }: { htmlFor?: string; label: string; value?: string }) {
  return (
    <div className="nl-ou-field-label">
      <label htmlFor={htmlFor}>{label}</label>
      {value !== undefined && <output htmlFor={htmlFor}>{value}</output>}
    </div>
  );
}

const Slider: ComponentRenderer<OpenUIProps<'Slider'>> = ({ props }) => {
  const id = useId();
  const field = useStateField(props.label, props.value);
  const value = Number(field.value ?? props.min);
  return (
    <div className="nl-ou-field">
      <FieldLabel htmlFor={id} label={props.label} value={value.toLocaleString()} />
      <input
        id={id}
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        value={value}
        onChange={(event) => field.setValue(Number(event.target.value))}
        className="nl-ou-range"
      />
    </div>
  );
};

function DefaultSelect({ id, value, options, onChange, placeholder }: { id: string; value: string; options: string[]; onChange: (value: string) => void; placeholder: string }) {
  return (
    <select id={id} value={value} onChange={(event) => onChange(event.target.value)} className="nl-ou-select">
      {!value && <option value="">{placeholder}</option>}
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

const Select: ComponentRenderer<OpenUIProps<'Select'>> = ({ props }) => {
  const SelectPart = useParts().Select ?? DefaultSelect;
  const id = useId();
  const field = useStateField(props.label, props.value);
  const options = Array.isArray(props.options) ? props.options.map(String) : [];
  return (
    <div className="nl-ou-field">
      <FieldLabel htmlFor={id} label={props.label} />
      <SelectPart id={id} value={String(field.value ?? '')} options={options} onChange={(next) => field.setValue(next)} placeholder="Choose" />
    </div>
  );
};

const Segmented: ComponentRenderer<OpenUIProps<'Segmented'>> = ({ props }) => {
  const field = useStateField(props.label, props.value);
  const options = Array.isArray(props.options) ? props.options.map(String) : [];
  return (
    <div className="nl-ou-field">
      <FieldLabel label={props.label} />
      <div role="group" aria-label={props.label} className="nl-ou-segmented">
        {options.map((option) => (
          <button key={option} type="button" aria-pressed={field.value === option} onClick={() => field.setValue(option)}>
            {option}
          </button>
        ))}
      </div>
    </div>
  );
};

function DefaultSwitch({ id, checked, onChange }: { id: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <button id={id} type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="nl-ou-switch">
      <span />
    </button>
  );
}

const Toggle: ComponentRenderer<OpenUIProps<'Toggle'>> = ({ props }) => {
  const Switch = useParts().Switch ?? DefaultSwitch;
  const id = useId();
  const field = useStateField(props.label, props.value);
  return (
    <div className="nl-ou-toggle">
      <label htmlFor={id}>{props.label}</label>
      <Switch id={id} checked={field.value === true} onChange={(checked) => field.setValue(checked)} />
    </div>
  );
};

const Button: ComponentRenderer<OpenUIProps<'Button'>> = ({ props }) => {
  const triggerAction = useTriggerAction();
  return (
    <KitButton variant="outline" size="sm" className="nl-ou-self-start" onClick={() => void triggerAction(props.label, undefined, props.action)}>
      {props.label}
    </KitButton>
  );
};

// ── The library ───────────────────────────────────────────────────────────

/** Read by their parent (Chart, Tabs, Steps, Legend); never rendered alone. */
const ownedByParent: ComponentRenderer = () => null;

const renderers: Record<OpenUIComponentName, ComponentRenderer<never>> = {
  Page,
  Section,
  Card,
  Columns,
  Row,
  Text,
  Callout,
  Code,
  Table,
  Chart,
  Series: ownedByParent,
  Stat,
  Badge,
  Legend,
  LegendItem: ownedByParent,
  Venn,
  Tabs,
  TabItem: ownedByParent,
  Steps,
  Step: ownedByParent,
  Quiz,
  Slider,
  Select,
  Segmented,
  Toggle,
  Button,
};

/** Output units a component draws beyond its props, read by an interpreter
 * with an output budget before anything renders. */
const outputUnits: Partial<Record<OpenUIComponentName, (props: never) => number>> = {
  Table: tableOutputUnits,
  Chart: chartOutputUnits,
  Page: inlineOutputUnits(['lead']),
  Card: inlineOutputUnits(['description']),
  Text: inlineOutputUnits(['text']),
  Callout: inlineOutputUnits(['text']),
  Quiz: inlineOutputUnits(['question', 'options', 'explanation']),
};

/** A catalog's components with their renderers, as an OpenUI library.
 * Every core and data pack component has a renderer here; components of
 * your own packs need `renderers` (and `outputUnits` if they draw more than
 * their props). Controls, the chart plot and code colouring come from the
 * app's kit (`UiKit.explainer`). */
export function createExplainerLibrary(
  catalog: ExplainerCatalog,
  extra: { renderers?: Record<string, ComponentRenderer<never>>; outputUnits?: Record<string, (props: never) => number> } = {},
) {
  return createLibrary({
    root: catalog.root,
    functions: catalog.functions,
    components: Object.entries(catalog.components).map(([name, definition]) => {
      const component = extra.renderers?.[name] ?? (renderers as Record<string, ComponentRenderer<never> | undefined>)[name];
      if (!component) throw new Error(`No renderer for the explainer component ${name}; pass it in renderers`);
      return {
        ...definition,
        component: component as ComponentRenderer,
        outputUnits: extra.outputUnits?.[name] ?? outputUnits[name as OpenUIComponentName],
      };
    }),
  });
}

/** The full catalog (`fullExplainerCatalog`: core and data pack) with its
 * renderers. */
export const explainerLibrary = createExplainerLibrary(fullExplainerCatalog);
