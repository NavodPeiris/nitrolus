# Complexity: SQL tutor on the Vercel AI SDK

Stack: `ai@7.0.162` (the same version as the reference), `@ai-sdk/react@4.0.166`
and `@openrouter/ai-sdk-provider@3.1.0`. Other libraries, the same ones the
reference uses: React 19, zod 4, PGlite (in the shared `data.ts`),
`@tanstack/markdown@1.2.0` for markdown, and `@tanstack/highlight@1.2.12` for SQL
colouring. AI Elements is not used: its markup and look differ from the
reference's, and the goal was to match the reference pixel for pixel. All
versions are pinned exactly and were published at least two weeks ago
(`pnpm-workspace.yaml` sets `minimumReleaseAge: 20160`).

## Lines of code I wrote

These counts are from before chat history was added; `../COMPARISON.md` has
the totals with it.

How I counted: `wc -l` gives the total lines. Code lines leave out blank
lines and lines that are only comments (lines starting with `//`, `/*` or
`*`). Not counted, because they are shared and copied unchanged:
`server/data.ts`, `server/learners.ts`, `src/styles.css` and `src/app.css`.
`src/App.tsx` is the reference's `App` component, adapted (the editor's code
as a prop, and a small media-query hook of its own), so it is listed
separately.

| File | Lines | Code lines | What |
| --- | ---: | ---: | --- |
| `server/chat.ts` | 292 | 244 | Endpoint: turn, history, new chat, uploads, page context, page state, forced tools, answer checks, suggestions, persistence |
| `server/tools.ts` | 325 | 288 | 21 tools (descriptions copied from the reference), answer checking, walkthrough checks including the PGlite run |
| `server/pages.ts` | 218 | 182 | Page generation for `/artifact`, checks and one repair, per-reply budget, store, routes |
| `server/schemas.ts` | 169 | 140 | Card, question and walkthrough schemas and the walkthrough checks (Nitrolus built-ins, rewritten) |
| `server/http.ts` | 48 | 40 | Node ↔ Fetch adapter for the Vite middleware |
| `server/model.ts` | 14 | 8 | OpenRouter models |
| `shared/tools.ts` | 220 | 184 | Per-tool UI table (kind, card, labels, command), commands, mentions, types |
| `src/chat/Thread.tsx` | 436 | 397 | Messages, steps grouping, rule for when a lookup becomes a card, cards, questions, scrolling |
| `src/chat/Composer.tsx` | 334 | 314 | Message box, `/` and `@` menus, chips, images, suggestions, auto-grow |
| `src/chat/questions.tsx` | 316 | 293 | Option list, quiz flow, single, multi and text questions |
| `src/chat/cards.tsx` | 264 | 239 | Table, plan, link list, stats, chart (SVG), code diff |
| `src/chat/Panel.tsx` | 310 | 279 | `useChat`, a `Chat` per lesson, transport, header, empty state, sending, the side stage and fullscreen, column or sheet, launcher |
| `src/chat/Walkthrough.tsx` | 206 | 186 | Walkthrough player (code, steps, note, table, Back/Next, arrow keys), stage card, step on screen as page state |
| `src/chat/Sheet.tsx` | 147 | 122 | Phone bottom sheet (`<dialog>`, drag handle, snap heights, Escape/back, opens on a turn) and the launcher |
| `src/chat/Artifact.tsx` | 119 | 110 | Page card, modal dialog, sandboxed viewer with revisions |
| `src/chat/icons.tsx` | 100 | 95 | Icon set and avatar |
| `src/chat/steps.tsx` | 95 | 82 | Status line, steps group, thinking line, typing dots |
| `src/chat/spotlight.tsx` | 78 | 63 | Pointer glow on cards |
| `src/chat/Markdown.tsx` | 38 | 31 | Markdown with SQL highlighting |
| `src/main.tsx` | 11 | 10 | Entry |
| `vite.config.ts` | 30 | 24 | Dev server routes |
| **Total I wrote** | **3,770** | **3,331** | |
| `src/App.tsx` (shared page, adapted) | 51 | 43 | |

