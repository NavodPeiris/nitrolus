import { Renderer, type Library, type OpenUIError } from '@openuidev/react-lang';
import { Component, type CSSProperties, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { isOpenUIRuntime, OPENUI_PROGRAM_ELEMENT_ID, programFromDocument } from './document.js';

export { isOpenUIRuntime, OPENUI_PROGRAM_ELEMENT_ID, programFromDocument };

class RenderBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export interface OpenUIArtifactProps {
  program: string;
  /** The revision's runtime version, `openui:<catalog version>`. */
  runtimeVersion: string;
  /** The app's catalog with its renderers (`createLibrary`). */
  library: Library<any>;
  /** The app's catalog version. A program made with a newer one asks for a
   * reload; older ones render, since catalog changes are additive. */
  catalogVersion: number;
  /** Shown when the page can't be rendered. */
  errorMessage?: ReactNode;
  newerMessage?: ReactNode;
  /** Called for evaluation errors reported by the OpenUI renderer. */
  onError?: (errors: OpenUIError[]) => void;
  /** Role used for catalog-version and render-boundary notices. */
  noticeRole?: 'alert' | 'note';
  /** `p` preserves compact notice layouts; defaults to `div`. */
  noticeElement?: 'div' | 'p';
  /** Optional app-owned content placed before the rendered page. */
  children?: ReactNode;
  /** App-owned classes for the rendered content and notices. */
  classNames?: { root?: string; notice?: string };
  /** Generic theme tokens exposed as `--nl-*` variables to catalog components. */
  theme?: OpenUIArtifactTheme;
}

export interface OpenUIArtifactTheme {
  background?: string;
  surface?: string;
  foreground?: string;
  muted?: string;
  border?: string;
  accent?: string;
  accentForeground?: string;
  danger?: string;
  radius?: string;
  space?: string;
  font?: string;
}

type OpenUIArtifactAdapterProps = Pick<
  OpenUIArtifactProps,
  | 'library'
  | 'catalogVersion'
  | 'errorMessage'
  | 'newerMessage'
  | 'onError'
  | 'noticeRole'
  | 'noticeElement'
  | 'classNames'
  | 'theme'
>;

type OpenUIStyle = CSSProperties & { [key in `--nl-${string}`]?: string };

function themeStyle(theme: OpenUIArtifactTheme = {}): OpenUIStyle {
  return {
    ...(theme.background && { '--nl-bg': theme.background }),
    ...(theme.surface && { '--nl-surface': theme.surface }),
    ...(theme.foreground && { '--nl-fg': theme.foreground }),
    ...(theme.muted && { '--nl-muted': theme.muted }),
    ...(theme.border && { '--nl-border': theme.border }),
    ...(theme.accent && { '--nl-accent': theme.accent }),
    ...(theme.accentForeground && { '--nl-accent-fg': theme.accentForeground }),
    ...(theme.danger && { '--nl-danger': theme.danger }),
    ...(theme.radius && { '--nl-radius': theme.radius }),
    ...(theme.space && { '--nl-space': theme.space }),
    ...(theme.font && { '--nl-font': theme.font }),
  };
}

/**
 * Renders an OpenUI page natively, in the app and with its theme: no
 * iframe. `@Set` and `@Reset` run inside the renderer; other actions are
 * ignored, since the page works offline.
 */
export function OpenUIArtifact({
  program,
  runtimeVersion,
  library,
  catalogVersion,
  errorMessage,
  newerMessage,
  onError,
  noticeRole = 'note',
  noticeElement = 'div',
  classNames = {},
  theme,
  children,
}: OpenUIArtifactProps) {
  const version = Number(runtimeVersion.slice('openui:'.length));
  const Notice = noticeElement;
  const notice = (message: ReactNode) => (
    <Notice className={classNames.notice ?? 'nl-surface nl-invalid'} role={noticeRole} style={themeStyle(theme)}>
      {message}
    </Notice>
  );
  const content =
    Number.isFinite(version) && version > catalogVersion ? (
      notice(newerMessage ?? 'This page was made with a newer version of the app. Reload to see it.')
    ) : (
      <>
        {children}
        <RenderBoundary fallback={notice(errorMessage ?? "This page couldn't be displayed.")}>
          <Renderer response={program} library={library} isStreaming={false} onAction={() => undefined} onError={onError} />
        </RenderBoundary>
      </>
    );
  return classNames.root || theme ? (
    <div className={classNames.root} style={themeStyle(theme)}>
      {content}
    </div>
  ) : (
    content
  );
}

/**
 * For `ArtifactViewer`'s `renderNative`: OpenUI revisions render in the app;
 * anything else falls back to the sandboxed frame.
 */
export function openuiNative(props: OpenUIArtifactAdapterProps) {
  return (page: { html: string; runtimeVersion: string }) =>
    isOpenUIRuntime(page.runtimeVersion) ? (
      <OpenUIArtifact {...props} program={programFromDocument(page.html)} runtimeVersion={page.runtimeVersion} />
    ) : undefined;
}

/**
 * The entry of the standalone runtime bundle: reads the program from the
 * page and renders it into `#root`. Build it as an IIFE with
 * `openuiRuntimePlugin` (from `nitrolus/openui/build`). Before importing
 * zod-based code in that bundle, call `z.config({ jitless: true })`: the
 * page's CSP blocks `new Function`.
 */
export function mountOpenUIStandalone({
  library,
  catalogVersion,
  followSystemTheme = true,
  rootId = 'root',
  ...presentation
}: OpenUIArtifactAdapterProps & { followSystemTheme?: boolean; rootId?: string }) {
  if (followSystemTheme && typeof matchMedia === 'function') {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => document.documentElement.classList.toggle('dark', dark.matches);
    apply();
    dark.addEventListener('change', apply);
  }
  const data = document.getElementById(OPENUI_PROGRAM_ELEMENT_ID)?.textContent ?? '""';
  const program = (() => {
    try {
      const value = JSON.parse(data);
      return typeof value === 'string' ? value : '';
    } catch {
      return '';
    }
  })();
  const root = document.getElementById(rootId);
  if (!root) throw new Error(`No #${rootId} element to render into`);
  createRoot(root).render(
    <OpenUIArtifact
      {...presentation}
      program={program}
      runtimeVersion={`openui:${catalogVersion}`}
      library={library}
      catalogVersion={catalogVersion}
    />,
  );
}
