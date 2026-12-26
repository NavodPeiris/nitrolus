<div align="center">

# nitrolus

**Add an AI assistant to your product, without building the chat yourself.**

You write the tools and the prompt. nitrolus gives you the chat window, saved
conversations, question cards, usage limits and debugging tools.

<img alt="NPM Version" src="https://img.shields.io/npm/v/nitrolus">
<img alt="NPM Downloads" src="https://img.shields.io/npm/dy/nitrolus">
<img alt="GitHub Repo stars" src="https://img.shields.io/github/stars/NavodPeiris/nitrolus">

<img alt="Lines of code for the same assistant: nitrolus 617, TanStack AI 3,299, Mastra 3,303, CopilotKit 3,339, Vercel AI SDK 3,613" src="https://raw.githubusercontent.com/NavodPeiris/nitrolus/main/gain.png" width="750">

</div>

## Contents

- [Why nitrolus](#why-nitrolus)
- [Quick start](#quick-start)
- [Try the example app](#try-the-example-app)
- [Tools: what your assistant can do](#tools-what-your-assistant-can-do)
- [Tell the assistant about the page](#tell-the-assistant-about-the-page)
- [Save chats and limit usage](#save-chats-and-limit-usage)
- [Make it look like your product](#make-it-look-like-your-product)
- [See what the assistant is doing](#see-what-the-assistant-is-doing)
- [Vue, Svelte and other apps](#vue-svelte-and-other-apps)
- [More features](#more-features)
- [Status](#status)
- [Contributing](#contributing)

Click a section to open or close it. For every option, see the
[full reference](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md).

<a id="why-nitrolus"></a>

<details open>
<summary><strong>Why nitrolus</strong></summary>

We built the same SQL tutor five times. The nitrolus version needed less than a
fifth of the code:

<img alt="Lines of code for the same assistant: nitrolus 617, TanStack AI 3,299, Mastra 3,303, CopilotKit 3,339, Vercel AI SDK 3,613" src="https://raw.githubusercontent.com/NavodPeiris/nitrolus/main/gain.png" width="750">

[How we compared them](https://github.com/NavodPeiris/nitrolus/blob/main/examples/tutor/COMPARISON.md)

**What you don't have to build:**

- 💬 **The chat window:** streaming replies, markdown, file uploads, `/` commands and a phone layout.
- 🧩 **Cards for results:** tables, charts, plans, code changes and quizzes.
- 🙋 **Questions and approvals:** the assistant can ask the user something, or wait for an OK before it acts.
- 🗂️ **Chat history:** saved on your server, so the browser can't change it.
- 🔒 **Safety:** usage limits, and secret fields that never reach the model or the browser.
- 🔍 **Debugging:** see each step of a reply, and play it again.

nitrolus builds on the [Vercel AI SDK](https://ai-sdk.dev), so it works with the
models the AI SDK supports.

</details>

<a id="quick-start"></a>

<details open>
<summary><strong>Quick start</strong></summary>

You'll build an assistant that can look up orders. You need Node 20 or later, a
React app and an OpenAI API key. No React app yet? Run
`pnpm create vite my-app --template react-ts`.

#### 1. Install

```sh
pnpm add nitrolus ai zod express @ai-sdk/openai
pnpm add -D tsx @types/express
```

#### 2. Create the server

A **tool** is something the assistant can do. This one returns orders and shows
them as a table. Save it as `server.ts`:

```ts
import { openai } from "@ai-sdk/openai";
import express from "express";
import { defineTool } from "nitrolus";
import { builtinUi, dataTableSchema } from "nitrolus/builtins";
import { createChat, memoryThreadStore, toNodeHandler } from "nitrolus/server";
import * as z from "zod";

const listOrders = defineTool({
  name: "list-orders",
  description: "Shows the user's orders.",
  input: z.object({}),
  output: dataTableSchema,
  ui: builtinUi("data-table"), // show the result as a table
  execute: async () => ({
    columns: [
      { key: "item", label: "Item" },
      { key: "status", label: "Status" },
    ],
    rows: [
      { item: "Running shoes", status: "Shipped" },
      { item: "Water bottle", status: "Delivered" },
    ],
  }),
});

const chat = createChat({
  authenticate: async () => ({ id: "demo-user" }), // use your real login here
  tools: [listOrders],
  toolContext: () => ({}),
  model: openai("gpt-5"),
  system: "You are a friendly shop assistant. Keep answers short.",
  threads: memoryThreadStore(), // chats are lost on restart; fine for trying it out
});

const app = express();
app.use("/api/chat", toNodeHandler(chat.fetch));
app.listen(3000, () => console.log("Ready on http://localhost:3000"));
```

Start it with your key:

```sh
# macOS or Linux
OPENAI_API_KEY=your-key npx tsx server.ts

# Windows PowerShell
$env:OPENAI_API_KEY="your-key"; npx tsx server.ts
```

#### 3. Generate the client file

This tells your React app which tools the server has. Leave the server running,
open a second terminal, and run it again whenever you change your tools:

```sh
npx nitrolus generate --manifest http://localhost:3000/api/chat/manifest --out src/tools.gen.ts
```

#### 4. Add the chat to your page

Put this in `src/App.tsx`:

```tsx
import { useAssistant } from "nitrolus/react";
import { AssistantPanel } from "nitrolus/ui";
import "nitrolus/ui/styles.css";
import { manifest } from "./tools.gen";

export default function App() {
  const assistant = useAssistant({ api: "/api/chat", tools: manifest });

  return (
    <div style={{ height: "100vh", maxWidth: 480 }}>
      <AssistantPanel
        assistant={assistant}
        brand="Shop helper"
        empty={{ title: "How can I help?" }}
      />
    </div>
  );
}
```

With Vite, forward `/api` to the server in `vite.config.ts`:

```ts
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:3000" } },
});
```

#### 5. Try it

Run `pnpm dev`, open the page and ask **"Where are my orders?"** 🎉

**Next:** give it [more tools](#tools-what-your-assistant-can-do), or
[save chats in a database](#save-chats-and-limit-usage).

</details>

<a id="try-the-example-app"></a>

<details>
<summary><strong>Try the example app</strong></summary>

A lesson page with a SQL tutor beside it. It has 21 tools, and it runs **without
an API key**: a demo model answers.

<img alt="The example app: a SQL editor on the left and the tutor on the right" src="https://raw.githubusercontent.com/NavodPeiris/nitrolus/main/example_app.png" width="750">

<img alt="A lesson page with a nitrolus assistant beside it, asking a quiz question" src="https://raw.githubusercontent.com/NavodPeiris/nitrolus/main/example_app_chat.png" width="750">

```sh
git clone https://github.com/NavodPeiris/nitrolus.git
cd nitrolus
pnpm install && pnpm build
```

Then start each half in its own terminal:

```sh
cd examples/tutor/nitrolus/server && pnpm install && pnpm dev
```

```sh
cd examples/tutor/nitrolus/client && pnpm install && pnpm dev
```

Open http://localhost:5734. To use a real model, see the
[example's README](https://github.com/NavodPeiris/nitrolus/blob/main/examples/tutor/nitrolus/README.md).

</details>

<a id="tools-what-your-assistant-can-do"></a>

<details>
<summary><strong>Tools: what your assistant can do</strong></summary>

You define each tool once, on the server. There are three kinds:

| Kind        | What happens                                  | How to make one                                     |
| ----------- | --------------------------------------------- | --------------------------------------------------- |
| **Server**  | Your code runs, e.g. a database lookup        | Give it an `execute` function                       |
| **Human**   | The user answers a question in the chat       | Leave out `execute`, or use `askTools`              |
| **Browser** | Something happens on the page, e.g. scrolling | Set `execution: "client"` and handle it in the page |

#### Ask the user a question

```ts
import { askTools } from "nitrolus/builtins";

const askSize = askTools.optionList({
  name: "ask-size",
  description: "Ask which shoe size the user wants.",
});
```

The assistant waits for the answer, then carries on.

#### Ask before doing something important

```ts
const cancelOrder = defineTool({
  name: "cancel-order",
  description: "Cancels an order.",
  input: z.object({ orderId: z.string() }),
  approval: true, // the user must click Approve first
  execute: async ({ orderId }) => ({ cancelled: orderId }),
});
```

#### Keep a value secret

```ts
import { sealed } from "nitrolus";

const output = z.object({
  question: z.string(),
  correctAnswer: sealed(z.string()), // never sent to the model or the browser
});
```

#### Show results as cards

Add `ui: builtinUi("...")` with one of these, and use its matching schema as the
tool's `output`:

`data-table` · `chart` · `stats` · `plan` · `link-list` · `citations` ·
`code-diff` · `image-gallery` · `walkthrough`

**Learn more:** [tools](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#tools) ·
[built-in cards](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#built-in-tool-uis) ·
[your own cards](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#designing-a-tools-card-state-by-state)

</details>

<a id="tell-the-assistant-about-the-page"></a>

<details>
<summary><strong>Tell the assistant about the page</strong></summary>

The assistant is more useful when it knows what the user is looking at. Share
anything on the page with one line:

```tsx
import { useChatReadable } from "nitrolus/react";

useChatReadable({ description: "Code in the editor", value: code });
```

To tell the server which page the user is on, pass `context` in the browser:

```tsx
const assistant = useAssistant({
  api: "/api/chat",
  tools: manifest,
  context: () => ({ productId }),
});
```

The server checks it, and can then use it in the prompt:

```ts
import { defineContext } from "nitrolus";

createChat({
  // ...the options from the quick start
  context: defineContext({
    schema: z.object({ productId: z.string() }),
    // Check here that this user may see the product.
    resolve: async ({ productId }) => ({ productId }),
  }),
  system: ({ page }) => `The user is looking at product ${page.productId}.`,
});
```

**Learn more:** [context](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#context)

</details>

<a id="save-chats-and-limit-usage"></a>

<details>
<summary><strong>Save chats and limit usage</strong></summary>

The quick start keeps chats in memory. For a real app, use Postgres:

```ts
import { postgresAllowance, postgresThreadStore } from "nitrolus/server";
import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

createChat({
  // ...the options from the quick start
  threads: postgresThreadStore(pool),
  allowance: postgresAllowance(pool, { limit: 50, period: "day" }), // 50 messages a day each
});
```

Create the tables first, with the SQL from `postgresThreadSchema()` and
`postgresAllowanceSchema()`.

To show users their past chats, add `history: "all"` to `useAssistant`.

Redis, Knex, Prisma and Drizzle work too.

**Learn more:** [storage and limits](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#storage-and-limits-nitrolusserver)

</details>

<a id="make-it-look-like-your-product"></a>

<details>
<summary><strong>Make it look like your product</strong></summary>

Change the colours and corners with CSS variables. Light and dark mode both work:

```css
:root {
  --nl-accent: #0ea5e9;
  --nl-glow: #0284c7;
  --nl-radius: 8px;
}
```

You can also replace any part of the panel, such as the logo, the message box or
a tool's card. On phones, `AssistantSheet` shows the same chat in a sheet that
opens from a floating button.

**Learn more:** [theming](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#chat-ui-and-theming-nitrolusui) ·
[the panel and its options](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#react-an-assistant-panel)

</details>

<a id="see-what-the-assistant-is-doing"></a>

<details>
<summary><strong>See what the assistant is doing</strong></summary>

Add the inspector while you develop:

```tsx
import { AssistantInspector } from "nitrolus/ui";

{
  import.meta.env.DEV && <AssistantInspector assistant={assistant} />;
}
```

**Trace** shows how long each step took, and how many tokens it used:

<img alt="The inspector's Trace tab: a bar for each step of a reply" src="https://raw.githubusercontent.com/NavodPeiris/nitrolus/main/inspect_traces.png" width="750">

**Replay** plays a conversation again, without calling the model:

<img alt="The inspector's Replay tab: a chat playing back above its timeline" src="https://raw.githubusercontent.com/NavodPeiris/nitrolus/main/inspector_replay.png" width="750">

**State** shows the chat's current status, commands and tools:

<img alt="The inspector's State tab: chat id, status, commands and tools" src="https://raw.githubusercontent.com/NavodPeiris/nitrolus/main/inspect.png" width="750">

Trace and Replay need two more options on the server:

```ts
import { memoryRecordingStore } from "nitrolus/server";

createChat({
  // ...the options from the quick start
  trace: true,
  // Recordings contain users' messages: in a real app, allow only your team.
  recorder: { store: memoryRecordingStore(), access: () => true },
});
```

**Learn more:** [recording, replaying and testing](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#recorder-replay-rewind-and-keep-as-a-check)

</details>

<a id="vue-svelte-and-other-apps"></a>

<details>
<summary><strong>Vue, Svelte and other apps</strong></summary>

The server is the same for every framework. The built-in chat window is made with
React, but you can put it in any page without writing React yourself:

```ts
import { mountAssistant } from "nitrolus/ui/mount";
import "nitrolus/ui/styles.css";

mountAssistant(document.querySelector("#assistant")!, {
  options: { api: "/api/chat", tools: manifest },
  panel: { brand: "Shop helper", empty: { title: "How can I help?" } },
});
```

Your project still needs `react` and `react-dom` installed. Vue and Svelte have
their own wrappers in `nitrolus/vue` and `nitrolus/svelte`.

**Learn more:** [other frameworks](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#client)

</details>

<a id="more-features"></a>

<details>
<summary><strong>More features</strong></summary>

You don't need these to start. Add them when you do:

| I want to...                                      | Look at                                                                                                                                   |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Let the assistant make interactive pages          | [Artifacts](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#html-artifacts-nitrolusartifacts-nitrolusartifactsreact)  |
| Search my own content                             | [Retrieval](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#retrieval-nitrolusretrieval)                              |
| Remember things about each user                   | [Memory](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#working-memory-nitrolusmemory)                               |
| Grade answers, or block unwanted messages         | [Judging](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#judging-nitrolusjudge)                                      |
| Hand jobs to specialist assistants                | [Helper agents](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#helper-agents)                                        |
| Spend fewer tokens on big tool results            | [Compression](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#compression-nitroluscompress)                           |
| Keep long chats going                             | [Long chats](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#long-chats)                                              |
| Guard against instructions hidden in web pages    | [Safety](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#safety-taint-and-approvals)                                  |
| Follow a reply from another tab                   | [Live replies](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#live-replies-other-tabs-observers-resume-and-steering) |
| Check that a server change won't break the screen | [Checking changes](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#checking-changes)                                  |
| Move my AI SDK tools to nitrolus                  | [Moving from the AI SDK](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#moving-from-the-ai-sdk)                      |

</details>

<a id="status"></a>

<details>
<summary><strong>Status</strong></summary>

nitrolus is at version 0.5, so it's still early.

- The built-in chat window and cards are React components. Vue and Svelte apps mount them.
- There is no MCP client or server yet.
- `useAssistant` loads a saved chat after a page reload, but doesn't pick up a reply that is still being written.

See the [full list, with speed measurements](https://github.com/NavodPeiris/nitrolus/blob/main/docs/reference.md#status).
Found a problem? [Open an issue](https://github.com/NavodPeiris/nitrolus/issues).

</details>

<a id="contributing"></a>

<details>
<summary><strong>Contributing</strong></summary>

Always run tests and make sure nothing is failing. You may change tests if necessary but behavior should be acceptable.

```sh
pnpm install
pnpm test        # run the tests
pnpm typecheck   # check the types
pnpm build       # build into dist/
```

</details>

## License

[MIT](https://github.com/NavodPeiris/nitrolus/blob/main/LICENSE)
