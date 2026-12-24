# Example: a SQL tutor

A lesson page with an assistant beside it, built with `useAssistant` and
`AssistantPanel`: 17 tools, real queries on PostgreSQL, step-by-step code
walkthroughs, quizzes, a study plan and progress. It runs without an API key
(a demo model answers), or with a real model through OpenRouter.

It's two separate packages: an Express API in `server/` and a React app
in `client/`. Run each in its own terminal:

```sh
cd server && pnpm install && pnpm dev   # the API on http://localhost:3000
cd client && pnpm install && pnpm dev   # the page on http://localhost:5734
```

The page calls `/api/...` on its own origin, and Vite forwards those
requests to the API (`server.proxy` in `client/vite.config.ts`; `API_URL`
points it elsewhere). In production, put both behind one origin the same
way: serve `client/dist` (`pnpm build`) and send `/api` and
`/artifact-viewer` to the server (`pnpm start`).

## The server

[`server/src/index.ts`](server/src/index.ts) is the whole server, written like
any Express app: `const app: Express = express()`, one `app.get` or
`app.post` per route with a comment saying what it does, then
`app.listen`. Your own logging or database work goes inside a route,
before or after the handler it calls. The routes:

| Route | Handler | What it does |
| --- | --- | --- |
| `POST /api/chat` | `chat.handler` | Sends a message or an answer, and streams the reply |
| `GET /api/chat?threadId=` | `chat.history` | The saved conversation |
| `GET /api/chat/threads?lessonId=` | `chatThreads` | The learner's past chats on a lesson, for the history panel |
| `DELETE /api/chat/threads?threadId=` | `deleteChatThread` | Deletes a past chat |
| `POST /api/chat/action` | `chat.action` | A button on a tool's card |
| `POST /api/chat/upload` | `chat.upload` | Attaches a file |
| `GET /api/chat/file?id=` | `chat.file` | An attached file, for its owner |
| `GET /api/chat/mentions` | `chat.mentions` | What `@` offers on this page |
| `GET /api/chat/stream?threadId=` | `chat.stream` | Follows a reply that's streaming |
| `GET /api/chat/recordings` | `chat.recordings` | Recorded turns, for developers |
| `GET /api/chat/manifest` | `chat.manifest` | The tools, for `pnpm generate` |
| `/api/artifacts/...` | `artifactsApi` | The walkthrough pages and their revisions |
| `GET /artifact-viewer` | `viewerShell` | The sandboxed page a walkthrough plays in |

Each handler takes a Fetch `Request` and returns a `Response`;
`toNodeHandler` runs it on Express (or Node's `http`, or Nest) and stops the
model when the browser disconnects. Don't put a body parser in front of
them: they read the body themselves.

On another server, mount the same handlers the same way: Hono and Next take
them as they are (`app.post('/api/chat', (c) => chat.handler(c.req.raw))`),
and Nest through `toNodeHandler`. Point `useAssistant({ api })` at the path.

For real answers, put `OPENROUTER_API_KEY=...` in `server/.env`. `OPENROUTER_MODEL`
picks the model (any OpenRouter id) for the chat and the pages it writes; the
default is `deepseek/deepseek-v4.1-flash-1017`. Set `OPENROUTER_PROVIDER`
(e.g. `river`) to send every call to one provider first: OpenRouter
otherwise spreads calls over several, each with its own prompt cache, and a
conversation's next call often misses the cache the last one filled.

## Seeing inside a turn

In the client's `pnpm dev`, the **Inspect assistant** button opens `AssistantInspector`.
Its **Trace** tab shows how long each stage of a turn took: the AI planning,
each tool and the AI writing, with the time to first token, tokens and how many
came from the provider's cache. The button beside the close button makes the
inspector fill the window.
Add `OPENROUTER_PRICES=input,cachedInput,output` (dollars per million
tokens) to `server/.env` to see what each turn cost.

Every turn is also recorded (`createChat({ recorder })`, kept in memory):
the **Replay** tab plays the open chat again in a chat window, at the speed it
really had, and **Keep as check** in the Trace tab saves a turn as an eval file. To check a fix against what learners
asked, with the server running (from `server/`):

```sh
npx nitrolus recordings --url http://localhost:3000/api/chat/recordings --since 1d --out evals
npx nitrolus eval evals                  # replays them from the tape: free, no network
```

Add `"expect": { "calls": ["run-query"] }` to a file to make it a check
that fails when the tutor stops doing that.

## What to try

Type `/` for the tools, `@` to add a lesson table to a message, or pick a
tile. The tutor sees the code in your editor (`useChatReadable`) and the
lesson you're on (`context`, checked by the server's `defineContext`).

