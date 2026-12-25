# Complexity: TanStack AI

## Stack and versions

Every version is pinned exactly and was published at least two weeks before 2026-11-29. `pnpm-workspace.yaml` sets `minimumReleaseAge: 20160`, so transitive dependencies follow the same rule.

| Package | Version | Use |
| --- | --- | --- |
| `@tanstack/ai` | 1.4.0 | `chat()`, `toolDefinition`, middleware, SSE response |
| `@tanstack/ai-client` | 1.1.0 | The connection adapters and the chat client, through ai-react |
| `@tanstack/ai-react` | 1.0.2 | `useChat`, `fetchServerSentEvents`, `TextPart` (markdown) |
| `@tanstack/ai-openrouter` | 1.1.2 | `createOpenRouterText` |
| `@tanstack/ai-persistence` | 1.0.1 | `withPersistence`, `memoryPersistence`, `reconstructChat` |

The local clone's HEAD is 1.8.0, which is newer than the versions allowed. I read its docs at the matching git tags (`git show @tanstack/ai@1.4.0:docs/...`) and checked the installed `.d.ts` files.

The other libraries are the same ones the reference uses:

- React 19.2.6
- zod 4.6.5
- PGlite 0.5.16
- `@tanstack/highlight` 1.2.12, for SQL in code blocks
- Vite 8.3.5

TanStack Markdown comes in through `@tanstack/ai-react`. I added no other libraries.

## Lines of code I wrote

These counts are from before chat history was added; `../COMPARISON.md` has
the totals with it.

**How I counted:** `wc -l` per file. The "non-blank" column drops empty lines. The "code" column also drops lines that start with `//`, `/*` or `*`.

**Not counted:**

- The shared files, copied unchanged: `server/data.ts`, `server/learners.ts`, `src/app.css`, `src/styles.css`.
- The shared page in `src/App.tsx`. It is listed below. It differs from the reference's page only where the reference calls Nitrolus (`useChatReadable`, `useMediaQuery`) and in where the chat column lives.
- `index.html`, `package.json`, `tsconfig.json`, `pnpm-workspace.yaml`.

| File | Lines | Non-blank | Code |
| --- | ---: | ---: | ---: |
| `server/chat.ts` | 178 | 163 | 138 |
| `server/tools.ts` | 302 | 275 | 262 |
| `server/pages.ts` | 154 | 140 | 126 |
| `server/uploads.ts` | 49 | 44 | 35 |
| `server/model.ts` | 18 | 14 | 9 |
| `shared/schemas.ts` | 197 | 175 | 159 |
| `shared/catalog.ts` | 175 | 165 | 151 |
| `vite.config.ts` | 53 | 49 | 42 |
| **Server and shared** | **1,126** | **1,025** | **922** |
| `src/chat/Thread.tsx` | 478 | 460 | 439 |
| `src/chat/cards.tsx` | 358 | 344 | 331 |
| `src/chat/questions.tsx` | 323 | 310 | 299 |
| `src/chat/Composer.tsx` | 304 | 291 | 280 |
| `src/chat/Tutor.tsx` | 346 | 330 | 302 |
| `src/chat/walkthrough.tsx` | 193 | 181 | 171 |
| `src/chat/icons.tsx` | 98 | 95 | 93 |
| `src/chat/spotlight.tsx` | 76 | 69 | 63 |
| `src/chat/sheet.tsx` | 137 | 128 | 110 |
| **Client UI** | **2,313** | **2,208** | **2,088** |
| **Total I wrote** | **3,439** | **3,233** | **3,010** |
| `src/main.tsx`, `src/App.tsx` (shared page) | 55 | 50 | 49 |

For scale, the same counts for the reference's own files:

| Reference file | Lines |
| --- | ---: |
| `server/chat.ts` | 89 |
| `server/tools.ts` | 336 |
| `server/walkthroughs.ts` | 62 |
| `server/model.ts` | 21 |
| `src/App.tsx` | 111 |
| `vite.config.ts` | 42 |
| **Total** | **661** |

