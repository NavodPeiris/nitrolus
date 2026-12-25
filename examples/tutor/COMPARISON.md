# The SQL tutor in five stacks: what it took

The same app, specified in [SPEC.md](SPEC.md), built with Nitrolus and
rebuilt with Mastra, CopilotKit, the Vercel AI SDK and TanStack AI. Each
rebuild was done from that stack's own docs, without importing any Nitrolus
code. The lesson data, the PGlite query runner, the page around the chat
and the stylesheet were shared and copied unchanged, so the comparison is
about the agent, the tools, the stream and the chat UI. The chat that opens
and closes, the phone sheet and the chat history came later, in all five.
So did the split
into a `client/` (React and Vite, port 5734) and a `server/` (Express, port
3000), each with its own `package.json`; every server's routes are written
on `app` in `server/src/index.ts`.

## The numbers

Counted with one script for all five: non-blank, non-comment lines of
`.ts`, `.tsx`, `.js`, `.mjs` and `.css` the app wrote itself. Shared copies,
`node_modules`, build output, generated files and demo models are left out;
CSS counts only lines that aren't in the shared stylesheet or the page's
CSS. Client is everything in `client/`, its Vite config included; Server is
everything in `server/`, including the files there that the client imports
too (the rebuilds' tool display tables and schemas). Dependencies and
installed packages count the client and the server together, each package
once; every server now runs on Express, which adds about 65 installed
packages to each app. The client bundle is the gzip size of every JS, CSS
and HTML file `vite build` writes, as Vite reports it.

| | Nitrolus | Mastra | CopilotKit | AI SDK | TanStack AI |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Lines of code** | **617** | 3,303 | 3,339 | 3,613 | 3,299 |
| vs Nitrolus | 1× | 5.4× | 5.4× | 5.9× | 5.3× |
| Client | 146 | 2,246 | 2,700 | 2,450 | 2,312 |
| Server | 471 | 1,057 | 639 | 1,163 | 987 |
| Files | 9 | 26 | 26 | 27 | 24 |
| Direct dependencies | 17 | 22 | 19 | 18 | 19 |
| Installed packages | 116 | 477 | 765 | 134 | 121 |
| Client bundle (gzip) | 174 KB | 155 KB | 3,799 KB | 150 KB | 189 KB |

Counted in December 2026, with chat history in all five. Before it, in
November, Nitrolus took 610 lines and the rebuilds 3,095 to 3,406 (5.1 to 5.6
times as many). At first the Nitrolus app wrote its own history too, and took
801 lines; that code then moved into the library, where any app turns it on
with one option. The library's own code isn't counted here, for any stack.

Each app except CopilotKit builds into one script and one stylesheet, so
the page loads all of it. CopilotKit splits its bundle: the page loads about
810 KB up front, and the rest (a syntax highlighter's languages and
engine, KaTeX and more) loads only when it's needed.

The biggest part of Nitrolus's 617 lines is the 21 tool definitions (289 in
`server/src/assistant/tools.ts`), which every stack needs in some form. The
chat itself is about 130 lines of server code (78 in `assistant/chat.ts`, 49
of Express routes in `index.ts`) and 113 of client code in `App.tsx`, which
includes opening and closing the chat and the phone sheet. Chat history is one
option there and two of the routes.

## Where the other stacks' code went

Every rebuild spent between two thirds and four fifths of its code on the
client, nearly all of it chat UI. None of
the four ships chat components that produce this experience, and none lets
a tool carry how it shows (its labels, whether it's a line or a card, its
`/` command, its icon), so each wrote a table for that next to the tools.

Built by hand in every rebuild, and included with Nitrolus:

- **The thread:** user bubbles with edit-and-resend, markdown replies with
  SQL highlighting, the steps line that folds tool calls and reasoning into
  "latest step +N", and the rule that only final results show as cards.
- **Question cards** that pause the turn (pick one, pick several, a written
  answer, a quiz in steps), how an answer continues the turn, and checking
  answers on the server.
- **The message box:** `/` commands with icons and hints, forcing a tool,
  `@` items as chips that reach the model, image upload with checks,
  suggestion chips, Stop.
- **The server around the model:** checking the page context each turn,
  sending the editor's code without storing it, the mentions note, forcing
  a tool on the first step only, suggestions after the reply, and per-lesson
  threads with edit.
- **Code walkthroughs**, as AB has them: the schema and its checks, the
  card, the player beside the thread, or in its place on a phone (code
  with the running lines lit,
  steps, the result after each step, arrow keys) and the step on screen
  going back to the model. Nitrolus ships these as `walkthroughTool()`; the
  tutor adds about 30 lines for its PostgreSQL check. Each rebuild wrote about 300.
- **Pages:** generation, a sandboxed viewer, the card that opens it in a
  dialog, and revisions.
