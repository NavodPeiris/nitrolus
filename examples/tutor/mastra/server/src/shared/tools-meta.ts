/*
 * How each tool shows in the chat: its card (or just a line), its labels
 * while it runs, when done and when it fails, and its `/` command. Shared
 * by the server (tool names, forced tools) and the client (the steps line,
 * the cards, the `/` menu). Mastra tools carry no UI metadata, so this is
 * the app's own table.
 */

export type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'error' | 'info' | 'accent';
export type IconName = 'play' | 'table' | 'question' | 'sparkle' | 'edit' | 'chart' | 'list' | 'link' | 'document' | 'check' | 'bolt' | 'snippet';

export type CardKind =
  | 'line'
  | 'table'
  | 'diff'
  | 'chart'
  | 'plan'
  | 'links'
  | 'stats'
  | 'page'
  | 'walkthrough'
  | 'option-list'
  | 'question-flow'
  | 'single-choice'
  | 'multi-choice'
  | 'text-input';

export interface ToolMeta {
  card: CardKind;
  /** The learner answers it: the turn waits on its card. */
  question?: boolean;
  /** Its card shows only as the reply's final result. */
  lookup?: boolean;
  /** `{{input.x}}` is filled from the call's input. */
  labels?: { pending: string; done: string; failed: string };
  command?: { slash: string; hint: string; icon?: IconName; tone?: Tone };
}

export const TOOLS = {
  'ask-level': { card: 'option-list', question: true, command: { slash: 'level', hint: 'Check how much SQL I know' } },
  quiz: { card: 'question-flow', question: true, command: { slash: 'quiz', hint: 'Quiz me on this lesson', icon: 'question', tone: 'warning' } },
  'sample-rows': {
    card: 'table',
    lookup: true,
    labels: { pending: 'Fetching rows from {{input.table}}...', done: 'Fetched rows from {{input.table}}', failed: "Couldn't fetch rows from {{input.table}}." },
    command: { slash: 'rows', hint: 'Show the rows of a lesson table', icon: 'table', tone: 'success' },
  },
  'run-query': {
    card: 'table',
    lookup: true,
    labels: { pending: 'Running the query...', done: 'Ran the query', failed: "The query didn't run." },
    command: { slash: 'run', hint: 'Run the query in my editor', icon: 'play', tone: 'success' },
  },
  'fix-query': {
    card: 'diff',
    labels: { pending: 'Fixing the query...', done: 'Fixed the query', failed: "Couldn't fix the query." },
    command: { slash: 'fix', hint: 'Fix my query', icon: 'edit', tone: 'brand' },
  },
  'chart-query': {
    card: 'chart',
    labels: { pending: 'Charting the query...', done: 'Charted the query', failed: "Couldn't chart the query." },
    command: { slash: 'chart', hint: 'Chart a query result', icon: 'chart', tone: 'info' },
  },
  'read-lesson': {
    card: 'line',
    labels: { pending: 'Reading the {{input.lesson}} lesson...', done: 'Read the {{input.lesson}} lesson', failed: "Couldn't read the {{input.lesson}} lesson." },
  },
  'query-order': {
    card: 'plan',
    labels: { pending: 'Working out the order...', done: 'Worked out the order', failed: "Couldn't work out the order." },
    command: { slash: 'order', hint: 'How the database runs my query', icon: 'list', tone: 'brand' },
  },
  'find-reading': {
    card: 'links',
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
  'remember-goal': { card: 'line', labels: { pending: 'Noting your goal...', done: 'Noted your goal.', failed: "Couldn't note your goal." } },
  'remember-level': { card: 'line', labels: { pending: 'Noting your level...', done: 'Noted your level: {{input.level}}', failed: "Couldn't note your level." } },
  'save-note': {
    card: 'line',
    labels: { pending: 'Saving a note...', done: 'Saved "{{input.title}}" to your notes', failed: "Couldn't save the note." },
    command: { slash: 'note', hint: 'Save this to my notes', icon: 'document', tone: 'accent' },
  },
  'complete-lesson': {
    card: 'line',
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
  'single-choice-question': { card: 'single-choice', question: true },
  'multi-choice-question': { card: 'multi-choice', question: true },
  'text-input-question': { card: 'text-input', question: true },
} satisfies Record<string, ToolMeta>;

export type ToolName = keyof typeof TOOLS;
export const TOOL_NAMES = Object.keys(TOOLS) as [ToolName, ...ToolName[]];
export const toolMeta = (name: string): ToolMeta | undefined => (TOOLS as Record<string, ToolMeta>)[name];

/** The questions any turn can ask, on every step. */
export const QUESTION_TOOLS: ToolName[] = ['single-choice-question', 'multi-choice-question', 'text-input-question'];

/** The `/` menu's rows, in the tools' order; a command without a colour
 * takes the next one of these. */
const COMMAND_TONES: Tone[] = ['accent', 'success', 'brand', 'warning', 'info', 'error'];
const ICON_FOR_CARD: Partial<Record<CardKind, IconName>> = {
  table: 'table',
  'option-list': 'question',
  'question-flow': 'question',
  'single-choice': 'question',
  'multi-choice': 'question',
  'text-input': 'question',
  plan: 'list',
  links: 'link',
  stats: 'chart',
  chart: 'chart',
  diff: 'snippet',
};

export interface Command {
  name: ToolName;
  label: string;
  hint: string;
  icon: IconName;
  tone: Tone;
}

export const COMMANDS: Command[] = TOOL_NAMES.flatMap((name) => {
  const meta = toolMeta(name)!;
  return meta.command ? [{ name, label: `/${meta.command.slash}`, hint: meta.command.hint, icon: meta.command.icon ?? ICON_FOR_CARD[meta.card] ?? 'sparkle', tone: meta.command.tone ?? 'neutral' }] : [];
}).map((command, index) => ({ ...command, tone: toolMeta(command.name)!.command!.tone ?? COMMAND_TONES[index % COMMAND_TONES.length]! }));

/** A tool's icon on its line: its command's, else one for its card, else a bolt. */
export const toolIcon = (name: string): IconName => {
  const meta = toolMeta(name);
  return meta?.command?.icon ?? (meta && ICON_FOR_CARD[meta.card]) ?? 'bolt';
};

/** A tool's line in one of its states, filled from the call's input. */
export function toolLabel(name: string, state: 'pending' | 'done' | 'failed', input: unknown): string {
  const words = name.replace(/-/g, ' ');
  const labels = toolMeta(name)?.labels ?? {
    pending: `Running ${words}...`,
    done: `Ran ${words}`,
    failed: `${words.charAt(0).toUpperCase()}${words.slice(1)} didn't go through.`,
  };
  return labels[state].replace(/\{\{input\.(\w+)\}\}/g, (_, key: string) => String((input as Record<string, unknown> | undefined)?.[key] ?? ''));
}
