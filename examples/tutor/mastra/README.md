# SQL tutor with Mastra

The SQL tutor from `../SPEC.md`, built with Mastra: a Mastra agent and the
Mastra server (`mastra dev`), streamed to a React client through AI SDK UI
(`useChat`), as Mastra's own React + Vite guide does it.

```sh
pnpm install
pnpm dev        # http://localhost:5174 (Mastra server and Studio on http://localhost:4174)
```

`pnpm dev` runs two processes with `concurrently`: `mastra dev` (the agent,
memory and the app's routes under `/tutor`, port 4174) and `vite` (the
client, port 5174, which proxies `/tutor` to 4174). If you start it from an
AI agent's shell, unset `AI_AGENT` and `CLAUDECODE` first.

## Models

`.env` (copied from `../nitrolus/.env`) holds `OPENROUTER_API_KEY`.
`OPENROUTER_MODEL` picks the model for the chat and pages (default
`deepseek/deepseek-v4.1-flash-1017`).
Both go through Mastra's model router (`openrouter/<id>`), which reads the
key itself.

Without a key, or with `TUTOR_DEMO_MODEL=1`, a scripted demo model answers
(as the reference's does): try "show me rows", "run it", "quiz me", "check
my level", "pick one", "walk me through it", or the tiles.

## What to try

Type `/` for the tools, `@` to add a lesson table, or pick a tile. The tutor
sees your editor's code and the lesson you're on.

| Try | What happens |
| --- | --- |
| `/run`, "run my query" | Runs the editor's query on in-memory PostgreSQL (PGlite), read-only; a failing query shows "The query didn't run." and the model explains PostgreSQL's error |
| `/quiz`, `/level` | A question card; the run is suspended until you answer, then resumes in the same reply |
| `/walkthrough`, "walk me through it" | The chat model writes a structured walkthrough; the server checks it and runs the query on PGlite (the last step must match, or it goes back to the model). A "Walkthrough · title" card opens the player beside the thread (the chat goes wide): lit lines, steps, note, result table, Back/Next and arrow keys. The step on screen goes to the model with the next message |
| `/artifact` | A second Mastra agent writes a self-contained HTML page; the card opens it in a dialog, in a sandboxed iframe, with revisions and Download |
| `/fix`, `/chart`, `/order`, `/rows`, `/docs`, `/plan`, `/progress` | Their cards (diff, chart, checklist, table, links, plan, stats) |
| `/note`, `/complete`, "I want to get better at reports" | Lines only ("Saved ... to your notes", "Noted your goal.") |
| Attach an image | Uploaded to `/tutor/upload`, checked (type and first bytes), sent to the model |
| Edit your latest message | It's sent again in place: the old turn is dropped from Mastra memory first |
| New chat, switch lessons | Each lesson has its own Mastra memory thread (`demo-user:<lessonId>`) |

Mastra Studio at http://localhost:4174 shows the agents, their tools and
traces of each run.

## Files

| File | What it is |
| --- | --- |
| `src/mastra/index.ts` | The `Mastra` instance: agents, in-memory storage, server port and routes |
| `src/mastra/agent.ts` | The tutor `Agent`: per-turn instructions, tools, `Memory`, and a processor that adds the editor's code, `@` items and the walkthrough step on screen to the outbound prompt only |
| `src/mastra/tools.ts` | The tools (`createTool`): questions suspend the run and resume with the answer; `code-walkthrough` is checked against PGlite |
| `src/mastra/pages.ts` | The page-writer agent and the two page tools, pages kept in memory |
| `src/mastra/routes.ts` | `/tutor/chat` (validates the turn, runs `handleChatStream`, appends suggestions), history, new chat, uploads, pages |
| `src/mastra/context.ts` | The request context every turn carries |
| `src/mastra/demo-model.ts` | The stand-in model |
| `src/mastra/data.ts`, `learners.ts` | Shared with the reference, unchanged |
| `src/shared/tools-meta.ts` | How each tool shows: card or line, labels, `/` command |
| `src/shared/schemas.ts` | The cards' props (zod), used by tools and client |
| `src/chat/*` | The client: `useTutor` (around `useChat`), panel and stage, phone bottom sheet and launcher, thread, composer, cards, questions, walkthrough player, markdown, icons |
| `src/App.tsx` | The lesson page (shared) and the chat: a column beside the lesson (closable, reopened by a floating button), or a bottom sheet on a phone |
| `src/styles.css`, `src/app.css` | Nitrolus's stylesheet and the page's, copied unchanged |
