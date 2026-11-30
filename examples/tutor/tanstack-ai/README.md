# SQL tutor: TanStack AI

This is the SQL tutor from `../SPEC.md`, built with TanStack AI. The reference app is `../nitrolus`.

## Run it

```bash
cp ../nitrolus/.env .env   # OPENROUTER_API_KEY, plus OPENROUTER_MODEL if you want to set it
pnpm install
pnpm dev                   # http://localhost:5177
```

If you start the dev server from an AI agent's shell, unset `AI_AGENT` and `CLAUDECODE` first:

```bash
env -u AI_AGENT -u CLAUDECODE pnpm dev
```

Without that, Vite echoes console output in a loop.

- **Model:** `OPENROUTER_MODEL`, for the chat and pages. The default is `deepseek/deepseek-v4.1-flash-1017`.

Other commands:

- `pnpm typecheck` runs `tsc`.
- `pnpm build` builds the client only. The API runs inside the Vite dev server, as in the reference.

## Layout

| Path | What it is |
| --- | --- |
| `server/chat.ts` | The `/api/chat` routes. `POST` runs `chat()` with the tools, the system prompt, the page context, the forced tool, `withPersistence` and the suggestion event. `GET` returns the stored thread through `reconstructChat`. The upload and file routes are here too. |
| `server/tools.ts` | 19 tools, written with `toolDefinition(...).server()`, including `code-walkthrough` (the chat model writes the steps; the server checks them and runs the query on PGlite). The question tools have no `.server()`, so they run as client tools. |
| `server/pages.ts` | `create-artifact` and `revise-artifact`. The model writes one HTML file, which is kept in memory with its revisions. The file is served with a CSP and shown in a sandboxed iframe. |
| `server/uploads.ts` | Image uploads. Each file's type and first bytes are checked, and the file is kept in memory. |
| `server/model.ts` | The OpenRouter adapters (`@tanstack/ai-openrouter`). |
| `shared/schemas.ts` | The zod props of the cards and the questions. |
| `shared/catalog.ts` | How each tool shows in the chat: its labels, card, lookup flag and `/` command. |
| `src/chat/walkthrough.tsx` | The walkthrough card and player. The player opens beside the thread, and the chat goes wide. On a phone it takes the thread's place. |
| `src/chat/sheet.tsx` | The round launcher that opens a closed chat, and the phone's bottom sheet (a native `<dialog>` with a drag handle). |
| `src/chat/*` | The panel, built on `useChat` from `@tanstack/ai-react`. It produces the Nitrolus markup and class names, so `src/styles.css` (a copy of Nitrolus's stylesheet) styles it. |
| `server/data.ts`, `server/learners.ts`, `src/app.css`, `src/styles.css` | Shared files, copied unchanged from the reference. `src/styles.css` was copied again to pick up the `.nl-walkthrough*` rules, and both CSS files again for the `.nl-sheet*` rules and the open/close page grid. |
| `src/App.tsx` | The shared page. It keeps whether the chat is open (open on a wide screen, closed on a phone at first). `<Tutor>` takes the editor code as a prop, in place of `useChatReadable`, and is the column beside the lesson or, on a phone, a bottom sheet. |

See `COMPLEXITY.md` for the line counts, what the stack provides, and the gaps.
