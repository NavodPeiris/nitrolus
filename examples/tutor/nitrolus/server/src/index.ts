// First, so the other modules read the settings from .env.
import './config/env';
import express, { type Express, type Request, type Response } from 'express';
import { toNodeHandler } from 'nitrolus/server';
import { chat, chatThreads, deleteChatThread } from './assistant/chat';
import { artifactsApi, viewerShell } from './assistant/walkthroughs';

const app: Express = express();
const port = Number(process.env.PORT ?? 3000);

// The chat: `chat` (assistant/chat.ts) is `createChat`, which gives a
// handler per endpoint. `toNodeHandler` runs one on Express and stops the
// model when the browser disconnects. Your own logging or database work can
// go before or after it in each route.

// Sends a message (or the answer to a question) and streams the reply.
app.post('/api/chat', async (req: Request, res: Response) => {
  await toNodeHandler(chat.handler)(req, res);
});

// ?threadId=: the saved conversation.
app.get('/api/chat', async (req: Request, res: Response) => {
  await toNodeHandler(chat.history)(req, res);
});

// ?lessonId=: the learner's past chats on a lesson, for the history panel.
app.get('/api/chat/threads', async (req: Request, res: Response) => {
  await toNodeHandler(chatThreads)(req, res);
});

// ?threadId=: deletes a past chat.
app.delete('/api/chat/threads', async (req: Request, res: Response) => {
  await toNodeHandler(deleteChatThread)(req, res);
});

// A button on a tool's card.
app.post('/api/chat/action', async (req: Request, res: Response) => {
  await toNodeHandler(chat.action)(req, res);
});

// Attaches a file.
app.post('/api/chat/upload', async (req: Request, res: Response) => {
  await toNodeHandler(chat.upload)(req, res);
});

// ?id=: an attached file, for its owner.
app.get('/api/chat/file', async (req: Request, res: Response) => {
  await toNodeHandler(chat.file)(req, res);
});

// What @ offers on this page.
app.get('/api/chat/mentions', async (req: Request, res: Response) => {
  await toNodeHandler(chat.mentions)(req, res);
});

// ?threadId=: follows a reply that is streaming (another tab, a reconnect).
app.get('/api/chat/stream', async (req: Request, res: Response) => {
  await toNodeHandler(chat.stream)(req, res);
});

// Recorded turns, for developers (createChat's `recorder`).
app.get('/api/chat/recordings', async (req: Request, res: Response) => {
  await toNodeHandler(chat.recordings)(req, res);
});

// The tools, for the client's `pnpm generate`.
app.get('/api/chat/manifest', async (req: Request, res: Response) => {
  await toNodeHandler(chat.manifest)(req, res);
});

// The walkthrough pages the tutor makes (assistant/walkthroughs.ts): one
// handler for GET /api/artifacts, GET /api/artifacts/:id, its revisions and
// their content, PATCH and DELETE /api/artifacts/:id.
app.use('/api/artifacts', async (req: Request, res: Response) => {
  await toNodeHandler(artifactsApi)(req, res);
});

// The sandboxed page a walkthrough plays in.
app.get('/artifact-viewer', async (req: Request, res: Response) => {
  await toNodeHandler(async () => viewerShell())(req, res);
});

app.listen(port, () => {
  console.log(`Tutor API listening on port ${port}`);
});
