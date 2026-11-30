import type { ReactElement, ReactNode } from 'react';
import type { ChipTone } from './card.js';
import { KitIcon, usePart, useUiKit, type IconComponent, type IconName } from './kit.js';

/** An icon button in the chat's header. */
export interface ChatHeaderAction {
  id: string;
  /** Its accessible name. */
  label: string;
  /** Shown on hover; defaults to `label`. */
  tooltip?: string;
  icon: IconName | IconComponent;
  onClick: () => void;
  /** Shown as on (e.g. its panel is open). */
  active?: boolean;
  disabled?: boolean;
  /** A count on the icon. */
  badge?: number;
  /** For a button that opens a panel: whether it's open, and the panel. */
  expanded?: boolean;
  controls?: string;
}

function Icon({ icon, className }: { icon: IconName | IconComponent; className: string }) {
  if (typeof icon === 'string') return <KitIcon name={icon} className={className} />;
  const Custom = icon;
  return <Custom className={className} aria-hidden="true" />;
}

/** The app's tooltip around `children`, or the plain `title` the button
 * already has. */
function WithTooltip({ content, children }: { content: string; children: ReactElement }) {
  const Tooltip = useUiKit().Tooltip;
  return Tooltip ? <Tooltip content={content}>{children}</Tooltip> : children;
}

/** An icon button with an optional count, through the app's tooltip. */
export function HeaderButton({ action }: { action: ChatHeaderAction }) {
  const part = usePart();
  const tooltip = action.tooltip ?? action.label;
  const hasTooltip = !!useUiKit().Tooltip;
  return (
    <WithTooltip content={tooltip}>
      <button
        type="button"
        className={part('header.button', 'nl-header-button')}
        onClick={action.onClick}
        disabled={action.disabled}
        aria-label={action.label}
        aria-expanded={action.expanded}
        aria-controls={action.controls}
        data-active={action.active || undefined}
        title={hasTooltip ? undefined : tooltip}
      >
        <Icon icon={action.icon} className="nl-header-icon" />
        {!!action.badge && action.badge > 0 && (
          <span aria-hidden="true" className={part('header.badge', 'nl-header-badge')}>
            {action.badge}
          </span>
        )}
      </button>
    </WithTooltip>
  );
}

/** A chat's header: who it is (and anything beside it, e.g. a count of
 * messages left), then its icon buttons. */
export function ChatHeader({
  brand,
  meta,
  actions,
  className,
}: {
  brand: ReactNode;
  meta?: ReactNode;
  actions: Array<ChatHeaderAction | false | null | undefined>;
  className?: string;
}) {
  const part = usePart();
  return (
    <div className={part('header', 'nl-header', className)}>
      <div className="nl-header-start">
        {brand}
        {meta}
      </div>
      <div className="nl-header-actions">
        {actions.map((action) => action && <HeaderButton key={action.id} action={action} />)}
      </div>
    </div>
  );
}

/**
 * The usual header buttons, in order: history, outputs, new chat,
 * fullscreen, close. Leave one out to hide it. The outputs button can't open over
 * the history panel.
 */
export function chatHeaderActions({
  history,
  outputs,
  newChat,
  fullscreen,
  close,
}: {
  history?: { open: boolean; onToggle: () => void };
  outputs?: { open: boolean; count: number; onToggle: () => void; panelId?: string };
  newChat?: () => void;
  fullscreen?: { active: boolean; onToggle: () => void };
  /** Closes the chat, e.g. a sheet it opened in: last. */
  close?: { label?: string; onClick: () => void };
}): ChatHeaderAction[] {
  const actions: ChatHeaderAction[] = [];
  if (history) actions.push({ id: 'history', label: 'Chat history', icon: 'history', onClick: history.onToggle });
  if (outputs) {
    const blocked = !!history?.open;
    actions.push({
      id: 'outputs',
      label: outputs.open ? 'Back to chat' : outputs.count > 0 ? `Outputs, ${outputs.count} items` : 'Outputs',
      tooltip: blocked ? 'Close chat history to view outputs' : outputs.open ? 'Back to chat' : 'Outputs',
      icon: 'outputs',
      onClick: outputs.onToggle,
      disabled: blocked,
      active: outputs.open && !blocked,
      badge: outputs.count,
      expanded: outputs.open,
      controls: outputs.panelId,
    });
  }
  if (newChat) actions.push({ id: 'new-chat', label: 'New chat', icon: 'new-chat', onClick: newChat });
  if (fullscreen) {
    const label = fullscreen.active ? 'Exit full screen' : 'Enter full screen';
    actions.push({ id: 'fullscreen', label, icon: fullscreen.active ? 'minimize' : 'maximize', onClick: fullscreen.onToggle });
  }
  if (close) actions.push({ id: 'close', label: close.label ?? 'Close', icon: 'close', onClick: close.onClick });
  return actions;
}

