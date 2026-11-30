import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';

/** Every lit card, painted from one pointer listener per frame: the
 * stylesheet's `nl-spotlight` glow follows `--nl-spot-x/y`. */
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
  frame ||= requestAnimationFrame(paint);
};
const follow = (event: PointerEvent) => {
  pointer = { x: event.clientX, y: event.clientY };
  schedule();
};

const STYLE = { '--nl-spot-hue-base': 280, '--nl-spot-hue-spread': 300 } as CSSProperties;

/** Lights an element: put `ref` and `style` on it, with the `nl-spotlight`
 * class and `<Glow />` as its first child. */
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
  return { ref, style: STYLE };
}

export const Glow = () => <span aria-hidden="true" className="nl-spotlight-glow" />;

/** A titled, lit card: the frame every card shares. */
export function Surface({ kind, label, children }: { kind: string; label?: string; children: ReactNode }) {
  const { ref, style } = useSpotlight<HTMLElement>();
  return (
    <section ref={ref} style={style} className={`nl-surface nl-spotlight nl-${kind}`} aria-label={label}>
      <Glow />
      {children}
    </section>
  );
}

/** A lit frame of a given class (question cards). */
export function SpotlightFrame({ className, children }: { className: string; children: ReactNode }) {
  const { ref, style } = useSpotlight<HTMLDivElement>();
  return (
    <div ref={ref} style={style} className={`nl-spotlight ${className}`}>
      <Glow />
      {children}
    </div>
  );
}
