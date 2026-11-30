import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';

/**
 * The lit cards: one pointer listener paints every mounted card's
 * `--nl-spot-*` variables, which the stylesheet turns into a glow near the
 * pointer. Reads all positions before writing any, once per frame.
 */
const cards = new Set<HTMLElement>();
let pointer: { x: number; y: number } | undefined;
let frame = 0;

function paint() {
  frame = 0;
  if (!pointer) return;
  const { x, y } = pointer;
  const across = (x / window.innerWidth).toFixed(3);
  const placed = [...cards].map((card) => [card, card.getBoundingClientRect()] as const);
  for (const [card, rect] of placed) {
    card.style.setProperty('--nl-spot-x', `${x - rect.left}px`);
    card.style.setProperty('--nl-spot-y', `${y - rect.top}px`);
    card.style.setProperty('--nl-spot-xp', across);
  }
}
const schedule = () => {
  if (!frame) frame = requestAnimationFrame(paint);
};
const follow = (event: PointerEvent) => {
  pointer = { x: event.clientX, y: event.clientY };
  schedule();
};

/** Put `ref` and `style` on an element with the `nl-spotlight` class and a
 * `<Glow />` inside. */
export function useSpotlight<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const card = ref.current;
    if (!card) return;
    if (cards.size === 0) {
      document.addEventListener('pointermove', follow, { passive: true });
      document.addEventListener('scroll', schedule, { passive: true, capture: true });
    }
    cards.add(card);
    schedule();
    return () => {
      cards.delete(card);
      if (cards.size) return;
      document.removeEventListener('pointermove', follow);
      document.removeEventListener('scroll', schedule, { capture: true });
    };
  }, []);
  const style = { '--nl-spot-hue-base': 280, '--nl-spot-hue-spread': 300 } as CSSProperties;
  return { ref, style };
}

export const Glow = () => <span aria-hidden="true" className="nl-spotlight-glow" />;

/** A titled, lit card frame, as every result card has. */
export function Surface({ kind, label, children }: { kind: string; label?: string; children: ReactNode }) {
  const { ref, style } = useSpotlight<HTMLElement>();
  return (
    <section ref={ref} style={style} className={`nl-surface nl-spotlight nl-${kind}`} aria-label={label}>
      <Glow />
      {children}
    </section>
  );
}

/** A lit div, for the question cards. */
export function LitFrame({ className, children }: { className: string; children: ReactNode }) {
  const { ref, style } = useSpotlight<HTMLDivElement>();
  return (
    <div ref={ref} style={style} className={`nl-spotlight ${className}`}>
      <Glow />
      {children}
    </div>
  );
}
