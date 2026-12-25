// First, so the other modules read the settings from .env.
import './config/env';
import { createCopilotNodeHandler } from '@copilotkit/runtime/v2/node';
import express, { type Express, type Request, type Response } from 'express';
import { copilotHandler, USER } from './assistant/agent';
import { pageResponse } from './assistant/pages';
import { listThreads, runner } from './assistant/threads';
import { findUpload, storeUpload } from './data/uploads';
import { readBody } from './http';

const app: Express = express();
const port = Number(process.env.PORT ?? 3000);

// CopilotKit's runtime (assistant/agent.ts). One handler serves all of its
// endpoints under /api/copilotkit: `GET /info` (the agents),
// `POST /agent/default/run` (a turn; streams the reply),
// `POST /agent/default/connect` (replays a thread) and
// `POST /agent/default/stop/:threadId`. It stops the model when the browser
// disconnects.
const copilotRuntime = createCopilotNodeHandler(copilotHandler);
app.use('/api/copilotkit', async (req: Request, res: Response) => {
  await copilotRuntime(req, res);
});

// The learner's past chats, for the history panel. A real app reads the user
// from its session; here every request is the demo user.

// ?lessonId=: the chats on a lesson.
app.get('/api/threads', (req: Request, res: Response) => {
  if (!req.query.lessonId) return void res.status(400).json({ error: 'Send a lessonId' });
  res.json({ threads: listThreads(USER.id, String(req.query.lessonId)) });
});

// ?threadId=: a chat's messages, and whether a reply is still being written.
app.get('/api/threads/messages', async (req: Request, res: Response) => {
  const thread = { threadId: String(req.query.threadId), ownerId: USER.id };
  res.json({ messages: runner.getThreadMessages(thread.threadId, thread), running: await runner.isRunning(thread) });
});

// ?threadId=: deletes one.
app.delete('/api/threads', (req: Request, res: Response) => {
  if (!runner.deleteThread(String(req.query.threadId), USER.id)) return void res.status(404).json({ error: 'That chat was not found' });
  res.status(204).end();
});

// The images the learner attaches.

// Attaches an image (the file is the body): { url, mediaType }.
app.post('/api/upload', async (req: Request, res: Response) => {
  const body = await readBody(req, 6 * 1024 * 1024).catch(() => undefined);
  if (!body) return void res.status(413).json({ error: 'Images must be under 5 MB.' });
  const result = storeUpload(USER.id, req.headers['content-type'] ?? '', body);
  res.status(result.status).json(result.body);
});

// An attached image, for its owner.
app.get('/api/files/:id', (req: Request, res: Response) => {
  const found = findUpload(USER.id, req.path);
  if (!found) return void res.status(404).type('text/plain').send('Not found');
  res.writeHead(200, { 'content-type': found.mediaType, 'x-content-type-options': 'nosniff' });
  res.end(found.data);
});

// A revision's HTML of a page the tutor wrote, under a strict CSP.
app.get('/api/artifacts/:id/:revision', (req: Request, res: Response) => {
  const found = pageResponse(USER.id, `/${req.params.id}/${req.params.revision}`);
  res.writeHead(found.status, found.headers);
  res.end(found.body);
});

app.listen(port, () => {
  console.log(`Tutor API listening on port ${port}`);
});
