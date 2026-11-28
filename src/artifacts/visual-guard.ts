/**
 * At most one visual answer per turn: e.g. an in-chat code walkthrough or a
 * saved visual explainer, never both for the same question. The first kind to
 * start claims the turn, synchronously, so parallel calls in one step are
 * covered.
 *
 * Several calls of the winning kind can be in flight at once. The turn stays
 * claimed while any of them is pending or once any has succeeded, and is
 * released only when every one has failed, so a later call of another kind
 * can still run.
 *
 * A suppressed call is reported as not executed, never as a success:
 * `success: false` keeps it out of success accounting, and callers keep it out
 * of failure counts (the artifact tools never serialize it), so refunds follow
 * what was actually delivered.
 */
export const DUPLICATE_VISUAL = 'duplicate-visual';

export interface SkippedVisual {
  success: false;
  skipped: typeof DUPLICATE_VISUAL;
  message: string;
}

/** A kind of visual answer: the tool that makes it and what it is, for the
 * message a skipped call returns to the model. */
export interface VisualKind {
  tool: string;
  what: string;
}

export type VisualClaim = { settle: (success: boolean) => void } | { skipped: SkippedVisual };

export interface VisualTurnGuard<KIND extends string = string> {
  /** Claims the turn for `kind`, or returns the skipped result if another kind holds it. */
  claim(kind: KIND): VisualClaim;
}

/** The kinds most chats have: a code walkthrough in the chat, and a saved
 * visual explainer (`artifactTools` claims `explainer`). */
export const DEFAULT_VISUAL_KINDS = {
  walkthrough: { tool: 'code-walkthrough', what: 'a code walkthrough' },
  explainer: { tool: 'create-artifact', what: 'a visual explainer' },
} satisfies Record<string, VisualKind>;

/** A guard for one turn: create one per turn and share it with every tool
 * that makes a visual answer. */
export function createVisualTurnGuard<KIND extends string = keyof typeof DEFAULT_VISUAL_KINDS>(
  kinds: Record<KIND, VisualKind> = DEFAULT_VISUAL_KINDS as unknown as Record<KIND, VisualKind>,
): VisualTurnGuard<KIND> {
  let winner: { kind: KIND; pending: number; succeeded: boolean } | undefined;
  const describe = (kind: KIND) => kinds[kind] ?? { tool: kind, what: `a ${kind}` };
  return {
    claim(kind) {
      if (winner && winner.kind !== kind) {
        const state = winner.succeeded ? 'is already shown above' : 'is already being prepared in this reply';
        return {
          skipped: {
            success: false,
            skipped: DUPLICATE_VISUAL,
            message: `${describe(winner.kind).what} ${state}, so ${describe(kind).tool} was not run. Don't call it again in this reply; refer to what's shown${winner.succeeded ? '' : ', and if it fails, explain in text'}.`,
          },
        };
      }
      const claim = (winner ??= { kind, pending: 0, succeeded: false });
      claim.pending++;
      let settled = false;
      return {
        settle: (success) => {
          if (settled || winner !== claim) return;
          settled = true;
          claim.pending--;
          if (success) claim.succeeded = true;
          // Released only when nothing of this kind is pending or delivered.
          else if (claim.pending === 0 && !claim.succeeded) winner = undefined;
        },
      };
    },
  };
}
