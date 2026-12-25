# SQL tutor with Mastra

The SQL tutor from `../SPEC.md`, built with Mastra: a Mastra agent, used as
a library from an Express server, streamed to a React client through AI SDK
UI (`useChat`), as Mastra's own React + Vite guide does it.

It's two separate packages: an Express API in `server/` and a React app
in `client/`. Run each in its own terminal:

```sh
cd server && pnpm install && pnpm dev   # the API on http://localhost:3000
cd client && pnpm install && pnpm dev   # the page on http://localhost:5734
```

The page calls `/tutor/...` on its own origin, and Vite forwards those
requests to the API (`server.proxy` in `client/vite.config.ts`; `API_URL`
points it elsewhere). In production, put both behind one origin the same
way: serve `client/dist` (`pnpm build`) and send `/tutor` to the server
(`pnpm start`). If you start the client's dev server from an AI agent's
shell, unset `AI_AGENT` and `CLAUDECODE` first.

## The server

[`server/src/index.ts`](server/src/index.ts) is the whole server, written like
any Express app: `const app: Express = express()`, one `app.get` or
`app.post` per route with a comment saying what it does, then
`app.listen`. Your own logging or database work goes inside a route,
before or after the handler it calls. The routes:

| Route | Handler | What it does |
| --- | --- | --- |
| `POST /tutor/chat` | `tutorApi.chat` | Validates the turn (a message, an edit, or a question's answer that resumes the suspended run), runs `handleChatStream` and streams the reply, then suggestions |
| `GET /tutor/history?threadId=` | `tutorApi.history` | A thread from Mastra memory, as AI SDK UI messages |
| `GET /tutor/threads?lessonId=` | `tutorApi.threads` | The learner's past chats on a lesson, for the history panel |
| `DELETE /tutor/threads?threadId=` | `tutorApi.deleteThread` | Deletes a past chat |
| `POST /tutor/upload` | `tutorApi.upload` | Attaches an image (form field `file`) |
| `GET /tutor/files/:id` | `tutorApi.file` | An attached image |
| `GET /tutor/pages/:id` | `tutorApi.pageInfo` | A page's name and revisions |
| `GET /tutor/pages/:id/:revision` | `tutorApi.pageContent` | A revision's HTML, under a strict CSP |

The handlers (`server/src/tutor/handlers.ts`) take a Fetch `Request` and
return a `Response`, and use the `Mastra` instance (`server/src/mastra/index.ts`)
directly: its agents, memory and tools. `serveFetch` (`server/src/http.ts`)
runs them on Express, streams the reply as it's written and aborts the
request's signal (which stops the agent) when the browser disconnects.
Don't put a body parser in front of them: they read the body themselves.

`pnpm studio` in `server/` runs `mastra dev`: Mastra Studio and Mastra's own
API on http://localhost:4174, for the same agents and tools. It's a separate
process with its own memory, so it doesn't see the app's threads.

## Models

`server/.env` (copied from `../nitrolus/server/.env`) holds `OPENROUTER_API_KEY`.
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
| New chat, switch lessons | Each chat is a Mastra memory thread, with its lesson in the metadata |
| Chat history (the clock in the header) | This lesson's past chats, to reopen or delete. They're in memory, so a restart clears them |

Mastra Studio (`pnpm studio` in `server/`, http://localhost:4174) shows the
agents and their tools, and you can chat with them there.

## Files

| File | What it is |
| --- | --- |
| `server/package.json` | The API's packages and scripts: `dev` (reloads on change), `start`, `studio` |
| `server/src/index.ts` | The Express server: every route, then `app.listen` |
| `server/src/config/env.ts` | Loads `server/.env` before the other modules read it |
| `server/src/http.ts` | `serveFetch`: runs a Fetch handler on Express |
| `server/src/tutor/handlers.ts` | The `/tutor` handlers: the chat turn (validates it, runs `handleChatStream`, appends suggestions), history, uploads, pages |
| `server/src/mastra/index.ts` | The `Mastra` instance: agents and in-memory storage |
| `server/src/mastra/agent.ts` | The tutor `Agent`: per-turn instructions, tools, `Memory`, and a processor that adds the editor's code, `@` items and the walkthrough step on screen to the outbound prompt only |
| `server/src/mastra/tools.ts` | The tools (`createTool`): questions suspend the run and resume with the answer; `code-walkthrough` is checked against PGlite |
| `server/src/mastra/pages.ts` | The page-writer agent and the two page tools, pages kept in memory |
| `server/src/mastra/context.ts` | The request context every turn carries |
| `server/src/llm/demo-model.ts` | The stand-in model |
| `server/src/data/lessons.ts`, `server/src/data/learners.ts` | Shared with the reference, unchanged |
| `server/src/shared/tools-meta.ts` | How each tool shows: card or line, labels, `/` command. The client imports it as `@shared/tools-meta` |
| `server/src/shared/schemas.ts` | The cards' props (zod), used by tools and client (`@shared/schemas`) |
| `client/package.json` | The page's packages and scripts: `dev`, `build` |
| `client/vite.config.ts` | The React app's build, the `@shared` alias, and forwarding `/tutor` to the server in development |
| `client/index.html`, `client/src/main.tsx` | The page's entry |
| `client/src/chat/*` | The client: `useTutor` (around `useChat`), panel and stage, history, phone bottom sheet and launcher, thread, composer, cards, questions, walkthrough player, markdown, icons |
| `client/src/App.tsx` | The lesson page (shared) and the chat: a column beside the lesson (closable, reopened by a floating button), or a bottom sheet on a phone |
| `client/src/styles.css`, `client/src/app.css` | Nitrolus's stylesheet and the page's, copied unchanged |
