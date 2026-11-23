import { useState } from 'react';
import { useAssistant, useChatReadable } from 'nitrolus/react';
import { AssistantInspector, AssistantPanel } from 'nitrolus/ui';
import { manifest } from './tools.gen';

const LESSONS = [
  { id: 'joins', title: 'Joining tables', starter: 'SELECT * FROM orders JOIN customers' },
  { id: 'group-by', title: 'Grouping and totals', starter: 'SELECT customer, SUM(total) FROM orders' },
];

/** The assistant: one hook for the behaviour, one component for the panel. */
function Tutor({ lessonId }: { lessonId: string }) {
  const assistant = useAssistant({
    api: '/api/chat',
    chatKey: `lesson:${lessonId}`, // each lesson keeps its own conversation
    context: () => ({ lessonId }), // checked by the server's defineContext
    tools: manifest, // built-in cards, `/rows`, answers continue the turn
  });
  return (
    <>
      <AssistantPanel
        assistant={assistant}
        brand="SQL tutor"
        empty={{
          title: 'Stuck on a query?',
          subtitle: 'I can see your editor.',
          starters: [
            { id: 'rows', label: 'Show me some rows', onClick: () => void assistant.send('Show me some rows') },
            { id: 'level', label: 'Check my level', onClick: () => void assistant.send('Check my level') },
          ],
        }}
      />
      {import.meta.env.DEV && <AssistantInspector assistant={assistant} />}
    </>
  );
}

export function App() {
  const [lesson, setLesson] = useState(LESSONS[0]!);
  const [code, setCode] = useState(lesson.starter);
  // What the page shows, sent with each message and read by the model.
  useChatReadable({ description: 'Code in the editor', value: code });

  return (
    <div className="page">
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
      <aside className="assistant">
        <Tutor key={lesson.id} lessonId={lesson.id} />
      </aside>
    </div>
  );
}
