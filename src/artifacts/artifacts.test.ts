import { PGlite } from "@electric-sql/pglite";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import {
  artifactRoutes,
  artifactRuntime,
  artifactTools,
  artifactTurn,
  chartTemplate,
  dataFromPrepared,
  serializeArtifactCall,
  generateArtifact,
  memoryArtifactStore,
  memoryBlobStore,
  postgresArtifactSchema,
  postgresArtifactStore,
  prepareArtifact,
  prepareTemplate,
  sourceFromPrepared,
  validateArtifact,
  viewerShellHtml,
  ArtifactConflictError,
  type ArtifactStore,
  type ArtifactFormat,
} from "./index.js";
import { artifactCallBudget, rejectsReasoningOff, retryDelay, type ArtifactRun } from "./generate.js";
import { createVisualTurnGuard } from "./visual-guard.js";

const page = (body: string, head = "") => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Study plan</title>${head}</head>
<body>${body}</body></html>`;
const good = page(
  '<main class="nl-card"><h1>Plan</h1><p id="out"></p></main><script>document.getElementById("out").textContent = window.Artifact.color("accent");</script>',
);

describe("validateArtifact", () => {
  it("passes a complete, self-contained page", () => {
    expect(validateArtifact(good)).toEqual([]);
  });

  it("finds sandbox, network and theme problems, with log-safe rules", () => {
    const bad = page(`<iframe src="https://x.test"></iframe><img src="https://x.test/a.png" onerror="go()"><a href="https://x.test">x</a>
