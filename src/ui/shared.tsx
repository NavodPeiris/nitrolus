import type { ReactNode } from 'react';
import type * as z from 'zod';
import type { ToolCall } from '../react/registry.js';

export const cx = (...names: (string | false | null | undefined)[]) =>
  names.filter(Boolean).join(' ');

/** The frame every built-in shares: a titled card with a role for styling
 * and assistive tech. */
export function Surface({
  kind,
  label,
  className,
  children,
}: {
  kind: string;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cx('nl-surface', `nl-${kind}`, className)} aria-label={label}>
      {children}
    </section>
  );
}

/** Shown while the model is still writing a built-in's props. */
export function Pending({ kind }: { kind: string }) {
  return (
    <div className={cx('nl-surface', 'nl-pending', `nl-${kind}`)} aria-busy="true">
      <span className="nl-skeleton" />
      <span className="nl-skeleton nl-skeleton-short" />
    </div>
  );
}

/** Props that don't match the component's schema: say so plainly instead of
 * rendering something wrong. */
export function Invalid({ kind }: { kind: string }) {
  return (
    <div className={cx('nl-surface', 'nl-invalid', `nl-${kind}`)} role="note">
      This content couldn't be shown.
    </div>
  );
}

/**
 * Parses a built-in's props for a tool call. While the model is still
 * writing them, returns `pending`; if they don't match, `invalid`.
 */
export function propsFor<T>(
  schema: z.ZodType<T>,
  call: ToolCall,
  props: unknown,
): { state: 'ready'; props: T } | { state: 'pending' } | { state: 'invalid' } {
  if (call.status === 'streaming-input') return { state: 'pending' };
  const parsed = schema.safeParse(props);
  return parsed.success
    ? { state: 'ready', props: parsed.data }
    : { state: call.status === 'running' ? 'pending' : 'invalid' };
}
