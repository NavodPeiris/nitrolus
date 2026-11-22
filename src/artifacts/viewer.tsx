import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

export type ArtifactTheme = "light" | "dark";
export type ArtifactThemeState = { theme: ArtifactTheme; locked: boolean };
export type ArtifactFrameState = "loading" | "ready" | "blocked";

export interface ArtifactFrameProps {
  html: string;
  title: string;
  theme: ArtifactTheme;
  themeable?: boolean;
  shellUrl: string;
  namespace?: string;
  className?: string;
  height?: number | string;
  style?: React.CSSProperties;
  loading?: ReactNode;
  blocked?: ReactNode;
  onState?: (state: ArtifactFrameState) => void;
  onThemeState?: (state: ArtifactThemeState) => void;
  onThemeLocked?: (theme: ArtifactTheme) => void;
}

const isMessage = (
  data: unknown,
): data is {
  type: string;
  channel: string;
  theme?: unknown;
  locked?: unknown;
} =>
  !!data &&
  typeof data === "object" &&
  typeof (data as { type?: unknown }).type === "string" &&
  typeof (data as { channel?: unknown }).channel === "string";

/**
 * Renders generated HTML only through the opaque-origin shell and accepts
 * bridge messages only from that shell on this frame's private channel.
 */
export function ArtifactFrame({
  html,
  title,
  theme,
  themeable = true,
  shellUrl,
  namespace = "nitrolus-artifact",
  className,
  height = 480,
  style,
  loading,
  blocked,
  onState,
  onThemeState,
  onThemeLocked,
}: ArtifactFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const channel = useMemo(() => crypto.randomUUID(), [html]);
  const loads = useRef(0);
  const [state, setState] = useState<ArtifactFrameState>("loading");

  useEffect(() => {
    loads.current = 0;
    setState("loading");
    onState?.("loading");
  }, [channel]);

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (
        event.source !== frame.current?.contentWindow ||
        event.origin !== "null" ||
        !isMessage(event.data) ||
        event.data.channel !== channel
      )
        return;
      if (event.data.type === `${namespace}:ready`) {
        setState("ready");
        onState?.("ready");
      } else if (event.data.type === `${namespace}:blocked`) {
        setState("blocked");
        onState?.("blocked");
      } else if (
        event.data.type === `${namespace}:theme-state` &&
        (event.data.theme === "light" || event.data.theme === "dark") &&
        typeof event.data.locked === "boolean"
      ) {
        onThemeState?.({
          theme: event.data.theme,
          locked: event.data.locked,
        });
        if (event.data.locked) onThemeLocked?.(event.data.theme);
      }
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [channel, namespace, onState, onThemeState, onThemeLocked]);

  useEffect(() => {
    if (state === "ready" && themeable)
      frame.current?.contentWindow?.postMessage(
        { type: `${namespace}:theme`, channel, theme },
        "*",
      );
  }, [theme, themeable, state, channel, namespace]);

  const onLoad = () => {
    if (++loads.current > 1) {
      setState("blocked");
      onState?.("blocked");
      return;
    }
    frame.current?.contentWindow?.postMessage(
      { type: `${namespace}:init`, channel, html, title, theme, themeable },
      "*",
    );
  };

  if (state === "blocked")
    return (
      <>
        {blocked ?? (
          <div role="note">
            This page tried to do something it isn't allowed to, so it was
            stopped.
          </div>
        )}
      </>
    );

  return (
    <>
      {state === "loading" && loading}
      <iframe
        key={channel}
        ref={frame}
        src={shellUrl}
        title={title}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        onLoad={onLoad}
        className={className}
        style={{ border: 0, width: "100%", height, ...style }}
        aria-busy={state === "loading"}
      />
    </>
  );
}

export interface ArtifactViewerControls {
  revision: number;
  latest: number;
  enlarged: boolean;
  themeable: boolean;
  theme: ArtifactTheme;
  shownTheme: ArtifactTheme;
  locked: boolean;
  canDownload: boolean;
  onRevisionChange: (revision: number) => void;
  onThemeToggle: () => void;
  onEnlargeToggle: () => void;
  onDownload: () => void;
  onClose: () => void;
}

