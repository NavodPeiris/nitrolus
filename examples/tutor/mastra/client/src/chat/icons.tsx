import {
  ArrowUp,
  AtSign,
  BarChart3,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileCode2,
  FileText,
  HelpCircle,
  History,
  Image,
  Link2,
  List,
  Maximize2,
  Minimize2,
  Paperclip,
  Pencil,
  Play,
  SquarePen,
  Table2,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { IconName, Tone } from '@shared/tools-meta';

/** The chat's icons (lucide), by the names the tool table uses. */
const ICONS: Record<IconName | 'chevron-down' | 'chevron-left' | 'chevron-right' | 'copy' | 'close' | 'attach' | 'send' | 'history' | 'new-chat' | 'maximize' | 'minimize' | 'image' | 'at', LucideIcon> = {
  play: Play,
  table: Table2,
  question: HelpCircle,
  sparkle: SparkleLucide(),
  edit: Pencil,
  chart: BarChart3,
  list: List,
  link: Link2,
  document: FileText,
  check: Check,
  bolt: Zap,
  snippet: FileCode2,
  'chevron-down': ChevronDown,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  copy: Copy,
  close: X,
  attach: Paperclip,
  send: ArrowUp,
  history: History,
  'new-chat': SquarePen,
  maximize: Maximize2,
  minimize: Minimize2,
  image: Image,
  at: AtSign,
};
export type Icon = keyof typeof ICONS;

/** The four-point spark, as the avatar draws it. */
function SparkleLucide(): LucideIcon {
  const Spark = ({ className }: { className?: string }) => (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d={SPARK} />
    </svg>
  );
  return Spark as unknown as LucideIcon;
}
const SPARK =
  'M12 3.5c.5 3.9 2.6 6 6.5 6.5-3.9.5-6 2.6-6.5 6.5-.5-3.9-2.6-6-6.5-6.5 3.9-.5 6-2.6 6.5-6.5ZM18.5 15.5c.2 1.4.9 2.1 2.3 2.3-1.4.2-2.1.9-2.3 2.3-.2-1.4-.9-2.1-2.3-2.3 1.4-.2 2.1-.9 2.3-2.3Z';

export function KitIcon({ name, className, tone }: { name: Icon; className?: string; tone?: Tone }) {
  const Component = ICONS[name];
  return <Component className={tone ? `${className ?? ''} nl-tone-text-${tone}` : className} aria-hidden="true" />;
}

/** The assistant's mark: a spark in a lit, accent-tinted disc. */
export function Avatar({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  return (
    <span className="nl-avatar" data-size={size} aria-hidden="true">
      <svg viewBox="0 0 24 24" className="nl-avatar-mark">
        <path d="M12 3.5c.5 3.9 2.6 6 6.5 6.5-3.9.5-6 2.6-6.5 6.5-.5-3.9-2.6-6-6.5-6.5 3.9-.5 6-2.6 6.5-6.5Z" />
        <path d="M18.5 15.5c.2 1.4.9 2.1 2.3 2.3-1.4.2-2.1.9-2.3 2.3-.2-1.4-.9-2.1-2.3-2.3 1.4-.2 2.1-.9 2.3-2.3Z" />
      </svg>
    </span>
  );
}
