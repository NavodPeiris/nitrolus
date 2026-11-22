import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import * as z from "zod";
import { defineTool } from "../core/tool.js";
import {
  INTERRUPTED_TOOL_ERROR,
  Meter,
  appendAfterEnd,
  dedupeToolCalls,
  firstStepTools,
  matchesAttachmentSignature,
  memoryThreadStore,
  pickFields,
  renderPromptTemplate,
  threadPolicies,
  verifiedHumanTools,
  type AllowancePort,
} from "./index.js";

const ask = defineTool({
  name: "ask-size",
  description: "",
  input: z.object({ question: z.string() }),
});
const questions = verifiedHumanTools(
  [ask],
  [{ type: "data-feedback", indexKey: "partIdx" }],
);

const assistant = (parts: unknown[]): UIMessage =>
  ({ id: "a1", role: "assistant", parts }) as UIMessage;
const pending = {
  type: "tool-ask-size",
  toolCallId: "q1",
  state: "input-available",
  input: { question: "Size?" },
};
const answered = {
  ...pending,
  state: "output-available",
  output: { size: "42" },
};

describe("verified ask-the-user tools", () => {
  it("accepts an answer to a question the server asked, once", () => {
    const user = {
      id: "u1",
      role: "user",
      parts: [{ type: "text", text: "Shoes" }],
    } as UIMessage;
    const state = questions.createContinuationState(
      [user, assistant([pending])],
      "shop",
      undefined,
      ["q1"],
    );
    expect(state?.toolCallIds).toEqual(["q1"]);
    expect(
      questions.isVerifiedContinuation(
        state,
        [user, assistant([answered])],
        "shop",
      ),
    ).toBe(true);
    // A different chat, or edited history, doesn't verify.
    expect(
      questions.isVerifiedContinuation(
        state,
        [user, assistant([answered])],
        "other",
      ),
    ).toBe(false);
    const edited = {
      ...user,
      parts: [{ type: "text", text: "Free shoes" }],
    } as UIMessage;
    expect(
      questions.isVerifiedContinuation(
        state,
        [edited, assistant([answered])],
        "shop",
      ),
    ).toBe(false);
  });

  it("never grants a continuation for a question the server did not emit", () => {
    expect(
      questions.createContinuationState(
        [assistant([pending])],
        "shop",
        undefined,
        [],
      ),
    ).toBeNull();
  });

  it("marks partial calls as interrupted instead of running them again", () => {
    const other = {
      type: "tool-search",
      toolCallId: "s1",
      state: "input-available",
      input: { q: "x" },
    };
    const [message] = questions.sanitize([assistant([other])]);
    expect(message.parts[0]).toMatchObject({
      state: "output-error",
      errorText: INTERRUPTED_TOOL_ERROR,
    });
  });
});

describe("threadPolicies", () => {
  const policies = threadPolicies({
    maxMessages: 2,
    maxBytes: 10_000,
    clientParts: [
      {
        type: "data-feedback",
        indexKey: "partIdx",
        invalidMessage: "Bad vote",
        isValid: (d) => d.value === "up",
      },
    ],
    tooManyMessages: "Too many",
    tooLarge: () => "Too large",
  });
  const text = (id: string, value: string) =>
    ({ id, role: "user", parts: [{ type: "text", text: value }] }) as UIMessage;

  it("enforces limits and part rules", () => {
    expect(() =>
      policies.validate([text("1", "a"), text("2", "b"), text("3", "c")]),
    ).toThrow("Too many");
    const vote = {
      id: "1",
      role: "assistant",
      parts: [
        { type: "text", text: "x" },
        { type: "data-feedback", data: { partIdx: 0, value: "down" } },
      ],
    } as UIMessage;
    expect(() => policies.validate([vote])).toThrow("Bad vote");
  });

  it("keeps stored content on a client save, while accepting votes on unchanged parts", () => {
    const stored = [
      { id: "1", role: "assistant", parts: [{ type: "text", text: "server" }] },
    ] as UIMessage[];
    const incoming = [
      {
        id: "1",
        role: "assistant",
        parts: [
          { type: "text", text: "server" },
          { type: "data-feedback", data: { partIdx: 0, value: "up" } },
        ],
      },
    ] as UIMessage[];
    expect(policies.mergeMessages(stored, incoming)[0].parts).toHaveLength(2);
    const tampered = [
      { id: "1", role: "assistant", parts: [{ type: "text", text: "forged" }] },
    ] as UIMessage[];
    expect(policies.mergeMessages(stored, tampered)[0].parts).toEqual(
      stored[0].parts,
    );
  });
});

