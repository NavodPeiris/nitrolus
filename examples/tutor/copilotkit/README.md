# SQL tutor, built with CopilotKit

The SQL tutor from `../SPEC.md`, rebuilt with CopilotKit 1.88.0 (its v2
APIs) instead of Nitrolus. The page around the chat, the lesson data and
the stylesheet are the shared files. Everything about the agent, tools,
streaming and the panel is CopilotKit plus code in this folder.

```sh
pnpm install
pnpm dev        # http://localhost:5175
```

`.env` (copied from `../nitrolus/.env`) holds `OPENROUTER_API_KEY`.
`OPENROUTER_MODEL` picks the model for the chat and pages (default
`deepseek/deepseek-v4.1-flash-1017`).
`OPENROUTER_BASE_URL` points both at another OpenAI-compatible endpoint, for
example a local stub in tests. The dev server turns CopilotKit's runtime
telemetry off (`COPILOTKIT_TELEMETRY_DISABLED=true`).

When you start the dev server from an AI coding agent, unset `AI_AGENT` and
`CLAUDECODE` first (`env -u AI_AGENT -u CLAUDECODE pnpm dev`).

## How it's put together

| Layer | CopilotKit piece | File |
| --- | --- | --- |
| Endpoint | `CopilotRuntime` + `createCopilotRuntimeHandler` at `/api/copilotkit`, `InMemoryAgentRunner` (threads in memory), `identifyUser` returns the stub `demo-user` | `server/agent.ts`, `vite.config.ts` |
| Agent | `BuiltInAgent` in factory mode (`type: "aisdk"`). The factory owns the AI SDK `streamText` call. It builds the system prompt with the lesson and the learner summary. It binds the tools to the user, forces the first step's tool, puts the editor code and `@` items into the latest message, and reads uploaded images into it. | `server/agent.ts` |
| Model | AI SDK 6 with `@openrouter/ai-sdk-provider` (OpenRouter; this provider streams reasoning) | `server/model.ts` |
| Server tools (16) | AI SDK `tool()`s with `execute` | `server/tools.ts`, `server/pages.ts` |
| Code walkthroughs | The chat model fills in `code-walkthrough` (title, code, 2 to 8 steps with lines, note and data). The server checks it and runs the SQL on PGlite, and a bad one goes back to the model. A card opens the player beside the thread, and `useAgentContext` sends the step on screen. | `server/walkthrough.ts`, `src/tutor/walkthrough.tsx` |
| Question tools (5) | `useHumanInTheLoop`: the tool and its card live in the browser. Its definition goes to the agent with each run. `respond()` sends the answer and continues the turn. | `src/tutor/register.tsx`, `src/tutor/questions.tsx` |
| Cards | `useRenderTool` per tool, drawn in the thread with `useRenderToolCall` | `src/tutor/register.tsx`, `src/tutor/cards.tsx` |
| Conversation | `useAgent({ agentId, runtimeAgentId: "default", threadId })` gives each lesson its own thread. `copilotkit.runAgent({ agent, forwardedProps: { toolChoice } })` sends a turn. `connectAgent` replays a thread after a reload. `stopAgent` stops it. | `src/tutor/panel.tsx` |
| Page context | `CopilotKitProvider properties={{ lessonId }}`, checked with zod on every run. `useAgentContext` sends the editor's code. | `src/App.tsx` |
| Uploads | `useAttachments` with `onUpload` posting to `/api/upload`. The server checks the type and the first bytes, keeps the image in memory and serves it at `/api/files/<id>`. | `src/tutor/composer.tsx`, `server/uploads.ts` |
| Suggestions | `useConfigureSuggestions` (static, after the first message) + `useSuggestions` | `src/tutor/panel.tsx` |
| Panel UI | Headless. The header, empty state, thread, steps line, composer, `/` and `@` menus are written by hand to produce the reference's markup and class names on `src/styles.css`. | `src/tutor/*` |
| Layout | No CopilotKit piece. A column beside the lesson on a wide screen, a bottom sheet (`<dialog>` opened with `show()`, drag handle, 55% and 92% heights) on a phone under 800px. The header's X closes either; a round button in the corner opens it. The open state lives in `App`, so it survives a lesson switch. | `src/App.tsx`, `src/tutor/panel.tsx`, `src/tutor/sheet.tsx` |

## What to try

The table in `../nitrolus/README.md` applies: the tiles, `/run`, `/rows`,
`/fix`, `/chart`, `/order`, `/docs`, `/quiz`, `/level`, `/walkthrough`,
`/artifact`, `/plan`, `/progress`, `/note`, `/complete`, `@` for a lesson
table, and attaching an image. Each lesson keeps its own chat. The **+**
button starts a new one. Reloading the page brings the lesson's first
thread back from the runtime.
