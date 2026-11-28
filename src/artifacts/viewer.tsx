import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

export type ArtifactTheme = "light" | "dark";
export type ArtifactThemeState = { theme: ArtifactTheme; locked: boolean };
export type ArtifactFrameState = "loading" | "ready" | "blocked";

/** Playback a scene-script explainer reports: numbers and booleans only,
 * never page text. `progress` is the share of the current step, 0 to 1. */
export type ArtifactPlayback = {
  steps: number;
  step: number;
  progress: number;
  playing: boolean;
  ended: boolean;
};
/** What the viewer can ask an explainer to do. */
export type ArtifactPlaybackCommand =
  | { command: "seek"; step: number }
  | { command: "toggle" };

/** Most steps an explainer reports: the kit's scene limit. */
export const MAX_PLAYBACK_STEPS = 14;

const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max;

/** The playback in an untrusted message, rebuilt from its validated fields,
 * or undefined. */
export function readArtifactPlayback(
  data: unknown,
): ArtifactPlayback | undefined {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Partial<Record<keyof ArtifactPlayback, unknown>>;
  if (
    !isInt(d.steps, 1, MAX_PLAYBACK_STEPS) ||
    !isInt(d.step, 0, d.steps - 1) ||
    typeof d.progress !== "number" ||
    !(d.progress >= 0 && d.progress <= 1) ||
    typeof d.playing !== "boolean" ||
    typeof d.ended !== "boolean"
  )
    return undefined;
  return {
    steps: d.steps,
    step: d.step,
    progress: d.progress,
    playing: d.playing,
    ended: d.ended,
  };
}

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
  /** Playback of a scene-script explainer, for a timeline in your header.
   * Passing it tells the page the viewer shows its progress, so the page
   * hides its own. */
  onPlayback?: (playback: ArtifactPlayback) => void;
  /** Set, while the page is ready, to a function that sends it seek and
   * play/pause commands. */
  playbackCommand?: RefObject<
    ((command: ArtifactPlaybackCommand) => void) | undefined
  >;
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
  onPlayback,
  playbackCommand,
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
      } else if (event.data.type === `${namespace}:playback`) {
        const playback = readArtifactPlayback(event.data);
        if (playback) onPlayback?.(playback);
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
  }, [channel, namespace, onState, onThemeState, onThemeLocked, onPlayback]);

  useEffect(() => {
    if (state === "ready" && themeable)
      frame.current?.contentWindow?.postMessage(
        { type: `${namespace}:theme`, channel, theme },
        "*",
      );
  }, [theme, themeable, state, channel, namespace]);

  useEffect(() => {
    if (!playbackCommand || state !== "ready") return;
    playbackCommand.current = (command) =>
      frame.current?.contentWindow?.postMessage(
        { type: `${namespace}:playback-command`, channel, ...command },
        "*",
      );
    return () => {
      playbackCommand.current = undefined;
    };
  }, [channel, namespace, playbackCommand, state]);

  const onLoad = () => {
    if (++loads.current > 1) {
      setState("blocked");
      onState?.("blocked");
      return;
    }
    frame.current?.contentWindow?.postMessage(
      {
        type: `${namespace}:init`,
        channel,
        html,
        title,
        theme,
        themeable,
        // The page hands its progress over only to a viewer that shows it.
        playbackHost: !!onPlayback,
      },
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
  /** A scene-script explainer's playback, shown as a step timeline. */
  playback?: ArtifactPlayback;
  /** Sends seek and play/pause to the page. */
  onPlaybackCommand?: (command: ArtifactPlaybackCommand) => void;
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
  timelineClassName,
  timelineLabels,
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
  /** Class of the step timeline, e.g. to put it under the row when narrow. */
  timelineClassName?: string;
  timelineLabels?: Partial<ArtifactTimelineLabels>;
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
      {controls.playback && controls.onPlaybackCommand && (
        <ArtifactPlaybackTimeline
          playback={controls.playback}
          onCommand={controls.onPlaybackCommand}
          labels={timelineLabels}
          className={timelineClassName}
        />
      )}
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

export interface ArtifactTimelineLabels {
  /** The timeline's name. Default "Steps". */
  steps: string;
  /** A step's button, e.g. "Go to step 2 of 6". */
  step: (step: number, steps: number) => string;
  play: string;
  pause: string;
  replay: string;
}

const TIMELINE_LABELS: ArtifactTimelineLabels = {
  steps: "Steps",
  step: (step, steps) => `Go to step ${step} of ${steps}`,
  play: "Play",
  pause: "Pause",
  replay: "Replay",
};

/**
 * A scene-script explainer's steps in the viewer header instead of inside
 * the page: one segment per step, filling as it plays; each jumps to its
 * step, and a button plays, pauses or replays. Only the app's labels are
 * shown, never page text. Styled by the `nl-timeline*` classes.
 */
export function ArtifactPlaybackTimeline({
  playback,
  onCommand,
  labels,
  className,
}: {
  playback: ArtifactPlayback;
  onCommand: (command: ArtifactPlaybackCommand) => void;
  labels?: Partial<ArtifactTimelineLabels>;
  className?: string;
}) {
  const text = { ...TIMELINE_LABELS, ...labels };
  const { steps, step, progress, playing, ended } = playback;
  const toggle = ended ? text.replay : playing ? text.pause : text.play;
  return (
    <nav
      aria-label={text.steps}
      className={["nl-timeline", className].filter(Boolean).join(" ")}
    >
      <button
        type="button"
        className="nl-timeline-toggle"
        aria-label={toggle}
        title={toggle}
        data-state={ended ? "ended" : playing ? "playing" : "paused"}
        onClick={() => onCommand({ command: "toggle" })}
      >
        <span aria-hidden="true">{ended ? "\u21BA" : playing ? "\u275A\u275A" : "\u25B6"}</span>
      </button>
      {Array.from({ length: steps }, (_, index) => {
        const fill = ended || index < step ? 1 : index === step ? progress : 0;
        return (
          <button
            key={index}
            type="button"
            className="nl-timeline-step"
            aria-label={text.step(index + 1, steps)}
            aria-current={index === step ? "step" : undefined}
            onClick={() => onCommand({ command: "seek", step: index })}
          >
            <span className="nl-timeline-track">
              <span
                className="nl-timeline-fill"
                style={{ transform: `scaleX(${fill})` }}
              />
            </span>
          </button>
        );
      })}
      <span className="nl-timeline-count">
        {step + 1}/{steps}
      </span>
    </nav>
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
  // A scene-script explainer reports playback; the header shows it.
  const [playback, setPlayback] = useState<ArtifactPlayback>();
  const playbackCommand = useRef<
    ((command: ArtifactPlaybackCommand) => void) | undefined
  >(undefined);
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
      setPlayback(undefined);
      setRevision(next);
    },
    onThemeState: setThemeState,
    playback,
    /** Pass to `ArtifactFrame` with `playbackCommand`. */
    onPlayback: setPlayback,
    playbackCommand,
    /** Jumps the page to a step, or plays or pauses it. */
    sendPlayback: (command: ArtifactPlaybackCommand) =>
      playbackCommand.current?.(command),
    toggleEnlarged: () => setEnlarged((value) => !value),
    toggleTheme: () => setTheme(shownTheme === "dark" ? "light" : "dark"),
  };
}
