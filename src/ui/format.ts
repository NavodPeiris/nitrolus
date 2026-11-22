import type { ValueFormat } from '../builtins/schemas.js';

/** A cell or stat value as text, following its format. */
export function formatValue(
  value: string | number | boolean | null | undefined,
  format?: ValueFormat,
  locale?: string,
): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (!format || format.kind === 'text') return String(value);
  if (format.kind === 'date') {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? String(value)
      : date.toLocaleDateString(locale, {
          dateStyle: format.dateFormat === 'long' ? 'long' : 'medium',
        });
  }
  const number = typeof value === 'number' ? value : Number(value);
  if (Number.isNaN(number)) return String(value);
  const digits =
    format.decimals === undefined
      ? {}
      : {
          minimumFractionDigits: format.decimals,
          maximumFractionDigits: format.decimals,
        };
  switch (format.kind) {
    case 'currency':
      return number.toLocaleString(locale, {
        style: 'currency',
        currency: format.currency,
        ...digits,
      });
    case 'percent':
      return (format.basis === 'unit' ? number / 100 : number).toLocaleString(
        locale,
        { style: 'percent', ...digits },
      );
    case 'number': {
      const text = number.toLocaleString(locale, {
        ...(format.compact && { notation: 'compact' }),
        ...digits,
      });
      return format.unit ? `${text} ${format.unit}` : text;
    }
  }
}

/** Whether a column of values reads best right-aligned. */
export const isNumericFormat = (format?: ValueFormat) =>
  !!format && format.kind !== 'text' && format.kind !== 'date';
