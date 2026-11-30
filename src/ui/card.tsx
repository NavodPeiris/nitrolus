import { useId, useState, type ReactNode } from 'react';
import { KitIcon, KitLink, usePart, useUiKit, type IconComponent } from './kit.js';
import { SpotlightFrame } from './spotlight.js';

/** A chip's color: what it says about the content, e.g. green for done or
 * easy, red for hard. Neutral for plain facts like a duration. */
export type ChipTone = 'neutral' | 'brand' | 'success' | 'warning' | 'error' | 'info' | 'accent';

/**
 * The cards a chat shows (resources, roadmaps, plans, generated items)
 * share one shape:
 *
 *   [image] [Type chip] context       →
 *           Title
 *           [chip] [chip]
 *   ───────────────────────────────────
 *   Section label
 *   body
 *
 * A linked card is one click target: its title link stretches over it.
 * Anything else clickable inside sits above it (`nl-card-raised`).
 */
export function Card({
  children,
  linked = false,
  inset = false,
  frame = true,
  className,
}: {
  children: ReactNode;
  /** Its title is a link (`CardTitle` with `href`): the card reacts to
   * hover and focus as one target. */
  linked?: boolean;
  /** A card inside another card: one surface lower, so it reads as part
   * of it. */
  inset?: boolean;
  /** Use the card frame: the app's `CardFrame`, else the pointer spotlight
   * (`SpotlightFrame`). Never for an inset card. */
  frame?: boolean;
  className?: string;
}) {
  const part = usePart();
  const { CardFrame = SpotlightFrame } = useUiKit();
  const classes = part('card', 'nl-card', inset ? 'nl-card-inset' : 'nl-card-standalone', linked && 'nl-card-linked', className);
  if (inset || !frame) return <div className={classes}>{children}</div>;
  return <CardFrame className={classes}>{children}</CardFrame>;
}

/** The card's text block: header, title, chips. With `media`, that sits on
 * its left, like a link preview. */
export function CardBody({ children, media, compact = false }: { children: ReactNode; media?: ReactNode; compact?: boolean }) {
  const part = usePart();
  return (
    <div className={part('card.body', 'nl-card-body', compact && 'nl-card-body-compact')}>
      {media}
      <div className="nl-card-text">{children}</div>
    </div>
  );
}

/** A cover image for a card's `media`: a column as tall as the text, the
 * image cropped to fill it. Decorative, and dropped if it fails to load. */
export function CardImage({ src, play = false, badge }: { src: string; play?: boolean; badge?: string }) {
  const [failed, setFailed] = useState(false);
  const { Image } = useUiKit();
  const part = usePart();
  if (failed) return null;
  return (
    <span className={part('card.image', 'nl-card-image')}>
      {Image ? (
        <Image src={src} alt="" className="nl-card-image-img" onError={() => setFailed(true)} />
      ) : (
        <img src={src} alt="" className="nl-card-image-img" onError={() => setFailed(true)} />
      )}
      {play && (
        <span aria-hidden className="nl-card-image-play">
          <span>
            <KitIcon name="play" className="nl-icon-sm" />
          </span>
        </span>
      )}
      {badge && <span className="nl-card-image-badge">{badge}</span>}
    </span>
  );
}

/** The header row: what kind of thing it is, where it's from, and an arrow
 * that slides in when a linked card is hovered. */
export function CardHeader({
  icon,
  label,
  tone,
  chips,
  context,
  trailing,
}: {
  icon?: IconComponent;
  label: string;
  tone: ChipTone;
  /** Facts beside the kind, e.g. difficulty. */
  chips?: ReactNode;
  /** e.g. the course a lesson is in. */
  context?: ReactNode;
  /** Replaces the hover arrow, e.g. a refresh button. */
  trailing?: ReactNode;
}) {
  return (
    <div className="nl-card-header">
      <div className="nl-card-header-facts">
        <Chip tone={tone} icon={icon}>
          {label}
        </Chip>
        {chips}
        {context && <span className="nl-card-context">{context}</span>}
      </div>
      {trailing ?? <KitIcon name="chevron-right" className="nl-card-arrow" />}
    </div>
  );
}

/** The card's title on one line; with `href`, the link that makes the
 * whole card clickable, opening in a new tab so the chat stays put. */
