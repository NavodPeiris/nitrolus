import { useMemo, useState } from 'react';
import type * as z from 'zod';
import type {
  chartSchema,
  citationsSchema,
  codeDiffSchema,
  imageGallerySchema,
} from '../builtins/schemas.js';
import { formatValue } from './format.js';
import { Surface, cx } from './shared.js';

type Chart = z.infer<typeof chartSchema>;
type Citations = z.infer<typeof citationsSchema>;
type CodeDiff = z.infer<typeof codeDiffSchema>;
type ImageGallery = z.infer<typeof imageGallerySchema>;

const WIDTH = 600;
const HEIGHT = 240;
const PAD = { top: 12, right: 12, bottom: 36, left: 48 };

/** Round axis steps: 1, 2 or 5 times a power of ten. */
function niceStep(range: number, ticks: number) {
  const raw = range / ticks || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

/** A bar or line chart of one series, drawn as SVG, with the numbers in a
 * table for screen readers. */
export function Chart({ title, kind, valueLabel, format, data }: Chart) {
  const values = data.map((point) => point.value);
  const min = Math.min(0, ...values);
  const step = niceStep(Math.max(0, ...values) - min, 4);
  const low = Math.floor(min / step) * step;
  const high = Math.max(step, Math.ceil(Math.max(0, ...values) / step) * step);
  const ticks = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + i * step);
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const y = (value: number) => PAD.top + plotHeight - ((value - low) / (high - low)) * plotHeight;
  const band = plotWidth / data.length;
  const x = (index: number) => PAD.left + band * index + band / 2;
  const labelEvery = Math.ceil(data.length / 12);
  const show = (value: number) => formatValue(value, format);

  return (
    <Surface kind="chart" label={title ?? valueLabel ?? 'Chart'}>
      {title && <p className="nl-title">{title}</p>}
      <svg className="nl-chart-svg" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={title ?? valueLabel ?? 'Chart'}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="nl-chart-grid" x1={PAD.left} x2={WIDTH - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text className="nl-chart-tick" x={PAD.left - 6} y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {show(tick)}
            </text>
          </g>
        ))}
        {kind === 'bar'
          ? data.map((point, index) => (
              <rect
                key={`${point.label}-${index}`}
                className="nl-chart-bar"
                x={x(index) - (band * 0.6) / 2}
                width={band * 0.6}
                y={Math.min(y(point.value), y(0))}
                height={Math.abs(y(point.value) - y(0))}
              >
                <title>{`${point.label}: ${show(point.value)}`}</title>
              </rect>
            ))
          : [
              <polyline
                key="line"
                className="nl-chart-line"
                points={data.map((point, index) => `${x(index)},${y(point.value)}`).join(' ')}
              />,
              ...data.map((point, index) => (
                <circle key={`${point.label}-${index}`} className="nl-chart-point" cx={x(index)} cy={y(point.value)} r={3.5}>
                  <title>{`${point.label}: ${show(point.value)}`}</title>
                </circle>
              )),
            ]}
        {data.map((point, index) =>
          index % labelEvery === 0 ? (
            <text key={`label-${index}`} className="nl-chart-tick" x={x(index)} y={HEIGHT - PAD.bottom + 16} textAnchor="middle">
              {point.label.length > 10 ? `${point.label.slice(0, 9)}…` : point.label}
            </text>
          ) : null,
        )}
      </svg>
      <table className="nl-sr-only">
        <thead>
          <tr>
            <th>Label</th>
            <th>{valueLabel ?? 'Value'}</th>
          </tr>
        </thead>
        <tbody>
          {data.map((point, index) => (
            <tr key={index}>
              <td>{point.label}</td>
              <td>{show(point.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Surface>
  );
}

const isExternal = (href: string) => /^https?:\/\//.test(href);

/** Numbered sources behind an answer, with the passage each one supports. */
export function Citations({ title, items }: Citations) {
  return (
    <Surface kind="citations" label={title ?? 'Sources'}>
      <p className="nl-title">{title ?? 'Sources'}</p>
      <ol className="nl-citations-list">
        {items.map((item) => (
          <li key={item.id} id={`nl-cite-${item.id}`} className="nl-citation">
            {item.href ? (
              <a
                className="nl-link-title"
                href={item.href}
                {...(isExternal(item.href) && { target: '_blank', rel: 'noopener noreferrer' })}
              >
                {item.title}
              </a>
            ) : (
              <span className="nl-option-label">{item.title}</span>
            )}
            {item.source && <span className="nl-link-meta"> · {item.source}</span>}
            {item.quote && <blockquote className="nl-citation-quote">{item.quote}</blockquote>}
          </li>
        ))}
      </ol>
    </Surface>
  );
}

type DiffLine = { kind: 'same' | 'added' | 'removed'; text: string };

/** A line diff by longest common subsequence. Long inputs fall back to
 * showing both sides, so a huge diff can't stall the page. */
export function diffLines(before: string, after: string, maxLines = 600): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > maxLines || b.length > maxLines)
    return [
      ...a.map((text) => ({ kind: 'removed' as const, text })),
      ...b.map((text) => ({ kind: 'added' as const, text })),
    ];
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lengths[i][j] = a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) lines.push({ kind: 'removed', text: a[i++] });
    else lines.push({ kind: 'added', text: b[j++] });
  }
  while (i < a.length) lines.push({ kind: 'removed', text: a[i++] });
  while (j < b.length) lines.push({ kind: 'added', text: b[j++] });
  return lines;
}