The reference counted the same way (its `server/chat.ts`, `tools.ts`,
`walkthroughs.ts`, `model.ts`, `src/App.tsx`, `main.tsx` and `vite.config.ts`,
without the generated `tools.gen.ts` or the demo model) comes to **672 lines,
531 code lines**, and that includes its whole `App.tsx`. About 2,175 of my code
lines are UI. About 900 are server code, and roughly 290 of those are the
tool descriptions and logic, which both apps have.

## What the stack gave me and what I built

| Feature (from SPEC.md) | AI SDK gave | Built by hand |
| --- | --- | --- |
| Streaming text, reasoning, tool calls to the client | `streamText`, `toUIMessageStream`, `createUIMessageStream(Response)`, the UI message stream protocol, and `useChat` message parts with tool states | — |
| Multi-step tool loop | `stopWhen: stepCountIs(10)` | — |
| Forcing a tool (tiles, `/` commands, chips) | `prepareStep` returning `toolChoice` / `activeTools` | The rule "forced tool on step 0, or a question first" (from the reference), and passing `toolChoice` in the request body |
| Question cards that pause the turn | Tools without `execute`, `addToolOutput`, `sendAutomaticallyWhen`, `lastAssistantMessageIsCompleteWithToolCalls` | All five card UIs; a send condition limited to question tools; merging answers into the stored reply on the server and checking them against the options offered |
| Suggestions after each reply | Data parts (`data-suggestion`) | Writing the part before `finish` (reading the stream by hand with `sendFinish: false`); the chip row |
| `@` mentions on the message | Message `metadata`, `validateUIMessages({ metadataSchema })` | The `@` menu and chips; the `<attached_items>` note for the model |
| Editor code and lesson context | Custom request body (`prepareSendMessagesRequest`) | zod check of `lessonId` → title; `<page_state>` block put at the start of the latest user message, not stored |
| Threads per lesson, on the server | Persistence pattern: `originalMessages`, `onEnd`, `createIdGenerator`, sending only the last message, `validateUIMessages` | In-memory store; edit in place (truncate on a repeated id); history load; listing and deleting chats, and the history panel; one `Chat` instance per conversation on the client |
| Image attachments | File UI parts; `convertToModelMessages` turns data URLs into model file parts | Upload route, MIME and magic-byte checks, ownership check at turn time, rewriting the file URL to bytes for the model |
| Edit last message in place | `sendMessage({ text, messageId })` | Edit box UI; server-side truncation |
| Stop | `stop()` aborts the fetch; `abortSignal` on `streamText` | Wiring `res.close` to an `AbortSignal` in the Node adapter |
| Typed tools | `tool()`, `InferUITools`, `toModelOutput` | `toModelOutput` for the questions (answers as labels) and the lookups |
| Steps line (latest step, +N, expand), lookup-only-final-card rule, failed retries hidden | — | All of it |
| Panel chrome: header, fullscreen, empty state with tiles, thinking line, typing dots, scroll-to-latest, copy buttons | — | All of it |
| Markdown with SQL highlighting | — | Wrapper over `@tanstack/markdown` + `@tanstack/highlight` |
| Result cards (table, diff, chart, plan, links, stats) and their schemas | — | All of it (the schemas are Nitrolus built-ins) |
| Code walkthroughs (`code-walkthrough`) | `tool()` with the schema as `inputSchema`; a tool result that tells the model what to fix, so the tool loop retries | Schema and checks (line ranges, one value per column), the PGlite check of the last step, the stage card, the player, opening it beside the thread (the chat goes fullscreen, the thread narrows), Escape handling, and sending the step on screen as page state |
| Pages (`create-artifact`, `revise-artifact`) | `generateText` | Prompt, HTML extraction, checks, repair round, per-reply limits, store, CSP route, card, dialog, sandboxed viewer, revisions |
| Dark and light themes | — | Come from the copied stylesheet |
| Open/close chat, launcher, phone bottom sheet | — | All of it (the `.nl-sheet*` CSS is copied) |

