/**
 * How each tool shows in the chat: its line (pending, done, failed, with
 * `{{input.x}}` placeholders), its card, whether it's a lookup, and its `/`
 * command. Plain data, read by the client; the server's definitions live in
 * `server/src/assistant/tools.ts` and `server/src/assistant/pages.ts`.
 */

export type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'error' | 'info' | 'accent';
export type IconName =
  | 'chevron-down'
  | 'chevron-right'
  | 'chevron-left'
  | 'copy'
  | 'check'
  | 'play'
  | 'list'
  | 'close'
  | 'table'
  | 'question'
  | 'history'
  | 'new-chat'
  | 'maximize'
  | 'minimize'
  | 'attach'
  | 'send'
  | 'snippet'
  | 'document'
  | 'edit'
  | 'image'
  | 'sparkle'
  | 'chart'
  | 'link'
  | 'bolt'
  | 'at';

export type CardKind =
  | 'data-table'
  | 'code-diff'
  | 'chart'
  | 'plan'
  | 'link-list'
  | 'stats'
  | 'page'
  | 'walkthrough'
  | 'option-list'
  | 'question-flow'
  | 'single-choice'
  | 'multi-choice'
  | 'text-input';

export interface ToolLook {
  labels?: { pending: string; done: string; failed: string };
  /** The card it shows once done (questions show at once). None: a line. */
  card?: CardKind;
  /** A lookup's card shows only as the reply's final result. */
  lookup?: boolean;
  command?: { slash: string; hint: string; icon: IconName; tone: Tone };
  /** Its icon on its line, when it has no command. */
  icon?: IconName;
}

export const QUESTION_CARDS: ReadonlySet<CardKind> = new Set(['option-list', 'question-flow', 'single-choice', 'multi-choice', 'text-input']);

export const TOOL_LOOKS: Record<string, ToolLook> = {
  'ask-level': { card: 'option-list', command: { slash: 'level', hint: 'Check how much SQL I know', icon: 'question', tone: 'accent' } },
  quiz: { card: 'question-flow', command: { slash: 'quiz', hint: 'Quiz me on this lesson', icon: 'question', tone: 'warning' } },
  'sample-rows': {
    card: 'data-table',
    lookup: true,
    labels: {
      pending: 'Fetching rows from {{input.table}}...',
      done: 'Fetched rows from {{input.table}}',
      failed: "Couldn't fetch rows from {{input.table}}.",
    },
    command: { slash: 'rows', hint: 'Show the rows of a lesson table', icon: 'table', tone: 'success' },
  },
  'run-query': {
    card: 'data-table',
    lookup: true,
    labels: { pending: 'Running the query...', done: 'Ran the query', failed: "The query didn't run." },
    command: { slash: 'run', hint: 'Run the query in my editor', icon: 'play', tone: 'success' },
  },
  'fix-query': {
    card: 'code-diff',
    labels: { pending: 'Fixing the query...', done: 'Fixed the query', failed: "Couldn't fix the query." },
    command: { slash: 'fix', hint: 'Fix my query', icon: 'edit', tone: 'brand' },
  },
  'chart-query': {
    card: 'chart',
    labels: { pending: 'Charting the query...', done: 'Charted the query', failed: "Couldn't chart the query." },
    command: { slash: 'chart', hint: 'Chart a query result', icon: 'chart', tone: 'info' },
  },
  'read-lesson': {
    labels: {
      pending: 'Reading the {{input.lesson}} lesson...',
      done: 'Read the {{input.lesson}} lesson',
      failed: "Couldn't read the {{input.lesson}} lesson.",
    },
  },
  'query-order': {
    card: 'plan',
    labels: { pending: 'Working out the order...', done: 'Worked out the order', failed: "Couldn't work out the order." },
    command: { slash: 'order', hint: 'How the database runs my query', icon: 'list', tone: 'brand' },
  },
  'find-reading': {
    card: 'link-list',
    labels: { pending: 'Looking for reading on {{input.topic}}...', done: 'Found reading on {{input.topic}}', failed: "Couldn't find reading." },
    command: { slash: 'docs', hint: 'Find something to read on this', icon: 'link', tone: 'info' },
  },
  'code-walkthrough': {
    card: 'walkthrough',
    labels: { pending: 'Preparing a walkthrough...', done: 'Made a walkthrough', failed: "Couldn't make the walkthrough." },
    command: { slash: 'walkthrough', hint: 'Watch my query run step by step', icon: 'play', tone: 'success' },
  },
  'create-artifact': { card: 'page', command: { slash: 'artifact', hint: 'Make an interactive page', icon: 'sparkle', tone: 'accent' } },
  'revise-artifact': { card: 'page' },
  'remember-goal': { labels: { pending: 'Noting your goal...', done: 'Noted your goal.', failed: "Couldn't note your goal." } },
  'remember-level': { labels: { pending: 'Noting your level...', done: 'Noted your level: {{input.level}}', failed: "Couldn't note your level." } },
  'save-note': {
    labels: { pending: 'Saving a note...', done: 'Saved "{{input.title}}" to your notes', failed: "Couldn't save the note." },
    command: { slash: 'note', hint: 'Save this to my notes', icon: 'document', tone: 'accent' },
  },
  'complete-lesson': {
    labels: { pending: 'Marking {{input.lesson}} complete...', done: 'Marked {{input.lesson}} complete', failed: "Couldn't mark it complete." },
    command: { slash: 'complete', hint: 'Mark this lesson as complete', icon: 'check', tone: 'success' },
  },
  'study-plan': {
    card: 'plan',
    labels: { pending: 'Building your study plan...', done: 'Built your study plan', failed: "Couldn't build the plan." },
    command: { slash: 'plan', hint: 'Build me a study plan', icon: 'list', tone: 'accent' },
  },
  'show-progress': {
    card: 'stats',
    labels: { pending: 'Checking your progress...', done: 'Checked your progress', failed: "Couldn't check your progress." },
    command: { slash: 'progress', hint: 'Show my progress', icon: 'chart', tone: 'accent' },
  },
  'single-choice-question': { card: 'single-choice' },
  'multi-choice-question': { card: 'multi-choice' },
  'text-input-question': { card: 'text-input' },
};

