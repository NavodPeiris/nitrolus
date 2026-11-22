/** One attempt in a `repairLoop`. */
export interface RepairAttempt<T> {
  attempt: number;
  result?: T;
  problems: string[];
  error?: string;
}

export interface RepairLoopOptions<T> {
  /** Produces a result. From the second attempt on, it gets the previous
   * result and what was wrong with it, to fix rather than start over. */
  generate: (feedback?: { previous?: T; problems: string[]; attempt: number }) => Promise<T>;
  /** What's wrong with a result; empty when it's good. */
  check: (result: T) => string[] | Promise<string[]>;
  /** Most attempts, the first included. Default 3. */
  maxAttempts?: number;
  signal?: AbortSignal;
  /** Errors that end the loop at once instead of counting as an attempt
   * (e.g. the input is too large: a retry can't help). */
  fatal?: (error: unknown) => boolean;
}

export type RepairLoopResult<T> =
  | { ok: true; result: T; attempts: RepairAttempt<T>[] }
  | { ok: false; result?: T; problems: string[]; attempts: RepairAttempt<T>[] };

/**
 * Generate → check → repair: the loop behind generated artifacts, authored
 * questions and anything else a model writes that code can check. Each
 * failed check goes back to the model as feedback, up to `maxAttempts`.
 * A generation that throws counts as an attempt with that problem.
 */
export async function repairLoop<T>({ generate, check, maxAttempts = 3, signal, fatal }: RepairLoopOptions<T>): Promise<RepairLoopResult<T>> {
  const attempts: RepairAttempt<T>[] = [];
  let previous: T | undefined;
  let problems: string[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    signal?.throwIfAborted();
    let result: T;
    try {
      result = await generate(attempt === 1 ? undefined : { previous, problems, attempt });
    } catch (error) {
      if (signal?.aborted || fatal?.(error)) throw error;
      problems = [`Generation failed: ${error instanceof Error ? error.message : String(error)}`];
      attempts.push({ attempt, problems, error: problems[0] });
      continue;
    }
    problems = await check(result);
    attempts.push({ attempt, result, problems });
    if (!problems.length) return { ok: true, result, attempts };
    previous = result;
  }
  return { ok: false, result: previous, problems, attempts };
}

/** Feedback text for a repair prompt. */
export const repairInstructions = (problems: string[]) =>
  `Your previous answer had these problems. Fix all of them and return the whole corrected answer:\n${problems.map((p, i) => `${i + 1}. ${p}`).join('\n')}`;
