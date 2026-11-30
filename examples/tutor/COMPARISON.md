# The SQL tutor in five stacks: what it took

The same app, specified in [SPEC.md](SPEC.md), built with Nitrolus and
rebuilt with Mastra, CopilotKit, the Vercel AI SDK and TanStack AI. Each
rebuild was done from that stack's own docs, without importing any Nitrolus
code. The lesson data, the PGlite query runner, the page around the chat
and the stylesheet were shared and copied unchanged, so the comparison is
about the agent, the tools, the stream and the chat UI. The chat that opens
and closes and the phone sheet came later, in all five.

## The numbers

Counted with one script for all five: non-blank, non-comment lines of
`.ts`, `.tsx`, `.js`, `.mjs` and `.css` the app wrote itself. Shared copies,
`node_modules`, build output, generated files and demo models are left out;
CSS counts only lines that aren't in the shared stylesheet or the page's
CSS. (Bundle sizes
were measured before code walkthroughs and the phone sheet were added.)

| | Nitrolus | Mastra | CopilotKit | AI SDK | TanStack AI |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Lines of code** | **558** | 3,058 | 3,110 | 3,375 | 3,060 |
| vs Nitrolus | 1× | 5.5× | 5.6× | 6.0× | 5.5× |
| Client | 122 | 2,344 | 2,503 | 2,266 | 2,139 |
| Server | 407 | 704 | 537 | 1,085 | 879 |
| Files | 7 | 21 | 21 | 22 | 19 |
| Direct dependencies | 14 | 20 | 16 | 15 | 16 |
| Installed packages | 50 | 429 | 763 | 53 | 44 |
| Client bundle (gzip) | 160 KB | 144 KB | 3,702 KB | 139 KB | 152 KB |

Most of Nitrolus's 558 lines are the 21 tool definitions (289 in
`server/tools.ts`), which every stack needs in some form. The chat itself is
about 70 lines of server setup and about 110 of client code, which includes
opening and closing the chat and the phone sheet.

## Where the other stacks' code went

Every rebuild spent about three quarters of its code on the chat UI. None of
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

Stack-specific friction the rebuilds reported:

- **Mastra:** tools have no display metadata; no client helper to resume a
  suspended tool after the user answers; the ready-made chat route passes
  the request body into the agent's options, so it needed its own route;
  threads are lost on every `mastra dev` restart.
- **CopilotKit:** `CopilotChat` can't produce this markup, so the panel is
  headless (about 2,300 lines); the built-in agent's classic mode couldn't
  give per-turn prompts or a first-step-only forced tool, so it uses factory
  mode and writes the model call itself; suggestions can only be static
  client config; 763 packages and a 3.7 MB gzipped client; telemetry on by
  default.
- **AI SDK** (the layer Nitrolus builds on): everything above by hand;
  keeping history on the server while the client sends only the last
  message; the helper that continues after an answer also fires after
  server tools, so it needed a wrapper.
- **TanStack AI:** its persistence stores whatever middleware puts in the
  messages, so the editor's code had to be routed around it; events from
  `onFinish` don't reach the client, so suggestions are spliced into the
  stream; one reply arrives as several assistant messages that the thread
  has to merge; the conversation lives in the chat component, so crossing
  the phone width remounts it and cuts off a reply that's streaming.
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
- **The assistant inspector** for development.

## How sure these results are

- Every app typechecks and builds. The open/close chat and the phone sheet
  have tests in Nitrolus but haven't been tried in a browser in any of the
  five. How far each was tested with a real
  model varies: each rebuild made one or two real turns (a query, a quiz or
  a forced tool), the Mastra and CopilotKit rebuilds clicked through most
  paths in a browser against a stub model, the AI SDK rebuild checked
  screens in headless Chrome, and the TanStack AI rebuild checked its thread
  by rendering it offline. See each folder's `COMPLEXITY.md`.
- All five check only the last step of a walkthrough against the real
  result; a free model made up rows in earlier steps in one test run.
- Those real turns used the free Nemotron models. All five now default to
  `deepseek/deepseek-v4.1-flash-1017` for the chat and pages, and haven't
  been tried with it yet.
- Lines of code is a proxy for effort, not a measure of it. The rebuilds
  also had the reference to copy markup and behaviour from, and its
  stylesheet for free; starting from nothing would take more.
