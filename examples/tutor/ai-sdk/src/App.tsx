import { useState, useSyncExternalStore } from 'react';
import { Tutor } from './chat/Panel';

const LESSONS = [
  { id: 'joins', title: 'Joining tables', starter: 'SELECT * FROM orders JOIN customers' },
  { id: 'group-by', title: 'Grouping and totals', starter: 'SELECT customer, SUM(total) FROM orders' },
];

const PHONE = '(max-width: 800px)';
const isPhone = () => matchMedia(PHONE).matches;
const watchPhone = (onChange: () => void) => {
  const list = matchMedia(PHONE);
  list.addEventListener('change', onChange);
  return () => list.removeEventListener('change', onChange);
};

// The page around the chat, as in the reference's App. The one change: the
// editor's code goes to the panel as a prop (the reference's
// `useChatReadable` is a Nitrolus hook), and the panel sends it with each turn.
export function App() {
  const [lesson, setLesson] = useState(LESSONS[0]!);
  const [code, setCode] = useState(lesson.starter);
  const mobile = useSyncExternalStore(watchPhone, isPhone);
  // Open beside the lesson on a wide screen, closed over it on a phone.
  const [chatOpen, setChatOpen] = useState(() => !isPhone());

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
      <Tutor key={lesson.id} lessonId={lesson.id} code={code} mobile={mobile} open={chatOpen} onOpenChange={setChatOpen} />
    </div>
  );
}
