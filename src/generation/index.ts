export {
  repairLoop,
  repairInstructions,
  type RepairAttempt,
  type RepairLoopOptions,
  type RepairLoopResult,
} from "../core/repair.js";

export interface AttemptBudgetOptions<Input, Output> {
  /** Maximum failed executions for each key. */
  maxAttempts: number;
  key: (input: Input) => string | undefined;
  failed: (output: Output) => boolean;
  exhausted: (input: Input, maxAttempts: number) => Output;
}

/**
 * Limits repeated generation requests without owning their inputs, outputs, or
 * product-specific failure policy.
 */
export function createAttemptBudget<Input, Output>({
  maxAttempts,
  key,
  failed,
  exhausted,
}: AttemptBudgetOptions<Input, Output>) {
  const failuresByKey = new Map<string, number>();

  return async (
    input: Input,
    execute: (input: Input) => Promise<Output>,
  ): Promise<Output> => {
    const attemptKey = key(input);
    const failures =
      attemptKey === undefined ? 0 : (failuresByKey.get(attemptKey) ?? 0);
    if (attemptKey !== undefined && failures >= maxAttempts) {
      return exhausted(input, maxAttempts);
    }

    const output = await execute(input);
    if (attemptKey !== undefined && failed(output)) {
      failuresByKey.set(attemptKey, failures + 1);
    }
    return output;
  };
}

/** Repeats a checkable operation up to `maxAttempts`, returning its last result. */
export async function retryUntil<T>(
  execute: () => Promise<T>,
  done: (result: T) => boolean,
  maxAttempts: number,
): Promise<T> {
  let result = await execute();
  for (let attempt = 2; attempt <= maxAttempts && !done(result); attempt++) {
    result = await execute();
  }
  return result;
}
