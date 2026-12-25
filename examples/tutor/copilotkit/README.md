# SQL tutor, built with CopilotKit

The SQL tutor from `../SPEC.md`, rebuilt with CopilotKit 1.88.0 (its v2
APIs) instead of Nitrolus. The page around the chat, the lesson data and
the stylesheet are the shared files. Everything about the agent, tools,
streaming and the panel is CopilotKit plus code in this folder.

It's two separate packages: an Express API in `server/` and a React app
in `client/`. Run each in its own terminal:

```sh
cd server && pnpm install && pnpm dev   # the API on http://localhost:3000
cd client && pnpm install && pnpm dev   # the page on http://localhost:5734
```

The page calls `/api/...` on its own origin, and Vite forwards those
requests to the API (`server.proxy` in `client/vite.config.ts`; `API_URL`
points it elsewhere). In production, put both behind one origin the same
way: serve `client/dist` (`pnpm build`) and send `/api` to the server
(`pnpm start`).

`server/.env` (copied from `../nitrolus/server/.env`) holds `OPENROUTER_API_KEY`.
`OPENROUTER_MODEL` picks the model for the chat and pages (default
`deepseek/deepseek-v4.1-flash-1017`).
`OPENROUTER_BASE_URL` points both at another OpenAI-compatible endpoint, for
example a local stub in tests. The server turns CopilotKit's runtime
telemetry off (`COPILOTKIT_TELEMETRY_DISABLED=true`, in
`server/src/config/env.ts`).

When you start the client's dev server from an AI coding agent, unset `AI_AGENT` and
`CLAUDECODE` first (`env -u AI_AGENT -u CLAUDECODE pnpm dev`).

## The server

[`server/src/index.ts`](server/src/index.ts) is the whole server, written like
any Express app: `const app: Express = express()`, one `app.get` or
`app.post` per route with a comment saying what it does, then
`app.listen`. Your own logging or database work goes inside a route,
before or after the handler it calls.

| Route | Handler | What it does |
| --- | --- | --- |
| `GET /api/copilotkit/info` | `copilotHandler` | The runtime's agents, for the provider |
| `POST /api/copilotkit/agent/default/run` | `copilotHandler` | Runs a turn and streams it (AG-UI events over SSE) |
| `POST /api/copilotkit/agent/default/connect` | `copilotHandler` | Joins a reply still being written after a reload |
| `POST /api/copilotkit/agent/default/stop/:threadId` | `copilotHandler` | Stops a running turn |
| `GET /api/threads?lessonId=` | `listThreads` | The learner's past chats on a lesson, for the history panel |
| `GET /api/threads/messages?threadId=` | `runner.getThreadMessages` | A past chat's messages, and whether a reply is still being written |
| `DELETE /api/threads?threadId=` | `runner.deleteThread` | Deletes a past chat |
| `POST /api/upload` | `upload` → `storeUpload` | Attaches an image (the file is the body): `{ url, mediaType }` |
| `GET /api/files/:id` | `file` → `findUpload` | An attached image, for its owner |
| `GET /api/artifacts/:id/:revision` | `page` → `pageResponse` | A page the tutor wrote, under a strict CSP |

CopilotKit's runtime is one Fetch handler (`createCopilotRuntimeHandler` in
`server/src/assistant/agent.ts`); `createCopilotNodeHandler` from
`@copilotkit/runtime/v2/node` runs it on Express, streams the reply and stops
the model when the browser disconnects. Don't put a body parser in front of
it: it reads the body itself (so does the upload route).

## How it's put together

