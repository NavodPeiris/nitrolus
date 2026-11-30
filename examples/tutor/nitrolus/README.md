# Example: a SQL tutor

A lesson page with an assistant beside it, built with `useAssistant` and
`AssistantPanel`: 17 tools, real queries on PostgreSQL, step-by-step code
walkthroughs, quizzes, a study plan and progress. It runs without an API key
(a demo model answers), or with a real model through OpenRouter.

```sh
pnpm install
pnpm dev        # http://localhost:5173
```

For real answers, put `OPENROUTER_API_KEY=...` in `.env`. `OPENROUTER_MODEL`
picks the model (any OpenRouter id) for the chat and the pages it writes; the
default is `deepseek/deepseek-v4.1-flash-1017`.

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
- **Inspect assistant** (bottom left, development only): state, messages,
  every request with its body, and what the page sends.

## Files

| File | What it is |
| --- | --- |
| `server/chat.ts` | The endpoint: `createChat` with auth, page context, the tools' turn context, attachments and suggestions |
| `server/tools.ts` | The 17 tools: questions (`askTools`), tools shown as built-in cards (`builtinUi`), activity lines, and the walkthrough tools |
| `server/walkthroughs.ts` | `artifactTools` with the scene kit over the lesson tables, the artifact routes and the viewer shell |
| `server/data.ts` | The lesson tables, notes and reading, and `runQuery` on PGlite |
| `server/learners.ts` | What the tutor keeps about a learner (in memory) |
| `server/model.ts` | The model for the chat and pages (OpenRouter, or the demo model) |
| `server/demo-model.ts` | The stand-in model used without an API key |
| `src/App.tsx` | The page: the editor, `useChatReadable`, the assistant and the walkthrough card |
| `src/tools.gen.ts` | Tool types and manifest, from `pnpm generate` (with `pnpm dev` running) |
| `vite.config.ts` | Serves `/api/chat`, `/api/artifacts` and `/artifact-viewer` from the dev server |

In production, mount the same handlers on your own server (Hono, Next,
Express through `toNodeHandler`) and point `useAssistant({ api })` at it.
