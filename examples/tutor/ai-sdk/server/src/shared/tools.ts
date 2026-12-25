/**
 * How each tool shows in the chat, shared by the server (for the `/` menu
 * names it accepts) and the client (lines, cards, commands). The AI SDK
 * renders nothing on its own: every tool part is drawn by our components,
 * and this table says which component and which words.
 */

export type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'error' | 'info' | 'accent';
export type IconName =
  | 'chevron-down' | 'chevron-right' | 'chevron-left' | 'copy' | 'check' | 'play' | 'list' | 'close' | 'table'
  | 'question' | 'history' | 'new-chat' | 'maximize' | 'minimize' | 'attach' | 'stop' | 'send' | 'snippet' | 'document'
  | 'edit' | 'image' | 'sparkle' | 'chart' | 'link' | 'bolt' | 'at';

type Input = Record<string, any>;
export interface Labels {
  pending: (input: Input) => string;
  done: (input: Input) => string;
  failed: (input: Input) => string;
}

export type ToolKind =
  /** A line in the steps, never a card. */
  | 'line'
  /** A line while it runs, then a card once done. */
  | 'card'
  /** Asks the user: a card that pauses the turn until answered. */
  | 'question'
  /** A generated page: a card that opens it in a dialog. */
  | 'page';

export type CardComponent = 'data-table' | 'code-diff' | 'chart' | 'plan' | 'link-list' | 'stats' | 'walkthrough';
export type QuestionComponent = 'option-list' | 'question-flow' | 'single-choice' | 'multi-choice' | 'text-input';

export interface ToolUi {
  kind: ToolKind;
  component?: CardComponent | QuestionComponent;
  /** Its card shows only when it's the reply's final result. */
  lookup?: boolean;
  labels?: Labels;
  command?: { slash: string; hint: string; icon?: IconName; tone?: Tone };
}

const labels = (pending: Labels['pending'], done: Labels['done'], failed: Labels['failed']): Labels => ({ pending, done, failed });
const fixed = (pending: string, done: string, failed: string) => labels(() => pending, () => done, () => failed);

/** Every tool, in the reference's order (the `/` menu follows it). */
export const TOOL_UI: Record<string, ToolUi> = {
  'ask-level': { kind: 'question', component: 'option-list', command: { slash: 'level', hint: 'Check how much SQL I know' } },
  quiz: { kind: 'question', component: 'question-flow', command: { slash: 'quiz', hint: 'Quiz me on this lesson', icon: 'question', tone: 'warning' } },
  'sample-rows': {
    kind: 'card',
    component: 'data-table',
    lookup: true,
    labels: labels(
      (i) => `Fetching rows from ${i.table ?? ''}...`,
      (i) => `Fetched rows from ${i.table ?? ''}`,
      (i) => `Couldn't fetch rows from ${i.table ?? ''}.`,
    ),
    command: { slash: 'rows', hint: 'Show the rows of a lesson table', icon: 'table', tone: 'success' },
  },
  'run-query': {
    kind: 'card',
    component: 'data-table',
    lookup: true,
    labels: fixed('Running the query...', 'Ran the query', "The query didn't run."),
    command: { slash: 'run', hint: 'Run the query in my editor', icon: 'play', tone: 'success' },
  },
  'fix-query': {
    kind: 'card',
    component: 'code-diff',
    labels: fixed('Fixing the query...', 'Fixed the query', "Couldn't fix the query."),
    command: { slash: 'fix', hint: 'Fix my query', icon: 'edit', tone: 'brand' },
  },
  'chart-query': {
    kind: 'card',
    component: 'chart',
    labels: fixed('Charting the query...', 'Charted the query', "Couldn't chart the query."),
    command: { slash: 'chart', hint: 'Chart a query result', icon: 'chart', tone: 'info' },
  },
  'read-lesson': {
    kind: 'line',
    labels: labels(
      (i) => `Reading the ${i.lesson ?? ''} lesson...`,
      (i) => `Read the ${i.lesson ?? ''} lesson`,
      (i) => `Couldn't read the ${i.lesson ?? ''} lesson.`,
    ),
  },
  'query-order': {
    kind: 'card',
    component: 'plan',
    labels: fixed('Working out the order...', 'Worked out the order', "Couldn't work out the order."),
    command: { slash: 'order', hint: 'How the database runs my query', icon: 'list', tone: 'brand' },
  },
  'find-reading': {
    kind: 'card',
    component: 'link-list',
    labels: labels(
      (i) => `Looking for reading on ${i.topic ?? ''}...`,
      (i) => `Found reading on ${i.topic ?? ''}`,
      () => "Couldn't find reading.",
    ),
    command: { slash: 'docs', hint: 'Find something to read on this', icon: 'link', tone: 'info' },
  },
  'code-walkthrough': {
    kind: 'card',
    component: 'walkthrough',
    labels: fixed('Preparing a walkthrough...', 'Made a walkthrough', "Couldn't make the walkthrough."),
    command: { slash: 'walkthrough', hint: 'Watch my query run step by step', icon: 'play', tone: 'success' },
  },
  'create-artifact': { kind: 'page', command: { slash: 'artifact', hint: 'Make an interactive page', icon: 'sparkle', tone: 'accent' } },
  'revise-artifact': { kind: 'page' },
  'remember-goal': { kind: 'line', labels: fixed('Noting your goal...', 'Noted your goal.', "Couldn't note your goal.") },
  'remember-level': {
    kind: 'line',
    labels: labels(() => 'Noting your level...', (i) => `Noted your level: ${i.level ?? ''}`, () => "Couldn't note your level."),
  },
  'save-note': {
    kind: 'line',
    labels: labels(() => 'Saving a note...', (i) => `Saved "${i.title ?? ''}" to your notes`, () => "Couldn't save the note."),
    command: { slash: 'note', hint: 'Save this to my notes', icon: 'document', tone: 'accent' },
  },
  'complete-lesson': {
    kind: 'line',
    labels: labels(
      (i) => `Marking ${i.lesson ?? ''} complete...`,
      (i) => `Marked ${i.lesson ?? ''} complete`,
      () => "Couldn't mark it complete.",
    ),
    command: { slash: 'complete', hint: 'Mark this lesson as complete', icon: 'check', tone: 'success' },
  },
  'study-plan': {
    kind: 'card',
    component: 'plan',
    labels: fixed('Building your study plan...', 'Built your study plan', "Couldn't build the plan."),
    command: { slash: 'plan', hint: 'Build me a study plan', icon: 'list', tone: 'accent' },
  },
  'show-progress': {
    kind: 'card',
    component: 'stats',
    labels: fixed('Checking your progress...', 'Checked your progress', "Couldn't check your progress."),
    command: { slash: 'progress', hint: 'Show my progress', icon: 'chart', tone: 'accent' },
  },
  // Questions any turn can ask.
  'single-choice-question': { kind: 'question', component: 'single-choice' },
  'multi-choice-question': { kind: 'question', component: 'multi-choice' },
  'text-input-question': { kind: 'question', component: 'text-input' },
};

