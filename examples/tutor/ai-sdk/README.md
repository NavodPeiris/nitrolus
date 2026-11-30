# SQL tutor with the Vercel AI SDK

The SQL tutor from `../SPEC.md`, built with the Vercel AI SDK (`ai@7.0.162`,
`@ai-sdk/react@4.0.166`, `@openrouter/ai-sdk-provider@3.1.0`). It is meant to be
compared with the Nitrolus reference in `../nitrolus`.

```sh
pnpm install
pnpm dev        # http://localhost:5176
```

`.env` (copied from the reference) must contain `OPENROUTER_API_KEY`. If
`OPENROUTER_MODEL` is set it picks the chat model; the default is the
reference's `deepseek/deepseek-v4.1-flash-1017`, which also writes pages. Unlike the reference, there is no demo
model: without a key the chat answers with an error.

## What to try

It works like the reference. Pick a tile, type `/` for the 14 commands, type
`@` to add the `orders` or `customers` table, or attach an image. The tutor
sees your editor's query and the lesson you're on. Each lesson keeps its own
conversation.

The chat is a column beside the lesson; the X in its header closes it and the
round button in the corner opens it again. On a phone (800px wide or less)
it starts closed and opens as a bottom sheet over the page: drag the handle
between two heights, or down to close it. A walkthrough there opens in the
chat window, in the thread's place.

## Files

| File | What it is |
| --- | --- |
| `server/chat.ts` | The `/api/chat` routes: a turn (`streamText` → `toUIMessageStream` inside `createUIMessageStream`, plus a `data-suggestion` part), history `GET`, `DELETE` for a new chat, image upload and serving, and checking the answers to questions |
| `server/tools.ts` | The 21 tools as AI SDK `tool()`s. The five question tools have no `execute`. `code-walkthrough` is a structured tool that the chat model fills in, and it is checked on PGlite |
| `server/pages.ts` | `create-artifact` and `revise-artifact`: the model writes HTML, which is checked, repaired once if needed, stored in memory and served under a CSP |
| `server/schemas.ts` | zod schemas for the card outputs, the question inputs and answers, and the walkthrough, with the walkthrough checks |
| `server/http.ts` | Runs a Fetch handler on the Vite dev server's Node requests |
| `server/model.ts` | The OpenRouter models |
| `server/data.ts`, `server/learners.ts` | Shared with the reference, copied unchanged |
| `shared/tools.ts` | How each tool shows in the UI: its kind, card, labels and `/` command. Also mentions, suggestions and the message types |
| `src/chat/Panel.tsx` | `useChat` with one `Chat` per lesson, the transport, `sendAutomaticallyWhen`, the header, the empty state and sending; renders the panel as a column or, on a phone, in the sheet |
| `src/chat/Sheet.tsx` | The phone bottom sheet (a native `<dialog>` with a drag handle) and the floating button that opens the chat |
| `src/chat/Thread.tsx` | Messages: bubbles, markdown replies, the steps line, cards, questions, the thinking line and scroll-to-latest |
| `src/chat/Composer.tsx` | The message box: `/` and `@` menus, chips, images, suggestions, Send and Stop |
| `src/chat/Walkthrough.tsx` | The walkthrough player, which opens beside the thread (in its place on a phone), and its card |
| `src/chat/cards.tsx`, `questions.tsx`, `Artifact.tsx` | Result cards, question cards, and the page card with its dialog |
| `src/chat/steps.tsx`, `spotlight.tsx`, `icons.tsx`, `Markdown.tsx` | Status lines, the pointer glow on cards, icons, and markdown with SQL highlighting |
| `src/styles.css`, `src/app.css` | The reference's stylesheets, copied unchanged |
| `src/App.tsx` | The reference's page (lesson nav, title, editor, whether the chat is open), with two changes: the editor's code is passed to the panel as a prop, and the phone media query is read with `useSyncExternalStore` |