<script>fetch('/api'); const top = 1; window.open('x'); var url = "fetch is fine in a string";</script>
<script type="module">import('x')</script>
<style>:root{--nl-bg:red} @media (prefers-color-scheme: dark){body{color:red}}</style>
<p id="a"></p><p id="a">Text</p>`);
    const rules = validateArtifact(bad).map((d) => d.rule);
    expect(rules).toEqual(
      expect.arrayContaining([
        "unsupported-element:iframe",
        "unsupported-attribute:on*",
        "external-url",
        "unsupported-js:fetch",
        "unsupported-js:open",
        "script-type",
        "theme-token",
        "theme-media",
        "duplicate-id",
      ]),
    );
    expect(rules).not.toContain("unsupported-js:top"); // a local declaration
  });
});

describe("prepareArtifact", () => {
  const runtime = artifactRuntime();

  it("can host product-owned trusted CSS and script as exact runtime assets", () => {
    const trusted = artifactRuntime({
      prefix: "ex",
      namespace: "example-artifact",
      globalName: "ExampleArtifact",
      css: ":root{--ex-brand:#123456}",
      script: "window.ExampleArtifact={theme:'light'};",
      libraries: [{ name: "chart.js@4.5.1", code: "window.Chart={};" }],
    });
    const prepared = prepareArtifact(good.replaceAll("nl-", "ex-"), trusted);
    expect(prepared.html).toContain(":root{--ex-brand:#123456}");
    expect(prepared.html).toContain("window.ExampleArtifact={theme:'light'};");
    expect(prepared.html).toContain("window.Chart={};");
    expect(prepared.runtimeVersion).toBe("chart.js@4.5.1/ex-html-v1");
    const source = sourceFromPrepared(prepared.html, "ex");
    expect(source).not.toContain("data-ex-runtime");
    expect(source).toContain('class="ex-card"');
    expect(prepareArtifact(source, trusted).html).toBe(prepared.html);
  });

  it("injects the theme runtime and a strict policy that allows only its own scripts, and can be undone", async () => {
    const prepared = prepareArtifact(good, runtime);
    const policy =
      /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(
        prepared.html,
      )![1];
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("connect-src 'none'");
    const hashes = policy.match(/'sha256-[^']+'/g)!;
    expect(hashes).toHaveLength(2); // the runtime and the page's script
    expect(prepared.html).toContain("window.Artifact");
    expect(prepared.html).toContain(":where(.nl-card)");
    expect(sourceFromPrepared(prepared.html)).not.toContain("window.Artifact =");
    expect(() =>
      prepareArtifact(page('<script>eval("1")</script><p>x</p>'), runtime),
    ).toThrow("Unsupported JavaScript capability: eval");
  });

  it("renders the chart template from data, and reads the data back", () => {
    const { html, runtimeVersion } = prepareTemplate(chartTemplate, chartTemplate.sample, runtime);
    expect(runtimeVersion).toBe("template:chart@1/nl-html-v1");
    expect(validateArtifact(sourceFromPrepared(html))).toEqual([]);
    expect(dataFromPrepared(html)).toEqual(chartTemplate.sample);
    expect(() =>
      prepareTemplate(chartTemplate, {
        ...chartTemplate.sample,
        series: [{ name: "x", values: [1] }],
      }, runtime),
    ).toThrow("one value per label");
    const sneaky = prepareTemplate(chartTemplate, {
      ...chartTemplate.sample,
      title: "</script><script>alert(1)</script>",
    }, runtime);
    expect(sneaky.html).not.toContain("</script><script>alert");
  });
});

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const replies = (
  ...answers: (string | { text: string; finish: "length" })[]
) => {
  let i = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const answer = answers[Math.min(i++, answers.length - 1)];
      const text = typeof answer === "string" ? answer : answer.text;
      return {
        content: [{ type: "text", text }],
        finishReason: {
          unified: typeof answer === "string" ? "stop" : "length",
          raw: undefined,
        },
        usage,
        warnings: [],
      } as never;
    },
  });
};

describe("generateArtifact", () => {
  const runtime = artifactRuntime();
  const format: ArtifactFormat = {
    id: "test",
    instructions: "Write a test program.",
    extract: (reply) => reply.trim(),
    merge: (base, patch) => `${base}\n${patch}`,
    check: (program) => (program.endsWith("bad") ? ["invalid program"] : []),
    toDocument: (program, { title }) => ({
      html: `<html><title>${title}</title><body>${program}</body></html>`,
      runtimeVersion: "test@1",
    }),
    fromDocument: (html) => html,
    isVersion: (version) => version === "test@1",
  };

  it("repairs a page using the diagnostics, then prepares it", async () => {
    const model = replies(
      page('<script>fetch("/x")</script><p>x</p>'),
      "```html\n" + good + "\n```",
    );
    const result = await generateArtifact({
      model,
      runtime,
      name: "Plan",
      request: "A study plan",
      conversation: ["old", "recent"],
    });
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    const repair = JSON.stringify(model.doGenerateCalls[1].prompt);
    expect(repair).toContain("Unsupported JavaScript capability: fetch");
    expect(repair).toContain("invalidHtml");
    expect(JSON.stringify(model.doGenerateCalls[0].prompt)).toContain("recent");
  });

  it("fills a template, repairing data that fails its schema", async () => {
    const model = replies(
      JSON.stringify({
        title: "Scores",
        kind: "pie",
        labels: ["a"],
        series: [{ name: "s", values: [-1] }],
      }),
      JSON.stringify(chartTemplate.sample),
    );
    const result = await generateArtifact({
      model,
      runtime,
      name: "Scores",
      request: "Chart my scores",
      template: chartTemplate,
    });
    expect(result).toMatchObject({
      ok: true,
      templateId: "chart",
      data: chartTemplate.sample,
      attempts: 2,
    });
    expect(result.ok && result.runtimeVersion).toBe(
      "template:chart@1/nl-html-v1",
    );
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain(
      "no negative values",
    );
  });

  it("uses format callbacks for prompts, model calls, repair and attempt reporting", async () => {
    const calls: Array<{ attempt: number; prompt: string }> = [];
    const completed: Array<{ attempt: number; diagnostics: string[] }> = [];
    const answers = ["bad", "good"];
    const result = await generateArtifact({
      model: replies("unused"),
      name: "Program",
      request: "Build a program",
      format,
      previous: { formatId: "test", program: "base" },
      prompt: (data, { attempt }) => JSON.stringify({ data, attempt }),
      callModel: async ({ prompt, attempt }) => {
        calls.push({ attempt, prompt });
        return {
          text: answers[attempt - 1],
          finishReason: "stop",
        };
      },
      onAttempt: ({ attempt, diagnostics }) => {
        completed.push({ attempt, diagnostics: diagnostics.map((d) => d.message) });
      },
    });

    expect(result).toMatchObject({
      ok: true,
      attempts: 2,
      formatId: "test",
      program: "base\nbad\ngood",
    });
    expect(JSON.parse(calls[0].prompt)).toMatchObject({
      attempt: 1,
      data: { previousProgram: "base" },
    });
    expect(JSON.parse(calls[1].prompt)).toMatchObject({
      attempt: 2,
      data: { invalidProgram: "base\nbad" },
    });
    expect(completed).toEqual([
      { attempt: 1, diagnostics: ["invalid program"] },
      { attempt: 2, diagnostics: [] },
    ]);
  });

  it("can propagate product-specific model failures", async () => {
    const failure = new Error("provider failure");
    await expect(
      generateArtifact({
        model: replies("unused"),
        name: "Program",
        request: "Build a program",
        format,
        throwOnError: true,
        callModel: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
  });

  it("reports limits and repeated failures as values", async () => {
    expect(
      await generateArtifact({
        model: replies({ text: "<!DOCTYPE", finish: "length" }),
        runtime,
        name: "x",
        request: "y",
      }),
    ).toMatchObject({ ok: false, failure: "output-limit" });
    expect(
      await generateArtifact({
        model: replies("<p>nope</p>"),
        runtime,
        name: "x",
        request: "y",
      }),
    ).toMatchObject({ ok: false, failure: "invalid" });
    expect(
      await generateArtifact({
        model: replies(good),
        runtime,
        name: "x",
        request: "y".repeat(2000),
        maxInputBytes: 1000,
      }),
    ).toMatchObject({ ok: false, failure: "input-limit" });
  });
});

const content = (html: string) => ({ html, runtimeVersion: "nl-html-v1" });

describe.each([
  [
    "memory",
    async () => ({
      store: memoryArtifactStore() as ArtifactStore,
      sweep: async () => 0,
      blobs: undefined,
      close: async () => undefined,
    }),
  ],
  [
    "Postgres with a blob store",
    async () => {
      const db = new PGlite();
      await db.exec(postgresArtifactSchema());
      const blobs = memoryBlobStore();
      const store = postgresArtifactStore(db, { blobs });
      return {
        store: store as ArtifactStore,
        sweep: () => store.sweep(),
        blobs,
        close: () => db.close(),
      };
    },
  ],
] as const)("artifact store on %s", (_, open) => {
  it("creates idempotently, revises on the latest revision only, checks integrity, and cleans up", async () => {
    const { store, sweep, blobs, close } = await open();
    const first = await store.create({
      ownerId: "u1",
      name: "Plan",
      threadId: "t1",
      operationId: "t1:c1",
      content: content("<p>1</p>"),
    });
    const again = await store.create({
      ownerId: "u1",
      name: "Plan",
      threadId: "t1",
      operationId: "t1:c1",
      content: content("<p>1</p>"),
    });
    expect(again.artifact.id).toBe(first.artifact.id);
    expect(await store.findOperation("u1", "t1:c1")).toEqual({
      artifactId: first.artifact.id,
      revision: 1,
    });
    expect(await store.list("u1")).toHaveLength(1);

    const second = await store.revise({
      ownerId: "u1",
      artifactId: first.artifact.id,
      baseRevision: 1,
      operationId: "t1:c2",
      content: content("<p>2</p>"),
    });
    expect(second.revision).toBe(2);
    await expect(
      store.revise({
        ownerId: "u1",
        artifactId: first.artifact.id,
        baseRevision: 1,
        operationId: "t1:c3",
        content: content("<p>3</p>"),
      }),
    ).rejects.toBeInstanceOf(ArtifactConflictError);
    expect((await store.content("u1", first.artifact.id, 2))?.html).toBe(
      "<p>2</p>",
    );
    expect(await store.content("u2", first.artifact.id, 2)).toBeUndefined();
    expect(
      (await store.revisions("u1", first.artifact.id)).map((r) => r.revision),
    ).toEqual([1, 2]);
    expect(await store.rename("u1", first.artifact.id, "New name")).toBe(true);

    if (blobs) {
      const [key] = blobs.keys();
      await blobs.put(key, "<p>tampered</p>", "text/html");
      expect(await store.content("u1", first.artifact.id, 1)).toBeUndefined();
    }
    expect(await store.delete("u1", first.artifact.id)).toBe(true);
    expect(await store.get("u1", first.artifact.id)).toBeUndefined();
    if (blobs) {
      expect(await sweep()).toBe(3); // two revisions and the upload a conflict left behind
      expect(blobs.keys()).toEqual([]);
    }
    await close();
  });
});

describe("artifact tools, routes and shell", () => {
  const runtime = artifactRuntime();

  it("serializes calls, counts thrown failures and refuses work past the failure budget", async () => {
    const turn = artifactTurn();
    let active = 0;
    let peak = 0;
    const work = vi.fn(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      throw new Error("provider failed");
    });
    const refuse = () => ({ success: false, refused: true });
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        serializeArtifactCall(turn, work, refuse),
      ),
    );

    expect(results.map(({ status }) => status)).toEqual([
      "rejected",
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
    expect(work).toHaveBeenCalledTimes(2);
    expect(peak).toBe(1);
    expect(turn).toMatchObject({ attempted: 2, succeeded: 0, failures: 2 });
  });

  it("creates and revises through tools, refuses stale revisions, and stops after the failure budget", async () => {
    const store = memoryArtifactStore();
    const { create, revise } = artifactTools({
      store,
      runtime,
      model: replies(good),
      templates: [chartTemplate],
    });
    const ctx = { ownerId: "u1", threadId: "t1", artifactTurn: artifactTurn() };
    const run = (
      tool: { bind: (context: typeof ctx) => { execute?: unknown } },
      input: unknown,
      toolCallId: string,
    ) =>
      (tool.bind(ctx).execute as (i: unknown, o: unknown) => Promise<any>)(
        input,
        { toolCallId, messages: [] },
      );

    const made = await run(create, { name: "Plan", request: "A plan" }, "c1");
    expect(made).toMatchObject({ success: true, revision: 1, name: "Plan" });
    expect(
      await run(create, { name: "Plan", request: "A plan" }, "c1"),
    ).toEqual(made); // a retried call
    expect(
      await run(
        revise,
        { artifactId: made.artifactId, baseRevision: 1, request: "Shorter" },
        "c2",
      ),
    ).toMatchObject({ success: true, revision: 2 });
    expect(
      await run(
        revise,
        { artifactId: made.artifactId, baseRevision: 1, request: "Again" },
        "c3",
      ),
    ).toMatchObject({ success: false, failure: "stale-revision" });
    expect(
      await run(
        revise,
        { artifactId: "nope", baseRevision: 1, request: "x" },
        "c4",
      ),
    ).toMatchObject({ success: false, failure: "not-found" });
    expect(await run(create, { name: "X", request: "y" }, "c5")).toMatchObject({
      success: false,
      failure: "turn-limit",
    });
    expect(ctx.artifactTurn).toMatchObject({
      attempted: 4,
      succeeded: 2,
      failures: 2,
    });
  });

  it("serves the owner's artifacts and a viewer shell", async () => {
    const store = memoryArtifactStore();
    const { artifact } = await store.create({
      ownerId: "u1",
      name: "Plan",
      operationId: "o1",
      content: content(good),
    });
    const routes = artifactRoutes({
      store,
      authenticate: async (r) =>
        r.headers.get("x-user") ? { id: r.headers.get("x-user")! } : null,
    });
    const get = (path: string, user = "u1", init: RequestInit = {}) =>
      routes(
        new Request(`http://t/api/artifacts${path}`, {
          ...init,
          headers: { "x-user": user },
        }),
      );
    expect((await (await get("")).json()).artifacts).toHaveLength(1);
    const page = await get(`/${artifact.id}/revisions/1/content`);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(await page.text()).toBe(good);
    expect((await get(`/${artifact.id}`, "u2")).status).toBe(404);
    expect(
      (
        await get(`/${artifact.id}`, "u1", {
          method: "PATCH",
          body: JSON.stringify({ name: "" }),
        })
      ).status,
    ).toBe(400);
    expect(
      (await get(`/${artifact.id}`, "u1", { method: "DELETE" })).status,
    ).toBe(204);

    const shell = viewerShellHtml();
    expect(shell).toContain("setAttribute('sandbox','allow-scripts')");
    expect(shell).toContain("nitrolus-artifact:init");
  });
});

