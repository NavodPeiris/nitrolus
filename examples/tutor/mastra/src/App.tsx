import { useState } from 'react';
import { TutorPanel } from './chat/Panel';
import { Launcher, TutorSheet, useMediaQuery } from './chat/Sheet';
import { useTutor } from './chat/use-tutor';

/** Whether the chat is open, kept by the page: it stays as it was when the
 * lesson changes or the window crosses the phone width. */
interface ChatOpen {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** The assistant, given the lesson and what the editor shows: a column
 * beside the lesson, or a sheet over it on a phone. Closed, the floating
 * button opens either. */
function Tutor({ lessonId, code, mobile, open, onOpenChange }: { lessonId: string; code: string; mobile: boolean } & ChatOpen) {
  const tutor = useTutor({ lessonId, editorCode: code, mobile });
  if (mobile) return <TutorSheet tutor={tutor} open={open} onOpenChange={onOpenChange} label="Open SQL tutor" />;
  return (
    <>
      {/* Hidden, not unmounted, so the thread keeps its place. */}
      <aside className="assistant" hidden={!open}>
        <TutorPanel tutor={tutor} mobile={false} onClose={() => onOpenChange(false)} />
      </aside>
      {!open && <Launcher label="Open SQL tutor" streaming={tutor.streaming} onClick={() => onOpenChange(true)} />}
    </>
  );
}

const PHONE = '(max-width: 800px)';

// ── Shared with the reference (copied): the lesson page around the chat ──

const LESSONS = [
  { id: 'joins', title: 'Joining tables', starter: 'SELECT * FROM orders JOIN customers' },
  { id: 'group-by', title: 'Grouping and totals', starter: 'SELECT customer, SUM(total) FROM orders' },
];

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
      <Tutor key={lesson.id} lessonId={lesson.id} code={code} mobile={mobile} open={chatOpen} onOpenChange={setChatOpen} />
    </div>
  );
}
