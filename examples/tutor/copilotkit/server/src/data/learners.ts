import type { LessonId } from './lessons';

/** What the tutor keeps about a learner. In memory: a real app stores it. */
export interface Learner {
  level?: string;
  goal?: string;
  notes: { title: string; text: string }[];
  queriesRun: number;
  queriesFailed: number;
  completed: Set<LessonId>;
}

const learners = new Map<string, Learner>();

export function learner(userId: string): Learner {
  let found = learners.get(userId);
  if (!found) {
    found = { notes: [], queriesRun: 0, queriesFailed: 0, completed: new Set() };
    learners.set(userId, found);
  }
  return found;
}

/** What the model should know about the learner, for the system prompt. */
export function learnerSummary(userId: string) {
  const l = learner(userId);
  return [
    l.level && `Level: ${l.level}.`,
    l.goal && `Goal: ${l.goal}.`,
    l.completed.size > 0 && `Completed lessons: ${[...l.completed].join(', ')}.`,
    l.notes.length > 0 && `Saved notes: ${l.notes.map((n) => n.title).join('; ')}.`,
  ]
    .filter(Boolean)
    .join(' ');
}
