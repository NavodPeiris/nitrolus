import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from 'react';
import { Avatar } from './icons';

/** Heights the phone sheet rests at, as shares of the screen, lowest first. */
const SNAP = [0.55, 0.92];
const TALLEST = SNAP[SNAP.length - 1]!;
/** Let go below this share of the lowest height and the sheet closes. */
const CLOSE_BELOW = 0.6;
/** A press that moves less than this (px) is a click on the handle. */
const SLOP = 4;

/** The round button in the corner that opens the chat while it's closed,
 * with a dot while a reply streams. */
export function Launcher({ label, streaming, onClick, ref }: { label: string; streaming: boolean; onClick: () => void; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type="button" className="nl-sheet-launcher" aria-label={label} title={label} data-streaming={streaming || undefined} onClick={onClick}>
      <Avatar />
    </button>
  );
}

/**
 * The chat on a phone: a bottom sheet in a native <dialog>, opened with
 * `show()` so the page stays usable (the tutor reads the editor). The handle
 * drags it between heights, a click on it steps to the next, and letting go
 * low closes it. Closing only hides it; the chat mounts on first open and
 * stays. A turn that starts while it's closed opens it, and an open
 * walkthrough grows it to its tallest. Closed, the corner button shows.
 */
export function Sheet({
  label,
  launcherLabel,
  open,
  onOpen,
  onClose,
  onEscape,
  streaming,
  staged,
  children,
}: {
  label: string;
  launcherLabel: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** Escape or Android's back gesture: closes a walkthrough, then the sheet. */
  onEscape: () => void;
  streaming: boolean;
  staged: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) dialog?.show();
    if (!open && dialog?.open) {
      // Focus inside goes to the corner button, which has rendered by now.
      const hadFocus = dialog.contains(document.activeElement);
      dialog.close();
      if (hadFocus) launcher.current?.focus();
    }
  }, [open]);

  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (streaming && !wasStreaming.current && !open) onOpen();
    wasStreaming.current = streaming;
  }, [streaming]);

  const [height, setHeight] = useState(TALLEST);
  const [dragHeight, setDragHeight] = useState<number>();
  const drag = useRef<{ y: number; from: number; moved: boolean }>(undefined);
  useEffect(() => {
    if (staged) setHeight(TALLEST);
  }, [staged]);

  const onDown = (event: PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { y: event.clientY, from: height, moved: false };
  };
  const onMove = (event: PointerEvent<HTMLButtonElement>) => {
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
    if (at < SNAP[0]! * CLOSE_BELOW) onClose();
    else setHeight(SNAP.reduce((best, point) => (Math.abs(point - at) < Math.abs(best - at) ? point : best)));
  };
  const onClick = () => {
    const moved = drag.current?.moved;
    drag.current = undefined;
    if (!moved) setHeight(SNAP.find((point) => point > height + 0.01) ?? SNAP[0]!);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    // A dialog inside the chat (a page) closes itself.
    if ((event.target as Element).closest('dialog') !== ref.current) return;
    event.preventDefault();
    onEscape();
  };

  return (
    <>
      {!open && <Launcher ref={launcher} label={launcherLabel} streaming={streaming} onClick={onOpen} />}
      <dialog
        ref={ref}
        className="nl-sheet"
        aria-label={label}
        data-side="bottom"
        data-dragging={dragHeight !== undefined || undefined}
        style={{ '--nl-sheet-height': `${((dragHeight ?? height) * 100).toFixed(2)}dvh` } as CSSProperties}
        onKeyDown={onKeyDown}
        onCancel={(event) => {
          // React passes an inner dialog's cancel up the tree too; leave it be.
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          onEscape();
        }}
      >
        <button
          type="button"
          className="nl-sheet-handle"
          aria-label="Resize the chat"
          onPointerDown={onDown}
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
    </>
  );
}
