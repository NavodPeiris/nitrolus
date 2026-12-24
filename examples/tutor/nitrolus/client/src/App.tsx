import { useState } from 'react';
import { chatAttachments, useAssistant, useChatReadable, useMediaQuery } from 'nitrolus/react';
import { createHighlighter } from '@tanstack/highlight/core';
import { sql } from '@tanstack/highlight/languages/sql';
import { createTanStackMarkdownHighlighter } from '@tanstack/highlight/markdown';
import { artifactCard } from 'nitrolus/artifacts/react';
import type { ToolRenderer } from 'nitrolus/react';
import { AssistantInspector, AssistantLauncher, AssistantPanel, AssistantSheet, KitIcon, Markdown, type ChatStarter } from 'nitrolus/ui';
import { History } from './History';
import { manifest } from './tools.gen';

/** Replies as markdown with SQL coloured; defined once, outside render. */
const highlighter = createTanStackMarkdownHighlighter(createHighlighter({ languages: [sql] }));
const ReplyText = ({ value }: { value: string }) => <Markdown value={value} highlighter={highlighter} />;
/** Files upload to the chat endpoint's `/upload` and show from its `/file`. */
const ATTACHMENTS = chatAttachments('/api/chat');
/** Pages (`/artifact`): a card in the thread that opens the page in a
 * dialog, where it plays in a sandboxed viewer with its steps as a
 * timeline, revisions and a theme switch. */
const ArtifactPage = artifactCard({
  api: '/api/artifacts',
  shellUrl: '/artifact-viewer',
  theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
});
const ArtifactCard: ToolRenderer = ({ call }) => <ArtifactPage call={call} props={call.output} />;
// Code walkthroughs need nothing here: the built-in card opens them beside
// the thread, or in its place on a phone.
const RENDERERS = { 'create-artifact': ArtifactCard, 'revise-artifact': ArtifactCard };

/** A kit icon for a starter tile. */
const icon =
  (name: 'play' | 'table' | 'question' | 'sparkle'): ChatStarter['icon'] =>
  ({ className }) => <KitIcon name={name} className={className} />;

const LESSONS = [
  { id: 'joins', title: 'Joining tables', starter: 'SELECT * FROM orders JOIN customers' },
  { id: 'group-by', title: 'Grouping and totals', starter: 'SELECT customer, SUM(total) FROM orders' },
];

/** The empty chat's tiles: each runs its tool. */
const STARTERS = [
  { id: 'run', label: 'Run my query', toolChoice: 'run-query', icon: icon('play'), tone: 'success' as const },
  { id: 'walk', label: 'Walk me through it', toolChoice: 'code-walkthrough', icon: icon('play'), tone: 'success' as const },
  { id: 'quiz', label: 'Quiz me', toolChoice: 'quiz', icon: icon('question'), tone: 'warning' as const },
  { id: 'rows', label: 'Show the tables', toolChoice: 'sample-rows', icon: icon('table'), tone: 'info' as const },
];

/** Whether the chat is open, kept by the page: it stays as it was when the
 * lesson changes or the window crosses the phone width. */
interface ChatOpen {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** The assistant: one hook for the behaviour, one component for the panel:
 * a column beside the lesson, or a sheet over it on a phone. Closed, the
 * floating button opens either. */
function Tutor({ lessonId, mobile, open, onOpenChange }: { lessonId: string; mobile: boolean } & ChatOpen) {
  const assistant = useAssistant({
    api: '/api/chat',
    chatKey: `lesson:${lessonId}`, // each lesson keeps its own conversation
    context: () => ({ lessonId }), // checked by the server's defineContext
    tools: manifest, // built-in cards, `/rows`, answers continue the turn
    attachments: ATTACHMENTS, // images upload to the server before the turn
    mentions: 'server', // what `@` offers comes from the server's mentions.list
    mobile, // a walkthrough takes the thread's place instead of opening beside it
  });
  const panel = {
    assistant,
    brand: 'SQL tutor',
    Markdown: ReplyText,
    renderers: RENDERERS,
    history: (
      <History
        lessonId={lessonId}
        activeId={assistant.chatId}
        onClose={assistant.history.close}
        // A reply still being written would save its chat again.
        activeBusy={assistant.isStreaming}
        onDeleted={(id) => {
          if (id !== assistant.chatId) return;
          assistant.newChat(); // closes the history, so open it again
          assistant.history.toggle();
        }}
        // The open chat is already on screen (and may be mid-reply).
        onSelect={(id) => (id === assistant.chatId ? assistant.history.close() : void assistant.history.select(id))}
      />
    ),
    empty: {
      title: 'Stuck on a query?',
      subtitle: 'I can see your editor.',
      starters: STARTERS.map(({ label, toolChoice, ...starter }) => ({
        ...starter,
        label,
        onClick: () => void assistant.send(label, { toolChoice }),
      })),
    },
  };
  return (
    <>
      {mobile ? (
        <AssistantSheet {...panel} open={open} onOpenChange={onOpenChange} />
      ) : (
        <>
          {/* Hidden, not unmounted, so the thread keeps its place. */}
          <aside className="assistant" hidden={!open}>
            <AssistantPanel {...panel} onClose={() => onOpenChange(false)} />
          </aside>
          {!open && (
            <AssistantLauncher label="Open SQL tutor" streaming={assistant.isStreaming} onClick={() => onOpenChange(true)} />
          )}
        </>
      )}
      {import.meta.env.DEV && <AssistantInspector assistant={assistant} renderers={RENDERERS} Markdown={ReplyText} />}
    </>
  );
}

const PHONE = '(max-width: 800px)';

export function App() {
  const [lesson, setLesson] = useState(LESSONS[0]!);
  const [code, setCode] = useState(lesson.starter);
  const mobile = useMediaQuery(PHONE);
  // Open beside the lesson on a wide screen, closed over it on a phone.
  const [chatOpen, setChatOpen] = useState(() => !matchMedia(PHONE).matches);
  // What the page shows, sent with each message and read by the model.
  useChatReadable({ description: 'Code in the editor', value: code });

  return (
    <div className="page" data-chat={chatOpen && !mobile ? 'open' : undefined}>
      <main className="lesson">
        <nav>
          {LESSONS.map((item) => (
            <button
              key={item.id}
              aria-pressed={item.id === lesson.id}
              onClick={() => {
                setLesson(item);
                setCode(item.starter);
              }}
            >
              {item.title}
            </button>
          ))}
        </nav>
        <h1>{lesson.title}</h1>
        <label htmlFor="editor">Your query</label>
        <textarea id="editor" value={code} onChange={(event) => setCode(event.target.value)} rows={8} />
      </main>
      <Tutor key={lesson.id} lessonId={lesson.id} mobile={mobile} open={chatOpen} onOpenChange={setChatOpen} />
    </div>
  );
}