export type ArtifactViewerAction = {
  icon:
    | "previous"
    | "next"
    | "light"
    | "dark"
    | "download"
    | "enlarge"
    | "restore"
    | "close";
  ariaLabel: string;
  disabled?: boolean;
  onClick: () => void;
};

/** Keeps loading, error, and rendered artifact content mutually exclusive. */
export function ArtifactViewerBody({
  pending,
  failed,
  className,
  loading,
  error,
  children,
}: {
  pending: boolean;
  failed: boolean;
  className?: string;
  loading: ReactNode;
  error: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={className} aria-busy={pending}>
      {pending ? loading : failed ? error : children}
    </div>
  );
}

/** Generic toolbar mechanics with product-provided heading, labels and buttons. */
export function ArtifactViewerToolbar({
  controls,
  heading,
  revisionTotal,
  status,
  labels,
  className,
  navigationClassName,
  renderAction,
}: {
  controls: ArtifactViewerControls;
  heading: (
    revision: number,
    latest: number,
    revisionTotal?: number,
    status?: string,
  ) => ReactNode;
  revisionTotal?: number;
  status?: string;
  labels: {
    previous: string;
    next: string;
    light: string;
    dark: string;
    download: string;
    enlarge: string;
    restore: string;
    close: string;
  };
  className?: string;
  navigationClassName?: string;
  renderAction: (action: ArtifactViewerAction) => ReactNode;
}) {
  const {
    revision,
    latest,
    themeable,
    shownTheme,
    locked,
    enlarged,
    canDownload,
  } = controls;
  const navigation: ArtifactViewerAction[] =
    latest > 1
      ? [
      {
        icon: "previous",
        ariaLabel: labels.previous,
        disabled: revision <= 1,
        onClick: () => controls.onRevisionChange(revision - 1),
      },
      {
        icon: "next",
        ariaLabel: labels.next,
        disabled: revision >= latest,
        onClick: () => controls.onRevisionChange(revision + 1),
      },
        ]
      : [];
  const actions: ArtifactViewerAction[] = [];
  if (themeable)
    actions.push({
      icon: shownTheme === "dark" ? "light" : "dark",
      ariaLabel: shownTheme === "dark" ? labels.light : labels.dark,
      disabled: locked,
      onClick: controls.onThemeToggle,
    });
  actions.push(
    {
      icon: "download",
      ariaLabel: labels.download,
      disabled: !canDownload,
      onClick: controls.onDownload,
    },
    {
      icon: enlarged ? "restore" : "enlarge",
      ariaLabel: enlarged ? labels.restore : labels.enlarge,
      onClick: controls.onEnlargeToggle,
    },
    { icon: "close", ariaLabel: labels.close, onClick: controls.onClose },
  );
  return (
    <div className={className}>
      {heading(revision, latest, revisionTotal, status)}
      {navigation.length > 0 && (
        <div className={navigationClassName}>
          {navigation.map((action) => (
            <Fragment key={action.icon}>{renderAction(action)}</Fragment>
          ))}
        </div>
      )}
      {actions.map((action) => (
        <Fragment key={action.icon}>{renderAction(action)}</Fragment>
      ))}
    </div>
  );
}

export function artifactFileName(name: string, revision: number) {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
  return `${slug || "artifact"}-revision-${revision}.html`;
}

export function useArtifactViewerState({
  initialRevision,
  initialTheme,
}: {
  initialRevision: number;
  initialTheme: ArtifactTheme;
}) {
  const [revision, setRevision] = useState(initialRevision);
  const [enlarged, setEnlarged] = useState(false);
  const [theme, setTheme] = useState(initialTheme);
  const [themeState, setThemeState] = useState<ArtifactThemeState>();
  const locked = themeState?.locked === true;
  const shownTheme = locked ? themeState.theme : theme;
  return {
    revision,
    enlarged,
    theme,
    themeState,
    locked,
    shownTheme,
    goTo: (next: number) => {
      setThemeState(undefined);
      setRevision(next);
    },
    onThemeState: setThemeState,
    toggleEnlarged: () => setEnlarged((value) => !value),
    toggleTheme: () => setTheme(shownTheme === "dark" ? "light" : "dark"),
  };
}
