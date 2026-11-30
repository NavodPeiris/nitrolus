import { forwardRef, useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { Avatar } from './icons';
import { TutorPanel } from './Panel';
import type { Tutor } from './use-tutor';

/** Heights the sheet rests at, as fractions of the screen. */
const SNAP_POINTS = [0.55, 0.92];
/** Let go below this share of the lowest height and the sheet closes. */
const CLOSE_BELOW = 0.6;
/** A press that moves less than this is a click on the handle. */
const DRAG_SLOP = 4;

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

/** The round floating button that opens the chat; a dot while a reply streams. */
export const Launcher = forwardRef<HTMLButtonElement, { label: string; streaming: boolean; onClick: () => void }>(function Launcher(
  { label, streaming, onClick },
  ref,
) {
  return (
    <button ref={ref} type="button" className="nl-sheet-launcher" aria-label={label} title={label} data-streaming={streaming || undefined} onClick={onClick}>
      <Avatar />
    </button>
  );
});

const nearest = (value: number) => SNAP_POINTS.reduce((best, point) => (Math.abs(point - value) < Math.abs(best - value) ? point : best));
const tallest = SNAP_POINTS[SNAP_POINTS.length - 1]!;

/**
 * The chat on a phone: a bottom sheet in a non-modal `<dialog>` (the page
 * stays usable, so the model reads the editor), dragged between heights by
 * its handle. Closing only hides it: the reply keeps streaming in `useTutor`
 * and the panel, mounted on first open, keeps its place. A turn that starts
 * while it's closed opens it. Escape (or Android's back) closes a
 * walkthrough first, then the sheet.
 */
export function TutorSheet({ tutor, open, onOpenChange, label }: { tutor: Tutor; open: boolean; onOpenChange: (open: boolean) => void; label: string }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  // Focus inside the sheet when it closes moves to the launcher, once it's there.
  const returnFocus = useRef(false);
  const close = () => {
    if (tutor.fullscreen) tutor.toggleFullscreen();
    returnFocus.current = !!dialogRef.current?.contains(document.activeElement);
    onOpenChange(false);
  };
  useEffect(() => {
    if (open || !returnFocus.current) return;
    returnFocus.current = false;
    launcherRef.current?.focus();
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && !dialog?.open) dialog?.show();
    if (!open && dialog?.open) dialog.close();
  }, [open]);

  // A turn that starts while the sheet is closed opens it.
  const latest = useRef({ open, onOpenChange });
  latest.current = { open, onOpenChange };
  const wasStreaming = useRef(tutor.streaming);
  useEffect(() => {
    if (tutor.streaming && !wasStreaming.current && !latest.current.open) latest.current.onOpenChange(true);
    wasStreaming.current = tutor.streaming;
  }, [tutor.streaming]);

  // The height; a walkthrough takes the thread's place, so the sheet grows
  // to its tallest for it.
  const [height, setHeight] = useState(tallest);
  const [dragHeight, setDragHeight] = useState<number>();
  const drag = useRef<{ y: number; from: number; moved: boolean }>(undefined);
  const staged = !!tutor.stage;
  useEffect(() => {
    if (staged) setHeight(tallest);
  }, [staged]);

  const onHandleDown = (event: PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { y: event.clientY, from: height, moved: false };
  };
  const onHandleMove = (event: PointerEvent<HTMLButtonElement>) => {
    const start = drag.current;
    if (!start) return;
    const dy = start.y - event.clientY;
    if (Math.abs(dy) > DRAG_SLOP) start.moved = true;
    if (start.moved) setDragHeight(Math.min(1, Math.max(0.1, start.from + dy / window.innerHeight)));
  };
  const onHandleUp = () => {
    if (!drag.current?.moved) return;
    const at = dragHeight ?? height;
    setDragHeight(undefined);
    if (at < SNAP_POINTS[0]! * CLOSE_BELOW) close();
    else setHeight(nearest(at));
  };
  // A click (or Enter) on the handle steps to the next height.
  const onHandleClick = () => {
    const moved = drag.current?.moved;
    drag.current = undefined;
    if (!moved) setHeight(SNAP_POINTS.find((point) => point > height + 0.01) ?? SNAP_POINTS[0]!);
  };

  const back = () => {
    if (tutor.stage) tutor.closeStage();
    else close();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    // A dialog inside the chat (a page) handles its own.
    const inner = (event.target as Element).closest('dialog, [role="dialog"]');
    if (inner && inner !== dialogRef.current) return;
    event.preventDefault();
    back();
  };

  const style = { '--nl-sheet-height': `${((dragHeight ?? height) * 100).toFixed(2)}dvh` } as CSSProperties;
  return (
    <>
      {!open && <Launcher ref={launcherRef} label={label} streaming={tutor.streaming} onClick={() => onOpenChange(true)} />}
      <dialog
        ref={dialogRef}
        className="nl-sheet"
        aria-label="SQL tutor"
        data-side="bottom"
        data-dragging={dragHeight !== undefined || undefined}
        style={style}
        onKeyDown={onKeyDown}
        // Android's back gesture (and Escape the browser handles itself).
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          back();
        }}
      >
        <button
          type="button"
          className="nl-sheet-handle"
          aria-label="Resize the chat"
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={() => {
            drag.current = undefined;
            setDragHeight(undefined);
          }}
          onClick={onHandleClick}
        />
        {mounted && <TutorPanel tutor={tutor} mobile onClose={close} />}
      </dialog>
    </>
  );
}
