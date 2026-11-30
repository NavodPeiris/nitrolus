import type { IconName } from './icons';

/** A chip or icon colour. */
export type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'error' | 'info' | 'accent';

/** How the panel shows each tool: its line in the steps (pending, done and
 * failed, with `{{input.x}}` filled in), whether it ends as a card or a
 * question, whether it's a lookup, and its `/` command. CopilotKit renders a
 * tool call through a registered renderer; the steps line and these labels
 * are the panel's own. */
export interface ToolLook {
  labels?: { pending: string; done: string; failed: string };
  /** `card`: a card once done. `question`: always a card (it asks). `line`: only a line. */
  shows: 'card' | 'question' | 'line';
  /** Its card shows only as the reply's final result. */
  lookup?: boolean;
  icon?: IconName;
  command?: { slash: string; hint: string; icon?: IconName; tone?: Tone };
}

export const TOOLS: Record<string, ToolLook> = {
  'ask-level': { shows: 'question', icon: 'question', command: { slash: 'level', hint: 'Check how much SQL I know' } },
  quiz: { shows: 'question', icon: 'question', command: { slash: 'quiz', hint: 'Quiz me on this lesson', icon: 'question', tone: 'warning' } },
  'sample-rows': {
    shows: 'card',
    lookup: true,
    labels: {
      pending: 'Fetching rows from {{input.table}}...',
      done: 'Fetched rows from {{input.table}}',
      failed: "Couldn't fetch rows from {{input.table}}.",
    },
    command: { slash: 'rows', hint: 'Show the rows of a lesson table', icon: 'table', tone: 'success' },
  },
  'run-query': {
    shows: 'card',
    lookup: true,
    labels: { pending: 'Running the query...', done: 'Ran the query', failed: "The query didn't run." },
    command: { slash: 'run', hint: 'Run the query in my editor', icon: 'play', tone: 'success' },
  },
  'fix-query': {
    shows: 'card',
    labels: { pending: 'Fixing the query...', done: 'Fixed the query', failed: "Couldn't fix the query." },
    command: { slash: 'fix', hint: 'Fix my query', icon: 'edit', tone: 'brand' },
  },
  'chart-query': {
    shows: 'card',
    labels: { pending: 'Charting the query...', done: 'Charted the query', failed: "Couldn't chart the query." },
    command: { slash: 'chart', hint: 'Chart a query result', icon: 'chart', tone: 'info' },
  },
  'read-lesson': {
    shows: 'line',
    labels: {
      pending: 'Reading the {{input.lesson}} lesson...',
      done: 'Read the {{input.lesson}} lesson',
      failed: "Couldn't read the {{input.lesson}} lesson.",
    },
  },
  'query-order': {
    shows: 'card',
    labels: { pending: 'Working out the order...', done: 'Worked out the order', failed: "Couldn't work out the order." },
    command: { slash: 'order', hint: 'How the database runs my query', icon: 'list', tone: 'brand' },
  },
  'find-reading': {
    shows: 'card',
    labels: { pending: 'Looking for reading on {{input.topic}}...', done: 'Found reading on {{input.topic}}', failed: "Couldn't find reading." },
    command: { slash: 'docs', hint: 'Find something to read on this', icon: 'link', tone: 'info' },
  },
  'code-walkthrough': {
    shows: 'card',
    labels: { pending: 'Preparing a walkthrough...', done: 'Made a walkthrough', failed: "Couldn't make the walkthrough." },
    command: { slash: 'walkthrough', hint: 'Watch my query run step by step', icon: 'play', tone: 'success' },
  },
  'create-artifact': { shows: 'card', command: { slash: 'artifact', hint: 'Make an interactive page', icon: 'sparkle', tone: 'accent' } },
  'revise-artifact': { shows: 'card' },
  'remember-goal': { shows: 'line', labels: { pending: 'Noting your goal...', done: 'Noted your goal.', failed: "Couldn't note your goal." } },
  'remember-level': {
    shows: 'line',
    labels: { pending: 'Noting your level...', done: 'Noted your level: {{input.level}}', failed: "Couldn't note your level." },
  },
  'save-note': {
    shows: 'line',
    labels: { pending: 'Saving a note...', done: 'Saved "{{input.title}}" to your notes', failed: "Couldn't save the note." },
    command: { slash: 'note', hint: 'Save this to my notes', icon: 'document', tone: 'accent' },
  },
  'complete-lesson': {
    shows: 'line',
    labels: { pending: 'Marking {{input.lesson}} complete...', done: 'Marked {{input.lesson}} complete', failed: "Couldn't mark it complete." },
    command: { slash: 'complete', hint: 'Mark this lesson as complete', icon: 'check', tone: 'success' },
  },
  'study-plan': {
    shows: 'card',
    labels: { pending: 'Building your study plan...', done: 'Built your study plan', failed: "Couldn't build the plan." },
    command: { slash: 'plan', hint: 'Build me a study plan', icon: 'list', tone: 'accent' },
  },
  'show-progress': {
    shows: 'card',
    labels: { pending: 'Checking your progress...', done: 'Checked your progress', failed: "Couldn't check your progress." },
    command: { slash: 'progress', hint: 'Show my progress', icon: 'chart', tone: 'accent' },
  },
  'single-choice-question': { shows: 'question' },
  'multi-choice-question': { shows: 'question' },
  'text-input-question': { shows: 'question' },
};

/** Each command's own colour, in order, when its tool doesn't set one. */
const COMMAND_TONES: Tone[] = ['accent', 'success', 'brand', 'warning', 'info', 'error'];

export interface Command {
  name: string;
  label: string;
  hint: string;
  icon: IconName;
  tone: Tone;
}

/** The `/` menu, in tool order. */
export const COMMANDS: Command[] = Object.entries(TOOLS)
  .filter(([, look]) => look.command)
  .map(([name, look], index) => ({
    name,
    label: `/${look.command!.slash}`,
    hint: look.command!.hint,
    icon: look.command!.icon ?? look.icon ?? 'sparkle',
    tone: look.command!.tone ?? COMMAND_TONES[index % COMMAND_TONES.length]!,
  }));

/** A tool's icon on its line. */
export const toolIcon = (name: string): IconName => TOOLS[name]?.command?.icon ?? TOOLS[name]?.icon ?? 'bolt';

/** A tool's line, from its labels (or its name) with the input filled in. */
export function toolLabel(name: string, state: 'pending' | 'done' | 'failed', input: Record<string, unknown>) {
  const words = name.replace(/[-_]+/g, ' ').toLowerCase();
  const labels = TOOLS[name]?.labels ?? {
    pending: `Running ${words}...`,
    done: `Ran ${words}`,
    failed: `${words.charAt(0).toUpperCase()}${words.slice(1)} didn't go through.`,
  };
  return labels[state].replace(/\{\{input\.(\w+)\}\}/g, (_, key: string) => String(input[key] ?? ''));
}
