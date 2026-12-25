// First, so the other modules read the settings from .env.
import './config/env';
import express, { type Express, type Request, type Response } from 'express';
import { serveFetch } from './http';
import { tutorApi } from './tutor/handlers';

const app: Express = express();
const port = Number(process.env.PORT ?? 3000);

// The tutor: each `tutorApi` function (tutor/handlers.ts) takes a Fetch
// Request and returns a Response, using the Mastra instance (src/mastra).
// `serveFetch` runs it on Express and stops the agent when the browser
// disconnects. Your own logging or database work can go before or after it
// in each route.

// Sends a message, an edit or an answer, and streams the reply.
app.post('/tutor/chat', async (req: Request, res: Response) => {
  await serveFetch(tutorApi.chat)(req, res);
});

// ?threadId=: a thread from Mastra memory.
app.get('/tutor/history', async (req: Request, res: Response) => {
  await serveFetch(tutorApi.history)(req, res);
});

// ?lessonId=: the learner's past chats on a lesson, for the history panel.
app.get('/tutor/threads', async (req: Request, res: Response) => {
  await serveFetch(tutorApi.threads)(req, res);
});

// ?threadId=: deletes a past chat.
app.delete('/tutor/threads', async (req: Request, res: Response) => {
  await serveFetch(tutorApi.deleteThread)(req, res);
});

// Attaches an image (form field `file`).
app.post('/tutor/upload', async (req: Request, res: Response) => {
  await serveFetch(tutorApi.upload)(req, res);
});

// An attached image.
app.get('/tutor/files/:id', async (req: Request, res: Response) => {
  await serveFetch(tutorApi.file)(req, res);
});

// A page's name and revisions.
app.get('/tutor/pages/:id', async (req: Request, res: Response) => {
  await serveFetch(tutorApi.pageInfo)(req, res);
});

// A revision's HTML, under a strict CSP.
app.get('/tutor/pages/:id/:revision', async (req: Request, res: Response) => {
  await serveFetch(tutorApi.pageContent)(req, res);
});

app.listen(port, () => {
  console.log(`Tutor API listening on port ${port}`);
});
