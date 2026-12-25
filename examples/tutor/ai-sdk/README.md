# SQL tutor with the Vercel AI SDK

The SQL tutor from `../SPEC.md`, built with the Vercel AI SDK (`ai@7.0.162`,
`@ai-sdk/react@4.0.166`, `@openrouter/ai-sdk-provider@3.1.0`). It is meant to be
compared with the Nitrolus reference in `../nitrolus`.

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

`server/.env` (copied from the reference) must contain `OPENROUTER_API_KEY`. If
`OPENROUTER_MODEL` is set it picks the chat model; the default is the
reference's `deepseek/deepseek-v4.1-flash-1017`, which also writes pages. Unlike the reference, there is no demo
model: without a key the chat answers with an error.

## The server

[`server/src/index.ts`](server/src/index.ts) is the whole server, written like
any Express app: `const app: Express = express()`, one `app.get` or
`app.post` per route with a comment saying what it does, then
`app.listen`. Your own logging or database work goes inside a route,
before or after the handler it calls. The routes:

| Route | Handler | What it does |
| --- | --- | --- |
| `POST /api/chat` | `chatApi.turn` | Sends a message, an edited one or answers to questions, and streams the reply |
| `GET /api/chat?threadId=` | `chatApi.history` | A saved conversation |
| `GET /api/chat/threads?lessonId=` | `chatApi.threads` | The learner's past chats on a lesson, for the history panel |
| `DELETE /api/chat/threads?threadId=` | `chatApi.deleteThread` | Deletes a past chat |
| `POST /api/chat/upload` | `chatApi.upload` | Attaches an image |
| `GET /api/chat/file/:id` | `chatApi.file` | An attached image, for its owner |
| `GET /api/artifacts/:id` | `artifactsApi` | A page's name and latest revision |
| `GET /api/artifacts/:id/revisions/:revision/content` | `artifactsApi` | A revision's HTML, under a strict CSP |

Each handler takes a Fetch `Request` and returns a `Response`; `serveFetch`
(`server/src/http.ts`) runs it on Express, streams the reply as it's written
and aborts the request's signal (which stops the model) when the browser
disconnects. Don't put a body parser in front of them: they read the body
themselves.

## What to try

It works like the reference. Pick a tile, type `/` for the 14 commands, type
`@` to add the `orders` or `customers` table, or attach an image. The tutor
sees your editor's query and the lesson you're on. Each lesson keeps its own
conversation. The clock in the header lists
this lesson's past chats, to reopen or delete. They're kept in the server's
memory, so a restart clears them.

The chat is a column beside the lesson; the X in its header closes it and the
round button in the corner opens it again. On a phone (800px wide or less)
it starts closed and opens as a bottom sheet over the page: drag the handle
between two heights, or down to close it. A walkthrough there opens in the
chat window, in the thread's place.

## Files

| File | What it is |
| --- | --- |
| `server/package.json` | The API's packages and scripts: `dev` (reloads on change), `start` |
| `server/src/index.ts` | The Express server: every route, then `app.listen` |
| `server/src/config/env.ts` | Loads `server/.env` before the other modules read it |
| `server/src/http.ts` | `serveFetch`: runs a Fetch handler on Express |
| `server/src/assistant/chat.ts` | The `/api/chat` handlers: a turn (`streamText` → `toUIMessageStream` inside `createUIMessageStream`, plus a `data-suggestion` part), history (load, list and delete chats), image upload and serving, and checking the answers to questions |
| `server/src/assistant/tools.ts` | The 21 tools as AI SDK `tool()`s. The five question tools have no `execute`. `code-walkthrough` is a structured tool that the chat model fills in, and it is checked on PGlite |
| `server/src/assistant/pages.ts` | `create-artifact` and `revise-artifact`: the model writes HTML, which is checked, repaired once if needed, stored in memory and served under a CSP |
| `server/src/assistant/schemas.ts` | zod schemas for the card outputs, the question inputs and answers, and the walkthrough, with the walkthrough checks |
| `server/src/llm/model.ts` | The OpenRouter models |
| `server/src/data/threads.ts` | The conversations and the list of past chats (in memory) |
| `server/src/data/lessons.ts`, `server/src/data/learners.ts` | Shared with the reference, copied unchanged |
| `server/src/shared/tools.ts` | How each tool shows in the UI: its kind, card, labels and `/` command. Also mentions, suggestions and the message types. The client imports it as `@shared/tools` |
| `client/package.json` | The page's packages and scripts: `dev`, `build` |
| `client/vite.config.ts` | The React app's build, the `@shared` alias, and forwarding `/api` to the server in development |
| `client/tsconfig.json` | The `@shared` path, and `@server` for the server's types (the messages, the cards' shapes), imported with `import type` only |
| `client/index.html`, `client/src/main.tsx` | The page's entry |
| `client/src/chat/Panel.tsx` | `useChat` with one `Chat` per lesson, the transport, `sendAutomaticallyWhen`, the header, the empty state and sending; renders the panel as a column or, on a phone, in the sheet |
| `client/src/chat/History.tsx`, `client/src/chat/open-chat.ts` | The history panel, and which chat each lesson has open |
| `client/src/chat/Sheet.tsx` | The phone bottom sheet (a native `<dialog>` with a drag handle) and the floating button that opens the chat |
| `client/src/chat/Thread.tsx` | Messages: bubbles, markdown replies, the steps line, cards, questions, the thinking line and scroll-to-latest |
| `client/src/chat/Composer.tsx` | The message box: `/` and `@` menus, chips, images, suggestions, Send and Stop |
| `client/src/chat/Walkthrough.tsx` | The walkthrough player, which opens beside the thread (in its place on a phone), and its card |
| `client/src/chat/cards.tsx`, `questions.tsx`, `Artifact.tsx` | Result cards, question cards, and the page card with its dialog |
| `client/src/chat/steps.tsx`, `spotlight.tsx`, `icons.tsx`, `Markdown.tsx` | Status lines, the pointer glow on cards, icons, and markdown with SQL highlighting |
| `client/src/styles.css`, `client/src/app.css` | The reference's stylesheets, copied unchanged |
| `client/src/App.tsx` | The reference's page (lesson nav, title, editor, whether the chat is open), with two changes: the editor's code is passed to the panel as a prop, and the phone media query is read with `useSyncExternalStore` |