The reference's `src/tools.gen.ts` is generated, so it isn't in that total.

About two thirds of my code is the panel UI. TanStack AI has no prebuilt chat components, so I wrote the panel by hand.

## What the stack gave, and what I built by hand

| Feature (SPEC) | TanStack AI gave | Built by hand |
| --- | --- | --- |
| Chat endpoint, streaming | `chat()`, `chatParamsFromRequest`, `toServerSentEventsResponse` | A Node-to-Fetch bridge in `vite.config.ts` (about 25 lines). The reference took this from Nitrolus. |
| Agent loop, tool execution, input validation | `chat()` with `tools`, `maxIterations` | — |
| Model through OpenRouter | `createOpenRouterText`, including reasoning streaming | Cast the `.env` model ids, because the adapter only types the models it knows |
| Stub user, page context checked every turn | `forwardedProps` on the request, runtime `context` passed to tools | The zod check of `{ lessonId, code }`, the thread/lesson check, and resolving the lesson title |
| Editor code goes to the model, never stored | `systemPrompts` | Sending it as a second system prompt (see "Hard or surprising") |
| `@` items go to the model with the latest message | Message `metadata` survives the trip to the server and back | Validating the mentions against the two tables, and the prompt line that names them |
| System prompt and learner summary | — | Copied from the reference |
| Forcing a tool (tiles, `/` commands, chips) | Middleware `onConfig` returning `toolChoice` on iteration 0 | Sending `toolChoice` in the per-send `body` |
| Suggestions after each reply | CUSTOM events and `onCustomEvent` on the client | A stream wrapper that adds the event before the final `RUN_FINISHED`. Middleware `onFinish` can't emit (see below). |
| Threads persist per lesson | `withPersistence(memoryPersistence())`, `reconstructChat`, `useChat({ persistence: true, threadId })`. This includes pending questions and cutting the thread on edit. | Thread ids per lesson in `sessionStorage`; "New chat" moves to a new id. The history panel, and a message store of my own (`defineMessageStore`), as the package's in-memory one can't list threads or delete one |
| Uploads: images only, checked, in memory, served back | Multimodal content parts (`type: 'image'`), `sendMessage({ content: [...] })` | The upload and file routes, the type and magic-byte check, and a `wrapFetch` that turns our file URLs into data URLs in the provider request only |
| 21 tools (19 in `server/tools.ts`, 2 in `server/pages.ts`) | `toolDefinition` with zod schemas, `.server()` with typed `ctx.context`, output-schema checks | Each tool's body, ported from the reference. The card schemas I copied from Nitrolus's built-ins, in a smaller form. |
| Question cards pause the turn, and the answer continues it | Client tools: a definition with no `.server()` pauses the run on a client-tool interrupt. `addToolResult` resumes it, and the server checks the result against `outputSchema`. | All five question cards (option list, quiz steps, single, multi, text) and finding which question is pending |
| Code walkthroughs (`code-walkthrough`) | A structured server tool: the chat model fills `walkthroughSchema` as the tool input; a problem returned as the tool result goes back to the model, which calls again | The schema and checks (line ranges, one value per column, ported from Nitrolus's `walkthroughSchema` / `walkthroughProblem`), the PGlite check of the last step, the "Walkthrough · title / N steps" card, the player (code with lit lines, steps, note, result table, Back/Next, arrow keys), the side stage with the chat going wide and Escape, and sending the step on screen to the model as page state (a request body field the server adds to the context prompt) |
| Pages (`create-artifact`, `revise-artifact`) | `chat({ stream: false })` for the page model | Extracting the HTML, size and timeout limits, revisions in memory, the CSP-locked route, the card, the modal dialog and the sandboxed viewer |
| Header, empty state, fullscreen | — | All of it. It reproduces Nitrolus's markup, so the copied stylesheet styles it. |
| Thread: bubbles, copy, edit on the latest | `messages`, `setMessages`, `sendMessage`, `status` | The rendering, and edit (cut the thread, then resend; the server's merge drops what came after) |
| Markdown with SQL highlighting | `TextPart` from `@tanstack/ai-react/ui`, with the `@tanstack/highlight` adapter | Links open in a new tab; wide tables scroll |
| Typing dots, "Thinking...", reasoning as a step | `thinking` parts in `UIMessage` | The indicator, and deciding when reasoning is live |
| Steps line ("+N", chevron, labels per state) | Tool-call parts with `state` (`input-streaming` … `complete` / `error`) | The labels, folding, de-duplication, hiding retried failures, and merging the N assistant messages of one reply into one turn |
| Lookup cards only as final results | — | Ported the reference's rule |
| Cards (table, diff, chart, plan, links, stats) | — | All of them |
| Message box: `/` menu, `@` menu, chips, attach, Send/Stop, suggestion chips | `stop()`, `isLoading` | All of it |
| Scroll to latest | — | Built by hand |
| Each lesson keeps its own chat | `threadId` and server persistence | The `key`ed remount |
| Open/close chat, launcher, phone bottom sheet | — | All of it: see "Open/close chat and the phone sheet" below |
| Dark and light themes | — | The copied stylesheet handles both |

I didn't use lazy tool discovery (`lazy: true`). It adds a discovery round trip before every lazy tool, which is slow with the free models. It also doesn't fit forcing a named tool on the first call, and 21 tools is a list the reference already sends in full.

## Open/close chat and the phone sheet

Added after the first build, to match the reference's `AssistantSheet` and `AssistantLauncher`. About 210 lines:

- `src/chat/sheet.tsx` (137 lines, new): `useMediaQuery`, the round `Launcher`, and `ChatSheet`, a native `<dialog>` opened with `show()`, with the drag handle (snaps at 55% and 92%, closes below 60% of the lowest, a click steps), Escape and `cancel` (closing a walkthrough first; a page dialog's `cancel`, which React passes up the tree, is ignored), opening when a turn starts, and mounting the chat on first open.
- `src/chat/Tutor.tsx` (+68 net): a Close button in the header and no fullscreen button on a phone; on a phone a walkthrough takes the thread's place (`data-mobile` on the thread) and doesn't maximize the chat; the column or the sheet around the chat; focus moves to the launcher when the chat closes with focus inside it.
- `src/chat/Thread.tsx` (+3): Escape in the message edit box calls `preventDefault`, so it cancels the edit without closing the sheet.
- `src/App.tsx` (+4 net): the open state, which starts from `matchMedia`, and `data-chat` on the page grid.
- The shared `src/styles.css` and `src/app.css` were copied again from the reference, for the `.nl-sheet*` rules and the page grid without the old 70vh phone rule.

**Easy:** the stylesheet did the visual work, and the native `<dialog>` gives non-modal showing and the back gesture for free. TanStack AI had nothing to say here either way: it ships no UI.

**Hard:** the conversation lives in `useChat` inside the per-thread chat component, not in a hook above the panel as in the reference. The sheet sits above that component (so "New chat" doesn't remount the dialog), so it can't see whether a reply is streaming or a walkthrough is open. The chat reports both up through an `onActivity` callback (streaming, and a `closeStage` function while a walkthrough is open). Also, crossing the 800px width moves the chat from the column to the sheet, which remounts `useChat`: the thread reloads from the server, and a reply streaming at that moment is cut off on the client. The reference keeps it, since its state is above both layouts.

## What I couldn't match, and why

- **Page validation and repair, the visual-turn guard, the shared page budget.** These are Nitrolus's own artifact runtime, and TanStack AI has nothing like them. My closest version asks the page model for one self-contained HTML page, extracts it, limits its size, and gives each page its own 180 s timeout. It serves the page with `CSP: sandbox allow-scripts; default-src 'none'` in a sandboxed iframe, with revisions and Download. I left out:
  - repair passes;
  - the playback timeline;
  - the theme switch;
  - turning reasoning off and retrying.
- **Answers checked against the question.** The reference's `verifiedHumanTools` checks that a picked id is one of the question's options. Here the server only checks the answer's shape (`outputSchema`).
- **`toModel`.** The reference sends the model a short string such as "Shown to the user: …". TanStack AI sends the tool's output as JSON, so the model gets the same data in a different wording.
- **Message box extras.** The reference also has dictation, pasted code snippets, drag and drop, and arrows and fades on an overflowing suggestion row. The spec doesn't ask for them, and I left them out.
- **The reference's dev inspector.** I left it out. TanStack AI has its own devtools packages, which I didn't add.
- **No offline demo model.** The reference falls back to a scripted model without a key. Here the server throws a clear error.
- **Persistence wiped on server edits.** Editing a `server/` file reloads its module in the dev server, and that clears the in-memory threads. The reference behaves the same way.

## What was tested, and what wasn't

**Tested:**

- `tsc --noEmit` passes, and `vite build` passes.
- The routes respond: the page, `GET` thread, upload (accepts a real PNG header, rejects a fake one) and file serving.
- **First real model call:** `POST` forcing `sample-rows` with an `@orders` mention. It produced two server tool calls, reasoning, a text reply and the suggestions event. The mention and the editor code reached the model. The stored thread holds neither the editor code nor the context prompt.
- **Second real model call:** `POST` forcing `ask-level`. The run paused with a `client_tool_execution` interrupt, sent no suggestions, and stored the pending question.
- The walkthrough tool, called directly without a model: it accepts a correct walkthrough, rejects bad line ranges, and rejects a last step whose row count doesn't match the real PGlite result. The card and the player render (with `react-dom/server`).
- The thread renders correctly (with `react-dom/server`) from the recorded stream of the first call, and from a synthetic thread. The synthetic thread had a retried failure, a lookup hidden by a later page card, a page card, a pending question and an image.

**Tested later, in a browser with a stand-in model:** edit in place, loading a chat after a reload or a lesson switch, and the chat history.

**Not tested (two-model-call limit, no browser):**

- Answering a question and the resume that follows;
- a walkthrough written by the model, and the player and stage in a live browser;
- page generation with the page model;
- an image turn through the model;
- the composer menus in a live browser.

These paths use documented TanStack AI APIs (`addToolResult`, `persistence: true`, `wrapFetch`, `setMessages`), but I haven't run them end to end.

## Hard or surprising

- **Middleware message edits are stored.** Changing `messages` in `onConfig` (to add the editor code to the latest user message) is saved by `withPersistence`. The editor code would have been stored and would show in the user's bubble after a reload. I moved the page context into a second system prompt passed to `chat()`, which isn't stored. For images, I rewrite our file URLs into data URLs in a `wrapFetch`, which only touches the provider request. Without that, the stored thread would hold the base64 data.
- **Custom events from `onFinish` are dropped.** Events emitted with `ctx.emitCustomEvent` in `onFinish` aren't sent: the engine only drains them around `onConfig`, `onStart` and tool phases. To put the suggestions after the reply, I wrap the stream and add a CUSTOM chunk just before the final `RUN_FINISHED`. The wrapper skips it when the outcome is an interrupt.
- **One reply is several assistant messages.** Each model call gets its own message id, and its own `RUN_FINISHED` mid-stream. The reference folds a reply's steps into one line, so the thread merges consecutive assistant messages before rendering.
- **Hand-built cards for answers.** A question's answer is a tool result added on the client (`addToolResult`). The client then resumes the paused run through the interrupt manager. This works well, but every card, label and "is a question pending" check is mine. The stack has no UI components or per-tool UI metadata like Nitrolus's `ui`, `labels`, `lookup` or `command`. That's why `shared/catalog.ts` exists.
- **Install friction:**
  - `@openrouter/sdk` has a build script that pnpm refuses by default. `allowBuilds` in `pnpm-workspace.yaml` settles it.
  - `@tanstack/ai-persistence` lists `vitest` as an optional peer.
- **Docs ahead of the allowed versions.** The docs at HEAD are four minor versions ahead of what the two-week rule allows, so reading them at the matching tag mattered.
