# What the CopilotKit build took

Stack: `@copilotkit/react-core` 1.88.0 and `@copilotkit/runtime` 1.88.0
(their v2 APIs). `BuiltInAgent` runs in factory mode on AI SDK 6
(`ai` 6.0.332) with `@openrouter/ai-sdk-provider` 2.10.0. Extra ordinary
libraries: `zod` (schemas), `@tanstack/markdown` and `@tanstack/highlight`
(replies and SQL colouring, the same ones the reference uses) and
`@electric-sql/pglite` (in the shared `data.ts`). Every version is pinned
exactly and is at least two weeks old. `pnpm-workspace.yaml` enforces
`minimumReleaseAge: 20160` for transitive packages too.

## Lines of code

These counts are from before chat history was added; `../COMPARISON.md` has
the totals with it.

Counted with `wc -l` (every line), then non-blank lines, then non-blank
lines that aren't comments (`//`, `/**`, `*`). Not counted: the shared
`server/data.ts`, `server/learners.ts`, `src/app.css`, `src/styles.css`,
and config (`package.json`, `tsconfig.json`, `index.html`,
`pnpm-workspace.yaml`). About 30 lines of `src/App.tsx` are the shared
lesson page (nav, title, editor). The rest of that file is the provider and
the two hook hosts.

| File | What it is | Lines | Non-blank | Code |
| --- | --- | ---: | ---: | ---: |
| `server/agent.ts` | Runtime, `BuiltInAgent` factory: prompt, page check, forced first step, page state and `@` items, uploads into the message, answer check | 183 | 171 | 151 |
| `server/tools.ts` | The 16 server tools (AI SDK `tool()`) | 238 | 216 | 209 |
| `server/walkthrough.ts` | Walkthrough schema, its checks (line ranges, one value per column) and the PGlite check of the last step | 75 | 69 | 62 |
| `server/pages.ts` | Page generation (one HTML document per revision), store, served page | 98 | 89 | 78 |
| `server/uploads.ts` | Image upload check (type and first bytes), store | 41 | 36 | 30 |
| `server/model.ts` | OpenRouter models | 19 | 16 | 10 |
| `vite.config.ts` | Mounts the runtime, uploads, files and pages on the dev server | 81 | 76 | 70 |
| `src/main.tsx` | Entry | 14 | 13 | 11 |
| `src/App.tsx` | Provider (`properties`), `useAgentContext`, the lesson page, chat open state | 63 | 57 | 53 |
| `src/tutor/panel.tsx` | Header, empty state, fullscreen, side stage, thread per lesson, send/edit/stop, suggestions, column or sheet | 263 | 248 | 234 |
| `src/tutor/sheet.tsx` | Media query hook, round launcher, phone bottom sheet (`<dialog>`, drag handle, snap heights) | 159 | 150 | 131 |
| `src/tutor/thread.tsx` | Messages to turns, steps line, lookups, cards via `useRenderToolCall`, bubbles, copy/edit, thinking, scroll | 517 | 494 | 467 |
| `src/tutor/composer.tsx` | Message box, `/` and `@` menus, chips, attachments, suggestion chips, send/stop | 312 | 300 | 288 |
| `src/tutor/register.tsx` | `useRenderTool` per card tool, `useHumanInTheLoop` for the 5 question tools | 163 | 151 | 145 |
| `src/tutor/questions.tsx` | Option list, quiz steps, single/multi/text question cards | 349 | 336 | 326 |
| `src/tutor/cards.tsx` | Spotlight, data table, plan, links, stats, chart, diff, page card and dialog | 464 | 437 | 422 |
| `src/tutor/tools.ts` | Labels, icons, lookups and `/` commands per tool | 139 | 131 | 119 |
| `src/tutor/walkthrough.tsx` | Walkthrough card and the player on the stage (step on screen via `useAgentContext`) | 202 | 193 | 182 |
| `src/tutor/icons.tsx` | Icons and avatar | 95 | 91 | 88 |
| `src/tutor/markdown.tsx` | Markdown with SQL highlighting | 42 | 38 | 35 |
| **Total** | | **3517** | **3312** | **3111** |