## What I couldn't match, and why

- **Code walkthroughs match the reference.** They have the same schema,
  the same checks, the same PGlite check of the last step, and the same
  player markup on the copied CSS. They also send the step on screen to the
  model. (The copied `.nl-walkthrough` rule's `container-type: inline-size`
  used to shrink the player to almost nothing in the shell's flex row, and
  my stage passed an inline `flex: 1`. The reference's stylesheet now sets
  `flex: 1` on `.nl-stage-walkthrough`, so the copy fixes it.)
- **`/artifact` pages are plain generated HTML.** The reference uses
  Nitrolus's scene kit and data pack in a viewer shell with a timeline and a
  theme switch. Its generation
  pipeline also validates, repairs, falls back to simpler pages, and shares
  a model-call budget and deadline across the reply. Mine asks the page
  model for one self-contained HTML file with the lesson data inlined. It checks the file: complete document, no external
  resources or storage, and every inline script compiled with `new Function`
  to catch syntax errors without running it. It asks for one repair, then
  shows the page in an `allow-scripts` iframe under a strict CSP. It runs one
  new page per reply and stops after two failures. The timeline, theme
  switch, simpler-page fallback, page budget and deadline are left out.
- **No demo model.** Without `OPENROUTER_API_KEY` the reference answers with
  a scripted model. Mine shows an error.
- **Typing while a question is open.** The reference keeps the message box
  on and refuses the send on the server. Mine also refuses on the server
  (409), and it disables the box until the question is answered.
- **Not in the spec, left out:** voice input, pasted-snippet cards, the
  request inspector, the outputs panel, resuming a stream after
  a reload, and re-checking an image's bytes when a turn uses it (it is
  checked at upload; the turn only checks that it exists and belongs to the
  user).
- **Tool error text.** The model gets the real error, as in the reference.
  The client gets the error message as the part's `errorText`, but the UI
  shows only the tool's failed label, so the user doesn't see it.

## What was hard or surprising

- **`toUIMessageStreamResponse` is deprecated in 7.0.162.** The docs now use
  the standalone `toUIMessageStream({ stream: result.stream })` with
  `createUIMessageStreamResponse`. To put the suggestions data part *before*
  the `finish` chunk, `writer.merge` isn't enough (it races with later
  writes). I read the stream myself with `sendFinish: false`, wrote the data
  part, then wrote `finish`. The server also has to know whether the reply
  ended on an open question (`finishReason === 'tool-calls'`), so it doesn't
  offer suggestions then.
- **`lastAssistantMessageIsCompleteWithToolCalls` is broader than "the user
  answered".** It is also true when the last step had only server tools,
  for example when the step limit is hit. It needed a wrapper that also
  requires a question tool in the last step.
- **Server-side history with "send only the last message" puts a lot on the
  app.** Answers arrive as the whole assistant message from the client.
  Taking only the open questions' outputs from it, checking each one
  against the options that question offered, and refusing everything else
  is code I had to write and think about. The same goes for edit (truncate
  when an id repeats) and for the 409 rules.
- **Generic tool rendering against typed parts.** `InferUITools` produces
  a union of 21 typed part types. Drawing them all from one metadata table
  (labels, card kind, lookup flag) meant casting to a loose tool-part
  shape. The UI carries no per-tool types.
- **Sharing a `toModelOutput` helper across tools broke `tool()`'s overload
  inference** (TypeScript fell through to the "no execute" overload). It
  works when inlined per tool.
- **Tool context.** v7 has `toolsContext` and per-tool `contextSchema`.
  Giving all 21 tools the user and lesson that way is a 21-entry map, so I
  build the tools per request in a closure (`makeTools(ctx)`).
- **The side stage is app state.** In the reference, opening a walkthrough
  beside the thread is `assistant.stage`. Here it is my own code: the open
  walkthrough, the "opening it maximized the chat" flag, Escape that closes
  the stage first and then leaves fullscreen, a React context so the
  thread's cards can open it, and a mutable ref that holds the step on
  screen until the next request picks it up.
