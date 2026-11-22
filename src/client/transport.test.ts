import { describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import { attachmentUrl, chatTransport, toolActions } from "./transport.js";

const ok = (body: unknown, init?: ResponseInit) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), init);

describe("chatTransport", () => {
  it("sends only the new message, the thread id and the current page context", async () => {
    const fetch = vi.fn(async () =>
      ok("", { headers: { "content-type": "text/event-stream" } }),
    );
    let page = { productId: "a" };
    const transport = chatTransport({
      api: "/api/chat",
      context: () => page,
      fetch: fetch as typeof globalThis.fetch,
    });
    const messages: UIMessage[] = [
      { id: "m1", role: "user", parts: [{ type: "text", text: "Old" }] },
      { id: "m2", role: "user", parts: [{ type: "text", text: "New" }] },
    ];
    page = { productId: "b" };
    await transport.sendMessages({
      chatId: "t1",
      messages,
      trigger: "submit-message",
      messageId: undefined,
      abortSignal: undefined,
    } as never);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/chat");
    expect(JSON.parse(init.body as string)).toEqual({
      threadId: "t1",
      message: messages[1],
      context: { productId: "b" },
    });
  });

  it("lets an existing API keep its full-history request contract", async () => {
    const fetch = vi.fn(async () =>
      ok("", { headers: { "content-type": "text/event-stream" } }),
    );
    const messages: UIMessage[] = [
      { id: "m1", role: "user", parts: [{ type: "text", text: "First" }] },
      { id: "m2", role: "user", parts: [{ type: "text", text: "Second" }] },
    ];
    const transport = chatTransport({
      api: "/api/ai/chat/completion",
      body: () => ({ context: "lesson:1", recordHistory: true }),
      prepareSendMessagesRequest: ({ id, messages, body }) => ({
        body: { ...body, id, messages },
      }),
      fetch: fetch as typeof globalThis.fetch,
    });

    await transport.sendMessages({
      chatId: "t1",
      messages,
      trigger: "submit-message",
      messageId: undefined,
      abortSignal: undefined,
    } as never);

    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      context: "lesson:1",
      recordHistory: true,
      id: "t1",
      messages,
    });
  });
});

describe("toolActions", () => {
  type Tools = {
    quiz: {
      input: { topic: string };
      output: { question: string };
      actions: {
        grade: { input: { choice: number }; output: { correct: boolean } };
      };
    };
  };

  it("posts the action and returns its result, or throws the server error", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        ok({ result: { correct: true }, output: { question: "Q" } }),
      )
      .mockResolvedValueOnce(
        ok({ error: "That tool call was not found" }, { status: 404 }),
      );
    const act = toolActions<Tools>({ api: "/api/chat/action", fetch });
    const { result } = await act("quiz", "grade", {
      threadId: "t1",
      toolCallId: "q1",
      input: { choice: 1 },
    });
    expect(result.correct).toBe(true);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      threadId: "t1",
      toolCallId: "q1",
      input: { choice: 1 },
      action: "grade",
    });
    await expect(
      act("quiz", "grade", {
        threadId: "t1",
        toolCallId: "x",
        input: { choice: 1 },
      }),
    ).rejects.toThrow("not found");
  });
});

describe("attachmentUrl", () => {
  it("points attachment references at the file endpoint and leaves other URLs alone", () => {
    expect(attachmentUrl("/api/chat/file", "attachment:abc.png")).toBe(
      "/api/chat/file?id=abc.png",
    );
    expect(attachmentUrl("/api/chat/file", "https://x/y.png")).toBe(
      "https://x/y.png",
    );
  });
});
