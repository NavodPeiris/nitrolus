import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';

/** Where the glow's hue starts, and how far it drifts as the pointer moves
 * across the window. */
const GLOW_HUES = {
  blue: { base: 220, spread: 200 },
  purple: { base: 280, spread: 300 },
  green: { base: 120, spread: 200 },
  red: { base: 0, spread: 200 },
  orange: { base: 30, spread: 200 },
} as const;

export type SpotlightColor = keyof typeof GLOW_HUES;

/**
 * Every mounted card, lit from one pointer listener: a chat can show many
 * cards, and one listener updating them all in a single frame beats one
 * each. Positions are all read before any is written, so the writes don't
 * force a layout per card. Scrolling moves cards under a still pointer, so
 * it repaints too.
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

const schedulePaint = () => {
  if (!frame) frame = requestAnimationFrame(paint);
};

const followPointer = (event: PointerEvent) => {
  pointer = { x: event.clientX, y: event.clientY };
  schedulePaint();
};

function track(card: HTMLElement): () => void {
  if (cards.size === 0) {
    document.addEventListener('pointermove', followPointer, { passive: true });
    document.addEventListener('scroll', schedulePaint, { passive: true, capture: true });
  }
  cards.add(card);
  schedulePaint();
  return () => {
    cards.delete(card);
    if (cards.size > 0) return;
    document.removeEventListener('pointermove', followPointer);
    document.removeEventListener('scroll', schedulePaint, { capture: true });
    cancelAnimationFrame(frame);
    frame = 0;
  };
}

/**
 * Lights an element of your own with the pointer spotlight: put `ref` and
 * `style` on it, the `nl-spotlight` class, and `<SpotlightGlow />` as its
 * first child.
 */
export function useSpotlight<T extends HTMLElement>(color: SpotlightColor = 'purple') {
  const ref = useRef<T>(null);
  useEffect(() => {
    const element = ref.current;
    return element ? track(element) : undefined;
  }, []);
  const hue = GLOW_HUES[color];
  const style = { '--nl-spot-hue-base': hue.base, '--nl-spot-hue-spread': hue.spread } as CSSProperties;
  return { ref, style };
}

/** The soft wash of colour under the pointer, inside a spotlit element. */
export function SpotlightGlow() {
  return <span aria-hidden="true" className="nl-spotlight-glow" />;
}

/**
 * A card lit by the pointer: just inside its border, a coloured ring with a
 * white core glows where the pointer is near, with a soft wash of colour
 * around that spot. It follows the pointer anywhere on the page, so the
 * light reaches the card as the pointer approaches. The default
 * `CardFrame`; bring your own surface (background, border) in `className`.
 */
export function SpotlightFrame({
  children,
  className,
  color = 'purple',
}: {
  children: ReactNode;
  className?: string;
  color?: SpotlightColor;
}) {
  const { ref, style } = useSpotlight<HTMLDivElement>(color);
  return (
    <div ref={ref} className={className ? `nl-spotlight ${className}` : 'nl-spotlight'} style={style}>
      <SpotlightGlow />
      {children}
    </div>
  );
}