describe("edit-block repairs", () => {
  const source = [
    "<main>",
    '  <p id="a">One</p>',
    '  <p id="a">Two</p>',
    "  <p>Two</p>",
    "</main>",
  ].join("\n");
  const block = (search: string, replace: string) =>
    ["<<<<<<< SEARCH", search, "=======", replace, ">>>>>>> REPLACE"].join(
      "\n",
    );

  it("applies exact and indentation-tolerant edits, and reports the rest by number", async () => {
    const { applyEdits } = await import("./edits.js");
    expect(applyEdits(source, "no blocks here")).toBeUndefined();
    const result = applyEdits(
      source,
      [
        block('  <p id="a">Two</p>', '  <p id="b">Two</p>'),
        block('<p id="a">One</p>', '<p id="a">Uno</p>'),
        block("<p>Missing</p>", "x"),
        block("Two", "Dos"),
      ].join("\n"),
    )!;
    expect(result.html).toContain('<p id="b">Two</p>');
    expect(result.html).toContain('<p id="a">Uno</p>');
    expect(result.problems).toEqual([
      "Edit 3: its SEARCH text is not in invalidHtml; copy at most 200 lines exactly",
      "Edit 4: its SEARCH text matches more than one place; include more surrounding lines",
    ]);
  });

  it("repairs a page with edit blocks instead of resending it", async () => {
    const broken = page('<p>Plan</p>\n<script>fetch("/x")</script>');
    const edit = block(
      '<script>fetch("/x")</script>',
      '<script>document.title = "Plan";</script>',
    );
    const model = replies(broken, `Here is the fix:\n${edit}`);
    const result = await generateArtifact({
      model,
      runtime: artifactRuntime(),
      name: "Plan",
      request: "A plan",
    });
    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(result.ok && result.html).toContain('document.title = "Plan"');
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain(
      "SEARCH/REPLACE edit blocks against invalidHtml",
    );
  });
});

