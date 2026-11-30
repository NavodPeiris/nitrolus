import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent, type ReactNode, type Ref } from 'react';
import { Avatar } from './icons';

/** Heights the sheet rests at, as fractions of the screen. */
const SNAP = [0.55, 0.92];
/** Let go below this share of the lowest height and the sheet closes. */
const CLOSE_BELOW = 0.6;
/** A press that moves less than this is a click on the handle. */
const SLOP = 4;
const TALLEST = SNAP[SNAP.length - 1]!;

/** Whether a media query matches, kept up to date as the window changes. */
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (onChange) => {
      const list = matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => matchMedia(query).matches,
  );
}

/** The round button in the corner that opens the chat, with a dot while a reply streams. */
export function Launcher({ ref, streaming, onClick }: { ref?: Ref<HTMLButtonElement>; streaming: boolean; onClick: () => void }) {
  return (
    <button ref={ref} type="button" className="nl-sheet-launcher" aria-label="Open SQL tutor" title="Open SQL tutor" data-streaming={streaming || undefined} onClick={onClick}>
      <Avatar />
    </button>
  );
}

/**
 * The chat on a phone: a bottom sheet in a native `<dialog>` opened with
 * `show()`, so the page stays usable. The handle drags it between heights,
 * or below the lowest to close. Closing only hides it: the chat mounts on
 * first open and stays, so a reply keeps streaming. Escape (or Android's
 * back) closes a walkthrough first, then the sheet.
 */
export function ChatSheet({ open, onOpenChange, streaming, closeStage, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  streaming: boolean;
  /** Set while a walkthrough is open in the chat. */
  closeStage?: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    const dialog = ref.current;
    if (open && dialog && !dialog.open) dialog.show();
    if (!open && dialog?.open) dialog.close();
  }, [open]);

  // A turn that starts while the sheet is closed opens it.
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (streaming && !wasStreaming.current && !open) onOpenChange(true);
    wasStreaming.current = streaming;
  }, [streaming]); // eslint-disable-line react-hooks/exhaustive-deps

  // A walkthrough takes the thread's place, so the sheet grows to its tallest.
  const [height, setHeight] = useState(TALLEST);
  const [dragHeight, setDragHeight] = useState<number>();
  const drag = useRef<{ y: number; from: number; moved: boolean }>(undefined);
  const staged = !!closeStage;
  useEffect(() => {
    if (staged) setHeight(TALLEST);
  }, [staged]);

  const onMove = (event: PointerEvent) => {
    const start = drag.current;
    if (!start) return;
    const dy = start.y - event.clientY;
    if (Math.abs(dy) > SLOP) start.moved = true;
    if (start.moved) setDragHeight(Math.min(1, Math.max(0.1, start.from + dy / window.innerHeight)));
  };
  const onUp = () => {
    if (!drag.current?.moved) return;
    const at = dragHeight ?? height;
    setDragHeight(undefined);
    if (at < SNAP[0]! * CLOSE_BELOW) onOpenChange(false);
    else setHeight(SNAP.reduce((best, point) => (Math.abs(point - at) < Math.abs(best - at) ? point : best)));
  };
  // A click (or Enter) on the handle steps to the next height.
  const onClick = () => {
    const moved = drag.current?.moved;
    drag.current = undefined;
    if (!moved) setHeight(SNAP.find((point) => point > height + 0.01) ?? SNAP[0]!);
  };
  const back = () => (closeStage ? closeStage() : onOpenChange(false));

  return (
    <dialog
      ref={ref}
      className="nl-sheet"
      aria-label="SQL tutor"
      data-side="bottom"
      data-dragging={dragHeight !== undefined || undefined}
      style={{ '--nl-sheet-height': `${((dragHeight ?? height) * 100).toFixed(2)}dvh` } as CSSProperties}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        // A dialog inside the chat (a page) handles its own.
        if ((event.target as Element).closest('dialog') !== ref.current) return;
        event.preventDefault();
        back();
      }}
      onCancel={(event) => {
        // React passes a page dialog's cancel up the tree: that one closes itself.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        back();
      }}
    >
      <button
        type="button"
        className="nl-sheet-handle"
        aria-label="Resize the chat"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { y: event.clientY, from: height, moved: false };
        }}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => {
          drag.current = undefined;
          setDragHeight(undefined);
        }}
        onClick={onClick}
      />
      {mounted && children}
    </dialog>
  );
}