/** A starting action on the empty chat. */
export interface ChatStarter {
  id: string;
  label: string;
  icon?: IconComponent;
  tone?: ChipTone;
  onClick: () => void;
}

/**
 * The chat before its first message: a picture and greeting, starting
 * actions as tiles (or a line on what to ask), a notice, and the composer
 * pinned below. Only the part above the composer scrolls.
 */
export function ChatEmptyState({
  hero,
  title,
  subtitle,
  starters = [],
  fallback,
  notice,
  composer,
  disabled = false,
  startersLabel = 'Actions',
}: {
  hero?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  starters?: ChatStarter[];
  /** Shown when there are no starters. */
  fallback?: ReactNode;
  notice?: ReactNode;
  composer: ReactNode;
  disabled?: boolean;
  startersLabel?: string;
}) {
  const part = usePart();
  return (
    <div className={part('empty', 'nl-empty')}>
      <div className={part('empty.body', 'nl-empty-body')}>
        <div className="nl-empty-inner">
          <div className="nl-empty-intro">
            {hero}
            <div className="nl-empty-greeting">
              <span className={part('empty.title', 'nl-empty-title')}>{title}</span>
              {subtitle && <span className="nl-empty-subtitle">{subtitle}</span>}
            </div>
          </div>
          {starters.length > 0 ? (
            <section aria-label={startersLabel} className="nl-empty-starters">
              {starters.map(({ id, label, icon: StarterIcon, tone = 'neutral', onClick }) => (
                <button key={id} type="button" disabled={disabled} onClick={onClick} className={part('empty.starter', 'nl-empty-starter')}>
                  {StarterIcon && <StarterIcon className={`nl-empty-starter-icon nl-tone-text-${tone}`} aria-hidden="true" />}
                  <span>{label}</span>
                </button>
              ))}
            </section>
          ) : (
            fallback && <p className="nl-empty-fallback">{fallback}</p>
          )}
          {notice}
        </div>
      </div>
      <div className="nl-empty-composer">{composer}</div>
    </div>
  );
}

/** The panel of what the chat has made: a title bar with a close button,
 * then the items, or a line saying what will show up. */
export function ChatOutputs({
  title = 'Outputs',
  icon = 'outputs',
  onClose,
  empty,
  children,
}: {
  title?: string;
  icon?: IconName | IconComponent;
  onClose: () => void;
  empty: ReactNode;
  children: ReactNode[];
}) {
  const part = usePart();
  return (
    <>
      <div className="nl-outputs-bar">
        <div className="nl-outputs-title">
          <Icon icon={icon} className="nl-outputs-icon" />
          {title}
        </div>
        <HeaderButton action={{ id: 'close', label: `Close ${title.toLowerCase()}`, icon: 'close', onClick: onClose }} />
      </div>
      {children.length > 0 ? (
        <div className={part('outputs.list', 'nl-outputs-list')}>
          {children.map((child, index) => (
            // Outputs only ever append, so a position is a stable key.
            <div key={index} className="nl-outputs-item">
              {child}
            </div>
          ))}
        </div>
      ) : (
        <div className="nl-outputs-empty">{empty}</div>
      )}
    </>
  );
}
