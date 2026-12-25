import { createContext, useContext, type ComponentType, type ReactElement, type ReactNode } from 'react';

/** An icon component, as most icon libraries export them. */
export type IconComponent = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;

/** The icons the chat components draw. Each has a plain default. */
export type IconName =
  | 'chevron-down'
  | 'chevron-right'
  | 'copy'
  | 'check'
  | 'play'
  | 'list'
  | 'close'
  | 'table'
  | 'question'
  | 'history'
  | 'trash'
  | 'outputs'
  | 'new-chat'
  | 'maximize'
  | 'minimize'
  | 'chevron-left'
  | 'attach'
  | 'mic'
  | 'mic-active'
  | 'stop'
  | 'send'
  | 'snippet'
  | 'document'
  | 'edit'
  | 'image'
  | 'video'
  | 'audio'
  | 'globe'
  | 'sparkle'
  | 'chart'
  | 'link'
  | 'bolt'
  | 'at';

/**
 * What an app injects into the chat components: its own link (a router's,
 * to keep navigation in the app), image, card frame (e.g. a pointer
 * spotlight), icons, and extra class names per part. Every part already has
 * a default look on the `--nl-*` variables; class names are added to it.
 */
export interface UiKit {
  Link?: ComponentType<{ href: string; className?: string; target?: string; rel?: string; children: ReactNode }>;
  Image?: ComponentType<{ src: string; alt: string; className?: string; onError?: () => void }>;
  /** Wraps a standalone card: gets the card's classes and content. */
  CardFrame?: ComponentType<{ className: string; children: ReactNode }>;
  /** The app's button, for actions such as Skip and Submit. */
  Button?: ComponentType<KitButtonProps>;
  icons?: Partial<Record<IconName, IconComponent>>;
  /** Wraps an icon button with its label as a tooltip. Default: the
   * button's `title`. */
  Tooltip?: ComponentType<{ content: string; children: ReactElement }>;
  /** Controls and plots for the OpenUI explainer catalog
   * (`nitrolus/openui/explainer`). Each has a plain default. */
  explainer?: ExplainerParts;
  /** Code split into lines of coloured tokens, e.g. for pasted snippets.
   * Defaults to `explainer.codeLines`, then plain lines. */
  codeLines?: (code: string, language: string) => CodeToken[][];
  /** Resolves an attachment's address to one the browser can show, e.g.
   * fetching a private file. Called as a hook: keep the same function for
   * the kit's life. Default: the address as it is. */
  useAttachmentUrl?: (
    url: string | undefined,
    mediaType: string | undefined,
  ) => { url?: string; isLoading?: boolean; isError?: boolean; retry?: () => void };
  /** Extra classes by part, e.g. `{ card: 'my-card', 'table.row': 'my-row' }`. */
  classNames?: Partial<Record<string, string>>;
}

/** A run of code text and the class that colours it. */
export type CodeToken = { text: string; className?: string };

export interface ExplainerParts {
  Select?: ComponentType<{ id: string; value: string; options: string[]; onChange: (value: string) => void; placeholder: string }>;
  Switch?: ComponentType<{ id: string; checked: boolean; onChange: (checked: boolean) => void }>;
  Tabs?: ComponentType<{ items: { label: string; content: ReactNode }[] }>;
  Progress?: ComponentType<{ value: number }>;
  Badge?: ComponentType<{ tone: 'neutral' | 'accent' | 'positive' | 'negative' | 'warning'; children: ReactNode }>;
  /** Draws a chart's data (one `{ label, s0, s1... }` row per label). */
  ChartPlot?: ComponentType<{ kind: string; data: Record<string, string | number>[]; seriesNames: string[] }>;
  /** Code split into lines of coloured tokens. Default: plain lines. */
  codeLines?: (code: string, language: string) => CodeToken[][];
}

export interface KitButtonProps {
  variant: 'primary' | 'ghost' | 'outline';
  size?: 'sm';
  disabled?: boolean;
  onClick?: () => void;
  className?: string;
  children: ReactNode;
}

/** An action through the app's `Button`, or a plain styled button. */
export function KitButton(props: KitButtonProps) {
  const Button = useUiKit().Button;
  if (Button) return <Button {...props} />;
  const { variant, size, className, children, ...rest } = props;
  return (
    <button type="button" className={cx('nl-btn', `nl-btn-${variant}`, size && `nl-btn-${size}`, className)} {...rest}>
      {children}
    </button>
  );
}

const KitContext = createContext<UiKit>({});

