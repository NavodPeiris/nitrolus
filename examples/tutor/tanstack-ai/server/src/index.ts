// First, so the other modules read the settings from .env.
import './config/env';
import express, { type Express, type Request, type Response } from 'express';
import { chatApi, handleArtifacts } from './assistant/chat';
import { serveFetch } from './http';

const app: Express = express();
const port = Number(process.env.PORT ?? 3000);

// The chat: each `chatApi` function (assistant/chat.ts) takes a Fetch
// Request and returns a Response. `serveFetch` runs it on Express and stops
// the model when the browser disconnects. Your own logging or database work
// can go before or after it in each route.

// Sends a message or answers, and streams the reply (server-sent events).
app.post('/api/chat', async (req: Request, res: Response) => {
  await serveFetch(chatApi.turn)(req, res);
});

// ?threadId=: the stored thread, to show it again.
app.get('/api/chat', async (req: Request, res: Response) => {
  await serveFetch(chatApi.thread)(req, res);
});

// ?lessonId=: the past chats on a lesson, for the history panel.
app.get('/api/chat/threads', async (req: Request, res: Response) => {
  await serveFetch(chatApi.threads)(req, res);
});

// ?threadId=: deletes a past chat.
app.delete('/api/chat/threads', async (req: Request, res: Response) => {
  await serveFetch(chatApi.deleteThread)(req, res);
});

// Attaches an image (the file is the body).
app.post('/api/chat/upload', async (req: Request, res: Response) => {
  await serveFetch(chatApi.upload)(req, res);
});

// An attached image, for its owner.
app.get('/api/chat/file/:id', async (req: Request, res: Response) => {
  await serveFetch(chatApi.file)(req, res);
});

// The interactive pages the tutor writes.

// A page's name and revision count.
app.get('/api/artifacts/:id', async (req: Request, res: Response) => {
  await serveFetch(handleArtifacts)(req, res);
});

// A revision's HTML, under a strict CSP.
app.get('/api/artifacts/:id/:revision', async (req: Request, res: Response) => {
  await serveFetch(handleArtifacts)(req, res);
});

app.listen(port, () => {
  console.log(`Tutor API listening on port ${port}`);
});
