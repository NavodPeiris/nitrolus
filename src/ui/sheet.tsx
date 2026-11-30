import type { UIMessage } from 'ai';
import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { AssistantPanel, type AssistantPanelProps } from './panel.js';
import { AssistantAvatar } from './thread.js';

/** Heights a bottom sheet rests at, as fractions of the screen. */
const SNAP_POINTS = [0.55, 0.92];
/** Let go below this share of the lowest height and the sheet closes. */
const CLOSE_BELOW = 0.6;
/** A press that moves less than this is a click on the handle. */
const DRAG_SLOP = 4;

export interface AssistantSheetProps<M extends UIMessage, ITEM, OUT> extends Omit<AssistantPanelProps<M, ITEM, OUT>, 'onClose'> {
  /** Open it from your own state; leave it out and the sheet keeps its own. */
  open?: boolean;
  /** Open on first render (uncontrolled). */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Where it slides in from: the bottom on `mobile`, the right otherwise. */
  side?: 'right' | 'bottom';
  /** Blocks the page behind a backdrop while open (focus stays in the
   * sheet). Off by default, so the page stays usable beside the chat: the
   * assistant can read what the user is doing there. */
  modal?: boolean;
  /** What the floating button shows (the assistant's picture by default);
   * `false` for no button, when you open it from your own (`open`). */
  launcher?: ReactNode | false;
  /** The floating button's name: "Open <brand>" for a text brand. */
  label?: string;
  /** Opens the sheet when a turn starts while it's closed, e.g. a button on
   * the page that calls `assistant.send` (on by default). */
  openOnTurn?: boolean;
  /** A bottom sheet's resting heights as fractions of the screen, lowest
   * first. It opens at the highest; drag the handle between them, or below
   * the lowest to close. */
  snapPoints?: number[];
}

function showDialog(dialog: HTMLDialogElement, modal: boolean) {
  if (modal && typeof dialog.showModal === 'function') dialog.showModal();
  else if (typeof dialog.show === 'function') dialog.show();
  else dialog.setAttribute('open', '');
}

function hideDialog(dialog: HTMLDialogElement) {
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

export interface AssistantLauncherProps {
  /** Its accessible name and tooltip, e.g. "Open Helper". */
  label: string;
  onClick: () => void;
  /** Shows a dot while a reply streams, e.g. `assistant.isStreaming`. */
  streaming?: boolean;
  /** What it shows: the assistant's picture by default. */
  children?: ReactNode;
  className?: string;
}

/**
 * The round floating button that opens the assistant, in the corner of the
 * screen. `AssistantSheet` shows it while closed; use it on its own to open
 * an `AssistantPanel` in a layout of yours.
 *
 * ```tsx
 * {open ? <AssistantPanel {...panel} onClose={() => setOpen(false)} />
 *       : <AssistantLauncher label="Open Helper" onClick={() => setOpen(true)} />}
 * ```
 */
export const AssistantLauncher = forwardRef<HTMLButtonElement, AssistantLauncherProps>(function AssistantLauncher(
  { label, onClick, streaming = false, children, className },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={className ? `nl-sheet-launcher ${className}` : 'nl-sheet-launcher'}
      aria-label={label}
      title={label}
      data-streaming={streaming || undefined}
      onClick={onClick}
    >
      {children ?? <AssistantAvatar />}
    </button>
  );
});

const nearest = (points: number[], value: number) =>
  points.reduce((best, point) => (Math.abs(point - value) < Math.abs(best - value) ? point : best), points[0]!);

/**
 * `AssistantPanel` in a sheet that a floating button opens: from the right
 * on a wide screen, from the bottom on `mobile`, where the handle drags it
 * between heights. Closing only hides it: a reply keeps streaming (the
 * conversation lives in `useAssistant`, outside the sheet) and is there when
 * it opens again. Escape closes an open result first, then the sheet.
 *
 * ```tsx
 * const mobile = useMediaQuery('(max-width: 800px)');
 * const assistant = useAssistant({ api: '/api/chat', mobile });
 * <AssistantSheet assistant={assistant} brand="Helper" empty={{ title: 'Ask me anything' }} />
 * ```
 */
