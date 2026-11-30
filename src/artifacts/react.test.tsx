// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolCall } from "../client/resolver.js";
import {
  ArtifactFrame,
  ArtifactPlaybackTimeline,
  ArtifactViewer,
  ArtifactViewerToolbar,
  artifactCard,
  artifactFileName,
  readArtifactPlayback,
  useArtifactViewerState,
  type ArtifactPlaybackCommand,
} from "./react.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const frameOf = (container: HTMLElement) => container.querySelector("iframe")!;

describe("ArtifactFrame", () => {
  it("sends the page on load, trusts only its own channel from the opaque origin, and blocks a navigated frame", async () => {
    const onState = vi.fn();
    const { container } = render(
      <ArtifactFrame
        html="<p>hi</p>"
        title="Plan"
        theme="dark"
        shellUrl="/artifact-viewer"
        onState={onState}
      />,
    );
    const frame = frameOf(container);
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    const init = post.mock.calls[0][0] as {
      type: string;
      channel: string;
      theme: string;
    };
    expect(init).toMatchObject({
      type: "nitrolus-artifact:init",
      html: "<p>hi</p>",
      theme: "dark",
    });

    const send = (
      data: unknown,
      origin = "null",
      source: Window | null = frame.contentWindow,
    ) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data, origin, source }),
        );
      });
    send({ type: "nitrolus-artifact:ready", channel: "someone-else" });
    send(
      { type: "nitrolus-artifact:ready", channel: init.channel },
      "https://evil.test",
    );
    send(
      { type: "nitrolus-artifact:ready", channel: init.channel },
      "null",
      window,
    );
    expect(onState).not.toHaveBeenCalledWith("ready");
    send({ type: "nitrolus-artifact:ready", channel: init.channel });
    expect(onState).toHaveBeenLastCalledWith("ready");

    fireEvent.load(frame);
    expect(screen.getByRole("note").textContent).toContain("stopped");
  });

  it("adapts the bridge namespace and reports only a valid theme lock", () => {
    const onThemeState = vi.fn();
    const { container } = render(
      <ArtifactFrame
        html="<p>hi</p>"
        title="Plan"
        theme="light"
        shellUrl="/shell"
        namespace="product-artifact"
        loading={<span>Opening</span>}
        onThemeState={onThemeState}
      />,
    );
    expect(screen.getByText("Opening")).toBeTruthy();
    const frame = frameOf(container);
    const send = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    const init = send.mock.calls[0][0] as { channel: string };
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: frame.contentWindow,
          data: {
            type: "product-artifact:theme-state",
            channel: init.channel,
            theme: "dark",
            locked: true,
          },
        }),
      );
    });
    expect(onThemeState).toHaveBeenCalledWith({ theme: "dark", locked: true });
  });
});

