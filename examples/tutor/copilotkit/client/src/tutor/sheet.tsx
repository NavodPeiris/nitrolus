import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from 'react';
import { Avatar } from './icons';

/** Heights the phone sheet rests at, as fractions of the screen. */
const SNAP_POINTS = [0.55, 0.92];
/** Let go below this share of the lowest height and the sheet closes. */
const CLOSE_BELOW = 0.6;
/** A press that moves less than this is a click on the handle. */
const DRAG_SLOP = 4;
const TALLEST = SNAP_POINTS[SNAP_POINTS.length - 1]!;

/** Whether a media query matches, kept up to date as the window changes. */
export function useMediaQuery(query: string) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => matchMedia(query).matches);
}

/** The round button in the corner that opens the chat; a dot while a reply streams. */
export function Launcher({ streaming, onClick, ref }: { streaming: boolean; onClick: () => void; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type="button" className="nl-sheet-launcher" aria-label="Open SQL tutor" title="Open SQL tutor" data-streaming={streaming || undefined} onClick={onClick}>
      <Avatar />
    </button>
  );
}

const nearest = (value: number) => SNAP_POINTS.reduce((best, point) => (Math.abs(point - value) < Math.abs(best - value) ? point : best));

/**
 * The chat on a phone: a bottom sheet in a native `<dialog>`, opened with
 * `show()` so the page stays usable (the model reads the editor). The handle
 * drags it between heights, or below the lowest to close; a click steps to
 * the next height. Closing only hides it, so a reply keeps streaming. The
 * chat mounts on first open and then stays. A turn that starts while it's
 * closed opens it, and an open walkthrough grows it to its tallest. Escape
 * (or Android's back) closes the walkthrough first, then the sheet.
 */
export function Sheet({
  open,
  onClose,
  onOpen,
  streaming,
  staged,
  fullscreen,
  closeStage,
  children,
}: {
  open: boolean;
  onClose: () => void;
  onOpen: () => void;
  streaming: boolean;
  staged: boolean;
  fullscreen: boolean;
  closeStage: () => void;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.show();
    if (!open && dialog.open) {
      // Focus in the sheet goes back to the round button.
      const hadFocus = dialog.contains(document.activeElement);
      dialog.close();
      if (hadFocus) launcherRef.current?.focus();
    }
  }, [open]);

  // A turn that starts while the sheet is closed (a suggestion, a starter) opens it.
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (streaming && !wasStreaming.current && !open) onOpen();
    wasStreaming.current = streaming;
  }, [streaming]); // eslint-disable-line react-hooks/exhaustive-deps

  const [height, setHeight] = useState(TALLEST);
  const [dragHeight, setDragHeight] = useState<number>();
  const drag = useRef<{ y: number; from: number; moved: boolean }>(undefined);
  useEffect(() => {
    if (staged) setHeight(TALLEST);
  }, [staged]);

  return (
    <>
      {!open && <Launcher ref={launcherRef} streaming={streaming} onClick={onOpen} />}
      <dialog
        ref={dialogRef}
        className="nl-sheet"
        aria-label="SQL tutor"
        data-side="bottom"
        data-dragging={dragHeight !== undefined || undefined}
        style={{ '--nl-sheet-height': `${((dragHeight ?? height) * 100).toFixed(2)}dvh` } as CSSProperties}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return;
          // A dialog inside the chat (a page) handles its own; in fullscreen the chat does.
          const inner = (event.target as Element).closest('dialog');
          if ((inner && inner !== dialogRef.current) || fullscreen) return;
          event.preventDefault();
          if (staged) closeStage();
          else onClose();
        }}
        // Android's back gesture. React passes a nested dialog's (a page's)
        // `cancel` up the tree too; that one closes itself.
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          if (staged && !fullscreen) closeStage();
          else onClose();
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
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start) return;
            const dy = start.y - event.clientY;
            if (Math.abs(dy) > DRAG_SLOP) start.moved = true;
            if (start.moved) setDragHeight(Math.min(1, Math.max(0.1, start.from + dy / window.innerHeight)));
          }}
          onPointerUp={() => {
            if (!drag.current?.moved) return;
            const at = dragHeight ?? height;
            setDragHeight(undefined);
            if (at < SNAP_POINTS[0]! * CLOSE_BELOW) onClose();
            else setHeight(nearest(at));
          }}
          onPointerCancel={() => {
            drag.current = undefined;
            setDragHeight(undefined);
          }}
          onClick={() => {
            const moved = drag.current?.moved;
            drag.current = undefined;
            if (!moved) setHeight(SNAP_POINTS.find((point) => point > height + 0.01) ?? SNAP_POINTS[0]!);
          }}
        />
        {mounted && children}
      </dialog>
    </>
  );
}
