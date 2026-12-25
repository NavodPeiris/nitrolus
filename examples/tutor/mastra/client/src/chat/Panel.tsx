import type { IconName, Tone } from '@shared/tools-meta';
import { Composer } from './Composer';
import { History } from './History';
import { Avatar, KitIcon, type Icon } from './icons';
import { Thread } from './Thread';
import type { Tutor } from './use-tutor';
import { WalkthroughPlayer } from './Walkthrough';

/** The empty chat's tiles: each sends its label and forces its tool. */
const STARTERS: { label: string; toolChoice: string; icon: IconName; tone: Tone }[] = [
  { label: 'Run my query', toolChoice: 'run-query', icon: 'play', tone: 'success' },
  { label: 'Walk me through it', toolChoice: 'code-walkthrough', icon: 'play', tone: 'success' },
  { label: 'Quiz me', toolChoice: 'quiz', icon: 'question', tone: 'warning' },
  { label: 'Show the tables', toolChoice: 'sample-rows', icon: 'table', tone: 'info' },
];

function HeaderButton({ label, icon, onClick }: { label: string; icon: Icon; onClick: () => void }) {
  return (
    <button type="button" className="nl-header-button" onClick={onClick} aria-label={label} title={label}>
      <KitIcon name={icon} className="nl-header-icon" />
    </button>
  );
}

/** The assistant panel: header, empty state or thread, and the message box.
 * No fullscreen on a phone (`mobile`), where the chat fills a sheet. */
export function TutorPanel({ tutor, mobile, onClose }: { tutor: Tutor; mobile: boolean; onClose: () => void }) {
  const { fullscreen, stage } = tutor;
  const composer = <Composer tutor={tutor} />;
  return (
    <div className="nl-chat-shell" data-fullscreen={fullscreen || undefined}>
      <div className="nl-header">
        <div className="nl-header-start">
          <span className="nl-brand">
            <Avatar />
            <span className="nl-brand-name">SQL tutor</span>
          </span>
        </div>
        <div className="nl-header-actions">
          <HeaderButton label="Chat history" icon="history" onClick={() => tutor.setHistoryOpen(!tutor.historyOpen)} />
          <HeaderButton label="New chat" icon="new-chat" onClick={() => tutor.switchTo()} />
          {!mobile && (
            <HeaderButton label={fullscreen ? 'Exit full screen' : 'Enter full screen'} icon={fullscreen ? 'minimize' : 'maximize'} onClick={tutor.toggleFullscreen} />
          )}
          <HeaderButton label="Close" icon="close" onClick={onClose} />
        </div>
      </div>
      <div className="nl-chat-shell-content" data-staged={!!stage || undefined}>
        <div className="nl-chat-shell-thread" data-staged={!!stage || undefined} data-mobile={mobile || undefined}>
          {tutor.historyOpen && (
            <History
              lessonId={tutor.lessonId}
              activeId={tutor.threadId}
              activeBusy={tutor.streaming}
              onSelect={(id) => (id === tutor.threadId ? tutor.setHistoryOpen(false) : tutor.switchTo(id))}
              onDeleted={(id) => {
                if (id !== tutor.threadId) return;
                tutor.switchTo();
                tutor.setHistoryOpen(true);
              }}
              onClose={() => tutor.setHistoryOpen(false)}
            />
          )}
          {/* Hidden, not unmounted, so the thread keeps its place. */}
          <div className="nl-chat-shell-thread-body" hidden={tutor.historyOpen}>
            <div className="nl-chat-shell-conversation">
              {tutor.messages.length > 0 ? (
                <>
                  <Thread tutor={tutor} />
                  {composer}
                </>
              ) : (
                <div className="nl-empty">
                  <div className="nl-empty-body">
                    <div className="nl-empty-inner">
                      <div className="nl-empty-intro">
                        <span className="nl-empty-hero">
                          <Avatar size="lg" />
                        </span>
                        <div className="nl-empty-greeting">
                          <span className="nl-empty-title">Stuck on a query?</span>
                          <span className="nl-empty-subtitle">I can see your editor.</span>
                        </div>
                      </div>
                      <section aria-label="Actions" className="nl-empty-starters">
                        {STARTERS.map((starter) => (
                          <button key={starter.label} type="button" className="nl-empty-starter" onClick={() => void tutor.send(starter.label, { toolChoice: starter.toolChoice })}>
                            <KitIcon name={starter.icon} className="nl-empty-starter-icon" tone={starter.tone} />
                            <span>{starter.label}</span>
                          </button>
                        ))}
                      </section>
                    </div>
                  </div>
                  <div className="nl-empty-composer">{composer}</div>
                </div>
              )}
            </div>
          </div>
        </div>
        {stage && (
          // The stage: the player beside the thread, filling the rest; on a
          // phone it takes the thread's place.
          <WalkthroughPlayer key={stage.id} walkthrough={stage.walkthrough} onClose={tutor.closeStage} onStep={tutor.setOnScreen} />
        )}
      </div>
    </div>
  );
}