describe("generation budget, deadline, retries and recovery", () => {
  const runtime = artifactRuntime();
  const ok = (text: string) => ({ text, finishReason: "stop" });

  it("sends a repair only the request and what it fixes, and gives a failed pass one simpler recovery", async () => {
    const prompts: { data: Record<string, unknown>; repair: boolean }[] = [];
    const runs: ArtifactRun[] = [];
    const result = await generateArtifact({
      model: replies("unused"),
      runtime,
      name: "Plan",
      request: "A plan",
      context: "system prompt",
      conversation: ["recent"],
      prompt: (data, { repair }) => {
        prompts.push({ data, repair });
        return JSON.stringify(data);
      },
      callModel: async () => ok("<p>nope</p>"),
      onRun: (run) => runs.push(run),
    });
    expect(result).toMatchObject({ ok: false, failure: "invalid" });
    // The same problems back end a pass early, so the recovery gets the calls.
    expect(prompts.map((p) => p.repair)).toEqual([false, true, false, true]);
    expect(prompts[0].data).toMatchObject({ context: "system prompt" });
    expect(prompts[1].data).not.toHaveProperty("context");
    expect(Object.keys(prompts[1].data)).toEqual(["name", "request", "diagnostics", "instruction", "invalidHtml"]);
    expect(prompts[2].data).toMatchObject({ recovery: { instruction: expect.stringContaining("simpler version") } });
    expect(prompts[2].data).not.toHaveProperty("invalidHtml");
    expect(runs).toEqual([expect.objectContaining({ outcome: "invalid", calls: 4, recovery: true, turnCalls: 4, repeats: 2, firstPass: false })]);
  });

  it("shares a turn's budget, and starts no call past the turn's deadline", async () => {
    const callModel = vi.fn(async () => ok(good));
    const budget = artifactCallBudget();
    budget.calls = 5;
    expect(await generateArtifact({ model: replies("x"), runtime, name: "x", request: "y", budget, callModel })).toMatchObject({
      ok: false,
      failure: "invalid",
    });
    expect(await generateArtifact({ model: replies("x"), runtime, name: "x", request: "y", deadline: Date.now() + 70_000, callModel })).toMatchObject({
      ok: false,
      failure: "deadline",
    });
    expect(callModel).not.toHaveBeenCalled();
    // Each call's limit is cut to the turn's time left.
    let signal: AbortSignal | undefined;
    await generateArtifact({
      model: replies("x"),
      runtime,
      name: "x",
      request: "y",
      deadline: Date.now() + 120_000,
      callModel: async (request) => {
        signal = request.signal;
        return ok(good);
      },
    });
    expect(signal?.aborted).toBe(false);
  });

  it("sends a transient provider failure once more after the wait it asks for, as a counted call", async () => {
    const attempts: string[] = [];
    let calls = 0;
    const budget = artifactCallBudget();
    const result = await generateArtifact({
      model: replies("x"),
      runtime,
      name: "x",
      request: "y",
      budget,
      callModel: async () => {
        if (calls++ === 0)
          throw new APICallError({ message: "busy", url: "u", requestBodyValues: {}, statusCode: 429, responseHeaders: { "retry-after-ms": "1" }, isRetryable: true });
        return ok(good);
      },
      onAttempt: ({ outcome }) => attempts.push(outcome),
    });
    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(attempts).toEqual(["provider-retry", "saved"]);
    expect(budget.calls).toBe(2);
  });

  it("retries a reasoning runaway without reasoning, except for calculations", async () => {
    const off = { test: { reasoning: false } };
    const runaway = { text: "", finishReason: "length", usage: { outputTokens: 1000, outputTokenDetails: { reasoningTokens: 950 } } as never };
    const callModel = async ({ providerOptions }: { providerOptions?: unknown }) => (providerOptions === off ? ok(good) : runaway);
    expect(await generateArtifact({ model: replies("x"), runtime, name: "Plan", request: "A plan", reasoningOff: off, callModel })).toMatchObject({ ok: true });
    expect(
      await generateArtifact({ model: replies("x"), runtime, name: "Mean vs median", request: "Show the median", reasoningOff: off, callModel }),
    ).toMatchObject({ ok: false, failure: "output-limit" });
    // Another domain's test replaces the calculation word list.
    const legal = (request: string) => /contract/i.test(request);
    expect(
      await generateArtifact({ model: replies("x"), runtime, name: "Mean vs median", request: "Show the median", reasoningOff: off, needsReasoning: legal, callModel }),
    ).toMatchObject({ ok: true });
    expect(
      await generateArtifact({ model: replies("x"), runtime, name: "Clauses", request: "A contract walkthrough", reasoningOff: off, needsReasoning: legal, callModel }),
    ).toMatchObject({ ok: false, failure: "output-limit" });
  });

  it("reads provider waits and reasoning refusals", () => {
    expect(retryDelay({ "Retry-After-Ms": "250" })).toBe(250);
    expect(retryDelay({ "retry-after": "3" })).toBe(3000);
    expect(retryDelay({ "retry-after": new Date(10_000).toUTCString() }, 5_000)).toBe(5000);
    expect(retryDelay({})).toBe(2000);
    expect(retryDelay({ "retry-after": "60" })).toBeUndefined();
    const error = (statusCode: number, message: string, isRetryable = false) =>
      new APICallError({ message, url: "u", requestBodyValues: {}, statusCode, isRetryable });
    expect(rejectsReasoningOff(error(400, "Reasoning is mandatory for this endpoint"))).toBe(true);
    expect(rejectsReasoningOff(error(400, "Too many reasoning tokens in the prompt"))).toBe(false);
    expect(rejectsReasoningOff(error(429, "Reasoning is mandatory", true))).toBe(false);
  });
});