- **A chat that opens and closes, and a phone sheet:** the launcher, the
  close button, the open state kept by the page, and below 800px a bottom
  sheet (a non-modal dialog, a drag handle between two heights, opening when
  a turn starts, Escape and back closing a walkthrough first) where a
  walkthrough plays in the thread's place. Nitrolus ships it as
  `AssistantSheet` and `AssistantLauncher`; the tutor adds about 20 lines.
  Each rebuild wrote 160 to 180.
- **Chat history:** the panel of past chats, reopening one, deleting one after
  a confirmation, and the endpoints behind it. Nitrolus ships it as
  `useAssistant({ history: 'page' })` and `createChat`'s `threads` and
  `deleteThread`. Each rebuild took 190 to 230 lines, with a panel copied from
  the Nitrolus app's first version.

Stack-specific friction the rebuilds reported:

- **Mastra:** tools have no display metadata; no client helper to resume a
  suspended tool after the user answers; the ready-made chat route passes
  the request body into the agent's options, so it needed its own route;
  threads are kept in memory, so every server restart loses them. Its memory
  can list and delete threads, so history needed the least server code.
- **CopilotKit:** `CopilotChat` can't produce this markup, so the panel is
  headless (about 2,600 lines); the built-in agent's classic mode couldn't
  give per-turn prompts or a first-step-only forced tool, so it uses factory
  mode and writes the model call itself; suggestions can only be static
  client config; 765 packages and a 3.8 MB gzipped client; telemetry on by
  default; the in-memory runner can't delete one thread, and its replay also
  brings back the turns an edit replaced.
- **AI SDK** (the layer Nitrolus builds on): everything above by hand;
  keeping history on the server while the client sends only the last
  message; the helper that continues after an answer also fires after
  server tools, so it needed a wrapper.
- **TanStack AI:** its persistence stores whatever middleware puts in the
  messages, so the editor's code had to be routed around it; events from
  `onFinish` don't reach the client, so suggestions are spliced into the
  stream; one reply arrives as several assistant messages that the thread
  has to merge; the conversation lives in the chat component, so crossing
  the phone width remounts it and cuts off a reply that's streaming; its in-memory
  message store can't list or delete threads, so the app has its own.
- **The sheet, in all four:** each first wrote the bug the reference had
  too (React passes a nested dialog's `cancel` up to the sheet, so Escape on
  a page dialog closed the sheet as well); all five now guard against it.

## What only the Nitrolus version has

- **Pages that are checked and repaired**, with the scene kit for animated
  explainers, one page budget and deadline per reply, and one visual answer
  per question. The rebuilds ask the model for one HTML page and show it.
- **Walkthroughs that can't loop or make things up**: tries are capped per
  reply, a try that was sent back shows as failed on the steps line, and the
  tool's description carries the real lesson tables and the join key. These
  came after the rebuilds: theirs retry without a limit, and their
  descriptions name the tables without their columns or rows.
- **An offline demo model** (Mastra's rebuild added one too).
- **The assistant inspector** for development, with a Trace tab showing
  each stage's timing, tokens, cache hits and cost, and a Replay tab that
  plays a recorded chat again. The rebuilds leave it out on purpose: it's a
  tool for developers, not part of the app being compared.
- **Recorded turns**: the server records each turn
  (`GET /api/chat/recordings`), and a recording can be replayed against
  the tools as an eval with `nitrolus eval`.

## How sure these results are

- Every app typechecks and builds. After the move to Express, each server
  was typechecked again, started, and its routes called; Nitrolus and
  Mastra also streamed a turn from their demo models. The open/close chat
  and the phone sheet have tests in Nitrolus but haven't been tried in a
  browser in any of the five. Chat history was tried in a desktop browser in
  all five: the four rebuilds ran one script with a stand-in model that lists,
  reopens, continues, edits, deletes and reloads chats; the Nitrolus one ran a
  similar script with its demo model, and at phone size too. How far each was tested with a real
  model varies: each rebuild made one or two real turns (a query, a quiz or
  a forced tool), the Mastra and CopilotKit rebuilds clicked through most
  paths in a browser against a stub model, the AI SDK rebuild checked
  screens in headless Chrome, and the TanStack AI rebuild checked its thread
  by rendering it offline. See each folder's `COMPLEXITY.md`.
- All five check only the last step of a walkthrough against the real
  result; a free model made up rows in earlier steps in one test run.
- Those real turns used the free Nemotron models. All five now default to
  `deepseek/deepseek-v4.1-flash-1017` for the chat and pages. The Nitrolus
  version has since made real turns with it (to measure its engines and the
  prompt cache); the four rebuilds haven't been tried with it yet.
- Lines of code is a proxy for effort, not a measure of it. The rebuilds
  also had the reference to copy markup and behaviour from, and its
  stylesheet for free; starting from nothing would take more.
