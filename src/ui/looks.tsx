import type { ManifestTool } from '../core/manifest.js';
import type { ToolLabels } from '../core/tool.js';
import type { ComposerCommand, ComposerMention } from '../react/composer-input.js';
import type { ChipTone } from './card.js';
import type { ComposerCommandItem, MentionLook } from './composer.js';
import { KitIcon, type IconComponent, type IconName } from './kit.js';

/** Each command's own colour, in order, when its tool doesn't set one. */
const COMMAND_TONES: ChipTone[] = ['accent', 'success', 'brand', 'warning', 'info', 'error'];

/** An icon that fits what a tool shows, by its built-in UI component. */
const ICON_FOR_COMPONENT: Partial<Record<string, IconName>> = {
  'data-table': 'table',
  'option-list': 'question',
  'text-prompt': 'question',
  'question-flow': 'question',
  approval: 'check',
  plan: 'list',
  'link-list': 'link',
  stats: 'chart',
  chart: 'chart',
  citations: 'document',
  'code-diff': 'snippet',
  'image-gallery': 'image',
  blocks: 'document',
};

const icons = new Map<string, IconComponent>();
/** A kit icon as a component, the same one for the same name. */
export function kitIconComponent(name: string): IconComponent {
  let icon = icons.get(name);
  if (!icon) {
    icon = ({ className }) => <KitIcon name={name as IconName} className={className} />;
    icons.set(name, icon);
  }
  return icon;
}

/** The `/` menu's rows from the hook's commands: each with its tool's icon
 * and colour, or ones that fit (an icon for its UI, a colour of its own),
 * and its hint as the description. */
export function commandItems(commands: readonly ComposerCommand[]): ComposerCommandItem[] {
  return commands.map((command, index) => ({
    ...command,
    icon: kitIconComponent(command.iconName ?? ICON_FOR_COMPONENT[command.component ?? ''] ?? 'sparkle'),
    tone: command.tone ?? COMMAND_TONES[index % COMMAND_TONES.length],
  }));
}

/** A tool's icon: its command's, else one for its UI, else a bolt. */
export function toolIcon(tool: ManifestTool | undefined): IconComponent {
  return kitIconComponent(tool?.command?.icon ?? ICON_FOR_COMPONENT[tool?.ui?.component ?? ''] ?? 'bolt');
}

/** A tool's line when it declares no `ui.labels`, from its name:
 * "Running sample rows...", "Ran sample rows", "Sample rows didn't go
 * through." */
export function defaultToolLabels(name: string): ToolLabels {
  const words = name.replace(/[-_]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim();
  const title = words.charAt(0).toUpperCase() + words.slice(1);
  return { pending: `Running ${words}...`, done: `Ran ${words}`, failed: `${title} didn't go through.` };
}

/** An `@` item's look: an icon for its `source` (a file, a link, an image,
 * ...) in the accent colour, with the source as the word on the right. */
export function mentionLook(mention: ComposerMention): MentionLook {
  const source = mention.source?.toLowerCase();
  const name: IconName =
    source === 'file' || source === 'document'
      ? 'document'
      : source === 'image'
        ? 'image'
        : source === 'link' || source === 'url'
          ? 'link'
          : source === 'table' || source === 'dataset'
            ? 'table'
            : source === 'video'
              ? 'video'
              : 'at';
  return { icon: kitIconComponent(name), tone: 'accent', meta: mention.source };
}