describe("artifact tools in a turn", () => {
  const runtime = artifactRuntime();
  const bound = (tool: { bind: (context: never) => { execute?: unknown } }, ctx: object) =>
    tool.bind(ctx as never).execute as (i: unknown, o: unknown) => Promise<any>;

  it("skips a free-form page when another visual answer holds the turn, without counting it", async () => {
    const { create } = artifactTools({ store: memoryArtifactStore(), runtime, model: replies(good) });
    const visualGuard = createVisualTurnGuard();
    visualGuard.claim("walkthrough");
    const ctx = { ownerId: "u1", threadId: "t1", artifactTurn: artifactTurn(), visualGuard };
    expect(await bound(create, ctx)({ name: "Joins", request: "Show joins" }, { toolCallId: "c1", messages: [] })).toMatchObject({
      success: false,
      skipped: "duplicate-visual",
    });
    expect(ctx.artifactTurn).toMatchObject({ attempted: 0, failures: 0 });
  });

  it("refuses calls once the turn's model calls are spent", async () => {
    const { create } = artifactTools({ store: memoryArtifactStore(), runtime, model: replies(good) });
    const ctx = { ownerId: "u1", threadId: "t1", artifactTurn: artifactTurn({ calls: 1 }) };
    expect(await bound(create, ctx)({ name: "A", request: "a" }, { toolCallId: "c1", messages: [] })).toMatchObject({ success: true });
    expect(await bound(create, ctx)({ name: "B", request: "b" }, { toolCallId: "c2", messages: [] })).toMatchObject({
      success: false,
      failure: "turn-limit",
    });
  });
});

describe("generation with the scene kit", () => {
  it("builds a new page as an explainer, and keeps the custom-page rules for revising one that isn't", async () => {
    const runtime = artifactRuntime({ kit: true });
    const systems: string[] = [];
    const callModel = async ({ system }: { system: string }) => {
      systems.push(system);
      return { text: good, finishReason: "stop" };
    };
    await generateArtifact({ model: replies("x"), runtime, name: "Joins", request: "Show how joins work", callModel });
    await generateArtifact({ model: replies("x"), runtime, name: "Plan", request: "Shorter", previous: { source: good }, callModel });
    const [explainer, custom] = systems;
    expect(explainer).toContain('id="nl-scenes"');
    expect(explainer).not.toContain("nl-table-wrap");
    expect(custom).toContain("nl-table-wrap");
  });
});