const MARK = { same: ' ', added: '+', removed: '-' } as const;

/** A change to code or text, line by line. */
export function CodeDiff({ title, filename, language, before, after }: CodeDiff) {
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  const added = lines.filter((line) => line.kind === 'added').length;
  const removed = lines.filter((line) => line.kind === 'removed').length;
  return (
    <Surface kind="code-diff" label={title ?? filename ?? 'Changes'}>
      <div className="nl-header">
        <p className="nl-title">{title ?? filename ?? 'Changes'}</p>
        <span className="nl-count">
          <span className="nl-good">+{added}</span> <span className="nl-bad">−{removed}</span>
        </span>
      </div>
      <pre className="nl-diff" data-language={language}>
        {lines.map((line, index) => (
          <div key={index} className={cx('nl-diff-line', `nl-diff-${line.kind}`)}>
            <span className="nl-diff-mark" aria-hidden="true">
              {MARK[line.kind]}
            </span>
            <span className="nl-sr-only">{line.kind === 'same' ? '' : line.kind === 'added' ? 'Added: ' : 'Removed: '}</span>
            {line.text || ' '}
          </div>
        ))}
      </pre>
    </Surface>
  );
}

/** Images in a grid; selecting one shows it large. */
export function ImageGallery({ title, images }: ImageGallery) {
  const [open, setOpen] = useState<number | null>(null);
  const current = open === null ? undefined : images[open];
  return (
    <Surface kind="image-gallery" label={title ?? 'Images'}>
      {title && <p className="nl-title">{title}</p>}
      {current ? (
        <figure className="nl-gallery-focus">
          <img src={current.src} alt={current.alt} />
          {current.caption && <figcaption className="nl-description">{current.caption}</figcaption>}
          <div className="nl-actions">
            {current.href && (
              <a className="nl-button" href={current.href} {...(isExternal(current.href) && { target: '_blank', rel: 'noopener noreferrer' })}>
                Open
              </a>
            )}
            <button type="button" className="nl-button" onClick={() => setOpen(null)}>
              Back to all
            </button>
          </div>
        </figure>
      ) : (
        <ul className="nl-gallery">
          {images.map((image, index) => (
            <li key={`${image.src}-${index}`}>
              <button type="button" className="nl-gallery-item" onClick={() => setOpen(index)} aria-label={`Show ${image.alt}`}>
                <img src={image.src} alt="" loading="lazy" />
              </button>
              {image.caption && <span className="nl-link-meta">{image.caption}</span>}
            </li>
          ))}
        </ul>
      )}
    </Surface>
  );
}
