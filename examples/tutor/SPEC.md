# SQL tutor: one app, five stacks

The same agentic app built five times, to compare how much work each stack
takes. `nitrolus/` is the reference. The others rebuild it as closely as
they can, with each framework's own primitives:

| Folder | Stack |
| --- | --- |
| `nitrolus/` | Nitrolus (reference) |
| `mastra/` | Mastra (agent + server) with a React client |
| `copilotkit/` | CopilotKit |
| `ai-sdk/` | Vercel AI SDK (`ai`, `@ai-sdk/react`) |
| `tanstack-ai/` | TanStack AI |

Each one is an Express API in `server/` (port 3000) and a React app in
`client/` (port 5734), so run one at a time. To see the target:
`cd nitrolus/server && pnpm dev`, then `cd nitrolus/client && pnpm dev` in a
second terminal, and open http://localhost:5734.

## Rules for a fair comparison

- **Shared, copied unchanged** (not counted as framework work):
  - the lesson domain: `nitrolus/server/data.ts` (tables, PGlite `runQuery`,
    lessons, reading list) and `nitrolus/server/learners.ts`;
  - the page around the chat: the lesson nav, title and editor in
    `nitrolus/src/App.tsx` (the `App` component), and `nitrolus/src/app.css`;
  - the look: `nitrolus/../../src/ui/styles.css` (Nitrolus's stylesheet), as a
    design asset, so the UI can match pixel for pixel by producing the same
    markup and class names. Copy it; don't import it from the package.
- **Not allowed**: importing any `nitrolus` package code (runtime, UI, server,
  types). Everything agent-, tool-, stream- and UI-related is written with the
  stack being compared, plus ordinary libraries (React, zod, a markdown or
  highlighting library, PGlite). Name any extra library in the report.
- Same model setup: OpenRouter through `OPENROUTER_API_KEY` and
  `OPENROUTER_MODEL` from `.env` (default
  `deepseek/deepseek-v4.1-flash-1017`) for the chat and pages. Copy `nitrolus/.env`.
- Pin dependency versions exactly, each at least two weeks old.

## What to build

### The panel (right side of the page)

- **Header:** a round violet "spark" avatar beside "SQL tutor"; buttons for
  chat history, new chat and fullscreen. Fullscreen covers the whole viewport, with the
  thread centred at 48rem.
- **Empty state:** a large avatar with a glow behind it, "Stuck on a query?",
  "I can see your editor.", and four tiles with icons, each sending its label
  and forcing its tool: Run my query (`run-query`), Walk me through it
  (`code-walkthrough`), Quiz me (`quiz`), Show the tables (`sample-rows`).
- **Thread:**
  - user messages as lit bubbles at the right, with copy, and edit on the
    latest (edit resends it in place);
  - assistant replies as markdown (tables, code with SQL highlighting,
    lists), with copy; typing dots while streaming;
  - a "Thinking..." line while waiting, or while a reasoning model thinks;
  - tool calls folded into one **steps line**: the latest step's label with
    "+N" and a chevron that expands every step. Each tool has a pending,
    done and failed label (see the tools). Reasoning is a step too
    ("Thinking..." then "Thought it through");
  - cards after the steps line for finished card tools. **Only final
    results show as cards**: a lookup (`sample-rows`, `run-query`) stays a
    line while the reply streams, and whenever a later call in the reply
    shows another tool's card or asks a question; two calls of one lookup
    both show;
  - question cards (A/B/C options, multi-pick, text answer, quiz steps)
    that pause the turn until answered; the answer continues the turn;
  - a "scroll to latest" button after scrolling up.
- **Message box:** a rounded box with a glowing ring; the hint "Ask · / commands · @ add";
  - `/` opens a menu of commands, each with an icon in its own colour, its
    name and its hint (see the tools); picking one forces that tool;
  - `@` offers the two lesson tables (`orders table`, `customers table`);
    picked items show as chips on the sent message, and the server tells the
    model which items the message is about;
  - attach an image: it's uploaded, checked (type and first bytes) and sent
    to the model; it shows in the sent message;
  - suggestion chips above the box after each reply: Run my query,
    Walk me through it, Quiz me, Show the tables (each forcing its tool),
    Explain my query (plain text);
  - Send (a violet key) and Stop while streaming.
- Each lesson keeps its own conversation; switching lessons switches chats.
- **Chat history:** a clock button in the header lists the lesson's past
  chats, newest first, titled by their first message. A chat can be reopened
  and continued, or deleted after a confirmation. New chat keeps the old one.
- **Code walkthroughs** (`code-walkthrough`) are not pages: the chat model
  writes a structured walkthrough (title, language, code, 2 to 8 steps, each
  with the lines it runs, a label, a note, and the data after it with the
  changed rows highlighted). The server checks it (line ranges, one value
  per column) and runs the SQL on PGlite: the last step must match the real
  result, or it goes back to the model to fix. It shows as a card
  ("Walkthrough · title", "N steps") that opens a player **beside the
  thread** (the chat goes wide): the code with the running lines lit, the
  steps to jump between, the note, the result table, Back/Next and arrow
  keys. The step on screen goes to the model with the next message.
- **Pages** (`create-artifact`, `revise-artifact`) show as a lit card
  ("Interactive artifact · Revision N") that opens the page in a modal
  dialog, in a sandboxed iframe.
- Dark and light themes follow the system, as in the reference.
- **Not needed:** the reference's developer inspector (`AssistantInspector`).

### The server

- One chat endpoint; a stub user (`demo-user`).
- The page context (`{ lessonId }`) is validated and resolved to the lesson
  title on every turn.
- The editor's code goes to the model with each turn (not stored).
- The `@` items go to the model with the latest message.
- The system prompt and its rules: copy them from `nitrolus/server/chat.ts`
  (including the learner summary from `learners.ts`).
- Suggestions after each reply (above).
- Threads persist for the server's life, in memory: many per lesson, with a
  list and a delete for the history.
- Uploads: images only, checked, stored in memory, served back.

### The tools (21)

Same names and behaviour as `nitrolus/server/tools.ts` and
`nitrolus/server/walkthroughs.ts`; read them. In short:

| Tool | Kind | `/` command |
| --- | --- | --- |
| `ask-level` | question: pick one | `/level` Check how much SQL I know |
| `quiz` | question: several steps | `/quiz` Quiz me on this lesson |
| `single-choice-question`, `multi-choice-question`, `text-input-question` | questions any turn can ask | |
| `sample-rows` | lookup, table card | `/rows` Show the rows of a lesson table |
| `run-query` | lookup, table card, real PGlite | `/run` Run the query in my editor |
| `fix-query` | before/after diff card, runs the fix first | `/fix` Fix my query |
| `chart-query` | bar/line chart card | `/chart` Chart a query result |
| `read-lesson` | line only | |
| `query-order` | checklist card | `/order` How the database runs my query |
| `find-reading` | link list card | `/docs` Find something to read on this |
| `code-walkthrough` | structured walkthrough, played beside the thread | `/walkthrough` Watch my query run step by step |
| `create-artifact`, `revise-artifact` | page | `/artifact` Make an interactive page |
| `remember-goal`, `remember-level`, `save-note`, `complete-lesson` | lines only | `/note`, `/complete` |
| `study-plan` | checklist card | `/plan` Build me a study plan |
| `show-progress` | stats card | `/progress` Show my progress |

Pages: the reference validates generated HTML, repairs it, and plays
walkthroughs with Nitrolus's scene kit. Build the closest version your stack
allows (e.g. ask the model for a self-contained HTML page and show it in a
sandboxed iframe) and say what you left out.

## What to hand in (in your folder)

- The working app: `pnpm install && pnpm dev` on your port.
- `README.md`: how to run it.
- `COMPLEXITY.md`:
  - lines of code you wrote, by file, excluding the shared files (and say how
    you counted);
  - what the stack gave you, and what you built by hand (a table against the
    feature list above);
  - what you couldn't match, and why;
  - anything that was hard or surprising.