export function CardTitle({ href, children, newTabLabel = '(opens in a new tab)' }: { href?: string; children: ReactNode; newTabLabel?: string }) {
  return (
    <h3 className="nl-card-title">
      {href ? (
        <KitLink href={href} target="_blank" rel="noopener noreferrer" className="nl-stretched-link">
          {children}
          <span className="nl-sr-only"> {newTabLabel}</span>
        </KitLink>
      ) : (
        children
      )}
    </h3>
  );
}

/** A labelled block under a divider, e.g. why it was picked. */
export function CardSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="nl-card-section">
      <p className="nl-card-section-label">{label}</p>
      <div className="nl-card-section-body">{children}</div>
    </div>
  );
}

/** Points as a dotted list, or a sentence when there's one. */
export function CardPoints({ points }: { points: string[] }) {
  if (points.length === 1) return <p className="nl-clamp-3">{points[0]}</p>;
  return (
    <ul className="nl-card-points">
      {points.map((point) => (
        <li key={point}>{point}</li>
      ))}
    </ul>
  );
}

/** A thin progress bar with its count, e.g. "3/12 done". */
export function CardProgress({ done, total, label, doneLabel = 'done' }: { done: number; total: number; label: string; doneLabel?: string }) {
  const percent = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="nl-card-progress">
      <div className="nl-card-progress-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div className="nl-card-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <span className="nl-card-progress-count">
        {done}/{total} {doneLabel}
      </span>
    </div>
  );
}

/** A small tinted label. */
export function Chip({ tone = 'neutral', icon: Icon, children, className }: { tone?: ChipTone; icon?: IconComponent; children: ReactNode; className?: string }) {
  const part = usePart();
  return (
    <span className={part('chip', 'nl-chip', `nl-tone-${tone}`, className)}>
      {Icon && <Icon className="nl-icon-sm" />}
      <span className="nl-truncate">{children}</span>
    </span>
  );
}

/** A leading icon on a tinted rounded tile. */
export function IconTile({ tone = 'brand', icon: Icon }: { tone?: ChipTone; icon: IconComponent }) {
  return (
    <span className={`nl-icon-tile nl-tone-${tone}`}>
      <Icon className="nl-icon-md" />
    </span>
  );
}

export function Chips({ children }: { children: ReactNode }) {
  return <div className="nl-chips">{children}</div>;
}

/** "▂▄▆ Moderate": a level from 1 (easy) to 3 (hard) as rising bars, with
 * its label. The bars are decorative: the label says the level. */
export function LevelChip({ level, tone, children }: { level: 1 | 2 | 3; tone: ChipTone; children: ReactNode }) {
  return (
    <span className={`nl-chip nl-level-chip nl-tone-${tone}`}>
      <span aria-hidden className="nl-level-bars">
        {([1, 2, 3] as const).map((bar) => (
          <span key={bar} data-bar={bar} data-off={bar > level || undefined} />
        ))}
      </span>
      {children}
    </span>
  );
}

/** Tags as small outlined pills: the first few, then "+N". */
export function TopicChips({ topics, max = 4 }: { topics: string[]; max?: number }) {
  const shown = topics.slice(0, max);
  const more = topics.length - shown.length;
  return (
    <div className="nl-topics">
      {shown.map((topic) => (
        <span key={topic} className="nl-topic">
          {topic}
        </span>
      ))}
      {more > 0 && <span className="nl-topic-more">+{more}</span>}
    </div>
  );
}

/**
 * A result in the thread as one line that opens it on the chat's side stage:
 * a card that is one button, marked while it's the one open.
 */
export function StageReferenceCard({
  icon,
  tone,
  title,
  detail,
  isOpen,
  onOpen,
  openLabel = 'Open on the right',
  closedSuffix = ' · opens fullscreen',
}: {
  icon: IconComponent;
  tone: ChipTone;
  title: string;
  /** The line under the title while closed, e.g. "5 steps". */
  detail: string;
  isOpen: boolean;
  onOpen: () => void;
  openLabel?: string;
  closedSuffix?: string;
}) {
  return (
    <Card className={`nl-stage-ref${isOpen ? ' nl-stage-ref-open' : ''}`}>
      <button type="button" onClick={onOpen} aria-pressed={isOpen} className="nl-stage-ref-button">
        <IconTile tone={tone} icon={icon} />
        <span className="nl-stage-ref-text">
          <span className="nl-stage-ref-title">{title}</span>
          <span className="nl-stage-ref-detail">{isOpen ? openLabel : `${detail}${closedSuffix}`}</span>
        </span>
        <KitIcon name="chevron-right" className="nl-stage-ref-arrow" />
      </button>
    </Card>
  );
}

