import type { UIMessage } from 'ai';
import type { Format } from './kit/core/formats.js';

/**
 * What the user's words ask for. `explainer`: a visual explainer, in `format`
 * when they named one. `tool`: something they operate (a calculator).
 * `roadmap`: a learning path. `keep`: a revision that stays the kind and
 * format it is. `hint` is added to the generator's request.
 */
export type ArtifactIntent =
  | { kind: 'explainer'; format?: Format; hint?: string }
  | { kind: 'tool' }
  | { kind: 'roadmap' }
  | { kind: 'keep' };

/** Reads a request; undefined when it gives no signal, so the model's own choice stands. */
export type ArtifactIntentReader = (text: string, context: { revision: boolean }) => ArtifactIntent | undefined;

// A format counts only when named as one ("a film", "as a snapshot", "side by
// side"), never as a topic word such as SQL comparison operators, a film
// table or snapshot isolation.
const A = String.raw`\b(?:an?|as an?|as|into an?|to an?)\s+(?:[\w-]+\s+)?`;
const FORMATS: [Format, RegExp][] = [
  ['compare', new RegExp(String.raw`\b(?:side[ -]by[ -]side|compare format)\b|${A}comparison\b(?!\s+operators?)`, 'gi')],
  ['film', new RegExp(String.raw`${A}(?:film|video)\b(?!\s+(?:tables?|columns?|ids?)\b)|\bfilm format\b`, 'gi')],
  ['explorer', new RegExp(String.raw`${A}explorer\b|\bexplorer format\b`, 'gi')],
  ['snapshot', new RegExp(String.raw`${A}snapshot\b(?!\s+isolation)|\bsnapshot format\b`, 'gi')],
  ['walkthrough', /\b(?:walk[ -]?through|step[ -]by[ -]step)\b/gi],
];

/** The words just before a format that make it a conversion's target: "into a film", "make it a walkthrough". */
const TARGET =
  /(?:\b(?:into|to|as)|\b(?:make|show|present|redo|rebuild)\s+(?:it|this|that)(?:\s+(?:into|as))?|\blook\s+like)\s+(?:an?\s+)?(?:[\w-]+\s+)?(?:film|video|explorer|snapshot|comparison|side[ -]by[ -]side|walk[ -]?through|step[ -]by[ -]step)$/i;

/** The format asked for: a conversion's target ("turn this film into a walkthrough"), otherwise the last one named. */
function namedFormat(text: string) {
  let best: { format: Format; at: number; target: boolean } | undefined;
  for (const [format, pattern] of FORMATS)
    for (const match of text.matchAll(pattern)) {
      const at = match.index;
      const target = TARGET.test(text.slice(0, at + match[0].length));
      if (!best || (target && !best.target) || (target === best.target && at > best.at)) best = { format, at, target };
    }
  return best;
}

/** A tool the user operates, asked for as one ("a savings calculator"), not a concept that shares its word. */
const TOOL =
  /\b(?:an?|my)\s+(?:[\w-]+\s+){0,3}?(?:calculator|dashboard|tracker|planner|playground|sandbox|editor|converter|form|generator|simulator)s?\b/i;
const TEACHES = /\b(?:explain|understand|teach|show me how|how (?:can|do|does|to)|what is)\b/i;

const LEARNING_PATH = /\b(?:road\s?map|learning path|what (?:should|do) I learn (?:next|after))\b/i;
/** A roadmap for a piece of work, or a schedule, is not a learning path. */
const WORK_ROADMAP =
  /\b(?:project|product|migration|launch|team|our|official)\s+road\s?map\b|\broad\s?map\s+(?:for|of)\s+(?:our|the|a|an|my|this)\s+(?:[\w-]+\s+){0,4}?(?:project|product|migration|launch)\b/i;

/** Something to see or understand: what makes a request an explainer. */
const EXPLAIN =
  /\b(?:explain\w*|understand|teach|visuali[sz]e|animat\w*|show me|show how|how (?:can|do|does|is|are|to)|what (?:is|are)|walk me through|compare|difference between|interactive (?:explanation|artifact|lesson)|artifact (?:about|on|for|explaining)|make it visual)\b/i;

// Keeping the artifact itself ("keep it as a film", "keep the same format"),
// not content inside it ("keep the chart") or a length ("keep it shorter").
const FORMAT_WORD = String.raw`(?:film|video|walk[ -]?through|snapshot|comparison|explorer|road\s?map)`;
const KIND_WORD = String.raw`(?:${FORMAT_WORD}|chart|dashboard|calculator|tracker|explainer)`;
const KEEP = String.raw`\bkeep\s+(?:it|this|that)\s+(?:as\s+)?(?:an?\s+|the\s+)?(?:same\s+)?${KIND_WORD}\b|\bkeep\s+(?:it|this|that)\s+(?:the same|as is)\b|\bkeep\s+the\s+(?:same\s+)?(?:${FORMAT_WORD}|format|layout|kind)\b(?!['’]s)`;

/**
 * The default reader, a set of English phrase rules. It only acts on what is
 * said outright: a revision converts only to a format named as the target,
 * and an everyday edit that mentions one changes nothing. Pass your own
 * `intent` to `artifactTools` for other languages or your product's topics,
 * and fall back to this one.
 */
export const artifactIntent: ArtifactIntentReader = (text, { revision }) => {
  // A negation applies to its clause, not to a later instruction.
  const positive = text
    .split(/[.!?;,]|\bbut\b/i)
    .map((clause) => clause.split(/\b(?:not|without|instead of|rather than|don['’]t)\b/i)[0])
    .join(' ');
  // A kept format ("keep it as a film") is not a conversion's target.
  const named = namedFormat(positive.replace(new RegExp(KEEP, 'gi'), ' '));
  if (revision) {
    if (named && (named.target || /\binstead\b/i.test(positive))) return { kind: 'explainer', format: named.format };
    return new RegExp(KEEP, 'i').test(positive) ? { kind: 'keep' } : undefined;
  }
  if (WORK_ROADMAP.test(text)) return { kind: 'tool' };
  if (TOOL.test(text) && !/\bnormal forms?\b/i.test(text) && !TEACHES.test(text)) return { kind: 'tool' };
  if (LEARNING_PATH.test(text)) return { kind: 'roadmap' };
  if (named) return { kind: 'explainer', format: named.format };
  return EXPLAIN.test(text) ? { kind: 'explainer' } : undefined;
};

/** The last `count` user messages' text, oldest first. Lines are read as `role: text`. */
export function recentUserText(conversation: readonly (UIMessage | string)[] | undefined, count: number) {
  return (conversation ?? [])
    .flatMap((message) => {
      if (typeof message === 'string') return /^user:/i.test(message) ? [message.replace(/^user:\s*/i, '')] : [];
      if (message.role !== 'user') return [];
      return [message.parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ')];
    })
    .slice(-count)
    .map((text) => text.slice(0, 2_000))
    .join('\n')
    .trim();
}
