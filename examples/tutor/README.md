# Example: a SQL tutor

A lesson page with an assistant beside it, built with `useAssistant` and
`AssistantPanel`. It runs without an API key (a demo model answers), or with
a real model when `OPENAI_API_KEY` is set.

```sh
pnpm install
pnpm dev        # http://localhost:5173
```

For real answers: `pnpm add @ai-sdk/openai`, then `OPENAI_API_KEY=... pnpm dev`.

## What to try

- **Type a question.** The tutor sees the code in the editor
  (`useChatReadable`) and the lesson you're on (`context`, checked by the
  server's `defineContext`).
- **"Check my level".** The model asks with a built-in card. Your answer is
  checked on the server, then the turn continues on its own.
- **`/rows`** in the message box, or "show me some rows". The tool's output
  shows as a built-in table.
- **Switch lessons.** Each lesson keeps its own conversation (`chatKey`).
- **Inspect assistant** (bottom left, development only): state, messages,
  every request with its body, and what the page sends.

## Files

| File | What it is |
| --- | --- |
| `server/chat.ts` | The endpoint: `createChat` with auth, page context, tools, threads and suggestions |
| `server/tools.ts` | A question for the learner (`askTools`) and a tool shown as a table (`builtinUi`) |
| `server/demo-model.ts` | The stand-in model used without an API key |
| `src/App.tsx` | The page: the editor, `useChatReadable`, and the assistant |
| `src/tools.gen.ts` | Tool types and manifest, from `pnpm generate` (with `pnpm dev` running) |
| `vite.config.ts` | Serves `chat.fetch` at `/api/chat` from the dev server |

In production, mount `chat.fetch` on your own server (Hono, Next, Express
through `toNodeHandler`) and point `useAssistant({ api })` at it.
