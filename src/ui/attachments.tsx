import { createContext, useContext, useMemo, type HTMLAttributes, type ReactNode } from 'react';
import {
  attachmentCategory,
  attachmentLabel,
  type AttachmentData,
  type AttachmentMediaCategory,
} from '../client/attachments.js';
import { KitIcon, cx, usePart, useUiKit, type IconName, type UiKit } from './kit.js';

/** `grid`: thumbnails, as a sent message shows them. `inline`: small chips,
 * as the message box shows them. `list`: one row each, with the name. */
export type AttachmentVariant = 'grid' | 'inline' | 'list';

const ListContext = createContext<AttachmentVariant>('grid');
const ItemContext = createContext<{
  data: AttachmentData;
  category: AttachmentMediaCategory;
  variant: AttachmentVariant;
  onRemove?: () => void;
} | null>(null);

const useItem = () => {
  const item = useContext(ItemContext);
  if (!item) throw new Error('Attachment parts must be inside <Attachment>');
  return item;
};

const ICONS: Record<AttachmentMediaCategory, IconName> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  source: 'globe',
  document: 'document',
  unknown: 'attach',
};

const asIs: NonNullable<UiKit['useAttachmentUrl']> = (url) => ({ url });

/** The attachments of a message or of the message box. */
export function Attachments({
  variant = 'grid',
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & { variant?: AttachmentVariant }) {
  const part = usePart();
  return (
    <ListContext.Provider value={variant}>
      <div className={part('attachments', 'nl-attachments', className)} data-variant={variant} {...props}>
        {children}
      </div>
    </ListContext.Provider>
  );
}

/** One attachment; `onRemove` gives it a remove button. Holds its parts:
 * `AttachmentPreview`, `AttachmentInfo`, `AttachmentRemove`. */
export function Attachment({
  data,
  onRemove,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & { data: AttachmentData; onRemove?: () => void }) {
  const variant = useContext(ListContext);
  const category = attachmentCategory(data);
  const value = useMemo(() => ({ data, category, variant, onRemove }), [data, category, variant, onRemove]);
  const part = usePart();
  return (
    <ItemContext.Provider value={value}>
      <div className={part('attachment', 'nl-attachment', className)} data-variant={variant} {...props}>
        {children}
      </div>
    </ItemContext.Provider>
  );
}

/** An image's thumbnail (opening it), or its kind's icon. Private files
 * resolve through the kit's `useAttachmentUrl`. */
export function AttachmentPreview({ fallbackIcon, className }: { fallbackIcon?: ReactNode; className?: string }) {
  const { data, category, variant } = useItem();
  const useUrl = useUiKit().useAttachmentUrl ?? asIs;
  const preview = useUrl(data.url, data.mediaType);
  const label = attachmentLabel(data);
  const icon = <KitIcon name={ICONS[category]} className="nl-attachment-icon" />;
  const content = preview.isLoading ? (
    <span role="status" className="nl-attachment-status">
      Loading...
    </span>
  ) : preview.isError ? (
    <button type="button" className="nl-attachment-retry" onClick={preview.retry} aria-label={`Retry ${label} preview`}>
      Retry
    </button>
  ) : preview.url && (category === 'image' || category === 'document') ? (
    <a href={preview.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${label}`} className="nl-attachment-open">
      {category === 'image' ? <img src={preview.url} alt={label} className="nl-attachment-image" /> : icon}
    </a>
  ) : (
    (fallbackIcon ?? icon)
  );
  return (
    <div className={cx('nl-attachment-preview', className)} data-variant={variant}>
      {content}
    </div>
  );
}

/** The file's name (a short badge on an image or document thumbnail). */
export function AttachmentInfo({ showMediaType = false, className }: { showMediaType?: boolean; className?: string }) {
  const { data, category, variant } = useItem();
  const label = attachmentLabel(data);
  if (variant === 'grid') {
    if (category !== 'image' && category !== 'document') return null;
    return (
      <span title={label} className={cx('nl-attachment-badge', className)}>
        {label.length > 10 ? `${label.slice(0, 10)}...` : label}
      </span>
    );
  }
  return (
    <div className={cx('nl-attachment-info', className)}>
      <span className="nl-attachment-name">{label}</span>
      {showMediaType && data.mediaType && <span className="nl-attachment-type">{data.mediaType}</span>}
    </div>
  );
}

/** Takes the attachment off, when it has `onRemove`. */
export function AttachmentRemove({ label = 'Remove', className }: { label?: string; className?: string }) {
  const { onRemove, variant } = useItem();
  if (!onRemove) return null;
  return (
    <button
      type="button"
      aria-label={label}
      className={cx('nl-attachment-remove', className)}
      data-variant={variant}
      onClick={(event) => {
        event.stopPropagation();
        onRemove();
      }}
    >
      <KitIcon name="close" className="nl-attachment-remove-icon" />
    </button>
  );
}
