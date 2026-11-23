// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useComposerState } from "./composer-state.js";

it("holds the box's state, prefills it and resets it", () => {
  const { result } = renderHook(() => useComposerState());
  const command = { name: "quiz", label: "/quiz" };

  act(() => {
    result.current.prefill("Quiz me", command);
    result.current.addSnippet({ id: "s", kind: "code", text: "SELECT 1" });
    result.current.setMentions([{ id: "m", title: "Sales" }]);
  });
  expect(result.current.command).toBe(command);
  expect(result.current.focusRequest).toBe(1);
  expect(result.current.message()).toBe("Quiz me\n\n```\nSELECT 1\n```");

  act(() => result.current.prefill("Soon", { ...command, comingSoon: true }));
  expect(result.current.command).toBeUndefined();

  act(() => result.current.reset());
  expect(result.current.input).toBe("");
  expect(result.current.snippets).toEqual([]);
  expect(result.current.mentions).toEqual([]);
});