describe("explainer playback", () => {
  const playback = { steps: 4, step: 1, progress: 0.5, playing: true, ended: false };

  it("asks the page for its progress only when the app shows it, relays valid playback and sends commands on the channel", () => {
    const onPlayback = vi.fn();
    const command: { current: ((c: ArtifactPlaybackCommand) => void) | undefined } = {
      current: undefined,
    };
    const { container } = render(
      <ArtifactFrame
        html="<p>hi</p>"
        title="Joins"
        theme="light"
        shellUrl="/shell"
        onPlayback={onPlayback}
        playbackCommand={command}
      />,
    );
    const frame = frameOf(container);
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    const init = post.mock.calls[0][0] as { channel: string; playbackHost: boolean };
    expect(init.playbackHost).toBe(true);
    const send = (data: Record<string, unknown>) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: "null",
            source: frame.contentWindow,
            data: { channel: init.channel, ...data },
          }),
        );
      });
    send({ type: "nitrolus-artifact:playback", ...playback, caption: "page text" });
    expect(onPlayback).toHaveBeenCalledWith(playback);
    // Out of range, or not numbers and booleans: dropped.
    send({ type: "nitrolus-artifact:playback", ...playback, step: 4 });
    send({ type: "nitrolus-artifact:playback", ...playback, steps: 99 });
    send({ type: "nitrolus-artifact:playback", ...playback, progress: 2 });
    send({ type: "nitrolus-artifact:playback", ...playback, playing: "yes" });
    expect(onPlayback).toHaveBeenCalledTimes(1);

    expect(command.current).toBeUndefined();
    send({ type: "nitrolus-artifact:ready" });
    command.current!({ command: "seek", step: 2 });
    expect(post).toHaveBeenLastCalledWith(
      { type: "nitrolus-artifact:playback-command", channel: init.channel, command: "seek", step: 2 },
      "*",
    );
  });

  it("leaves the page its own progress when the app shows no timeline", () => {
    const { container } = render(
      <ArtifactFrame html="<p>hi</p>" title="Plan" theme="light" shellUrl="/shell" />,
    );
    const frame = frameOf(container);
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    expect(post.mock.calls[0][0]).toMatchObject({ playbackHost: false });
  });

  it("reads only well-formed playback", () => {
    expect(readArtifactPlayback({ ...playback, extra: 1 })).toEqual(playback);
    expect(readArtifactPlayback({ ...playback, steps: 0 })).toBeUndefined();
    expect(readArtifactPlayback({ ...playback, step: 1.5 })).toBeUndefined();
    expect(readArtifactPlayback(null)).toBeUndefined();
  });

  it("shows one segment per step, filled to the current one, and jumps or toggles", () => {
    const onCommand = vi.fn();
    const { container, rerender } = render(
      <ArtifactPlaybackTimeline playback={playback} onCommand={onCommand} />,
    );
    const steps = screen.getAllByRole("button", { name: /Go to step/ });
    expect(steps).toHaveLength(4);
    expect(steps[1].getAttribute("aria-current")).toBe("step");
    const fills = [...container.querySelectorAll<HTMLElement>(".nl-timeline-fill")].map((el) => el.style.transform);
    expect(fills).toEqual(["scaleX(1)", "scaleX(0.5)", "scaleX(0)", "scaleX(0)"]);
    expect(screen.getByText("2/4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Go to step 3 of 4" }));
    expect(onCommand).toHaveBeenCalledWith({ command: "seek", step: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(onCommand).toHaveBeenLastCalledWith({ command: "toggle" });
    rerender(
      <ArtifactPlaybackTimeline playback={{ ...playback, playing: false, ended: true }} onCommand={onCommand} />,
    );
    expect(screen.getByRole("button", { name: "Replay" })).toBeTruthy();
    expect(
      [...container.querySelectorAll<HTMLElement>(".nl-timeline-fill")].every((el) => el.style.transform === "scaleX(1)"),
    ).toBe(true);
  });
});

describe("shared artifact viewer mechanics", () => {
  it.each([
    ["Sales by Region", 2, "sales-by-region-revision-2.html"],
    ["../../etc/passwd", 3, "etc-passwd-revision-3.html"],
    ["日本語", 1, "artifact-revision-1.html"],
    [`${"a".repeat(79)} b`, 1, `${"a".repeat(79)}-revision-1.html`],
  ])("creates a safe filename for %j", (name, revision, expected) => {
    expect(artifactFileName(name, revision)).toBe(expected);
  });

  it("renders accessible revision and theme actions through a product renderer", () => {
    const controls = {
      revision: 2,
      latest: 3,
      enlarged: false,
      themeable: true,
      theme: "dark" as const,
      shownTheme: "dark" as const,
      locked: false,
      canDownload: false,
      onRevisionChange: vi.fn(),
      onThemeToggle: vi.fn(),
      onEnlargeToggle: vi.fn(),
      onDownload: vi.fn(),
      onClose: vi.fn(),
    };
    render(
      <ArtifactViewerToolbar
        controls={controls}
        heading={(revision, latest) => (
          <h2>{`Revision ${revision} of ${latest}`}</h2>
        )}
        labels={{
          previous: "Previous revision",
          next: "Next revision",
          light: "Show light",
          dark: "Show dark",
          download: "Download page",
          enlarge: "Enlarge",
          restore: "Restore",
          close: "Close page",
        }}
        renderAction={(action) => (
          <button
            type="button"
            aria-label={action.ariaLabel}
            disabled={action.disabled}
            onClick={action.onClick}
          >
            {action.icon}
          </button>
        )}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Revision 2 of 3" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Previous revision" }),
    ).toHaveProperty("disabled", false);
    expect(
      screen.getByRole("button", { name: "Download page" }),
    ).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Previous revision" }));
    fireEvent.click(screen.getByRole("button", { name: "Show light" }));
    expect(controls.onRevisionChange).toHaveBeenCalledWith(1);
    expect(controls.onThemeToggle).toHaveBeenCalledTimes(1);
  });

  it("shares revision, theme, lock, and enlargement state", () => {
    function Probe() {
      const state = useArtifactViewerState({
        initialRevision: 4,
        initialTheme: "dark",
      });
      return (
        <>
          <output>{`${state.revision}:${state.shownTheme}:${state.enlarged}`}</output>
          <button
            onClick={() => state.onThemeState({ theme: "light", locked: true })}
          >
            Lock theme
          </button>
          <button onClick={() => state.goTo(3)}>Previous</button>
          <button onClick={state.toggleEnlarged}>Enlarge</button>
          <button onClick={state.toggleTheme}>Toggle theme</button>
        </>
      );
    }
    render(<Probe />);
    expect(screen.getByText("4:dark:false")).toBeTruthy();
    fireEvent.click(screen.getByText("Lock theme"));
    expect(screen.getByText("4:light:false")).toBeTruthy();
    fireEvent.click(screen.getByText("Previous"));
    expect(screen.getByText("3:dark:false")).toBeTruthy();
    fireEvent.click(screen.getByText("Enlarge"));
    expect(screen.getByText("3:dark:true")).toBeTruthy();
  });
});