/** Provides the app's kit to every chat component below it. */
export function UiKitProvider({ kit, children }: { kit: UiKit; children: ReactNode }) {
  return <KitContext.Provider value={kit}>{children}</KitContext.Provider>;
}

export const useUiKit = () => useContext(KitContext);

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

/** A part's default class plus the app's own for it. */
export function usePart() {
  const kit = useUiKit();
  return (part: string, ...names: (string | false | null | undefined)[]) => cx(...names, kit.classNames?.[part]);
}

const svg = (path: ReactNode, fill = false) =>
  function DefaultIcon({ className }: { className?: string }) {
    return (
      <svg
        viewBox="0 0 24 24"
        className={className}
        aria-hidden="true"
        fill={fill ? 'currentColor' : 'none'}
        stroke={fill ? 'none' : 'currentColor'}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {path}
      </svg>
    );
  };

const DEFAULT_ICONS: Record<IconName, IconComponent> = {
  'chevron-down': svg(<path d="m6 9 6 6 6-6" />),
  sparkle: svg(<path d="M12 3.5c.5 3.9 2.6 6 6.5 6.5-3.9.5-6 2.6-6.5 6.5-.5-3.9-2.6-6-6.5-6.5 3.9-.5 6-2.6 6.5-6.5ZM18.5 15.5c.2 1.4.9 2.1 2.3 2.3-1.4.2-2.1.9-2.3 2.3-.2-1.4-.9-2.1-2.3-2.3 1.4-.2 2.1-.9 2.3-2.3Z" />),
  chart: svg(<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />),
  link: svg(<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" />),
  bolt: svg(<path d="M13 2 4 14h7l-1 8 9-12h-7z" />),
  at: svg(
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
    </>,
  ),
  'chevron-right': svg(<path d="m9 6 6 6-6 6" />),
  copy: svg(
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </>,
  ),
  check: svg(<path d="m5 12 4.5 4.5L19 7" />),
  play: svg(<path d="M8 5.5v13l10.5-6.5z" />, true),
  list: svg(<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />),
  close: svg(<path d="M6 6l12 12M18 6 6 18" />),
  table: svg(
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18M9 4v16" />
    </>,
  ),
  question: svg(
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.7M12 17h.01" />
    </>,
  ),
  history: svg(
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>,
  ),
  trash: svg(<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />),
  outputs: svg(
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M8 9h8M8 13h8M8 17h5" />
    </>,
  ),
  'new-chat': svg(<path d="M12 5v14M5 12h14" />),
  maximize: svg(<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />),
  minimize: svg(<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />),
  'chevron-left': svg(<path d="m15 6-6 6 6 6" />),
  attach: svg(<path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7" />),
  mic: svg(
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>,
  ),
  'mic-active': svg(
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>,
  ),
  stop: svg(<rect x="6" y="6" width="12" height="12" rx="2" />, true),
  send: svg(<path d="M12 19V5M6 11l6-6 6 6" />),
  snippet: svg(
    <>
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <path d="m10 9-3 3 3 3M14 9l3 3-3 3" />
    </>,
  ),
  document: svg(
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h6" />
    </>,
  ),
  edit: svg(<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />),
  image: svg(
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="1.5" />
      <path d="m21 16-5-5-9 9" />
    </>,
  ),
  video: svg(
    <>
      <rect x="3" y="6" width="13" height="12" rx="2" />
      <path d="m16 10 5-3v10l-5-3" />
    </>,
  ),
  audio: svg(
    <>
      <path d="M9 18V6l11-2v12" />
      <circle cx="6.5" cy="18" r="2.5" />
      <circle cx="17.5" cy="16" r="2.5" />
    </>,
  ),
  globe: svg(
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>,
  ),
};

/** The app's icon for `name`, or the default. */
export function KitIcon({ name, className }: { name: IconName; className?: string }) {
  // A name the kit doesn't know (e.g. a tool's `command.icon` typo) shows a spark.
  const Icon = useUiKit().icons?.[name] ?? DEFAULT_ICONS[name] ?? DEFAULT_ICONS.sparkle;
  return <Icon className={className} aria-hidden="true" />;
}

/** A link through the app's `Link`, or a plain anchor. */
export function KitLink(props: { href: string; className?: string; target?: string; rel?: string; children: ReactNode }) {
  const Link = useUiKit().Link;
  if (Link) return <Link {...props} />;
  const { href, children, ...rest } = props;
  return (
    <a href={href} {...rest}>
      {children}
    </a>
  );
}
