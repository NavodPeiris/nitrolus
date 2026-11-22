import { describe, expect, it, vi } from "vitest";
import { createAttemptBudget, repairLoop, retryUntil } from "./index.js";

describe("createAttemptBudget", () => {
  it("counts failures per key, does not count successes, and returns the limit result", async () => {
    const execute = vi.fn(async (input: { key: string; ok: boolean }) => input.ok);
    const run = createAttemptBudget<
      { key: string; ok: boolean },
      boolean | string
    >({
      maxAttempts: 2,
      key: (input) => input.key,
      failed: (output) => output === false,
      exhausted: (_input: { key: string }, maxAttempts: number) =>
        `limit ${maxAttempts}`,
    });

    expect(await run({ key: "a", ok: false }, execute)).toBe(false);
    expect(await run({ key: "b", ok: true }, execute)).toBe(true);
    expect(await run({ key: "a", ok: true }, execute)).toBe(true);
    expect(await run({ key: "a", ok: false }, execute)).toBe(false);
    expect(await run({ key: "a", ok: false }, execute)).toBe("limit 2");
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it("does not suppress execution for unbudgeted inputs", async () => {
    const execute = vi.fn(async () => false);
    const run = createAttemptBudget({
      maxAttempts: 1,
      key: () => undefined,
      failed: (output: boolean) => !output,
      exhausted: () => true,
    });

    await run({}, execute);
    await run({}, execute);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});

describe("retryUntil", () => {
  it("stops on success and otherwise returns the final result at the attempt limit", async () => {
    const succeeds = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);

    expect(await retryUntil(succeeds, Boolean, 3)).toBe(true);
    expect(succeeds).toHaveBeenCalledTimes(2);

    const keepsFailing = vi.fn(async () => false);
    expect(await retryUntil(keepsFailing, Boolean, 3)).toBe(false);
    expect(keepsFailing).toHaveBeenCalledTimes(3);
  });
});

describe("repairLoop", () => {
  it("passes the previous result and diagnostics to the next generation attempt", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce("invalid")
      .mockImplementationOnce(
        async (feedback?: { previous?: string; problems: string[] }) => {
          expect(feedback).toEqual({
            previous: "invalid",
            problems: ["not valid"],
            attempt: 2,
          });
          return "valid";
        },
      );

    const result = await repairLoop({
      generate,
      check: (value) => (value === "valid" ? [] : ["not valid"]),
    });

    expect(result).toMatchObject({ ok: true, result: "valid" });
    expect(generate).toHaveBeenCalledTimes(2);
  });
});