describe("ArtifactViewer", () => {
  it("loads the latest revision and steps between revisions", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/a1"))
        return new Response(
          JSON.stringify({ name: "Study Plan", latestRevision: 2 }),
        );
      const revision = /revisions\/(\d+)\/content/.exec(url)![1];
      return new Response(`<p>revision ${revision}</p>`, {
        headers: { "x-artifact-runtime": "nl-html-v1" },
      });
    });
    vi.stubGlobal("fetch", fetch);
    render(
      <ArtifactViewer
        api="/api/artifacts"
        artifactId="a1"
        shellUrl="/viewer"
      />,
    );
    await waitFor(() =>
      expect(screen.getByText("Revision 2 of 2")).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Previous revision" }));
    await waitFor(() =>
      expect(screen.getByText("Revision 1 of 2")).toBeTruthy(),
    );
    expect(fetch).toHaveBeenCalledWith(
      "/api/artifacts/a1/revisions/1/content",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(screen.getByRole("button", { name: "Dark" })).toBeTruthy();
  });
});

describe("artifactCard", () => {
  const Card = artifactCard({ api: "/api/artifacts", shellUrl: "/viewer" });
  const call = (status: ToolCall["status"]): ToolCall => ({
    name: "create-artifact",
    toolCallId: "c1",
    status,
    input: undefined,
    output: undefined,
    errorText: undefined,
    label: undefined,
    answer: undefined,
    approve: undefined,
  });

  it("shows progress, then a failure in plain words", () => {
    const { rerender } = render(
      <Card call={call("running")} props={undefined} />,
    );
    expect(screen.getByRole("status").textContent).toContain("Making the page");
    rerender(
      <Card
        call={call("done")}
        props={{
          success: false,
          failure: "timeout",
          message: "model-facing text",
        }}
      />,
    );
    expect(screen.getByRole("note").textContent).toBe(
      "Making the page took too long.",
    );
  });

  it("shows a saved page as a card, and opens it in a dialog when clicked", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: "a1", name: "Shipped orders", latestRevision: 2 }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    render(<Card call={call("done")} props={{ success: true, artifactId: "a1", revision: 2, name: "Shipped orders" }} />);
    const open = screen.getByRole("button", { name: "Open Shipped orders, revision 2" });
    expect(open.textContent).toContain("Interactive artifact · Revision 2");
    // Nothing loads until it's opened.
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(screen.getByRole("dialog", { name: "Shipped orders" })).toBeTruthy();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("puts the viewer in the thread with display inline", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    const Inline = artifactCard({ api: "/api/artifacts", shellUrl: "/viewer", display: "inline" });
    render(<Inline call={call("done")} props={{ success: true, artifactId: "a1", revision: 1, name: "Page" }} />);
    expect(screen.queryByRole("button", { name: /^Open / })).toBeNull();
    vi.unstubAllGlobals();
  });

  it("shows nothing for a call skipped because another visual answers the reply", () => {
    const { container } = render(
      <Card
        call={call("done")}
        props={{ success: false, skipped: "duplicate-visual", message: "model-facing text" }}
      />,
    );
    expect(container.textContent).toBe("");
  });
});