/** The tools the user answers (no `execute` on the server). */
export const QUESTION_TOOLS = Object.keys(TOOL_UI).filter((name) => TOOL_UI[name]!.kind === 'question');
/** The questions any turn can ask, kept beside a forced tool. */
export const ASKERS = ['single-choice-question', 'multi-choice-question', 'text-input-question'];

/** A tool's line when it has no labels: "Running sample rows...". */
export function defaultLabels(name: string): Labels {
  const words = name.replace(/[-_]+/g, ' ').toLowerCase().trim();
  const title = words.charAt(0).toUpperCase() + words.slice(1);
  return fixed(`Running ${words}...`, `Ran ${words}`, `${title} didn't go through.`);
}

const ICON_FOR_COMPONENT: Partial<Record<string, IconName>> = {
  'data-table': 'table',
  'option-list': 'question',
  'question-flow': 'question',
  plan: 'list',
  'link-list': 'link',
  stats: 'chart',
  chart: 'chart',
  'code-diff': 'snippet',
};
const COMMAND_TONES: Tone[] = ['accent', 'success', 'brand', 'warning', 'info', 'error'];

/** A tool's icon: its command's, else one for its card, else a bolt. */
export const toolIcon = (name: string): IconName => {
  const ui = TOOL_UI[name];
  return ui?.command?.icon ?? ICON_FOR_COMPONENT[ui?.component ?? ''] ?? 'bolt';
};

export interface Command {
  name: string;
  label: string;
  hint: string;
  icon: IconName;
  tone: Tone;
}
/** The `/` menu: each with its own icon and colour. */
export const COMMANDS: Command[] = Object.entries(TOOL_UI)
  .filter(([, ui]) => ui.command)
  .map(([name, ui], index) => ({
    name,
    label: `/${ui.command!.slash}`,
    hint: ui.command!.hint,
    icon: toolIcon(name),
    tone: ui.command!.tone ?? COMMAND_TONES[index % COMMAND_TONES.length]!,
  }));

/** What `@` can add to a message. */
export interface Mention {
  id: string;
  title: string;
  source?: string;
}
export const MENTIONS: Mention[] = [
  { id: 'orders', title: 'orders table', source: 'table' },
  { id: 'customers', title: 'customers table', source: 'table' },
];

/** A next step under a reply (`data-suggestion`). */
export interface Suggestion {
  label: string;
  toolChoice?: string;
}

/** What a message carries besides its parts, and its data parts. */
export type MessageMetadata = {
  mentions?: Mention[];
};
export type DataParts = {
  suggestion: { suggestions: Suggestion[] };
};