Server side: 735 lines. Client side: 2782 lines, almost all of it the
panel UI. For scale, the reference's own files (`chat.ts`, `tools.ts`,
`walkthroughs.ts`, `model.ts`, `App.tsx`, `vite.config.ts`) add up to 661
lines, plus a generated `tools.gen.ts`.

## What the stack gave, and what I built

| Feature (SPEC) | CopilotKit gave | Built by hand |
| --- | --- | --- |
| One chat endpoint, stub user | `CopilotRuntime`, `createCopilotRuntimeHandler`, `createCopilotNodeHandler`, `identifyUser` | Mounting it in Vite |
| Model through OpenRouter | `BuiltInAgent` factory mode turns the AI SDK stream into AG-UI events (text, tool calls, results, reasoning) | `streamText` call, model setup |
| Page context validated every turn | Provider `properties` reach the run as `forwardedProps` | zod check, lesson title lookup |
| Editor code with each turn | `useAgentContext` → `input.context` | Rendering it as `<page_state>` in the latest message (factory mode doesn't do it) |
| `@` items to the model | AG-UI user messages carry `metadata` | Menu, chips, putting `<attached_items>` into the latest message |
| System prompt + learner summary | — | Copied prompt, built per run |
| Forced tool (tiles, `/`, chips) | `runAgent({ forwardedProps })` per run | `prepareStep`: forced on step 0, question tools allowed first, then auto |
| 16 server tools | Tool calls and results streamed to the browser | The tools (AI SDK `tool()`) |
| Question tools pause and resume the turn | `useHumanInTheLoop` (`respond()` adds the result and starts the continuation run) | The 5 cards, server check of `ask-level` answers |
| Cards for finished tools | `useRenderTool` registry, `useRenderToolCall` | Every card component |
| Steps line, "+N", labels, lookups-as-lines | — (CopilotChat has its own tool-call grouping, not this markup or rule) | All of it |
| Reasoning as "Thinking..." / "Thought it through" | Reasoning messages in `agent.messages` | The step line |
| User bubbles, copy, edit-in-place | `agent.setMessages` / `addMessage` | UI, truncate-and-resend |
| Markdown replies, SQL highlighting, typing dots | — (CopilotChat uses streamdown, but it's tied to its own UI) | `@tanstack/markdown` wrapper |
| Thinking line while waiting | `agent.isRunning` | Indicator |
| Scroll to latest | — | Stick-to-bottom hook |
| Message box, hint, `/` menu, `@` menu | — | All of it |
| Image attach, upload, check, show | `useAttachments` (picker, drag/drop, queue, `onUpload`) | Upload endpoint, signature check, store, reading the image into the model message |
| Suggestion chips after replies | `useConfigureSuggestions` + `useSuggestions` (static) | Chips, mapping a chip to its forced tool |
| Send / Stop | `runAgent`, `stopAgent` | Buttons |
| Each lesson its own conversation | Thread-scoped `useAgent`, `InMemoryAgentRunner` (it lists threads) | Thread ids per lesson, an in-page cache so switching back is instant, the history panel, titles, and deleting a chat |
| Code walkthroughs (structured, checked, played beside the thread) | The tool call and its result, `useRenderTool` for the card, `useAgentContext` for the step on screen | Schema and checks, PGlite check of the last step, card, player, side stage (wide chat), arrow keys |
| Pages in a lit card + sandboxed dialog | — | Generation, store, card, `<dialog>` + `<iframe sandbox>` |
| Header, empty state, fullscreen, themes | — (the shared stylesheet does the themes) | Markup |

## What I couldn't match, and why

- **Pages** (`/artifact`). The reference validates and repairs generated
  pages, and plays them in a viewer with revisions and a theme switch. It also
  allows one visual per reply. CopilotKit has nothing comparable. Its Open Generative UI makes free-form
  sandboxed UI, but not this format. Here, the page model writes one
  self-contained HTML document. The server checks only that it is a whole
  document, and serves it under a CSP that blocks the network (inline
  scripts only). The iframe is `sandbox="allow-scripts"`. Revisions work
  through `revise-artifact`. Real-model page generation wasn't exercised: it
  was tested against a stub only.
- **Suggestions come from the client.** CopilotKit's suggestions are
  configured in the browser (static, or generated by an extra LLM call). In
  factory mode the agent can't attach custom data to a reply, so the five
  chips are static client config shown after each reply, not sent by the
  server.
- **Edits and `connectAgent`.** `InMemoryAgentRunner` stores runs
  append-only, so `connectAgent` replays the turns an edit replaced as well.
  A reload or a past chat loads the runner's final messages instead, from a
  route of my own. Reloading while an edited chat is still replying does show
  the old turns.
- **Deleting one chat for good.** The in-memory runner can only clear all of
  a user's threads (deleting one needs CopilotKit Intelligence). A deleted
  chat is hidden and refused, but its events stay in memory until a restart.
- **An unanswered question after a reload, or in a reopened chat,** can't be
  answered.
  `useHumanInTheLoop` resolves a promise held by the page that started the run.
- **Tool results in later turns** reach the model as the full JSON stored in
  the AG-UI tool message. The `toModelOutput` text (e.g. "Shown to the user,
  orders: ...") applies only within the turn.
- **Not built** (not in SPEC, but in the reference's composer): dictation
  (mic button), pasted-code snippet cards, and scroll arrows and edge fades on
  an overflowing suggestion row.
- **Dev inspector.** CopilotKit's inspector button sits over the header's
  buttons and opens a promotional popup, so it is turned off
  (`showDevConsole={false} enableInspector={false}`). The reference ships its
  own dev inspector.

## What was hard or surprising

- **The panel had to be headless.** `CopilotChat` and its slots have their
  own markup, tool-call grouping and markdown renderer (streamdown). Matching
  the reference meant building the thread, steps line, composer and menus
  from `useAgent`, `useRenderToolCall` and friends. The panel UI is about
  2300 of the 3000 lines. The registry draws one tool call. Grouping calls
  into a steps line, labels per state, and hiding a lookup's card while it
  was only a step are all hand-written.
- **Classic `BuiltInAgent` wasn't enough.** Its `prompt` is static. A server
  tool's `execute` gets only its arguments, not the request, so there's no
  user or lesson to bind to. `toolChoice` is static or overridable for the
  whole run, so forcing it would force every step and loop. Factory mode
  solves all three, but then you own `streamText` and lose what classic mode
  did for you, such as putting `input.context` into the prompt and merging
  the browser's tools (done with `convertToolsToVercelAITools`).
- **Questions must be browser tools.** Human-in-the-loop lives in
  `useHumanInTheLoop`, so the question tools' schemas and descriptions sit in
  the client and reach the model through `input.tools`. The server only sees
  the answer, so the `ask-level` check rewrites a bad answer before the model
  reads it.
- **Per-run vs provider props.** `runAgent({ forwardedProps })` applies only
  to that run. The continuation after a question gets only the provider's
  `properties`. That suits a forced tool, which must not carry over, but the
  lesson had to go in provider `properties`.
- **Threads per lesson.** A thread-scoped `useAgent` needs a unique local
  `agentId`, `runtimeAgentId` and `threadId` together. Nothing restores a
  thread automatically outside `CopilotChat`, so that is done by hand. CopilotChat's own thread logic is several hundred lines.
- **Message shape.** AG-UI keeps a reply as assistant messages
  (content + `toolCalls`), tool messages and reasoning messages. The
  reference's "parts in order" had to be rebuilt from them. A failed tool is
  a result string starting with `Error:`.
- **Weight.** 765 packages in the pnpm store, against 52 for the reference.
  The runtime pulls in GraphQL, LangGraph, MCP, pino, hono and more. The
  client build is 2.8 MB (807 kB gzip) in its main chunk, plus hundreds of
  lazy highlighter and diagram chunks from CopilotKit's markdown stack. There
  are two copies of `ai`@6 and both zod 3 and zod 4.
- **Version coupling.** CopilotKit 1.88 runs on AI SDK 6 while the reference
  is on AI SDK 7, so the OpenRouter provider had to come from its 2.x line.
- **Telemetry by default.** The runtime sends telemetry unless
  `COPILOTKIT_TELEMETRY_DISABLED` is set (the dev server sets it). A
  dependency (`@scarf/scarf`) wants an install script for telemetry, which
  `allowBuilds` blocks.
- **Stylesheet.** The v2 entry imports CopilotKit's CSS by itself. It is
  scoped to `[data-copilotkit]`, so it doesn't fight the shared stylesheet.
  `main.tsx` loads it first anyway.

## Open/close chat and the phone bottom sheet

Added later, to match the reference's open/close chat and phone sheet:
about 205 lines (`src/tutor/sheet.tsx` 159, `panel.tsx` +40,
`App.tsx` +4, and 4 lines so the edit box and the `/` and `@` menus mark
the Escape they handle, which the sheet then skips), plus the `.nl-sheet*` rules copied verbatim into
`src/styles.css` and the reference's `app.css` copied over (the old phone
rule that stacked the chat under the lesson is gone).

- **CopilotKit has nothing for this.** Its own `CopilotPopup` and
  `CopilotSidebar` have an open/close button, but they wrap `CopilotChat`,
  which this headless panel doesn't use, and neither is a bottom sheet. So
  the media query hook, the launcher, the `<dialog>` sheet with its drag
  handle and snap heights, open-on-turn, Escape and Android back are all
  plain React. The reference gets them from `AssistantSheet`,
  `AssistantLauncher` and `useMediaQuery` with a few lines in `App.tsx`.
- **Easy part:** the conversation lives in CopilotKit's agent, not in the
  panel, so hiding the sheet or the column doesn't stop a reply. The
  launcher's streaming dot and open-on-turn just watch `agent.isRunning`.
- **Walkthroughs on a phone** take the thread's place: the stage's `open`
  doesn't maximize when `mobile`, the thread gets `data-mobile` (the shared
  stylesheet hides it while staged), and the sheet grows to its tallest.
- **New chat on a phone replays the slide-up.** The sheet sits inside the
  per-thread `Chat` (it needs that chat's `isRunning` and stage), and "New
  chat" remounts `Chat` by key, so the dialog is shown afresh and its height
  resets. The reference keeps its sheet across a new chat. Switching lessons
  remounts the sheet in both.

## How it was checked

- `npx tsc --noEmit` is clean, and `pnpm build` succeeds.
- Driven in headless Chrome over CDP against the dev server:
  - **One real OpenRouter turn.** "Show the tables" forced `sample-rows`.
    The free reasoning model streamed its reasoning ("Thought it through")
    and asked a `single-choice-question` first, as the forced-step rule
    allows. That is one model request.
  - **Everything else against a local stub** OpenAI-compatible endpoint
    (`OPENROUTER_BASE_URL`), to avoid more real calls:
    - every server tool's card and line;
    - steps "+N" and expanded;
    - a failed query's line;
    - two lookups in one reply;
    - quiz, `ask-level`, single, multi and text questions, and their
      continuations;
    - `/` and `@` menus and chips, and the `@` note and page state the model
      receives;
    - image upload, with a forged PNG rejected and a real one sent to the
      model as an image;
    - edit in place, Stop, new chat, fullscreen, and light and dark themes;
    - lesson switching, and thread replay after a reload;
    - the page card and its sandboxed dialog;
    - code walkthroughs: a bad one (wrong last-step row count against
      PGlite) goes back to the model as a failed step; a good one shows the
      card and opens the player beside the thread (chat goes wide). Arrow
      keys work, the step on screen reaches the model with the next message,
      and closing restores the narrow panel.
