# Complexity: the SQL tutor with Mastra

Stack: `@mastra/core` 1.83.0 (agent, tools, memory API, server routes,
processors), `@mastra/memory` 1.41.1, `@mastra/ai-sdk` 1.12.0
(`handleChatStream`, `toAISdkMessages`), `mastra` 1.39.0 (the dev server and
Studio), on the client `ai` 7.0.173 and `@ai-sdk/react` 4.0.177 (`useChat`),
as Mastra's React + Vite guide prescribes.

Extra libraries: `@tanstack/markdown` 1.2.0 and `@tanstack/highlight` 1.2.12
(the markdown and SQL colouring the reference uses), `lucide-react` 1.73.0
(icons), `@electric-sql/pglite` (shared lesson data), `zod`, `concurrently`
10.0.7 (one `pnpm dev` for the two processes). Every version is pinned and at
least two weeks old; `pnpm-workspace.yaml` sets `minimumReleaseAge: 20160` so
transitive packages are too.

## Lines of code I wrote

These counts are from before chat history was added; `../COMPARISON.md` has
the totals with it.

Counted as non-blank lines (comments included), with `grep -cv '^\s*$'`.
Not counted: the shared files, copied unchanged (`src/mastra/data.ts`,
`src/mastra/learners.ts`, `src/app.css`, `src/styles.css`) and the `App`
component in `src/App.tsx` (the lesson page); its own 8 lines are counted.

