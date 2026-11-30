import { useEffect, useRef, useState } from "react";
import type { ToolCall } from "../client/resolver.js";
import type { BuiltinRenderer } from "../react/registry.js";
import { IconTile } from "../ui/card.js";
import { KitIcon } from "../ui/kit.js";
import { SpotlightGlow, useSpotlight } from "../ui/spotlight.js";
import {
  ArtifactFrame,
  ArtifactPlaybackTimeline,
  type ArtifactPlayback,
  type ArtifactPlaybackCommand,
} from "./viewer.js";
export {
  ArtifactFrame,
  ArtifactPlaybackTimeline,
  ArtifactViewerBody,
  ArtifactViewerToolbar,
  MAX_PLAYBACK_STEPS,
  artifactFileName,
  readArtifactPlayback,
  useArtifactViewerState,
  type ArtifactFrameProps,
  type ArtifactFrameState,
  type ArtifactPlayback,
  type ArtifactPlaybackCommand,
  type ArtifactTheme,
  type ArtifactThemeState,
  type ArtifactTimelineLabels,
  type ArtifactViewerAction,
  type ArtifactViewerControls,
} from "./viewer.js";

export type FrameState = import("./viewer.js").ArtifactFrameState;

export interface ArtifactViewerProps {
  /** The `artifactRoutes` base, e.g. `/api/artifacts`. */
  api: string;
  artifactId: string;
  /** The revision to open first. Default: the latest. */
  revision?: number;
  shellUrl: string;
  namespace?: string;
  /** The app's theme; the user can switch per viewing. */
  theme?: "light" | "dark";
  init?: RequestInit;
  height?: number | string;
  /** Renders a revision natively instead of in the sandboxed frame, e.g.
   * `openuiNative({ library, catalogVersion })` from `nitrolus/openui/react`.
   * Return undefined to use the frame. */
  renderNative?: (page: {
    html: string;
    runtimeVersion: string;
  }) => import("react").ReactNode | undefined;
}

/** A page with its revisions: previous and next, a theme switch and a
 * download that keeps the page's security policy. */