- **No UI layer.** Almost everything a user sees (the steps line, the rule
  for when a lookup becomes a card, question cards, the composer menus, the
  cards, the walkthrough player, the page dialog) is hand-written. That is about two thirds of the
  code, and it is where the Nitrolus reference saves the most.

## Open/close chat and the phone bottom sheet

Added after the first version, to match the reference's `AssistantSheet` and
`AssistantLauncher`. About **207 lines** (≈177 code lines): `Sheet.tsx` is
new (147), `Panel.tsx` grew by 50, `App.tsx` by 9 and `Thread.tsx` by 3
(Escape in the edit box now calls `preventDefault`, so it doesn't also close
the sheet); `Walkthrough.tsx` lost 2. `styles.css` and `app.css` are again
the reference's files, byte for byte.

- The page keeps `open` above the keyed `Tutor`, and reads the phone query
  with `useSyncExternalStore` (seven lines in place of Nitrolus's
  `useMediaQuery`). On a wide screen the column gets `hidden` and the
  launcher shows; on a phone `Tutor` wraps the same panel in the sheet.
- The AI SDK made one part easy: the conversation lives in the `Chat`
  instance, outside React, so hiding the panel never stops a reply, and the
  launcher's dot is just `status`.
- The rest is plain React and DOM work the SDK has no opinion on: the
  native `<dialog>` with `show()`, mounting on first open, pointer capture
  for the drag, snap heights, step-on-click, opening on a rising edge
  of `status`, and moving focus to the corner button when the sheet closes
  with focus inside (checked in the effect that closes the dialog, once the
  button has rendered). The walkthrough rule needed a `mobile` flag in my stage
  handle (take the thread's place, don't maximize) and a `data-mobile` on
  the thread so the copied CSS hides it.
- One trap: React passes a nested `<dialog>`'s `cancel` event up to the
  sheet's `onCancel`, so the page dialog's Escape would have closed the
  sheet too (and `preventDefault` there would have kept the page dialog
  open). The sheet ignores `cancel` events that aren't its own.
- Checked with `tsc --noEmit` and `vite build` only; not run in a browser.

## How it was checked

- `npx tsc --noEmit` passes, and `pnpm build` passes.
- Three real model calls (free models):
  1. "Run my query", forced to `run-query`, with an `@orders` mention. The
     stream had reasoning, the tool call, a PGlite result table, text, then
     `data-suggestion`, then `finish`. The thread was stored.
  2. "Quiz me", forced to `quiz`. The reply paused on the quiz call
     (`finishReason: tool-calls`) and sent no suggestions.
  3. After the walkthrough change: "Walk me through it", forced to
     `code-walkthrough`. The walkthrough passed the server checks and showed
     as a "Walkthrough · title" card. Opening it put the chat in fullscreen
     with the player beside the thread, and the arrow keys moved between
     steps. The next request's body carried the step on screen (it was
     captured in the browser, so no model call was made).
- Walkthrough checks, run offline on PGlite: a valid walkthrough passes.
  These are each sent back with a message telling the model what to fix:
  - the last step has the wrong number of rows;
  - a line range falls outside the code;
  - the last step has the wrong columns;
  - the query fails in PostgreSQL.
- Without a model:
  - The answer path, run offline on the stored quiz message: answer check,
    then `validateUIMessages`, then `convertToModelMessages` with
    `toModelOutput` (the answers reach the model as labels).
  - Bad answers and new messages while a question is open both get 409.
  - Upload checks: a fake PNG is refused, a real header is accepted.
  - Unknown attachments are refused.
  - Edit in place truncates the thread.
- Headless Chrome with an invalid model id, so nothing is generated:
  - Empty state, `/` menu (14 commands), `@` menu (2 tables).
  - A thread with steps line, card and suggestions; a quiz card waiting
    for its answer.
  - The error notice after a failed reply.
- **Not run live** (to keep model calls few): continuing a turn
  after a real answer, generating an `/artifact` page, and sending an image to the model.
