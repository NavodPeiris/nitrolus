import { useEffect, useMemo, useRef, useState } from 'react';

export interface OpenStage<ITEM> {
  chatId: string;
  id: string;
  item: ITEM;
  /** Opening it maximized the chat, so closing it restores the panel. */
  maximized: boolean;
}

/**
 * A chat's fullscreen and its stage: a result (a player, an editor) opened
 * beside the thread. Opening one maximizes the chat on a wide screen; on a
 * phone the result takes the thread's place. A stage belongs to the chat it
 * was opened in, so it doesn't follow into a new one. Escape closes the
 * stage, then leaves fullscreen (not while a dialog has focus).
 */
export function useChatStage<ITEM>({ chatId, mobile = false }: { chatId: string; mobile?: boolean }) {
  const [fullscreen, setFullscreen] = useState(false);
  const [open, setOpen] = useState<OpenStage<ITEM>>();
  const stage = open?.chatId === chatId ? open : undefined;

  const close = () => {
    if (open?.maximized) setFullscreen(false);
    setOpen(undefined);
  };
  const toggleFullscreen = () => {
    if (fullscreen) setOpen(undefined);
    setFullscreen((value) => !value);
  };

  const onEscape = useRef(() => {});
  useEffect(() => {
    onEscape.current = () => (open ? close() : setFullscreen(false));
  });
  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const inDialog = event
        .composedPath()
        .some((node) => node instanceof Element && node.getAttribute('role') === 'dialog');
      if (event.key === 'Escape' && !event.defaultPrevented && !inDialog) onEscape.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen]);

  /** For the results in the thread: which one is open, and how to open
   * one. Stable between renders, as cards read it while a reply streams. */
  const context = useMemo(
    () => ({
      openId: stage?.id,
      mobile,
      open: (id: string, item: ITEM) => {
        const maximize = !mobile && !fullscreen;
        if (maximize) setFullscreen(true);
        setOpen({ chatId, id, item, maximized: maximize || (!!stage?.maximized && fullscreen) });
      },
    }),
    [stage, mobile, fullscreen, chatId],
  );

  return { fullscreen, toggleFullscreen, stage, close, context };
}
