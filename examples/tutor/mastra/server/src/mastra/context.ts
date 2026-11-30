import type { RequestContext } from '@mastra/core/request-context';
import type { LessonId } from '../data/lessons';

/** What the chat route puts in every turn's request context. */
export interface TurnContext {
  userId: string;
  lessonId: LessonId;
  title: string;
  editorCode: string;
  mentions: { id: string; title: string; source?: string }[];
  /** The walkthrough step on screen, when the player is open. */
  onScreen?: Record<string, unknown>;
}

export const turnOf = (context: RequestContext) => context as RequestContext<TurnContext>;
export const userOf = (context: RequestContext) => turnOf(context).get('userId');