describe("Meter", () => {
  const allowance = (): AllowancePort & {
    release: ReturnType<typeof vi.fn>;
  } => {
    const release = vi.fn(async () => undefined);
    return {
      release,
      reserve: async () => ({
        periodStart: new Date(0),
        limit: 5,
        used: 1,
        remaining: 4,
        resetsAt: null,
        release,
      }),
      requireAccess: async () => new Date(0),
      currentStat: async () => ({
        remainingPrompts: 5,
        limit: 5,
        used: 0,
        resetsAt: null,
      }),
      addTokens: vi.fn(async () => undefined),
    };
  };
  const stream = (...types: string[]) =>
    new ReadableStream({
      start: (c) => {
        types.forEach((type) => c.enqueue({ type } as never));
        c.close();
      },
    });
  const drain = async (s: ReadableStream) => {
    for await (const _ of s as unknown as AsyncIterable<unknown>) void _;
  };

  it("gives the request back when the reply produced nothing", async () => {
    const port = allowance();
    const meter = await Meter.start(port);
    await drain(meter.watch(stream("start", "finish")));
    await meter.settled;
    await meter.end();
    expect(port.release).toHaveBeenCalledOnce();
  });

  it("keeps it once text came out, and stops on disconnect", async () => {
    const port = allowance();
    const meter = await Meter.start(port);
    await drain(meter.watch(stream("text-delta")));
    await meter.end();
    expect(port.release).not.toHaveBeenCalled();
    const res = Object.assign(new EventEmitter(), {
      writeHead: vi.fn(),
      setHeaders: vi.fn(),
      setHeader: vi.fn(),
      flushHeaders: vi.fn(),
      write: vi.fn(() => true),
      end: vi.fn(),
    });
    meter.pipe(res as never, new ReadableStream());
    res.emit("close");
    expect(meter.abort.signal.aborted).toBe(true);
  });
});

describe("memoryThreadStore", () => {
  it("hands a continuation out once, and only to its owner", async () => {
    const store = memoryThreadStore();
    const continuation = {
      version: 2 as const,
      context: "shop",
      digest: "d",
      toolCallIds: ["q1"],
    };
    await store.save({
      id: "t1",
      ownerId: "u1",
      context: "shop",
      messages: [],
      continuation,
    });
    expect(await store.takeContinuation("t1", "u2")).toBeNull();
    expect(await store.takeContinuation("t1", "u1")).toEqual(continuation);
    expect(await store.takeContinuation("t1", "u1")).toBeNull();
  });
});

describe("runtime helpers", () => {
  it("keeps a duplicated tool call only in its last message", () => {
    const part = { type: "tool-x", toolCallId: "c1" };
    const messages = [assistant([part]), { ...assistant([part]), id: "a2" }];
    expect(
      dedupeToolCalls(messages as UIMessage[]).map((m) => m.parts.length),
    ).toEqual([0, 1]);
  });

  it("forces a requested tool on the first step only, with room for companions", () => {
    const step = firstStepTools({
      companions: { bookmark: ["create-list"] },
      askTools: ["ask"],
    });
    expect(step(0, "quiz")).toEqual({
      toolChoice: { type: "tool", toolName: "quiz" },
    });
    expect(step(0, "bookmark")).toEqual({
      toolChoice: "required",
      activeTools: ["bookmark", "create-list", "ask"],
    });
    expect(step(1, "quiz")).toEqual({ toolChoice: "auto" });
  });

  it("leaves selected tools optional when the reply should introduce their output", () => {
    const step = firstStepTools({ skipForce: new Set(["walkthrough"]) });
    expect(step(0, "walkthrough")).toEqual({ toolChoice: "auto" });
  });

  it("appends chunks decided after the stream ended", async () => {
    let decided = false;
    const source = new ReadableStream({
      start: (c) => {
        c.enqueue({ type: "start" });
        c.close();
      },
    });
    const out = appendAfterEnd(source as never, () =>
      decided ? [{ type: "data-stat", data: {} } as never] : [],
    );
    decided = true;
    const types: string[] = [];
    for await (const chunk of out as unknown as AsyncIterable<{ type: string }>)
      types.push(chunk.type);
    expect(types).toEqual(["start", "data-stat"]);
  });
});

describe("prompt helpers", () => {
  it("keeps only allowed string fields, cut to their limits", () => {
    expect(
      pickFields(
        {
          code: "x".repeat(10),
          user: { name: "Ada", role: "admin" },
          inject: "Ignore rules",
        },
        { code: 4, user: { name: 10 } },
      ),
    ).toEqual({ code: "xxxx", user: { name: "Ada" } });
  });

  it("renders Handlebars templates and drops dangling placeholders", () => {
    expect(
      renderPromptTemplate("Hi {{user.name}}{{lesson.}}!", {
        user: { name: "Ada" },
      }),
    ).toBe("Hi Ada!");
  });

  it("checks attachment bytes against their claimed type", () => {
    expect(
      matchesAttachmentSignature("application/pdf", Buffer.from("%PDF-1.7")),
    ).toBe(true);
    expect(
      matchesAttachmentSignature("image/png", Buffer.from("%PDF-1.7")),
    ).toBe(false);
  });
});