/**
 * One recommended piece of content as a compact card: the cover (or the
 * kind's icon) on the left, the title with its kind and facts beside it, and
 * an arrow; the whole card opens it. What would make it tall (why it was
 * picked, a description) waits behind a "?" button, so a list stays
 * scannable.
 */
export function ResourceCard({
  title,
  href,
  kind,
  context,
  description,
  facts,
  reason,
  reasonLabel = 'Why this',
  detailsLabel = 'Details',
  imageUrl,
  play = false,
  coverBadge,
  completedLabel,
  footer,
  topics,
  topicsLabel = 'Topics',
  inset,
  frame,
  compactHeader = false,
}: {
  title: string;
  href: string;
  /** What kind of content it is: its label and icon. */
  kind: { label: string; icon: IconComponent };
  /** Where it lives, e.g. the course a lesson is in. */
  context?: string;
  description?: string;
  /** More chips after the kind (difficulty, duration...). */
  facts?: ReactNode;
  /** Why it was picked. A string's " · "-separated parts read as points. */
  reason?: ReactNode;
  reasonLabel?: string;
  detailsLabel?: string;
  imageUrl?: string;
  /** A play button over the cover: the content is a video. */
  play?: boolean;
  /** A label on the cover, e.g. its length ("5:00"). */
  coverBadge?: string;
  /** Shown as a success chip when set, e.g. "Completed". */
  completedLabel?: string;
  /** Under everything, e.g. progress. */
  footer?: ReactNode;
  /** What it covers, as tags under a divider (when there's no reason). */
  topics?: string[];
  topicsLabel?: string;
  inset?: boolean;
  frame?: boolean;
  /** Facts beside the title, without the leading cover or icon. */
  compactHeader?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const hasDetails = !!reason || !!description;
  const shownTopics = reason ? undefined : topics;
  const factsRow = (withContext: boolean) => (
    <div className="nl-resource-facts">
      <Chip tone="accent" icon={kind.icon}>
        {kind.label}
      </Chip>
      {completedLabel && (
        <Chip tone="success" icon={DoneIcon}>
          {completedLabel}
        </Chip>
      )}
      {facts}
      {withContext && context && <span className="nl-resource-context">{context}</span>}
    </div>
  );
  const inlineReason = typeof reason === 'string' && !reason.includes(' · ');
  return (
    <Card linked inset={inset} frame={frame}>
      <div className="nl-resource-main">
        {!compactHeader &&
          (imageUrl ? (
            <CardImage src={imageUrl} play={play} badge={coverBadge} />
          ) : (
            <span className="nl-resource-tile">
              <IconTile tone="accent" icon={kind.icon} />
            </span>
          ))}
        <div className="nl-resource-text">
          {compactHeader ? (
            <div className="nl-resource-compact">
              <CardTitle href={href}>{title}</CardTitle>
              {factsRow(false)}
            </div>
          ) : (
            <>
              <CardTitle href={href}>{title}</CardTitle>
              {factsRow(true)}
            </>
          )}
          {compactHeader && context && <span className="nl-resource-context">{context}</span>}
        </div>
        <div className="nl-resource-actions">
          {hasDetails && (
            <button
              type="button"
              aria-label={reason ? reasonLabel : detailsLabel}
              title={reason ? reasonLabel : detailsLabel}
              aria-expanded={open}
              aria-controls={detailsId}
              onClick={() => setOpen((value) => !value)}
              className="nl-resource-toggle nl-card-raised"
            >
              <KitIcon name="question" className="nl-resource-toggle-icon" />
            </button>
          )}
          <KitIcon name="chevron-right" className="nl-resource-arrow" />
        </div>
      </div>
      {hasDetails && open && (
        <div id={detailsId} className="nl-resource-details">
          {description && <p>{description}</p>}
          {reason && (
            <div>
              <span className="nl-resource-reason-label">{reasonLabel}</span>
              {inlineReason ? (
                <> · {reason}</>
              ) : (
                <div className="nl-resource-reason">
                  {typeof reason === 'string' ? <CardPoints points={reason.split(' · ').filter(Boolean)} /> : reason}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {!!shownTopics?.length && (
        <CardSection label={topicsLabel}>
          <TopicChips topics={shownTopics} />
        </CardSection>
      )}
      {footer}
    </Card>
  );
}

function DoneIcon({ className }: { className?: string }) {
  return <KitIcon name="check" className={className} />;
}