| Try | What happens |
| --- | --- |
| `/run`, "run my query" | Runs your editor's query on a real in-memory PostgreSQL (PGlite), read-only, and shows the result as a table. A failing query comes back with PostgreSQL's error, which the tutor explains |
| `/walkthrough`, "walk me through it" | A step-by-step walkthrough page: your query as code, one scene per clause in the order the database runs it, each with the table it produces. Plays in a sandboxed viewer with a timeline |
| `/artifact` | Any other interactive page: a cheat sheet, a small calculator, a visual explainer of a concept. Ask for changes and it makes a new revision |
| `/fix` | A corrected query as a before/after diff. The fix is run first, so it works |
| `/order` | The order the clauses run in, as a checklist |
| `/chart` | A query's result as a bar or line chart |
| `/rows` | A lesson table |
| `/quiz` | A few questions in steps; the tutor grades your answers |
| `/level` | Asks your level with a card; the answer is checked on the server, then the turn goes on |
| `/plan`, `/progress` | A study plan from the lessons, and your progress (queries run, lessons done, notes) |
| `/note`, `/complete` | Saves a note, marks the lesson done (shown as lines: "Saved ... to your notes") |
| "I want to get better at reports" | The tutor notes your goal ("Noted your goal.") and aims later answers at it |
| `/docs` | Reading from the PostgreSQL docs, from a fixed list (no made-up links) |
| Attach an image | It's uploaded, checked and sent to the model (which must read images) |

Tool calls show as one steps line ("Ran the query +2"), expandable, with
each tool's card after it; a reasoning model's thinking shows as a live
"Thinking..." step.

- **Switch lessons.** Each lesson keeps its own conversation (`chatKey`).
- **Chat history** (the clock in the header): this lesson's past chats, to
  reopen after a new chat or a reload, or delete. They're kept in the server's memory,
  so a restart clears them.
- **Inspect assistant** (bottom left, development only): state, messages,
  every request with its body, and what the page sends.

## Files

| File | What it is |
| --- | --- |
| `server/package.json` | The API's packages and scripts: `dev` (reloads on change), `start` |
| `server/src/index.ts` | The Express server: every route, then `app.listen` |
| `server/src/config/env.ts` | Loads `server/.env` before the other modules read it |
| `server/src/assistant/chat.ts` | `createChat`: auth, page context, the tools' turn context, attachments, suggestions, and the recorder and traces |
| `server/src/assistant/tools.ts` | The 17 tools: questions (`askTools`), tools shown as built-in cards (`builtinUi`), activity lines, and the walkthrough tools |
| `server/src/assistant/walkthroughs.ts` | `artifactTools` with the scene kit over the lesson tables, the artifact store and the viewer shell |
| `server/src/llm/model.ts` | The model for the chat and pages (OpenRouter, or the demo model) |
| `server/src/llm/demo-model.ts` | The stand-in model used without an API key |
| `server/src/data/lessons.ts` | The lesson tables, notes and reading, and `runQuery` on PGlite |
| `server/src/data/learners.ts` | What the tutor keeps about a learner (in memory) |
| `server/src/data/threads.ts` | The conversations and the list of past chats (in memory) |
| `client/package.json` | The page's packages and scripts: `dev`, `build`, `generate` |
| `client/vite.config.ts` | The React app's build, and forwarding `/api` and `/artifact-viewer` to the server in development |
| `client/index.html`, `client/src/main.tsx` | The page's entry |
| `client/src/App.tsx` | The page: the editor, `useChatReadable`, the assistant and the walkthrough card |
| `client/src/History.tsx` | The history panel: past chats on this lesson |
| `client/src/tools.gen.ts` | Tool types and manifest, from the client's `pnpm generate` (with the server running) |
