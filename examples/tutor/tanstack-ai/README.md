# SQL tutor: TanStack AI

This is the SQL tutor from `../SPEC.md`, built with TanStack AI. The reference app is `../nitrolus`.

## Run it

It's two separate packages: an Express API in `server/` and a React app
in `client/`. Run each in its own terminal:

```bash
cp ../nitrolus/server/.env server/.env   # OPENROUTER_API_KEY, plus OPENROUTER_MODEL if you want to set it
cd server && pnpm install && pnpm dev   # the API on http://localhost:3000
cd client && pnpm install && pnpm dev   # the page on http://localhost:5734
```

The page calls `/api/...` on its own origin, and Vite forwards those
requests to the API (`server.proxy` in `client/vite.config.ts`; `API_URL`
points it elsewhere). In production, put both behind one origin the same
way: serve `client/dist` (`pnpm build`) and send `/api` to the server
(`pnpm start`).

If you start the client's dev server from an AI agent's shell, unset `AI_AGENT` and `CLAUDECODE` first:

```bash
env -u AI_AGENT -u CLAUDECODE pnpm dev
```

Without that, Vite echoes console output in a loop.

- **Model:** `OPENROUTER_MODEL`, for the chat and pages. The default is `deepseek/deepseek-v4.1-flash-1017`.

Other commands:

- `pnpm typecheck` runs `tsc`, in either package.
- `pnpm build` in `client/` builds the page; `pnpm start` in `server/` runs the API without reloading.

## The server

[`server/src/index.ts`](server/src/index.ts) is the whole server, written like
any Express app: `const app: Express = express()`, one `app.get` or
`app.post` per route with a comment saying what it does, then
`app.listen`. Your own logging or database work goes inside a route,
before or after the handler it calls. The routes:

| Route | Handler | What it does |
| --- | --- | --- |
| `POST /api/chat` | `chatApi.turn` | Sends a message or answers (an AG-UI run), and streams the reply as server-sent events |
| `GET /api/chat?threadId=` | `chatApi.thread` | The stored thread, through `reconstructChat` |
| `GET /api/chat/threads?lessonId=` | `chatApi.threads` | The past chats on a lesson, for the history panel |
| `DELETE /api/chat/threads?threadId=` | `chatApi.deleteThread` | Deletes a past chat |
| `POST /api/chat/upload` | `chatApi.upload` | Attaches an image (the file is the body) |
| `GET /api/chat/file/:id` | `chatApi.file` | An attached image, for its owner |
| `GET /api/artifacts/:id` | `handleArtifacts` | A page's name and revision count |
| `GET /api/artifacts/:id/:revision` | `handleArtifacts` | A revision's HTML, under a strict CSP |

Each handler takes a Fetch `Request` and returns a `Response`; `serveFetch`
(`server/src/http.ts`) runs it on Express, streams the reply as it's made and
aborts the request's signal (which stops the model) when the browser
disconnects. Don't put a body parser in front of them: they read the body
themselves.

## Layout

| Path | What it is |
| --- | --- |
| `server/package.json` | The API's packages and scripts: `dev` (reloads on change), `start` |
| `server/src/index.ts` | The Express server: every route, then `app.listen` |
| `server/src/config/env.ts` | Loads `server/.env` before the other modules read it |
| `server/src/http.ts` | `serveFetch`: runs a Fetch handler on Express |
| `server/src/assistant/chat.ts` | The `/api/chat` handlers. `POST` runs `chat()` with the tools, the system prompt, the page context, the forced tool, `withPersistence` and the suggestion event. `GET` returns the stored thread through `reconstructChat`. The upload and file handlers are here too. |
| `server/src/assistant/tools.ts` | 19 tools, written with `toolDefinition(...).server()`, including `code-walkthrough` (the chat model writes the steps; the server checks them and runs the query on PGlite). The question tools have no `.server()`, so they run as client tools. |
| `server/src/assistant/pages.ts` | `create-artifact` and `revise-artifact`. The model writes one HTML file, which is kept in memory with its revisions. The file is served with a CSP and shown in a sandboxed iframe. |
| `server/src/data/threads.ts` | The conversations (in memory): a message store for `@tanstack/ai-persistence` that can also list and delete them. |
| `server/src/data/uploads.ts` | Image uploads. Each file's type and first bytes are checked, and the file is kept in memory. |
| `server/src/llm/model.ts` | The OpenRouter adapters (`@tanstack/ai-openrouter`). |
| `server/src/shared/schemas.ts` | The zod props of the cards and the questions. The client imports it as `@shared/schemas`. |
| `server/src/shared/catalog.ts` | How each tool shows in the chat: its labels, card, lookup flag and `/` command. The client imports it as `@shared/catalog`. |
| `client/src/chat/walkthrough.tsx` | The walkthrough card and player. The player opens beside the thread, and the chat goes wide. On a phone it takes the thread's place. |
| `client/src/chat/sheet.tsx` | The round launcher that opens a closed chat, and the phone's bottom sheet (a native `<dialog>` with a drag handle). |
| `client/src/chat/History.tsx` | The history panel: this lesson's past chats, to reopen or delete. |
| `client/src/chat/*` | The panel, built on `useChat` from `@tanstack/ai-react`. It produces the Nitrolus markup and class names, so `client/src/styles.css` (a copy of Nitrolus's stylesheet) styles it. |
| `server/src/data/lessons.ts`, `server/src/data/learners.ts`, `client/src/app.css`, `client/src/styles.css` | Shared files, copied unchanged from the reference. `client/src/styles.css` was copied again to pick up the `.nl-walkthrough*` rules, and both CSS files again for the `.nl-sheet*` rules and the open/close page grid. |
| `client/package.json` | The page's packages and scripts: `dev`, `build` |
| `client/vite.config.ts` | The React app's build, the `@shared` alias, and forwarding `/api` to the server in development |
| `client/index.html`, `client/src/main.tsx` | The page's entry |
| `client/src/App.tsx` | The shared page. It keeps whether the chat is open (open on a wide screen, closed on a phone at first). `<Tutor>` takes the editor code as a prop, in place of `useChatReadable`, and is the column beside the lesson or, on a phone, a bottom sheet. |

See `COMPLEXITY.md` for the line counts, what the stack provides, and the gaps.
