import { CopilotKitProvider, useAgentContext } from '@copilotkit/react-core/v2';
import { useMemo, useState } from 'react';
import { TutorPanel } from './tutor/panel';
import { useTutorTools } from './tutor/register';
import { useMediaQuery } from './tutor/sheet';

const LESSONS = [
  { id: 'joins', title: 'Joining tables', starter: 'SELECT * FROM orders JOIN customers' },
  { id: 'group-by', title: 'Grouping and totals', starter: 'SELECT customer, SUM(total) FROM orders' },
];

/** What the page shows, sent with each run and read by the model. */
function EditorContext({ code }: { code: string }) {
  useAgentContext({ description: 'Code in the editor', value: code });
  return null;
}

/** The tool UIs, registered once for every lesson's chat. */
function TutorTools() {
  useTutorTools();
  return null;
}

const PHONE = '(max-width: 800px)';

export function App() {
  const [lesson, setLesson] = useState(LESSONS[0]!);
  const [code, setCode] = useState(lesson.starter);
  const mobile = useMediaQuery(PHONE);
  // Open beside the lesson on a wide screen, closed over it on a phone.
  const [chatOpen, setChatOpen] = useState(() => !matchMedia(PHONE).matches);
  // The page the learner is on, forwarded with every run and checked by the server.
  const properties = useMemo(() => ({ lessonId: lesson.id }), [lesson.id]);

  return (
    <CopilotKitProvider runtimeUrl="/api/copilotkit" properties={properties} showDevConsole={false} enableInspector={false}>
      <EditorContext code={code} />
      <TutorTools />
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
        <TutorPanel key={lesson.id} lessonId={lesson.id} mobile={mobile} open={chatOpen} onOpenChange={setChatOpen} />
      </div>
    </CopilotKitProvider>
  );
}
