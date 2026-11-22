// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import type { FormEvent } from "react";
import type { Manifest } from "../core/manifest.js";
import { createToolEffects } from "../query/index.js";
import { createToolRegistry, groupParts } from "./registry.js";
import { ChatComposer } from "./composer.js";
import { ChatTranscript } from "./transcript.js";

afterEach(cleanup);

const manifest: Manifest = {
  version: 1,
  tools: [
    {
      name: "search",
      execution: "server",
      input: {},
      ui: {
        kind: "activity",
        labels: {
          pending: "Searching {{input.query}}",
          done: "Found {{output.count}} for {{input.query}}",
          failed: "Search failed",
        },
      },
    },
    { name: "ask-size", execution: "human", input: {}, ui: { kind: "card" } },
    { name: "secret", execution: "server", input: {}, ui: { kind: "hidden" } },
    {
      name: "bookmark",
      execution: "server",
      input: {},
      effects: {
        invalidates: ["bookmarks", "bookmark-list:{{output.listId}}"],
      },
    },
  ],
};

type Tools = {
  search: { input: { query: string }; output: { count: number } };
  "ask-size": { input: { question: string }; output: { size: string } };
};

const registry = createToolRegistry<Tools>(manifest, {
  "ask-size": ({ call }) => (
    <div>
      <span>{call.input?.question}</span>
      {call.answer && (
        <button onClick={() => call.answer!({ size: "42" })}>42</button>
      )}
      {call.status === "done" && <span>Size {call.output?.size}</span>}
    </div>
  ),
});
const { ToolPart } = registry;

describe("ChatTranscript", () => {
  it("marks only the newest assistant message as streaming and identifies the last user message", () => {
    const messages: UIMessage[] = [
      {
        id: "user-1",
        role: "user",
        parts: [{ type: "text", text: "Question" }],
      },
      {
        id: "assistant-1",
        role: "assistant",
        parts: [{ type: "text", text: "Answer" }],
      },
      {
        id: "user-2",
        role: "user",
        parts: [{ type: "text", text: "Follow-up" }],
      },
      {
        id: "assistant-2",
        role: "assistant",
        parts: [{ type: "text", text: "Reply" }],
      },
    ];

    render(
      <ChatTranscript
        messages={messages}
        status="streaming"
        renderMessage={(message, state) => (
          <div
            data-testid={message.id}
            data-streaming={state.isStreaming}
            data-last-user={state.isLastUserMessage}
          />
        )}
      />,
    );

    expect(
      screen.getByTestId("assistant-1").getAttribute("data-streaming"),
    ).toBe("false");
    expect(
      screen.getByTestId("assistant-2").getAttribute("data-streaming"),
    ).toBe("true");
    expect(screen.getByTestId("user-2").getAttribute("data-last-user")).toBe(
      "true",
    );
    expect(screen.getByTestId("user-1").getAttribute("data-last-user")).toBe(
      "false",
    );
  });
});

describe("ChatComposer", () => {
  it("submits on Enter and exposes a stop action while streaming", () => {
    const onSubmit = vi.fn((event: FormEvent<HTMLFormElement>) =>
      event.preventDefault(),
    );
    const onStop = vi.fn();
    const { rerender } = render(
      <ChatComposer
        value="hello"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        status="ready"
        placeholder="Ask a question"
      />,
    );

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Ask a question" }), {
      key: "Enter",
    });
    expect(onSubmit).toHaveBeenCalledOnce();

    rerender(
      <ChatComposer
        value="hello"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        status="streaming"
        placeholder="Ask a question"
      />,
    );
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Ask a question" }), {
      key: "Enter",
    });
    expect(onSubmit).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Stop generating" }));
    expect(onStop).toHaveBeenCalledOnce();
  });
});

describe("createToolRegistry", () => {
  it("shows activity lines from the manifest labels, per status", () => {
    const { rerender } = render(
      <ToolPart
        part={{
          type: "tool-search",
          toolCallId: "s1",
          state: "input-available",
          input: { query: "joins" },
        }}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("Searching joins");
    rerender(
      <ToolPart
        part={{
          type: "tool-search",
          toolCallId: "s1",
          state: "output-available",
          input: { query: "joins" },
          output: { count: 3 },
        }}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("Found 3 for joins");
  });

  it("lets the user answer a human tool through its renderer", () => {
    const onAnswer = vi.fn();
    render(
      <ToolPart
        part={{
          type: "tool-ask-size",
          toolCallId: "q1",
          state: "input-available",
          input: { question: "Size?" },
        }}
        onAnswer={onAnswer}
      />,
    );
    fireEvent.click(screen.getByText("42"));
    expect(onAnswer).toHaveBeenCalledWith("q1", { size: "42" });
  });

  it("never renders an unknown tool as nothing, and hides hidden ones", () => {
    render(
      <ToolPart
        part={{
          type: "tool-new-tool",
          toolCallId: "n1",
          state: "output-available",
        }}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("new-tool: done");
    cleanup();
    const { container } = render(
      <ToolPart
        part={{
          type: "tool-secret",
          toolCallId: "x",
          state: "output-available",
        }}
      />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("ignores parts that are not tool calls", () => {
    const { container } = render(<ToolPart part={{ type: "text" }} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("groupParts", () => {
  it("folds runs of activity parts into groups", () => {
    const parts = [
      { type: "tool-search", toolCallId: "1" },
      { type: "tool-search", toolCallId: "2" },
      { type: "text" },
      { type: "tool-search", toolCallId: "3" },
    ];
    expect(groupParts(parts, registry.isGrouped).map((g) => g.kind)).toEqual([
      "group",
      "part",
      "part",
    ]);
  });
});

describe("createToolEffects", () => {
  it("refreshes the queries a finished call changed, once per call", () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const effects = createToolEffects(queryClient, manifest, {
      bookmarks: () => ["bookmarks"],
      "bookmark-list": (id) => ["bookmark-lists", id],
    });
    const messages = [
      {
        parts: [
          {
            type: "tool-bookmark",
            toolCallId: "b1",
            state: "output-available",
            output: { listId: "42" },
          },
          { type: "tool-bookmark", toolCallId: "b2", state: "input-available" },
        ],
      },
    ];
    expect(effects.apply(messages)).toEqual([
      ["bookmarks"],
      ["bookmark-lists", "42"],
    ]);
    expect(effects.apply(messages)).toEqual([]);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it("skips calls that finished before the page loaded", () => {
    const effects = createToolEffects(new QueryClient(), manifest, {
      bookmarks: () => ["bookmarks"],
    });
    const restored = [
      {
        parts: [
          {
            type: "tool-bookmark",
            toolCallId: "old",
            state: "output-available",
            output: {},
          },
        ],
      },
    ];
    effects.skip(restored);
    expect(effects.apply(restored)).toEqual([]);
  });
});