export function AssistantSheet<M extends UIMessage, ITEM = unknown, OUT = never>({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  side,
  modal = false,
  launcher,
  label,
  openOnTurn = true,
  snapPoints = SNAP_POINTS,
  ...panel
}: AssistantSheetProps<M, ITEM, OUT>) {
  const { assistant, brand } = panel;
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = openProp ?? ownOpen;
  const placement = side ?? (assistant.mobile ? 'bottom' : 'right');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  // The panel mounts on first open and then stays, so the thread keeps its
  // scroll and drafts while the sheet is closed.
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOwnOpen(next);
    onOpenChange?.(next);
  };
  // Focus goes back to the launcher once it's on screen again.
  const returnFocus = useRef(false);
  const close = () => {
    // Leaving the sheet leaves fullscreen too, so it opens as a sheet again.
    if (assistant.stage.fullscreen) assistant.stage.toggleFullscreen();
    returnFocus.current = !!dialogRef.current?.contains(document.activeElement);
    setOpen(false);
  };
  useEffect(() => {
    if (open || !returnFocus.current) return;
    returnFocus.current = false;
    launcherRef.current?.focus();
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) showDialog(dialog, modal);
    if (!open && dialog.open) hideDialog(dialog);
  }, [open, modal]);

  // A turn that starts while the sheet is closed opens it.
  const latest = useRef({ open, setOpen, openOnTurn });
  latest.current = { open, setOpen, openOnTurn };
  const streaming = assistant.isStreaming;
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    const { open: isOpen, setOpen: set, openOnTurn: follow } = latest.current;
    if (streaming && !wasStreaming.current && !isOpen && follow) set(true);
    wasStreaming.current = streaming;
  }, [streaming]);

  // A bottom sheet's height; a result opened on a phone takes the chat's
  // place, so the sheet grows to its tallest for it.
  const [height, setHeight] = useState(snapPoints[snapPoints.length - 1]!);
  const [dragHeight, setDragHeight] = useState<number>();
  const drag = useRef<{ y: number; from: number; moved: boolean } | undefined>(undefined);
  const staged = !!assistant.stage.open;
  useEffect(() => {
    if (staged) setHeight(snapPoints[snapPoints.length - 1]!);
  }, [staged]); // eslint-disable-line react-hooks/exhaustive-deps

  const onHandleDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { y: event.clientY, from: height, moved: false };
  };
  const onHandleMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const start = drag.current;
    if (!start) return;
    const dy = start.y - event.clientY;
    if (Math.abs(dy) > DRAG_SLOP) start.moved = true;
    if (start.moved) setDragHeight(Math.min(1, Math.max(0.1, start.from + dy / window.innerHeight)));
  };
  const onHandleUp = () => {
    const start = drag.current;
    if (!start?.moved) return;
    const at = dragHeight ?? height;
    setDragHeight(undefined);
    if (at < snapPoints[0]! * CLOSE_BELOW) close();
    else setHeight(nearest(snapPoints, at));
  };
  // A click (or Enter) on the handle steps to the next height.
  const onHandleClick = () => {
    if (drag.current?.moved) return void (drag.current = undefined);
    drag.current = undefined;
    const next = snapPoints.find((point) => point > height + 0.01);
    setHeight(next ?? snapPoints[0]!);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    // A dialog inside the chat (a page, a confirmation) handles its own.
    const inner = (event.target as Element).closest?.('dialog, [role="dialog"]');
    if (inner && inner !== dialogRef.current) return;
    // In fullscreen the stage closes its result, then leaves fullscreen.
    if (assistant.stage.fullscreen) return;
    event.preventDefault();
    if (assistant.stage.open) assistant.stage.close();
    else close();
  };

  const name = typeof brand === 'string' ? brand : 'Assistant';
  const style =
    placement === 'bottom' ? ({ '--nl-sheet-height': `${((dragHeight ?? height) * 100).toFixed(2)}dvh` } as CSSProperties) : undefined;

  return (
    <>
      {launcher !== false && !open && (
        <AssistantLauncher ref={launcherRef} label={label ?? `Open ${name}`} streaming={streaming} onClick={() => setOpen(true)}>
          {launcher}
        </AssistantLauncher>
      )}
      <dialog
        ref={dialogRef}
        className="nl-sheet"
        aria-label={name}
        data-side={placement}
        data-dragging={dragHeight !== undefined || undefined}
        style={style}
        onKeyDown={onKeyDown}
        // Android's back gesture (and Escape the browser handles itself).
        onCancel={(event) => {
          // React passes a dialog's cancel up to the dialogs around it: a
          // page's dialog inside the chat closes by itself, not the sheet.
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          if (assistant.stage.open && !assistant.stage.fullscreen) assistant.stage.close();
          else close();
        }}
        // A click on a modal sheet's backdrop lands on the dialog itself.
        onClick={(event) => {
          if (modal && event.target === event.currentTarget) close();
        }}
      >
        {placement === 'bottom' && (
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
        )}
        {mounted && <AssistantPanel {...panel} onClose={close} />}
      </dialog>
    </>
  );
}