/** The `/` menu, in the tools' order. */
export const COMMANDS = Object.entries(TOOL_LOOKS).flatMap(([name, look]) =>
  look.command ? [{ name, label: `/${look.command.slash}`, ...look.command }] : [],
);
export type Command = (typeof COMMANDS)[number];

/** A tool's line for its state, its placeholders filled from the input. */
export function toolLabel(name: string, state: 'pending' | 'done' | 'failed', input: unknown): string {
  const labels = TOOL_LOOKS[name]?.labels ?? defaultLabels(name);
  return labels[state].replace(/\{\{input\.(\w+)\}\}/g, (_, key: string) => {
    const value = (input as Record<string, unknown> | undefined)?.[key];
    return value === undefined || value === null ? '' : String(value);
  });
}

/** "Running sample rows...", "Ran sample rows", "Sample rows didn't go through." */
function defaultLabels(name: string) {
  const words = name.replace(/[-_]+/g, ' ').toLowerCase().trim();
  const title = words.charAt(0).toUpperCase() + words.slice(1);
  return { pending: `Running ${words}...`, done: `Ran ${words}`, failed: `${title} didn't go through.` };
}

/** A tool's icon: its command's, else one for its card, else a bolt. */
export function toolIcon(name: string): IconName {
  const look = TOOL_LOOKS[name];
  if (look?.command) return look.command.icon;
  const byCard: Partial<Record<CardKind, IconName>> = { 'data-table': 'table', plan: 'list', 'link-list': 'link', stats: 'chart', chart: 'chart', 'code-diff': 'snippet' };
  return look?.icon ?? (look?.card && byCard[look.card]) ?? 'bolt';
}

/** The suggestion chips after each reply: a tool to force, or plain text. */
export interface Suggestion {
  label: string;
  toolChoice?: string;
}