| File | Lines | What |
| --- | ---: | --- |
| **Server** | | |
| `src/mastra/index.ts` | 18 | `Mastra` instance |
| `src/mastra/agent.ts` | 72 | tutor agent, system prompt, prompt processor (editor code, `@` items, walkthrough step on screen) |
| `src/mastra/context.ts` | 14 | request-context type |
| `src/mastra/tools.ts` | 301 | 19 tools (incl. `code-walkthrough` with its PGlite check, and the 3 question tools) |
| `src/mastra/pages.ts` | 114 | page agent, page store, `create-artifact` / `revise-artifact` |
| `src/mastra/routes.ts` | 237 | chat route, history, new chat, uploads, files, pages |
| *server subtotal* | *756* | |
| **Shared by server and client** | | |
| `src/shared/tools-meta.ts` | 153 | per-tool card/line kind, labels, commands, icons |
| `src/shared/schemas.ts` | 155 | card, question and walkthrough schemas (zod), walkthrough checks |
| *shared subtotal* | *308* | |
| **Client** | | |
| `src/chat/use-tutor.ts` | 196 | `useChat` wiring: request body, history, uploads, edit, answers, new chat, fullscreen and the side stage (in the thread's place on a phone) |
| `src/chat/Thread.tsx` | 489 | thread, steps line, lookup rules, cards placement, bubbles, edit, thinking, scroll |
| `src/chat/cards.tsx` | 353 | spotlight, table, plan, links, stats, chart, diff, page card and dialog |
| `src/chat/questions.tsx` | 284 | option list, question flow, single/multi/text question cards |
| `src/chat/Composer.tsx` | 240 | message box, `/` and `@` menu, chips, attachments, suggestions, send/stop |
| `src/chat/Panel.tsx` | 89 | header, fullscreen, close, empty state, stage beside the thread |
| `src/chat/Sheet.tsx` | 155 | phone bottom sheet (`<dialog>`, drag handle, snap heights, opens on a turn, Escape/back), floating launcher, `useMediaQuery` |
| `src/chat/Walkthrough.tsx` | 174 | walkthrough card and player |
| `src/chat/icons.tsx` | 81 | icon map, avatar |
| `src/chat/Markdown.tsx` | 38 | markdown with SQL highlighting |
| `src/App.tsx` (own part, incl. the open state), `src/main.tsx` | 40 | |
| *client subtotal* | *2,139* | |
| **Total (TS/TSX)** | **3,203** | |
| `src/mastra/demo-model.ts` (optional, no-key mode) | 132 | |
| Config: `package.json` 36, `vite.config.ts` 11, `index.html` 12, `tsconfig.json` 14, `pnpm-workspace.yaml` 5 | 78 | |

For scale, the reference's own files (same counting) are about 620 lines
(`chat.ts` 76, `tools.ts` 282, `walkthroughs.ts` 84, `model.ts` 18, the
`Tutor` part of `App.tsx` about 70, `vite.config.ts` 39), plus an 81-line
demo model (counted before walkthroughs moved into `nitrolus`). About 2,150
of my lines are UI the reference gets from `nitrolus/ui`.

## What the stack gave me, and what I built

| Feature (SPEC) | Mastra / AI SDK gave | Built by hand |
| --- | --- | --- |
| Agent, tool loop, OpenRouter model | `Agent`, `createTool`, model router `openrouter/<id>` (reads the key), `maxSteps` | the system prompt (copied), per-turn instructions from the request context |
| Streaming to React | `handleChatStream` (Mastra stream to AI SDK UI stream), `useChat` + `DefaultChatTransport` | the route around it: body validation, which params reach the agent, suggestions merged into the stream |
| One endpoint, stub user, page context checked and resolved | `registerApiRoute`, `RequestContext` | zod check of `{ lessonId }`, resolving the title, `demo-user` |
| Editor code and `@` items with the latest message, not stored | a processor's `processLLMRequest` (outbound prompt only) | the processor; `@` items validated against the known tables |
| Threads per lesson | `Memory` + `InMemoryStore`; thread and resource ids per request; `toAISdkMessages` for history | history route (merging a resumed turn's two assistant messages), past chats (`listThreads` by the lesson in the metadata, `deleteThread`) and their panel, client loading history into `useChat` |
| Question cards that pause the turn | tool `suspend()` / `resumeSchema` (Mastra human-in-the-loop), `data-tool-call-suspended` stream parts, `resumeStream` through `handleChatStream({ runId, resumeData })`, `addToolOutput` on the client | all five card components, finding the suspended run per card, sending the answer as a resume, disabling the box while a question waits |
| Forced tool (tiles, `/`, chips) | `prepareStep` returning `toolChoice` / `activeTools` per step | step 0: `required` with the forced tool and the question tools, later steps free |
| Reasoning as a step, "Thinking..." | reasoning parts (`sendReasoning`) | the steps line, labels, thinking indicator |
| Steps line, lookup rules, cards after steps | nothing (Mastra tools carry no UI metadata) | `tools-meta.ts` table and the folding logic in `Thread.tsx` |
| 21 tools, same behaviour | `createTool` with zod in/out schemas, `toModelOutput` | every tool, the card schemas |
| Cards (table, diff, chart, plan, links, stats) | nothing | all of them, on the copied stylesheet's classes |
| Code walkthroughs beside the thread | `createTool` with the walkthrough schema as input (the chat model fills it in); a tool result that tells the model what to fix | schema and checks (line ranges, one value per column), the PGlite check of the last step, card, player (lit lines, steps, note, table, Back/Next, arrow keys), the side stage (wide chat, Escape), the step on screen sent with the next message |
| Pages (`/artifact`) in a sandboxed dialog | a second `Agent` (`generate`) | page store and revisions, HTML shape check, CSP-sandboxed serving, card, dialog, revision nav, download |
| Message box, `/` menu, `@` chips, suggestions, Send/Stop | `useChat().stop()` (the request's abort signal reaches `agent.stream`) | the whole composer |
| Image upload, checked, sent, shown | nothing for uploads | upload route (type and magic bytes), file route, inlining as a data URL for the model |
| Edit latest message in place | `sendMessage({ messageId })` replaces it client side | dropping the old turn from Mastra memory first (memory is the source of truth, so `useChat` edits alone don't change it) |
| Markdown, copy, typing dots, scroll to latest, fullscreen, empty state, themes | — | by hand (TanStack Markdown for parsing) |
| Bonus | Mastra Studio on :4174 (agents, tools, traces) | — |

## What I couldn't match, and why

- **Pages (`/artifact`).** The reference validates, repairs and plays its
  pages in a viewer (timeline, theme switch, per-reply page budget, one
  visual per reply). Here a second agent writes a whole HTML page; I only check its shape
  (a complete `<html>` document under 400 kB), serve it with a CSP sandbox
  (no network) and show it in an `allow-scripts` iframe. No repair, no retry
  with reasoning off, no scene kit, no playback timeline. The page model was
  only exercised through the demo model, not a real call.
- **A pending question after a reload.** Mastra memory stores the tool call
  but not the `data-tool-call-suspended` part, so after a page reload (or a
  lesson switch) a question that was never answered shows read-only and can't
  be resumed from the card. Answered questions restore fine.
- **Threads are lost when the Mastra server restarts**, including the
  restart `mastra dev` does on every file change (in-memory store, as the spec
  allows).
- **A resumed turn is saved as two assistant messages**; the history route
  merges them so the thread looks the same after a reload.
- **Images are stored in the thread as data URLs** (the model can't reach a
  localhost URL, and Mastra stores the message the model got).
- Left out because the spec doesn't ask for them but the reference has
  them: voice dictation, pasted-snippet cards, drag and drop, the suggestion
  row's scroll arrows, and the dev inspector. Icons are lucide's, so a few
  differ slightly from the kit's; the pointer spotlight doesn't repaint on
  scroll.

## What was hard or surprising

- **`chatRoute()` passes the request body straight into `agent.stream()`
  options**, so a client could send `instructions`, `toolChoice` and the
  like. I wrote my own route (`registerApiRoute` + `handleChatStream`) to
  validate the body and choose the params; that is also where suggestions are
  appended (read the stream, write the suggestion part before `finish`).
- **The suspend API differs from the docs.** The local docs show
  `context.suspend()` / `context.resumeData`; in 1.83.0 a tool running in an
  agent gets them at `context.agent.suspend` / `context.agent.resumeData`
  (`suspend is not a function` otherwise).
- **Resume from `useChat`** has no ready-made client helper: the answer goes
  on the card with `addToolOutput`, then `sendMessage()` with no message and
  `{ runId, toolCallId, resumeData }` in the body, so the resumed stream
  continues the same assistant message. Suggestions must skip the suspend
  part but not the `resumed: true` copy Mastra sends when it resumes.
- **Edit and regenerate don't work against memory by themselves**: Mastra's
  docs say so; I delete the latest turn with `memory.deleteMessages` first.
- **Mastra tools have no UI metadata** (labels, card kind, commands), so the
  client-side table and the whole thread/composer UI are where most of the
  lines went; Mastra covers the server side well.
- **`mastra dev` is a separate bundled process** with a lock file; stopping
  only the shell leaves the server running (it then answered a request meant
  for a fresh server). It also creates `src/mastra/public` while running.
  PGlite had to be marked as a bundler external.
- `MockLanguageModelV4` needs `doGenerate` for `agent.generate()`, and its
  type doesn't line up with Mastra's model type (a cast).

## Smoke test

Two real turns on the free default model (`nemotron-3-nano-omni`
reasoning): a "run it" request with the editor's query (it streamed
reasoning and called `run-query`), and the "Quiz me" tile in the browser:
forced `quiz` with reasoning shown as a step, the question card suspended the
run, the answers resumed it and the model graded them, then the suggestion
chips appeared. Everything else (tables, failed query line, steps expand,
pages and dialog, edit, image upload, `/` and `@` menus, chips on the sent
message, single-choice question, fullscreen, dark theme, new chat, lesson
switching, history reload) was checked in the browser with the demo model.
So was the code walkthrough (a demo walkthrough that passes the PGlite
check): card, player beside the widened thread, arrow keys, the step on
screen in the next request's body, closing it restoring the panel. No real
model has written a walkthrough yet.

## Open/close chat and the phone sheet (added later)

About 186 non-blank lines: a new `src/chat/Sheet.tsx` (155: the bottom
sheet, the launcher, a `useMediaQuery` hook), about 22 in `App.tsx` (the open
state in the page, the column or sheet, the launcher), and a handful in
`Panel.tsx` (close button, no fullscreen on a phone, `data-mobile`) and
`use-tutor.ts` (on a phone a walkthrough takes the thread's place without
widening the chat), plus 4 so Escape in the message edit box and the `/`
and `@` menus is marked handled and leaves the sheet open. The
stylesheet's `.nl-sheet*` rules and the page's `app.css` were copied from
the reference, so the markup reuses them.

- **Mastra had nothing to give here**: it's all client UI. Neither Mastra nor
  AI SDK UI has a sheet, launcher or media-query hook, so this is the
  reference's `AssistantSheet` rewritten by hand.
- **The hook had to move up.** `useTutor` lived inside `TutorPanel`; the
  launcher's streaming dot, opening on a turn, and keeping a reply streaming
  while the sheet is closed (or across the phone width) all need it above the
  panel, so `Tutor` in `App.tsx` now calls it and passes it down. `useChat`
  keeps its `Chat` per mount, so leaving it in the panel would have dropped a
  streaming reply whenever the layout switched.
- Easy: the stage was already our own state, so "in the thread's place on a
  phone" is one line in `openStage` plus the shared CSS rule; the native
  `<dialog>` gives non-modal `show()` and the `cancel` event for Android back.
- Not checked in a browser or on a device yet (typecheck and the client build
  only).
