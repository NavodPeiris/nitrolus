import { useState } from 'react';
import { useMediaQuery } from './chat/sheet';
import { Tutor } from './chat/Tutor';

const LESSONS = [
  { id: 'joins', title: 'Joining tables', starter: 'SELECT * FROM orders JOIN customers' },
  { id: 'group-by', title: 'Grouping and totals', starter: 'SELECT customer, SUM(total) FROM orders' },
];

const PHONE = '(max-width: 800px)';

export function App() {
  const [lesson, setLesson] = useState(LESSONS[0]!);
  const [code, setCode] = useState(lesson.starter);
  const mobile = useMediaQuery(PHONE);
  // Open beside the lesson on a wide screen, closed over it on a phone.
  const [chatOpen, setChatOpen] = useState(() => !matchMedia(PHONE).matches);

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
      {/* The editor's code goes with each message (the reference's useChatReadable). */}
      <Tutor key={lesson.id} lessonId={lesson.id} code={code} mobile={mobile} open={chatOpen} onOpenChange={setChatOpen} />
    </div>
  );
}