| Layer | CopilotKit piece | File |
| --- | --- | --- |
| Endpoint | `CopilotRuntime` + `createCopilotRuntimeHandler` at `/api/copilotkit`, `InMemoryAgentRunner` (threads in memory; `threads.ts` adds deleting one), `identifyUser` returns the stub `demo-user` | `server/src/assistant/agent.ts`, `server/src/index.ts` |
| Agent | `BuiltInAgent` in factory mode (`type: "aisdk"`). The factory owns the AI SDK `streamText` call. It builds the system prompt with the lesson and the learner summary. It binds the tools to the user, forces the first step's tool, puts the editor code and `@` items into the latest message, and reads uploaded images into it. | `server/src/assistant/agent.ts` |
| Model | AI SDK 6 with `@openrouter/ai-sdk-provider` (OpenRouter; this provider streams reasoning) | `server/src/llm/model.ts` |
| Server tools (16) | AI SDK `tool()`s with `execute` | `server/src/assistant/tools.ts`, `server/src/assistant/pages.ts` |
| Code walkthroughs | The chat model fills in `code-walkthrough` (title, code, 2 to 8 steps with lines, note and data). The server checks it and runs the SQL on PGlite, and a bad one goes back to the model. A card opens the player beside the thread, and `useAgentContext` sends the step on screen. | `server/src/assistant/walkthrough.ts`, `client/src/tutor/walkthrough.tsx` |
| Question tools (5) | `useHumanInTheLoop`: the tool and its card live in the browser. Its definition goes to the agent with each run. `respond()` sends the answer and continues the turn. | `client/src/tutor/register.tsx`, `client/src/tutor/questions.tsx` |
| Cards | `useRenderTool` per tool, drawn in the thread with `useRenderToolCall` | `client/src/tutor/register.tsx`, `client/src/tutor/cards.tsx` |
| Conversation | `useAgent({ agentId, runtimeAgentId: "default", threadId })` gives each chat its own thread. `copilotkit.runAgent({ agent, forwardedProps: { toolChoice } })` sends a turn. A past chat's messages come from the server; `connectAgent` joins a reply still being written. `stopAgent` stops it. | `client/src/tutor/panel.tsx` |
| Page context | `CopilotKitProvider properties={{ lessonId }}`, checked with zod on every run. `useAgentContext` sends the editor's code. | `client/src/App.tsx` |
| Uploads | `useAttachments` with `onUpload` posting to `/api/upload`. The server checks the type and the first bytes, keeps the image in memory and serves it at `/api/files/<id>`. | `client/src/tutor/composer.tsx`, `server/src/data/uploads.ts`, `server/src/index.ts` |
| Suggestions | `useConfigureSuggestions` (static, after the first message) + `useSuggestions` | `client/src/tutor/panel.tsx` |
| Panel UI | Headless. The header, empty state, thread, steps line, composer, `/` and `@` menus are written by hand to produce the reference's markup and class names on `client/src/styles.css`. | `client/src/tutor/*` |
| Layout | No CopilotKit piece. A column beside the lesson on a wide screen, a bottom sheet (`<dialog>` opened with `show()`, drag handle, 55% and 92% heights) on a phone under 800px. The header's X closes either; a round button in the corner opens it. The open state lives in `App`, so it survives a lesson switch. | `client/src/App.tsx`, `client/src/tutor/panel.tsx`, `client/src/tutor/sheet.tsx` |

## Files

| File | What it is |
| --- | --- |
| `server/package.json` | The API's packages and scripts: `dev` (reloads on change), `start` |
| `server/src/index.ts` | The Express server: every route, then `app.listen` |
| `server/src/http.ts` | `readBody`: an upload's body, up to a size limit |
| `server/src/config/env.ts` | Loads `server/.env` before the other modules read it, and turns CopilotKit's telemetry off |
| `server/src/assistant/agent.ts` | The `BuiltInAgent` factory, the `CopilotRuntime` and its Fetch handler |
| `server/src/assistant/threads.ts` | The in-memory runner with a delete, and the list of past chats. The runner can't drop one thread, so a deleted one is hidden and its events stay in memory until a restart |
| `server/src/assistant/tools.ts`, `pages.ts`, `walkthrough.ts` | The server tools, the pages the model writes, and the walkthrough check |
| `server/src/llm/model.ts` | The OpenRouter model |
| `server/src/data/lessons.ts`, `server/src/data/learners.ts` | The lesson tables, notes and reading with `runQuery` on PGlite, and what the tutor keeps about a learner |
| `server/src/data/uploads.ts` | Uploaded images: checked, kept in memory, found by URL |
| `client/package.json` | The page's packages and scripts: `dev`, `build` |
| `client/vite.config.ts` | The React app's build, and forwarding `/api` to the server in development |
| `client/index.html`, `client/src/main.tsx` | The page's entry |
| `client/src/App.tsx` | The page and `CopilotKitProvider` |
| `client/src/tutor/*` | The panel, history, thread, composer, cards, questions, walkthrough player and sheet |

## What to try

The table in `../nitrolus/README.md` applies: the tiles, `/run`, `/rows`,
`/fix`, `/chart`, `/order`, `/docs`, `/quiz`, `/level`, `/walkthrough`,
`/artifact`, `/plan`, `/progress`, `/note`, `/complete`, `@` for a lesson
table, and attaching an image. Each lesson keeps its own chat. The **+**
button starts a new one, and the clock lists this lesson's past chats, to
reopen or delete. They're kept in the server's memory, so a restart clears
them. Reloading the page brings the open chat back.
