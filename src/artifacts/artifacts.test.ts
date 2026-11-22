import { PGlite } from "@electric-sql/pglite";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import {
  artifactRoutes,
  artifactRuntime,
  artifactTools,
  artifactTurn,
  chartTemplate,
  dataFromTemplatePage,
  serializeArtifactCall,
  generateArtifact,
  memoryArtifactStore,
  memoryBlobStore,
  postgresArtifactSchema,
  postgresArtifactStore,
  prepareArtifact,
  renderTemplate,
  sourceFromPrepared,
  validateArtifact,
  viewerShellHtml,
  ArtifactConflictError,
  type ArtifactStore,
  type ArtifactFormat,
} from "./index.js";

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

  it("finds structure, sandbox, network and theme problems", () => {
    const bad = `<html><head><title></title></head><body>
<iframe src="https://x.test"></iframe><img src="https://x.test/a.png" onerror="go()"><a href="https://x.test">x</a>
<div><span></div>
<script>fetch('/api'); const top = 1; window.open('x'); var url = "fetch is fine in a string";</script>
<script type="module">import('x')</script>
<style>@import url(https://x.test/a.css); :root{--nl-bg:red} @media (prefers-color-scheme: dark){body{color:red}}</style>
<p id="a"></p><p id="a">Text</p></body></html>`;
    const rules = validateArtifact(bad).map((d) => d.message);
    expect(rules).toEqual(
      expect.arrayContaining([
        "Start with <!DOCTYPE html>",
        "Give the page a non-empty <title>",
        expect.stringContaining('meta name="viewport"'),
        "<iframe> isn't allowed in a page",
        expect.stringContaining("Inline event handlers (onerror)"),
        expect.stringContaining(
          'img src="https://x.test/a.png" points outside',
        ),
        expect.stringContaining('a href="https://x.test"'),
        "<span> must be closed before </div>",
        "Scripts may not use fetch",
        "Scripts may not use open",
        expect.stringContaining('<script type="module">'),
        expect.stringContaining("@import"),
        expect.stringContaining("--nl-* variables belong to the theme"),
        expect.stringContaining("prefers-color-scheme"),
        'The id "a" is used twice',
      ]),
    );
    expect(rules).not.toContain("Scripts may not use top"); // a local declaration
    expect(rules.join(" ")).not.toContain("fetch is fine");
  });
});

describe("prepareArtifact", () => {
  const runtime = artifactRuntime();

  it("can host product-owned trusted CSS and script as exact runtime assets", () => {
    const trusted = artifactRuntime({
      prefix: "ab",
      namespace: "ab-artifact",
      globalName: "ABArtifact",
      css: ":root{--ab-brand:#123456}",
      script: "window.ABArtifact={theme:'light'};",
      libraries: [{ name: "chart.js@4.5.1", code: "window.Chart={};" }],
    });
    const prepared = prepareArtifact(good.replaceAll("nl-", "ab-"), trusted);
    expect(prepared.html).toContain(":root{--ab-brand:#123456}");
    expect(prepared.html).toContain("window.ABArtifact={theme:'light'};");
    expect(prepared.html).toContain("window.Chart={};");
    expect(sourceFromPrepared(prepared.html, "ab")).toBe(good.replaceAll("nl-", "ab-"));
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
    expect(prepared.html).toContain("window.Artifact=");
    expect(sourceFromPrepared(prepared.html)).toBe(good);
    expect(() =>
      prepareArtifact(page('<script>eval("1")</script><p>x</p>'), runtime),
    ).toThrow("Scripts may not use eval");
  });

  it("renders the chart template from data, and reads the data back", () => {
    const html = renderTemplate(chartTemplate, chartTemplate.sample);
    expect(validateArtifact(html)).toEqual([]);
    expect(dataFromTemplatePage(html)).toEqual(chartTemplate.sample);
    expect(() =>
      renderTemplate(chartTemplate, {
        ...chartTemplate.sample,
        series: [{ name: "x", values: [1] }],
      }),
    ).toThrow("one value per label");
    const sneaky = renderTemplate(chartTemplate, {
      ...chartTemplate.sample,
      title: "</script><script>alert(1)</script>",
    });
    expect(sneaky).not.toContain("</script><script>alert");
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
    expect(repair).toContain("Scripts may not use fetch");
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
      formatPrompt: (data, attempt) => JSON.stringify({ data, attempt }),
      callModel: async ({ prompt, attempt }) => {
        calls.push({ attempt, prompt });
        return {
          text: answers[attempt - 1],
          finishReason: "stop",
        };
      },
      onFormatAttempt: ({ attempt, diagnostics }) => {
        completed.push({ attempt, diagnostics });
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
      "Edit 3: its SEARCH text is not in invalidHtml; copy the lines exactly",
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