export function ArtifactViewer({
  api,
  artifactId,
  revision,
  shellUrl,
  namespace,
  theme: appTheme = "light",
  init,
  height,
  renderNative,
}: ArtifactViewerProps) {
  const [meta, setMeta] = useState<
    { name: string; latestRevision: number } | undefined
  >();
  const [current, setCurrent] = useState<number | undefined>(revision);
  const [page, setPage] = useState<
    { html: string; themeable: boolean; runtimeVersion: string } | undefined
  >();
  const [error, setError] = useState<string | undefined>();
  const [theme, setTheme] = useState(appTheme);
  const [locked, setLocked] = useState(false);
  // A scene-script explainer's steps, shown in the header.
  const [playback, setPlayback] = useState<ArtifactPlayback>();
  const playbackCommand = useRef<
    ((command: ArtifactPlaybackCommand) => void) | undefined
  >(undefined);
  useEffect(() => setTheme(appTheme), [appTheme]);

  useEffect(() => {
    let live = true;
    fetch(`${api}/${encodeURIComponent(artifactId)}`, init)
      .then((r) =>
        r.ok ? r.json() : Promise.reject(new Error(String(r.status))),
      )
      .then((a: { name: string; latestRevision: number }) => {
        if (!live) return;
        setMeta(a);
        setCurrent((c) => c ?? a.latestRevision);
      })
      .catch(() => live && setError("This page couldn't be loaded."));
    return () => {
      live = false;
    };
  }, [api, artifactId, init]);

  useEffect(() => {
    if (!current) return;
    let live = true;
    setPage(undefined);
    setLocked(false);
    setPlayback(undefined);
    fetch(
      `${api}/${encodeURIComponent(artifactId)}/revisions/${current}/content`,
      { ...init, cache: "no-store" },
    )
      .then(async (r) =>
        r.ok
          ? {
              html: await r.text(),
              runtime: r.headers.get("x-artifact-runtime") ?? "",
            }
          : Promise.reject(new Error(String(r.status))),
      )
      .then(
        ({ html, runtime }) =>
          live &&
          setPage({
            html,
            themeable: /-html-v\d+/.test(runtime),
            runtimeVersion: runtime,
          }),
      )
      .catch(() => live && setError("This revision couldn't be loaded."));
    return () => {
      live = false;
    };
  }, [api, artifactId, current, init]);

  const latest = Math.max(meta?.latestRevision ?? 0, current ?? 0);
  const download = () => {
    if (!page || !meta) return;
    const url = URL.createObjectURL(
      new Blob([page.html], { type: "text/html" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${
      meta.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "page"
    }-revision-${current}.html`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const native =
    page &&
    renderNative?.({ html: page.html, runtimeVersion: page.runtimeVersion });
  if (error)
    return (
      <div className="nl-surface nl-invalid" role="note">
        {error}
      </div>
    );
  return (
    <section
      className="nl-surface nl-artifact"
      aria-label={meta?.name ?? "Page"}
    >
      <div className="nl-header">
        <p className="nl-title">{meta?.name ?? "Page"}</p>
        {playback && !native && (
          <ArtifactPlaybackTimeline
            playback={playback}
            onCommand={(command) => playbackCommand.current?.(command)}
          />
        )}
        <div className="nl-actions">
          <button
            type="button"
            className="nl-button"
            disabled={!current || current <= 1}
            onClick={() => setCurrent((c) => (c ?? 1) - 1)}
            aria-label="Previous revision"
          >
            ‹
          </button>
          <span className="nl-count" aria-live="polite">
            {current ? `Revision ${current} of ${latest}` : "Loading…"}
          </span>
          <button
            type="button"
            className="nl-button"
            disabled={!current || current >= latest}
            onClick={() => setCurrent((c) => (c ?? 1) + 1)}
            aria-label="Next revision"
          >
            ›
          </button>
          {page?.themeable && !native && !locked && (
            <button
              type="button"
              className="nl-button"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            >
              {theme === "dark" ? "Light" : "Dark"}
            </button>
          )}
          <button
            type="button"
            className="nl-button"
            onClick={download}
            disabled={!page}
          >
            Download
          </button>
        </div>
      </div>
      {native !== undefined && native !== null ? (
        <div className="nl-artifact-native">{native}</div>
      ) : page ? (
        <ArtifactFrame
          html={page.html}
          title={meta?.name ?? "Page"}
          theme={page.themeable ? theme : "light"}
          themeable={page.themeable}
          shellUrl={shellUrl}
          namespace={namespace}
          height={height}
          onPlayback={setPlayback}
          playbackCommand={playbackCommand}
          onThemeState={({ theme: lockedTheme, locked: themeLocked }) => {
            if (!themeLocked) return;
            setLocked(true);
            setTheme(lockedTheme);
          }}
        />
      ) : (
        <div className="nl-pending" aria-busy="true">
          <span className="nl-skeleton" />
        </div>
      )}
    </section>
  );
}

const FAILURES: Record<string, string> = {
  "input-limit": "The request was too large to make a page from.",
  "output-limit": "The page came out too long.",
  timeout: "Making the page took too long.",
  invalid: "The page couldn't be made safely.",
  "stale-revision": "The page changed in the meantime.",
  conflict: "The page was changed at the same time.",
  "not-found": "That page no longer exists.",
  "turn-limit": "Too many pages failed in this reply.",
  unknown: "The page couldn't be made.",
};

const SparkleIcon = ({ className }: { className?: string }) => <KitIcon name="sparkle" className={className} />;

/** A page in the thread, as AB shows it: a lit card with its name and
 * revision. Clicking it opens the page. */
export function ArtifactOpenCard({ name, revision, onOpen }: { name: string; revision: number; onOpen: () => void }) {
  const { ref, style } = useSpotlight<HTMLButtonElement>();
  return (
    <button
      ref={ref}
      style={style}
      type="button"
      className="nl-artifact-card nl-spotlight"
      onClick={onOpen}
      aria-label={`Open ${name}, revision ${revision}`}
    >
      <SpotlightGlow />
      <IconTile icon={SparkleIcon} tone="accent" />
      <span className="nl-artifact-card-text">
        <span className="nl-artifact-card-name">{name}</span>
        <span className="nl-artifact-card-meta">Interactive artifact · Revision {revision}</span>
      </span>
      <KitIcon name="chevron-right" className="nl-artifact-card-chevron" />
    </button>
  );
}

/** A page opened over the app: a native modal dialog, so focus stays inside,
 * Escape and the backdrop close it, and focus goes back to the card. */
export function ArtifactDialog({
  open,
  onClose,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: import("react").ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    if (!open && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="nl-artifact-dialog"
      aria-label={label}
      onClose={onClose}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {open && (
        <div className="nl-artifact-dialog-body">
          <button type="button" className="nl-artifact-dialog-close" aria-label="Close" onClick={onClose}>
            <KitIcon name="close" className="nl-icon-sm" />
          </button>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** The card for `create-artifact` and `revise-artifact` calls: pass it as
 * the `artifact` built-in, `builtins: { ...builtinRenderers, artifact: artifactCard({ api, shellUrl }) }`.
 * By default a compact card that opens the page in a dialog, as AB shows
 * pages; `display: "inline"` puts the viewer in the thread instead. */
export function artifactCard(
  options: Omit<ArtifactViewerProps, "artifactId" | "revision"> & {
    failureText?: Record<string, string>;
    display?: "card" | "inline";
  },
): BuiltinRenderer {
  const { display = "card", failureText, ...viewer } = options;
  return function ArtifactCard({
    call,
    props,
  }: {
    call: ToolCall;
    props: unknown;
  }) {
    const [open, setOpen] = useState(false);
    const output = props as
      | {
          success?: boolean;
          artifactId?: string;
          revision?: number;
          name?: string;
          failure?: string;
          skipped?: string;
        }
      | undefined;
    // Not run: another visual already answers this reply. Nothing to show.
    if (output?.success === false && output.skipped) return null;
    if (call.status === "failed" || output?.success === false)
      return (
        <div className="nl-surface nl-invalid" role="note">
          {(failureText ?? FAILURES)[output?.failure ?? "unknown"] ??
            FAILURES.unknown}
        </div>
      );
    if (!output?.success || !output.artifactId)
      return (
        <div className="nl-activity" role="status">
          <span className="nl-activity-mark" aria-hidden="true" />
          {call.label ?? "Making the page…"}
        </div>
      );
    const page = (
      <ArtifactViewer {...viewer} {...(display === "card" && { height: viewer.height ?? "min(76dvh, 860px)" })} artifactId={output.artifactId} revision={output.revision} />
    );
    if (display === "inline") return page;
    const name = output.name ?? "Page";
    const revision = output.revision ?? 1;
    return (
      <>
        <ArtifactOpenCard name={name} revision={revision} onOpen={() => setOpen(true)} />
        <ArtifactDialog open={open} onClose={() => setOpen(false)} label={name}>
          {page}
        </ArtifactDialog>
      </>
    );
  };
}
