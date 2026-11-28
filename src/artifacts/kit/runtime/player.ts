/**
 * The kit's present(): plays a compiled scene script as an autoplaying slideshow.
 * Seeking replays earlier scenes instantly into a fresh stage (a new
 * Generation), so custom functions that follow the ctx contract stay
 * deterministic and seekable without managing state themselves.
 */
import { type Action, type CompiledScript, type DistObject, type Scene, type TableObject, type Tone } from '../core/scene.js';
import { columnFormula, exprColumns, rowEvaluation, type Expr, type Dialect } from '../core/expr.js';
import { ChartView } from './chart.js';
import { columnIndex, evaluate, type Row, type Table, type Where } from '../core/sql.js';
import { Cancelled, Generation, hash, type Scope, seeded } from './playback.js';
import { MOTION, runningPace, verdictPace } from '../core/timing.js';
import { LIMITS } from '../core/limits.js';
import { clearTone, CodeView, DistView, el, formatCell, StageView, TableView, viewFor, type View as ObjectView } from './views.js';
import { names } from './names.js';

type View = ObjectView | ChartView;
import { sampleValues } from './sampling.js';
import { buildRecap, callout, ideasOf, pitfallOf } from './recap.js';

export type CustomContext = {
  stage: HTMLElement;
  args: unknown;
  instant: boolean;
  reducedMotion: boolean;
  random: () => number;
  wait: (ms: number) => Promise<void>;
  animate: (element: Element, keyframes: Keyframe[], options?: KeyframeAnimationOptions) => Promise<void>;
  tween: (ms: number, step: (progress: number) => void) => Promise<void>;
  signal: AbortSignal;
  state: Record<string, unknown>;
  color: (token: string) => string;
  three: unknown;
};
export type CustomFn = (ctx: CustomContext, args: unknown) => unknown;
export type Registration = { fn: CustomFn; fallback?: CustomFn };

export type ThreeExtension = {
  available(): boolean;
  create(
    container: HTMLElement,
    options: {
      reducedMotion: boolean;
      track: (dispose: () => void) => void;
      tween: (ms: number, step: (p: number) => void) => Promise<void>;
      isPaused: () => boolean;
    },
  ): unknown;
};

type Hooks = { color: (token: string) => string; three: () => ThreeExtension | undefined };

const reducedMotionQuery = () => {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)');
  } catch {
    return undefined;
  }
};

export class Player {
  private gen: Generation;
  private index = 0;
  private running = false;
  private ended = false;
  private views = new Map<string, View>();
  private built = new Set<string>();
  private threeHandles = new Map<string, unknown>();
  private elapsed = 0;
  /** True while a scene's actions run; its progress stays short of full until they finish. */
  private acting = false;
  private lastFrame = 0;
  private readonly reduced: boolean;
  private readonly root: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly end: HTMLElement;
  private readonly recap: HTMLElement;
  private readonly recapButton: HTMLButtonElement;
  private readonly rail: HTMLElement;
  private readonly railList: HTMLElement;
  private readonly items: HTMLButtonElement[] = [];
  private readonly fills: HTMLElement[] = [];
  private readonly status: HTMLElement;
  private readonly statusLabel: HTMLElement;
  private readonly playButton: HTMLButtonElement;
  private readonly prevButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly railToggle: HTMLButtonElement;
  private readonly live: HTMLElement;
  private readonly error: HTMLElement;
  private readonly kicker: HTMLElement;
  private readonly headline: HTMLElement;
  /** Film: the caption under the headline, the scene's big answer, the dock's counter and progress. */
  private readonly sub: HTMLElement;
  private readonly answer: HTMLElement;
  /** What is happening now: each action's narration, then the step's why. */
  private readonly say: HTMLElement;
  private readonly counter: HTMLElement;
  private readonly progress: HTMLElement;
  private readonly film: boolean;
  private idleTimer = 0;
  private readonly links: SVGSVGElement;
  /** The "try it" bar, shown after playback when the script has a vary control. */
  private readonly tryBar: HTMLElement;
  private autoPaused = false;
  /**
   * Per 3D stage, the scope of the last call that drew on it. The 3D handle
   * outlives a call, so its movements join that scope, including ones queued
   * to start after the call returned: they stop at that call's deadline, or at
   * once if it has passed. A newer drawing cancels the older scope first, so no
   * 3D work on a stage outlives the latest drawing's deadline.
   */
  private threeScopes = new Map<string, Scope>();
  private destroyed = false;
  private userScrolledAt = 0;
  private railScrolledAt = 0;
  private autoScrolling = 0;
  private lastReport = 0;
  private reportedKey = '';

  constructor(
    host: HTMLElement,
    private readonly script: CompiledScript,
    private readonly registry: Map<string, Registration>,
    private readonly hooks: Hooks,
  ) {
    this.reduced = reducedMotionQuery()?.matches ?? false;
    this.gen = new Generation(false, this.reduced);
    const scenes = script.scenes;

    // Left: what this is, then the stage the scenes draw on.
    // A film plays like a short video: one idea per scene, no step list, and
    // floating controls that fade while it plays (see kit.css .nlk-film).
    this.film = script.format === 'film';
    this.root = el('div', this.film ? 'nlk nlk-film' : 'nlk');
    this.root.tabIndex = -1;
    const main = el('div', 'nlk-main');
    const head = el('header', 'nlk-head');
    // Recap: every step and its result on one page, for review after (or
    // instead of) watching. Playback pauses while it's open.
    this.recapButton = el('button', 'nlk-recap-toggle') as HTMLButtonElement;
    this.recapButton.type = 'button';
    this.recapButton.setAttribute('aria-pressed', 'false');
    this.recapButton.append(icon('recap'), el('span', '', 'Notes'));
    this.recapButton.addEventListener('click', () => (this.recap.hidden ? this.openRecap() : this.closeRecap(true)));
    const headRow = el('div', 'nlk-head-row');
    headRow.append(el('span', 'nlk-chip nlk-chip-accent', topicOf(script)), this.recapButton);
    head.append(headRow, el('h1', 'nlk-title', script.title));
    this.recap = el('section', 'nlk-recap');
    this.recap.hidden = true;
    this.recap.setAttribute('aria-label', 'Notes');
    this.stage = el('div', 'nlk-stage');
    this.end = el('div', 'nlk-end');
    this.end.hidden = true;
    this.error = el('div', 'nlk-error');
    this.error.setAttribute('role', 'alert');
    this.error.hidden = true;
    // The current step, big: a mono kicker and a headline whose words drift in.
    const sceneHead = el('div', 'nlk-scene-head');
    sceneHead.setAttribute('aria-hidden', 'true');
    this.kicker = el('p', 'nlk-kicker');
    this.headline = el('p', 'nlk-headline');
    this.sub = el('p', 'nlk-sub');
    sceneHead.append(this.kicker, this.headline, this.sub);
    this.links = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.links.setAttribute('class', 'nlk-links');
    this.links.setAttribute('aria-hidden', 'true');
    const stageWrap = el('div', 'nlk-stage-wrap');
    this.tryBar = el('div', 'nlk-try');
    this.tryBar.hidden = true;
    this.answer = el('div', 'nlk-answer');
    this.answer.hidden = true;
    this.say = el('div', 'nlk-say');
    this.say.setAttribute('aria-hidden', 'true');
    // Room for the narration is kept from the start, so the visuals don't jump when it arrives.
    if (scenes.some((scene) => scene.why || scene.actions.some((action) => action.say))) this.root.classList.add('nlk-narrated');
    stageWrap.append(this.error, this.tryBar, this.stage, this.answer, this.say, this.links, this.end);
    main.append(head, sceneHead, stageWrap, this.recap);

    // Right: every step, like song lyrics. The current one is lit and kept
    // centred; the others stay readable but dimmed. Playback controls sit in
    // the rail's header, so nothing floats over the content.
    this.rail = el('aside', 'nlk-rail');
    this.rail.setAttribute('aria-label', 'Steps');
    const railHead = el('div', 'nlk-rail-head');
    this.status = el('span', 'nlk-status');
    this.status.append(el('span', 'nlk-status-dot'));
    this.statusLabel = el('span', '', 'Paused');
    this.status.append(this.statusLabel);
    this.playButton = el('button', 'nlk-play');
    this.playButton.type = 'button';
    this.playButton.addEventListener('click', () => this.toggle());
    // Previous / play / next, grouped like a media control; the step list
    // below jumps anywhere, these step one at a time (same as the arrow keys).
    this.prevButton = navButton('previous', 'Previous step', () => this.step(-1));
    this.nextButton = navButton('next', 'Next step', () => this.step(1));
    const controls = el('div', 'nlk-controls');
    controls.append(this.prevButton, this.playButton, this.nextButton);
    // On phones the list is a bottom sheet, collapsed to the current step so
    // it never covers the visuals; this button opens the whole list.
    this.railToggle = el('button', 'nlk-rail-toggle') as HTMLButtonElement;
    this.railToggle.type = 'button';
    this.railToggle.append(el('span', 'nlk-rail-toggle-text', `${scenes.length} steps`), icon('chevron'));
    this.railToggle.addEventListener('click', () => this.setRailOpen(this.rail.dataset.collapsed !== undefined));
    railHead.append(this.status, el('span', 'nlk-rail-count', `${scenes.length} steps`), this.railToggle);
    this.counter = el('span', 'nlk-dock-count');
    this.progress = el('span', 'nlk-dock-fill');
    if (this.film) {
      const dock = el('div', 'nlk-dock');
      dock.setAttribute('role', 'group');
      dock.setAttribute('aria-label', 'Playback');
      const line = el('span', 'nlk-dock-line');
      line.append(this.progress);
      dock.append(controls, this.counter, line);
      stageWrap.append(dock);
      // A tap on the picture pauses or plays, as in a video.
      stageWrap.addEventListener('click', (event) => {
        // Not while "try it" is open: the learner is reading its result, and the film has ended.
        // The path as dispatched: a button that redraws its icon leaves event.target detached by now.
        if (this.tryBar.hidden && !event.composedPath().some((node) => node instanceof Element && node.matches('button, a, input, select, .nlk-dock, .nlk-end'))) this.toggle();
      });
      // Space works wherever the page has focus, not only inside the player.
      addEventListener('keydown', (event) => event.target === document.body && this.recap.hidden && this.key(event));
      for (const type of ['pointermove', 'pointerdown', 'keydown', 'focusin'] as const) this.root.addEventListener(type, () => this.wake());
    } else railHead.append(controls);
    this.railList = el('ol', 'nlk-rail-list');
    scenes.forEach((scene, i) => {
      const item = el('li');
      const button = el('button', 'nlk-step');
      button.type = 'button';
      button.setAttribute('aria-label', `Step ${i + 1} of ${scenes.length}: ${scene.title}`);
      const body = el('span', 'nlk-step-body');
      const bar = el('span', 'nlk-step-bar');
      const fill = el('span', 'nlk-step-fill');
      bar.append(fill);
      body.append(el('span', 'nlk-step-title', scene.title), el('span', 'nlk-step-text', scene.caption), bar);
      button.append(el('span', 'nlk-step-num', String(i + 1)), body);
      button.addEventListener('click', () => this.seek(i, this.isPlaying() || this.ended));
      item.append(button);
      this.railList.append(item);
      this.items.push(button);
      this.fills.push(fill);
    });
    this.rail.append(railHead, this.railList);
    this.setRailOpen(false);
    this.live = el('div', 'nlk-marker nlk-live');
    this.live.setAttribute('aria-live', 'polite');
    this.root.append(main, this.rail, this.live);
    host.replaceChildren(this.root);
    this.setPlayLabel(false);

    // Learner scrolling of the step list pauses its auto-centring for a moment.
    for (const type of ['wheel', 'touchmove'] as const)
      this.railList.addEventListener(type, () => {
        if (Date.now() - this.autoScrolling > 800) this.railScrolledAt = Date.now();
      }, { passive: true });
    spotlight(this.root, this.reduced);

    this.root.addEventListener('keydown', (event) => this.key(event));
    // Input that only a person produces marks a manual scroll; our own
    // smooth scrolls don't count.
    for (const type of ['wheel', 'touchmove'] as const)
      addEventListener(type, () => {
        if (Date.now() - this.autoScrolling > 800) this.userScrolledAt = Date.now();
      }, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.autoPause();
      else this.autoResume();
    });
    if (typeof IntersectionObserver === 'function') {
      const observer = new IntersectionObserver((entries) => {
        if (entries[0].intersectionRatio < 0.2) this.autoPause();
        else this.autoResume();
      }, { threshold: [0, 0.2, 1] });
      observer.observe(this.stage);
    }
    // A viewer that shows the timeline in its own header acknowledges with
    // playback-host (then the rail drops its own progress fills) and sends
    // seek/toggle commands. Only messages from the direct parent are accepted.
    if (window.parent !== window)
      addEventListener('message', (event) => {
        if (event.source !== window.parent) return;
        const data = event.data as { type?: unknown; command?: unknown; step?: unknown } | null;
        if (data?.type === `${names.namespace}:playback-host`) this.root.classList.add('nlk-hosted');
        else if (data?.type === `${names.namespace}:playback-command`) {
          if (data.command === 'toggle') this.toggle();
          else if (data.command === 'seek' && Number.isInteger(data.step) && (data.step as number) >= 0 && (data.step as number) < scenes.length)
            void this.seek(data.step as number, this.isPlaying());
        }
      });
    addEventListener('pagehide', () => this.destroy());
    requestAnimationFrame((now) => this.frame(now));

    void this.seek(0, false).then(() => {
      // Autoplay unless the learner prefers reduced motion: then Play starts it.
      if (!this.reduced) setTimeout(() => !this.running && !this.ended && this.index === 0 && this.recap.hidden && this.play(), 500);
    });
  }

  // ---------- controls ----------

  private atSceneStart() {
    return !this.running || this.elapsed < 600;
  }

  private key(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (event.key === 'Escape' && !this.recap.hidden) return this.closeRecap(true);
    // While the recap is open its own buttons work as buttons; playback shortcuts wait.
    if (!this.recap.hidden || target.closest('button, input, select, textarea, a')) return;
    if (event.key === ' ' || event.key === 'k') {
      event.preventDefault();
      this.toggle();
    } else if (event.key === 'ArrowRight') this.step(1);
    else if (event.key === 'ArrowLeft') this.step(-1);
    else if (event.key === 'Home') this.seek(0, this.isPlaying());
  }

  private isPlaying() {
    return this.running && !this.gen.isPaused;
  }

  private toggle() {
    if (!this.recap.hidden && !this.isPlaying()) this.closeRecap(false);
    if (this.ended) return void this.seek(0, true);
    if (!this.running) return this.play();
    if (this.gen.isPaused) this.resume();
    else this.pause();
  }

  private play() {
    if (this.running) return this.resume();
    this.running = true;
    this.autoPaused = false;
    this.setPlayLabel(true);
    void this.loop(this.gen);
  }

  private pause() {
    this.gen.pause();
    this.autoPaused = false;
    this.setPlayLabel(false);
  }

  private resume() {
    this.gen.resume();
    this.autoPaused = false;
    this.setPlayLabel(true);
  }

  private autoPause() {
    if (this.isPlaying()) {
      this.gen.pause();
      this.autoPaused = true;
      this.setPlayLabel(false);
    }
  }

  private autoResume() {
    if (this.autoPaused && !document.hidden) this.resume();
  }

  /**
   * Tells a hosting viewer where playback is, so it can show the timeline in
   * its own header. Numbers and booleans only, never caption text: the host
   * renders its own labels. Sent on every change, and about 4 times a second
   * while playing. A page with no host (a download) sends nothing.
   */
  private report(share: number) {
    if (window.parent === window) return;
    const now = performance.now();
    const key = `${this.index}|${this.isPlaying()}|${this.ended}`;
    if (key === this.reportedKey && (!this.isPlaying() || now - this.lastReport < 250)) return;
    this.reportedKey = key;
    this.lastReport = now;
    // The artifact runs in an opaque-origin sandbox and cannot know the viewer's
    // origin, so it targets '*' like the theme bridge. The message holds only
    // step numbers and booleans, and the viewer shell accepts it only from its
    // own artifact frame (event.source).
    window.parent.postMessage( // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
      { type: `${names.namespace}:playback`, steps: this.script.scenes.length, step: this.index, progress: Math.round(share * 1000) / 1000, playing: this.isPlaying(), ended: this.ended },
      '*',
    );
  }

  private setPlayLabel(playing: boolean) {
    const state = this.ended ? 'done' : playing ? 'running' : 'paused';
    const label = state === 'done' ? 'Replay' : playing ? 'Pause' : 'Play';
    this.playButton.replaceChildren(icon(state === 'done' ? 'replay' : playing ? 'pause' : 'play'));
    this.playButton.setAttribute('aria-label', label);
    this.playButton.title = label;
    this.status.dataset.state = state;
    if (this.film) this.wake();
    this.statusLabel.textContent = state === 'done' ? 'Done' : playing ? 'Running' : 'Paused';
  }

  private frame(now: number) {
    if (this.destroyed) return;
    const dt = this.lastFrame ? now - this.lastFrame : 0;
    this.lastFrame = now;
    if (this.isPlaying()) this.elapsed += dt;
    const scene = this.script.scenes[this.index];
    const share = this.ended ? 1 : scene ? Math.min(this.acting ? 0.97 : 1, this.elapsed / scene.ms) : 0;
    this.fills.forEach((fill, i) => {
      const value = this.ended || i < this.index ? 1 : i === this.index ? share : 0;
      fill.style.transform = `scaleX(${value.toFixed(4)})`;
    });
    if (this.film) {
      const before = this.script.scenes.slice(0, this.index).reduce((n, s) => n + s.ms, 0);
      this.progress.style.transform = `scaleX(${(this.ended ? 1 : Math.min(1, (before + share * (scene?.ms ?? 0)) / this.script.totalMs)).toFixed(4)})`;
    }
    this.report(share);
    requestAnimationFrame((t) => this.frame(t));
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.gen.cancel();
  }

  // ---------- playback ----------

  /** Rebuilds the stage at the start of scene `k`, then plays from there if asked. */
  async seek(k: number, play: boolean) {
    this.gen.cancel();
    const gen = new Generation(true, this.reduced);
    this.gen = gen;
    this.running = false;
    this.ended = false;
    this.end.hidden = true;
    this.tryBar.hidden = true;
    if (!this.recap.hidden) this.closeRecap(false);
    this.views = new Map();
    this.built = new Set();
    this.threeHandles = new Map();
    this.threeScopes = new Map();
    this.stage.replaceChildren();
    this.links.replaceChildren();
    try {
      for (let j = 0; j < k; j++) await this.runScene(gen, j);
      gen.instant = false;
      this.index = k;
      this.elapsed = 0;
      this.layout(gen, this.script.scenes[k]);
      this.showCaption(k);
      this.setPlayLabel(false);
      if (play) this.play();
    } catch (error) {
      if (!(error instanceof Cancelled)) this.fail(error);
    }
  }

  private async loop(gen: Generation) {
    try {
      while (this.index < this.script.scenes.length) {
        this.elapsed = 0;
        this.showCaption(this.index);
        const scene = this.script.scenes[this.index];
        this.acting = true;
        try {
          await this.runScene(gen, this.index);
        } finally {
          this.acting = false;
        }
        this.showAnswer(this.index);
        // Actions that ran faster than budgeted are padded, so the scene
        // lasts what the compiler counted and the progress bar stays true.
        await gen.wait(Math.max(0, scene.ms - scene.hold - this.elapsed));
        await gen.wait(scene.hold);
        if (this.index === this.script.scenes.length - 1) break;
        this.index++;
      }
      this.finish();
    } catch (error) {
      if (!(error instanceof Cancelled)) this.fail(error);
    }
  }

  private finish() {
    this.gen.pause();
    this.running = false;
    this.ended = true;
    this.setPlayLabel(false);
    this.items.forEach((item) => item.classList.add('nlk-step-done'));
    const box = el('div', 'nlk-card nlk-end-card');
    const again = el('button', 'nlk-cta');
    again.type = 'button';
    again.append(icon('replay'), document.createTextNode('Replay'));
    again.addEventListener('click', () => this.seek(0, true));
    const review = el('button', 'nlk-cta nlk-cta-ghost');
    review.type = 'button';
    review.append(icon('recap'), document.createTextNode('See notes'));
    review.addEventListener('click', () => this.openRecap());
    const actions = el('div', 'nlk-end-actions');
    const vary = this.script.vary;
    if (vary) {
      const tryIt = el('button', 'nlk-cta');
      tryIt.type = 'button';
      tryIt.append(icon('next'), document.createTextNode(`Try it: ${vary.label.toLowerCase()}`));
      tryIt.addEventListener('click', () => this.openTry());
      actions.append(tryIt);
      again.classList.add('nlk-cta-ghost');
    }
    actions.append(again, review);
    box.append(el('span', 'nlk-chip nlk-chip-accent', 'Key takeaway'), el('p', 'nlk-end-text', this.script.takeaway), actions);
    this.end.replaceChildren(box);
    this.end.hidden = false;
    this.live.textContent = `Done. Key takeaway: ${this.script.takeaway}`;
    again.focus({ preventScroll: true });
  }

  /**
   * "Try it": the computed table the script lets the learner vary, with its
   * charts, and one segmented control. Each option's tables were compiled
   * with the script, so switching only morphs to known results.
   */
  private openTry() {
    const vary = this.script.vary!;
    this.end.hidden = true;
    this.gen.cancel();
    const gen = new Generation(false, this.reduced);
    this.gen = gen;
    const shown = [vary.target];
    for (const [id, object] of this.script.objects)
      if (object.type === 'chart' && vary.options[0].tables.has(object.source) && shown.length < 2) shown.push(id);
    this.stage.replaceChildren();
    this.links.replaceChildren();
    for (const id of shown) {
      const view = this.view(gen, id);
      view.clear();
      view.card.classList.remove('nlk-dim', 'nlk-focus');
      this.stage.append(view.card);
    }
    this.stage.dataset.count = String(shown.length);
    const group = el('div', 'nlk-try-options');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', vary.label);
    const buttons = vary.options.map((option, i) => {
      const button = el('button', 'nlk-try-option', option.label) as HTMLButtonElement;
      button.type = 'button';
      button.setAttribute('aria-pressed', String(i === vary.selected));
      button.addEventListener('click', () => {
        buttons.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
        void this.applyVariant(i).catch(() => {});
      });
      return button;
    });
    group.append(...buttons);
    this.tryBar.replaceChildren(el('span', 'nlk-try-label', vary.label), group);
    this.tryBar.hidden = false;
    this.statusLabel.textContent = 'Try it';
    void this.applyVariant(vary.selected).catch(() => {});
    buttons[vary.selected]?.focus({ preventScroll: true });
  }

  /**
   * Shows option `i`. Each choice runs in its own generation and cancels the
   * one before, so a quick second click can't be overtaken by the first
   * choice's motion finishing later: stopped work never touches the table,
   * the chart or the announcement again.
   */
  private async applyVariant(i: number) {
    this.gen.cancel();
    const gen = new Generation(false, this.reduced);
    this.gen = gen;
    const option = this.script.vary!.options[i];
    const runs: Promise<void>[] = [];
    for (const view of this.views.values()) {
      if (!view.card.isConnected) continue;
      if (view instanceof TableView && option.tables.has(view.object.id)) runs.push(this.morph(gen, view, option.tables.get(view.object.id)!, false));
      if (view instanceof ChartView && option.tables.has(view.object.source)) {
        view.render(option.tables.get(view.object.source)!);
        if (!gen.still) runs.push(view.grow((element, keyframes, options) => gen.animate(element, keyframes, options)));
      }
    }
    const target = this.views.get(this.script.vary!.target) as TableView | undefined;
    // The card names the option it shows (a fixed "INNER JOIN" title would lie).
    const name = target?.card.querySelector('.nlk-card-name');
    if (name) name.textContent = `${this.script.vary!.label}: ${option.label}`;
    await Promise.all(runs);
    if (gen !== this.gen || gen.cancelled) return;
    const rows = target?.data?.rows.length ?? 0;
    this.live.textContent = `${this.script.vary!.label}: ${option.label}. ${rows} ${rows === 1 ? 'row' : 'rows'}.`;
  }

  private fail(error: unknown) {
    this.gen.pause();
    this.running = false;
    this.setPlayLabel(false);
    this.statusLabel.textContent = 'Error';
    const message = error instanceof Error ? error.message : String(error);
    this.error.textContent = `This step couldn't be shown (${message.slice(0, 140)}). Try replaying, or ask for the artifact to be rebuilt.`;
    this.error.hidden = false;
  }

  /** One step back or forward, keeping play or pause as it is. */
  private step(direction: 1 | -1) {
    const k = Math.min(this.script.scenes.length - 1, Math.max(0, this.index + direction));
    if (k !== this.index || this.ended) void this.seek(k, this.isPlaying());
  }

  private showCaption(k: number) {
    this.prevButton.disabled = k === 0;
    this.nextButton.disabled = k === this.script.scenes.length - 1;
    const scenes = this.script.scenes;
    this.error.hidden = true;
    this.items.forEach((item, i) => {
      item.classList.toggle('nlk-step-done', i < k);
      if (i === k) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
    this.live.textContent = `Step ${k + 1} of ${scenes.length}: ${scenes[k].title}. ${scenes[k].caption}`;
    this.kicker.textContent = `Step ${k + 1} of ${scenes.length}`;
    this.counter.textContent = `${k + 1} / ${scenes.length}`;
    this.sub.textContent = scenes[k].caption;
    this.say.replaceChildren();
    this.answer.hidden = true;
    const words = scenes[k].title.split(' ').map((word) => el('span', 'nlk-word', word));
    this.headline.replaceChildren(...words.flatMap((word, i) => (i ? [document.createTextNode(' '), word] : [word])));
    words.forEach((word, i) => void this.gen.animate(word, [{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'none' }], { duration: 480, delay: i * 70, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' }).catch(() => {}));
    this.centre(k);
  }

  /** A film scene's answer, once its actions have run: the number counts up to its computed value. */
  private showAnswer(k: number) {
    const answer = this.script.scenes[k].answer;
    if (!answer) return;
    const value = el('span', 'nlk-answer-value', answer.text);
    this.answer.replaceChildren(value);
    if (answer.label) this.answer.append(el('span', 'nlk-answer-label', answer.label));
    this.answer.hidden = false;
    const match = /^(-?)([\d,]*\.?\d+)(.*)$/.exec(answer.text);
    if (!match) return;
    const target = Number(match[2].replace(/,/g, ''));
    const decimals = (match[2].split('.')[1] ?? '').length;
    void this.gen
      .tween(700, (p) => {
        const n = target * (1 - (1 - p) ** 3);
        value.textContent = p >= 1 ? answer.text : `${match[1]}${n.toFixed(decimals)}${match[3]}`;
      })
      .catch(() => (value.textContent = answer.text));
  }

  /** Film: the controls show on any input and while paused, and fade after 2.5 s of playback. */
  private wake() {
    delete this.root.dataset.idle;
    clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => {
      if (this.isPlaying() && !this.reduced && !this.root.querySelector('.nlk-dock:focus-within')) this.root.dataset.idle = '';
    }, 2500);
  }

  private openRecap() {
    if (this.isPlaying()) this.pause();
    if (!this.recap.firstChild) {
      const top = el('div', 'nlk-recap-top');
      const heading = el('h2', 'nlk-recap-heading', 'Notes');
      heading.tabIndex = -1;
      const back = el('button', 'nlk-recap-back', 'Back to the explainer');
      back.type = 'button';
      back.addEventListener('click', () => this.closeRecap(true));
      top.append(heading, back);
      this.recap.append(top, ...callout('nlk-recap-takeaway', 'In one sentence', this.script.takeaway), ...ideasOf(this.script), buildRecap(this.script, (step) => this.seek(step, true)), ...pitfallOf(this.script));
    }
    this.recap.hidden = false;
    this.root.classList.add('nlk-recap-mode');
    this.recapButton.setAttribute('aria-pressed', 'true');
    this.live.textContent = `Notes on all ${this.script.scenes.length} steps.`;
    this.autoScrolling = Date.now();
    this.root.scrollIntoView({ block: 'start', behavior: 'auto' });
    this.recap.querySelector<HTMLElement>('.nlk-recap-heading')?.focus({ preventScroll: true });
  }

  private closeRecap(returnFocus: boolean) {
    this.recap.hidden = true;
    this.root.classList.remove('nlk-recap-mode');
    this.recapButton.setAttribute('aria-pressed', 'false');
    if (returnFocus) this.recapButton.focus({ preventScroll: true });
  }

  private setRailOpen(open: boolean) {
    if (open) delete this.rail.dataset.collapsed;
    else this.rail.dataset.collapsed = '';
    this.railToggle.setAttribute('aria-expanded', String(open));
    this.railToggle.setAttribute('aria-label', open ? 'Show only the current step' : 'Show all steps');
    if (open) {
      this.railScrolledAt = 0;
      this.centre(this.index);
    }
  }

  /** Keeps the current step in the middle of the list, like synced lyrics. */
  private centre(k: number) {
    const item = this.items[k]?.parentElement;
    if (!item || Date.now() - this.railScrolledAt < 4_000) return;
    const list = this.railList;
    const top = item.offsetTop - list.clientHeight / 2 + item.clientHeight / 2;
    this.autoScrolling = Date.now();
    list.scrollTo({ top: Math.max(0, top), behavior: this.reduced ? 'auto' : 'smooth' });
  }

  private async runScene(gen: Generation, k: number) {
    const scene = this.script.scenes[k];
    this.layout(gen, scene);
    for (let a = 0; a < scene.actions.length; a++) {
      gen.check();
      const action = scene.actions[a];
      await this.perform(gen, action, k, a);
      // The words follow the motion: said once the action has shown it, then held long enough to read.
      if (action.say) {
        this.narrate(gen, action.say);
        // The reading time the compiler counted for this line (none for a computed fallback).
        await gen.wait(action.read ?? 0);
      }
    }
    if (scene.why) this.narrate(gen, scene.why, true);
    gen.check();
  }

  /** A new narration line slides in; the one before it stays, dimmed, so the step reads as a short sequence. */
  private narrate(gen: Generation, line: string, why = false) {
    if (gen.instant) return;
    this.say.querySelector('.nlk-said')?.remove();
    this.say.lastElementChild?.classList.add('nlk-said');
    const node = why ? callout('nlk-why', 'Why', line)[0] : el('p', '', line);
    this.say.append(node);
    this.live.textContent = line;
    void gen.animate(node, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' }).catch(() => {});
  }

  // ---------- layout ----------

  private view(gen: Generation, id: string) {
    let view = this.views.get(id);
    if (view) return view;
    const object = this.script.objects.get(id)!;
    if (object.type === 'chart') {
      const source = this.script.objects.get(object.source) as TableObject;
      const chart = new ChartView(object, source);
      if (source.derive && this.built.has(source.id)) chart.render(source.data);
      this.views.set(id, chart);
      return chart;
    }
    view = viewFor(object as never);
    if (view instanceof TableView && object.type === 'table' && object.derive && this.built.has(id)) view.render(object.data);
    this.views.set(id, view);
    return view;
  }

  private layout(gen: Generation, scene: Scene) {
    const before = new Map<Element, DOMRect>();
    const animate = !gen.instant && !gen.still;
    if (animate) for (const child of this.stage.children) before.set(child, child.getBoundingClientRect());
    const cards = scene.show.map((id) => this.view(gen, id).card);
    // A copy: removing from the live HTMLCollection while iterating it would skip cards.
    for (const child of Array.from(this.stage.children)) if (!cards.includes(child as HTMLElement)) child.remove();
    cards.forEach((card) => {
      card.classList.remove('nlk-dim', 'nlk-focus');
      this.stage.append(card);
    });
    this.stage.dataset.count = String(cards.length);
    this.stage.dataset.layout = scene.layout;
    this.stage.style.setProperty('--nlk-n', String(cards.length));
    if (!animate) return;
    for (const card of cards) {
      const old = before.get(card);
      if (!old) {
        void gen.animate(card, [{ opacity: 0, transform: 'translateY(12px) scale(.98)' }, { opacity: 1, transform: 'none' }], { duration: 420 }).catch(() => {});
        continue;
      }
      const now = card.getBoundingClientRect();
      const dx = old.left - now.left;
      const dy = old.top - now.top;
      if (Math.abs(dx) + Math.abs(dy) > 1)
        void gen.animate(card, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 520 }).catch(() => {});
    }
  }

  // ---------- actions ----------

  /**
   * Brings the object an action works on into view (on phones the stage is a
   * tall stack), unless the learner scrolled recently: auto-scroll never
   * fights the user.
   */
  private reveal(gen: Generation, id: string | undefined) {
    if (id) this.revealCard(gen, this.views.get(id)?.card);
  }

  /** Called again once a card has filled: its rows can push it under the step list. */
  private revealCard(gen: Generation, card: HTMLElement | undefined) {
    if (gen.instant || gen.cancelled || Date.now() - this.userScrolledAt < 4_000) return;
    if (!card?.isConnected) return;
    const rect = card.getBoundingClientRect();
    // On phones the step list is pinned to the bottom of the screen.
    const rail = this.rail.getBoundingClientRect();
    const bottom = rail.top > innerHeight / 3 ? Math.min(innerHeight, rail.top) : innerHeight;
    if (rect.top >= 0 && rect.bottom <= bottom) return;
    this.autoScrolling = Date.now();
    // Keep clear of the step sheet, whatever height it has right now.
    this.root.style.setProperty('--nlk-sheet', `${Math.round(innerHeight - bottom)}px`);
    card.scrollIntoView({ block: rect.height > bottom ? 'start' : 'nearest', behavior: this.reduced ? 'auto' : 'smooth' });
  }

  private async perform(gen: Generation, action: Action, scene: number, index: number) {
    if (action.do === 'say') return;
    if (action.do !== 'clear' && action.do !== 'focus') this.reveal(gen, action.target);
    switch (action.do) {
      case 'highlight': {
        const shown = this.view(gen, action.target);
        if (shown instanceof ChartView) {
          shown.highlight(action.keys ?? [], action.tone);
          await Promise.all((action.keys ?? []).map((key) => shown.slots.get(key)).filter(Boolean).map((slot) => gen.animate(slot!, [{ opacity: 0.4 }, { opacity: 1 }], { duration: 400, easing: 'ease-out' })));
          return gen.wait(0);
        }
        const view = shown as TableView;
        if (action.columns) view.highlightColumns(action.columns, action.tone);
        if (action.keys) {
          view.highlightRows(action.keys, action.tone);
          await Promise.all(action.keys.map((key) => view.rows.get(key)).filter(Boolean).map((row) => gen.animate(row!, [{ opacity: 0.4 }, { opacity: 1 }], { duration: 400, easing: 'ease-out' })));
        }
        return gen.wait(action.keys ? 0 : 400);
      }
      case 'clear': {
        const targets = action.target ? [this.views.get(action.target)] : [...this.views.values()];
        for (const view of targets) view?.clear();
        return gen.wait(300);
      }
      case 'lines': {
        (this.view(gen, action.target) as CodeView).highlight(action.lines, action.tone);
        return gen.wait(400);
      }
      case 'note': {
        const view = this.view(gen, action.target);
        if (action.key && view instanceof TableView) view.highlightRows([action.key], action.tone);
        if (action.key && view instanceof ChartView) view.highlight([action.key], action.tone);
        if (action.column && view instanceof TableView) view.highlightColumns([action.column], action.tone);
        view.note(action.text, action.tone);
        const note = view.card.querySelector('.nlk-notes')?.lastElementChild;
        if (note) await gen.animate(note, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 400 });
        return gen.wait(100);
      }
      case 'focus': {
        for (const [id, view] of this.views) {
          view.card.classList.toggle('nlk-dim', id !== action.target && view.card.isConnected);
          view.card.classList.toggle('nlk-focus', id === action.target);
        }
        return gen.wait(400);
      }
      case 'build':
        return this.build(gen, action);
      case 'sample':
        return this.sample(gen, action, scene, index);
      case 'fit':
        return this.fit(gen, action);
      case 'call':
        return this.call(gen, action, scene, index);
    }
  }

  /** The row element for a key in any visible table other than `skip`. */
  private findRow(key: string, skip?: TableView) {
    for (const view of this.views.values())
      if (view instanceof TableView && view !== skip && view.card.isConnected) {
        const row = view.rows.get(key);
        if (row) return row;
      }
    return undefined;
  }

  private originFor(row: Row, skip: TableView, old?: Map<string, DOMRect>) {
    const own = old?.get(row.key);
    if (own) return own;
    for (const key of row.from) {
      const rect = old?.get(key) ?? this.findRow(key, skip)?.getBoundingClientRect();
      if (rect) return rect;
    }
    return this.findRow(row.key, skip)?.getBoundingClientRect();
  }

  /** Flies a row from `origin` to its place, or fades it in when it has no visible origin. */
  private arrive(gen: Generation, row: HTMLTableRowElement, origin: DOMRect | undefined, delay = 0) {
    if (gen.instant || gen.still) return Promise.resolve();
    if (!origin) return gen.animate(row, [{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay, easing: 'ease-out', fill: 'backwards' });
    const now = row.getBoundingClientRect();
    const dx = origin.left - now.left;
    const dy = origin.top - now.top;
    return gen.animate(row, [{ transform: `translate(${dx}px, ${dy}px)`, opacity: 0.55 }, { transform: 'none', opacity: 1 }], { duration: MOTION.arrive, delay, fill: 'backwards' });
  }

  private async build(gen: Generation, action: Extract<Action, { do: 'build' }>) {
    const subject = this.script.objects.get(action.target)!;
    const chartTarget = subject.type === 'chart';
    const shown = this.view(gen, action.target);
    if (!shown.card.isConnected) {
      this.stage.append(shown.card);
      this.stage.dataset.count = String(this.stage.children.length);
    }
    // A chart's table runs in its own card when that is on screen, else
    // silently; a table's steps run in their own card or the target's.
    const target = chartTarget ? undefined : (shown as TableView);
    for (const id of action.chain) {
      const step = this.script.objects.get(id) as TableObject;
      const own = this.views.get(id);
      const frame = own instanceof TableView && own.card.isConnected ? own : target;
      if (!frame) {
        this.built.add(id);
        continue;
      }
      const op = step.derive!.op;
      const twoInputs = op === 'join' || op === 'cross' || op === 'union' || op === 'union_all';
      if ((op === 'join' || op === 'cross') && action.mode === 'stepwise' && !gen.instant) await this.joinStepwise(gen, frame, step);
      else if (twoInputs) await this.morph(gen, frame, step.data, true);
      if (twoInputs) this.revealCard(gen, frame.card);
      else {
        // One-input steps first show their input rows arriving in the frame,
        // then transform them, so the learner sees what the step acts on.
        const input = (this.script.objects.get(step.inputs[0]) as TableObject).data;
        if (frame.data !== input && !gen.instant) {
          await this.morph(gen, frame, input, true);
          this.revealCard(gen, frame.card);
          await gen.wait(MOTION.inputPause);
        }
        // WHERE / HAVING: every row is checked out loud before any leaves.
        if (op === 'filter' && !gen.instant && !gen.still) await this.verdicts(gen, frame, input, (step.derive as { where: Where }).where);
        if (op === 'compute') await this.computeColumn(gen, frame, step, input, action.mode === 'stepwise');
        else if (op === 'window' && action.mode === 'stepwise' && !gen.instant && !gen.still) {
          // A running column fills row by row, so the total visibly accumulates.
          const column = step.data.columns.at(-1)!.name;
          await this.morph(gen, frame, step.data, false, column);
          for (const row of step.data.rows) {
            const cell = frame.cell(row.key, column);
            const tr = frame.rows.get(row.key);
            if (tr) frame.tone(tr, 'accent');
            cell?.classList.remove('nlk-pending');
            if (cell) void gen.animate(cell, [{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 200 }).catch(() => {});
            await gen.wait(runningPace(step.data.rows.length));
            if (tr) clearTone(tr);
          }
          await gen.wait(MOTION.runningTail);
        } else await this.morph(gen, frame, step.data, false);
        // GROUP BY: aggregates count up as the groups land.
        this.revealCard(gen, frame.card);
        if (op === 'group' && !gen.instant && !gen.still) await this.countUp(gen, frame, step);
      }
      this.built.add(id);
    }
    if (target && target.data !== (subject as TableObject).data) {
      await this.morph(gen, target, (subject as TableObject).data, false);
      this.revealCard(gen, target.card);
    }
    // Charts on screen draw their table once it is built.
    const grows: Promise<void>[] = [];
    for (const view of this.views.values())
      if (view instanceof ChartView && view.card.isConnected && action.chain.includes(view.object.source)) {
        view.render(view.source.data);
        if (!gen.instant && !gen.still) grows.push(view.grow((element, keyframes, options) => gen.animate(element, keyframes, options)));
        this.revealCard(gen, view.card);
      }
    await Promise.all(grows);
  }

  /**
   * A compute step: the new column appears empty, then (stepwise) the first
   * rows are evaluated one by one: the cells the formula reads light up, the
   * formula is shown with their values, and the result lands. The rest fill
   * together. Every text shown is generated from the step's expression.
   */
  private async computeColumn(gen: Generation, frame: TableView, step: TableObject, input: Table, stepwise: boolean) {
    const d = step.derive as { expr: Expr; as: string; formula: Dialect };
    frame.render(step.data);
    if (gen.instant || gen.still) return;
    const column = step.data.columns.at(-1)!.name;
    const cells = step.data.rows.map((row) => frame.cell(row.key, column)).filter((c): c is HTMLElement => !!c);
    for (const c of cells) c.classList.add('nlk-pending');
    const reads = exprColumns(d.expr, input);
    if (stepwise)
      for (const [i, row] of step.data.rows.slice(0, MOTION.computeRows).entries()) {
        const refs = reads.map((name) => frame.cell(row.key, name)).filter((c): c is HTMLElement => !!c);
        for (const ref of refs) ref.classList.add('nlk-tone-left');
        if (frame.formulaText && d.formula === 'excel') frame.formulaText.textContent = columnFormula(d.expr, 'excel', d.as, step.data, i);
        await gen.wait(MOTION.computeRefs);
        if (frame.evaluation) {
          frame.evaluation.textContent = `${d.formula === 'excel' ? '=' : ''}${rowEvaluation(d.expr, d.formula, input, row)} → ${formatCell(row.cells.at(-1)!)}`;
          await gen.animate(frame.evaluation, [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 250 });
        }
        await gen.wait(MOTION.computeEval - 250);
        const target = cells[i];
        target?.classList.remove('nlk-pending');
        if (target) await gen.animate(target, [{ opacity: 0, transform: 'scale(.85)' }, { opacity: 1, transform: 'none' }], { duration: MOTION.computeFill });
        for (const ref of refs) ref.classList.remove('nlk-tone-left');
      }
    const rest = cells.filter((c) => c.classList.contains('nlk-pending'));
    for (const c of rest) c.classList.remove('nlk-pending');
    await Promise.all(rest.map((c, i) => gen.animate(c, [{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: Math.min(i * 20, 150), fill: 'backwards' })));
    if (frame.formulaText && step.formula) frame.formulaText.textContent = step.formula;
    if (frame.evaluation) frame.evaluation.textContent = '';
  }

  /** Transforms whatever the frame shows into `data`, keyed by row so rows move, appear and leave. */
  private async morph(gen: Generation, frame: TableView, data: Table, fromSources: boolean, pending?: string) {
    if (gen.instant) {
      frame.render(data);
      return;
    }
    const old = new Map<string, DOMRect>();
    // Rows keep their tone through a transformation (a projection after a
    // join keeps "matched" vs "unmatched"), keyed by row.
    const tones = new Map<string, string>();
    for (const [key, row] of frame.rows) {
      old.set(key, row.getBoundingClientRect());
      const tone = [...row.classList].find((name) => name.startsWith('nlk-tone-'));
      if (tone && tone !== 'nlk-tone-drop') tones.set(key, tone.slice('nlk-tone-'.length));
    }
    const keep = new Set(data.rows.flatMap((row) => [row.key, ...row.from]));
    const leaving = [...frame.rows].filter(([key]) => !keep.has(key)).map(([, row]) => row);
    if (leaving.length && !gen.still) {
      for (const row of leaving) frame.tone(row, 'drop');
      await Promise.all(leaving.map((row) => gen.animate(row, [{ opacity: 1 }, { opacity: 0.35 }], { duration: MOTION.leave, fill: 'forwards', easing: 'ease-in' })));
      await gen.wait(MOTION.leavePause);
    }
    const rows = frame.render(data);
    // A column about to be filled in step by step starts empty.
    if (pending) for (const row of data.rows) frame.cell(row.key, pending)?.classList.add('nlk-pending');
    for (const [key, tone] of tones) {
      const row = rows.get(key);
      if (row) frame.tone(row, tone as Tone);
    }
    await Promise.all(data.rows.map((row, i) => this.arrive(gen, rows.get(row.key)!, fromSources || old.size ? this.originFor(row, frame, old) : undefined, Math.min(i, MOTION.staggerRows) * MOTION.stagger)));
    await gen.wait(MOTION.settle);
  }

  /** Checks each row against the condition, one by one, with a computed verdict chip. */
  private async verdicts(gen: Generation, frame: TableView, input: Table, where: Where) {
    const simple = 'col' in where ? where : undefined;
    // Values read like SQL literals: text quoted, NULL bare.
    const literal = (value: Row['cells'][number] | undefined) => (typeof value === 'string' ? `'${value}'` : formatCell(value ?? null));
    const index = simple ? columnIndex(input, simple.col, simple.col) : -1;
    for (const row of input.rows) {
      const tr = frame.rows.get(row.key);
      if (!tr) continue;
      const result = evaluate(input, row, where);
      const keep = result === true;
      const value = simple ? row.cells[index] : undefined;
      const test = !simple
        ? ''
        : simple.op === 'is_null' || simple.op === 'not_null'
          ? `${literal(value)} ${simple.op === 'is_null' ? 'is NULL' : 'is not NULL'}`
          : `${literal(value)} ${simple.op === 'in' ? 'in (…)' : simple.op === 'not_in' ? 'not in (…)' : `${simple.op} ${literal((simple as { value: Row['cells'][number] }).value)}`}`;
      const chip = el('span', `nlk-verdict ${keep ? 'nlk-verdict-keep' : 'nlk-verdict-drop'}`, `${test}${test ? ' · ' : ''}${keep ? 'keep' : result === null ? 'unknown · drop' : 'drop'}`);
      tr.lastElementChild?.append(chip);
      frame.tone(tr, keep ? 'both' : 'warn');
      // A fixed pace that tightens on long tables, so the sweep stays within its budget.
      void gen.animate(chip, [{ opacity: 0, transform: 'translateY(-8px) scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: MOTION.verdictChip, easing: 'cubic-bezier(.34,1.56,.64,1)', fill: 'backwards' }).catch(() => {});
      await gen.wait(verdictPace(input.rows.length));
    }
    await gen.wait(MOTION.verdictChip + MOTION.verdictTail);
  }

  /** Aggregate cells of a freshly grouped table count up from zero. */
  private async countUp(gen: Generation, frame: TableView, step: TableObject) {
    const aggs = new Set(((step.derive as { aggs?: { as: string }[] }).aggs ?? []).map((agg) => agg.as));
    const cells: { td: Element; value: number; decimals: number }[] = [];
    step.data.columns.forEach((column, c) => {
      if (!aggs.has(column.name)) return;
      for (const row of step.data.rows) {
        const value = row.cells[c];
        const td = frame.cell(row.key, column.name);
        if (typeof value === 'number' && td) cells.push({ td, value, decimals: Number.isInteger(value) ? 0 : 2 });
      }
    });
    if (!cells.length) return;
    await gen.tween(MOTION.countUp, (p) => {
      for (const { td, value, decimals } of cells) td.textContent = p >= 1 ? formatCell(value) : (value * p).toFixed(decimals);
    });
  }

  /** A curve from one row to another across the stage, drawn in; returns it for removal. */
  private async link(gen: Generation, from: Element, to: Element, tone: Tone) {
    const box = this.links.getBoundingClientRect();
    const a = from.getBoundingClientRect();
    const b = to.getBoundingClientRect();
    if (!box.width || !a.width || !b.width) return undefined;
    const leftToRight = a.left < b.left;
    const x1 = (leftToRight ? a.right : a.left) - box.left;
    const x2 = (leftToRight ? b.left : b.right) - box.left;
    const y1 = a.top + a.height / 2 - box.top;
    const y2 = b.top + b.height / 2 - box.top;
    const mid = (x1 + x2) / 2;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`);
    path.setAttribute('pathLength', '1');
    path.setAttribute('class', `nlk-link nlk-tone-${tone}`);
    this.links.append(path);
    await gen.tween(MOTION.curve, (p) => {
      path.style.strokeDashoffset = String(1 - p);
    });
    return path;
  }

  private async joinStepwise(gen: Generation, frame: TableView, step: TableObject) {
    const [leftId, rightId] = step.inputs;
    const left = this.script.objects.get(leftId) as TableObject;
    const leftView = this.views.get(leftId);
    const rightView = this.views.get(rightId);
    const visible = (view: View | undefined): view is TableView => view instanceof TableView && view.card.isConnected;
    frame.render({ columns: step.data.columns, rows: [] });
    const byLeft = new Map<string, Row[]>();
    const tail: Row[] = [];
    for (const row of step.data.rows) {
      if (row.side === 'right') tail.push(row);
      else byLeft.set(row.from[0], [...(byLeft.get(row.from[0]) ?? []), row]);
    }
    for (const source of left.data.rows) {
      const results = byLeft.get(source.key) ?? [];
      const matched = results.some((row) => row.from.length === 2);
      const leftRow = visible(leftView) ? leftView.rows.get(source.key) : undefined;
      if (leftRow) (leftView as TableView).tone(leftRow, 'accent');
      const rightKeys = results.filter((row) => row.from.length === 2).map((row) => row.from[1]);
      if (visible(rightView)) rightView.highlightRows(rightKeys, 'right');
      // Curves from the left row to each match make the pairing visible.
      // Drawn together, so a row with many matches takes no longer than one.
      const curves = (
        leftRow && visible(rightView)
          ? await Promise.all(rightKeys.map((key) => rightView.rows.get(key)).filter(Boolean).map((target) => this.link(gen, leftRow, target!, 'both')))
          : []
      ).filter((curve): curve is SVGPathElement => !!curve);
      if (!curves.length) await gen.wait(MOTION.curve);
      await gen.wait(MOTION.joinPause);
      await Promise.all(
        results.map((row, i) => {
          const tr = frame.append(step.data, row.key, row.cells)!;
          frame.tone(tr, row.from.length === 2 ? 'both' : 'left');
          const origin = (row.from.length === 2 && visible(rightView) && i > 0 ? rightView.rows.get(row.from[1]) : leftRow)?.getBoundingClientRect();
          return this.arrive(gen, tr, origin, i * MOTION.joinStagger);
        }),
      );
      // After its beat, the source row keeps a tone that says what happened to it.
      if (leftRow) (leftView as TableView).tone(leftRow, matched ? 'both' : results.length ? 'left' : 'drop');
      for (const curve of curves) void gen.animate(curve, [{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'forwards' }).then(() => curve.remove(), () => curve.remove());
      if (visible(rightView)) rightView.highlightRows(rightKeys, 'both');
      await gen.wait(MOTION.joinRowPause);
    }
    if (tail.length) {
      await Promise.all(
        tail.map((row, i) => {
          const tr = frame.append(step.data, row.key, row.cells)!;
          frame.tone(tr, 'right');
          const origin = visible(rightView) ? rightView.rows.get(row.from[0])?.getBoundingClientRect() : undefined;
          if (visible(rightView)) rightView.highlightRows([row.from[0]], 'right');
          return this.arrive(gen, tr, origin, i * MOTION.joinStagger);
        }),
      );
      await gen.wait(MOTION.tailPause);
    }
  }

  private async sample(gen: Generation, action: Extract<Action, { do: 'sample' }>, scene: number, index: number) {
    const view = this.view(gen, action.target) as DistView;
    const object = this.script.objects.get(action.target) as DistObject;
    const random = seeded(hash(`${object.seed}:${scene}:${index}`));
    const values = sampleValues(object.population, action.n, action.repeats, action.stat, random);
    view.reset(action.stat, action.n, action.repeats);
    const frames = gen.instant || gen.still ? 1 : 30;
    const peak = Math.max(...view.expected());
    for (let f = 0; f < frames; f++) {
      // Early frames add few values and later ones many, so the shape emerges gradually.
      const from = Math.floor(values.length * (f / frames) ** 2);
      const to = Math.floor(values.length * ((f + 1) / frames) ** 2);
      view.add(values.slice(from, to));
      view.draw(view.last && view.curve.childElementCount ? peak : 0);
      if (frames > 1) await gen.wait(2200 / frames);
    }
  }

  private async fit(gen: Generation, action: Extract<Action, { do: 'fit' }>) {
    const view = this.view(gen, action.target) as DistView;
    const peak = Math.max(...view.expected());
    const max = view.draw(peak);
    const path = view.fitPath(max);
    path.setAttribute('pathLength', '1');
    path.style.strokeDasharray = '1';
    await gen.tween(900, (p) => {
      path.style.strokeDashoffset = String(1 - p);
    });
  }

  private async call(gen: Generation, action: Extract<Action, { do: 'call' }>, scene: number, index: number) {
    const view = this.view(gen, action.target) as StageView;
    const registration = this.registry.get(action.fn);
    if (!registration) {
      view.error(`No function named "${action.fn}" is registered.`);
      throw new Error(`missing function ${action.fn}`);
    }
    const object = this.script.objects.get(action.target)!;
    let three: unknown = null;
    let fn = registration.fn;
    if (object.type === 'three') {
      const extension = this.hooks.three();
      three = this.threeHandles.get(action.target) ?? null;
      if (!three && extension?.available()) {
        try {
          three = extension.create(view.area, {
            reducedMotion: this.reduced,
            track: (dispose) => gen.track(dispose),
            tween: (ms, step) => gen.tween(ms, step, this.threeScopes.get(action.target)),
            isPaused: () => gen.isPaused || !this.running,
          });
          this.threeHandles.set(action.target, three);
        } catch {
          // The renderer couldn't start (no WebGL2, lost context): use the 2D fallback.
          three = null;
        }
      }
      if (!three) {
        if (!registration.fallback) {
          view.error('3D isn’t available on this device.');
          return;
        }
        fn = registration.fallback;
      }
    }
    const state = (gen.state[action.target] ??= Object.create(null) as Record<string, unknown>);
    // A custom function gets at most LIMITS.callMs of (pausable) playback
    // time, the worst case the compiler budgeted. Everything it starts runs in
    // its own scope; at the deadline the scope is cancelled: tweens land on
    // their last frame, animations on their end state, timers stop, cleanups
    // run and ctx.signal aborts. Work it left running in the background is
    // stopped there too, so a call's work always ends within LIMITS.callMs of
    // its start. Running long isn't a broken drawing (a model writing a 6 s
    // rotation is common), so the step keeps what it drew and playback goes on;
    // the overrun is reported to the console, not as an error card.
    const scope = gen.scope();
    if (object.type === 'three') {
      // A new drawing on this stage supersedes the last one: the old scope is
      // cancelled first, so work it queued (its waits, tweens, animations)
      // stops instead of starting later under this drawing's scope.
      this.threeScopes.get(action.target)?.cancel(new Cancelled());
      this.threeScopes.set(action.target, scope);
    }
    const ctx: CustomContext = {
      stage: view.area,
      args: action.args,
      instant: gen.instant,
      reducedMotion: this.reduced,
      random: seeded(hash(`${action.fn}:${scene}:${index}`)),
      wait: (ms) => gen.wait(ms, scope),
      animate: (element, keyframes, options) => gen.animate(element, keyframes, options, scope),
      tween: (ms, step) => gen.tween(ms, step, scope),
      signal: scope.signal,
      state,
      color: this.hooks.color,
      three,
    };
    let finished = false;
    // In instant mode waits resolve at once, so only a live run needs the deadline.
    const deadline: Promise<void> = gen.instant
      ? new Promise<never>(() => {})
      : gen.wait(LIMITS.callMs).then(
          () => {
            scope.cancel(new Error(OVERRUN));
            if (finished) return new Promise<never>(() => {});
            console.warn(`Scene kit: "${action.fn}" ${OVERRUN}; it was stopped at its end state.`);
          },
          () => new Promise<never>(() => {}),
        );
    // Rejections after the race has settled are expected; keep them quiet.
    deadline.catch(() => {});
    try {
      await Promise.race([Promise.resolve(fn(ctx, action.args)), deadline]);
      finished = true;
    } catch (error) {
      finished = true;
      // A failed drawing stops everything it started before its error card
      // shows: the step pauses there, and a paused deadline would never come.
      scope.cancel(error instanceof Error ? error : new Error(String(error)));
      if (error instanceof Cancelled || gen.cancelled) throw new Cancelled();
      view.error(`This step couldn’t be drawn: ${error instanceof Error ? error.message : String(error)}`.slice(0, 200));
      throw error;
    }
    gen.check();
  }
}

const OVERRUN = `it ran longer than ${LIMITS.callMs / 1000} s`;

/** A short label for the topic chip, from what the explainer shows. */
export function topicOf(script: CompiledScript) {
  const objects = [...script.objects.values()];
  const code = objects.find((object) => object.type === 'code') as { language?: string } | undefined;
  // The code's own language wins: pandas explainers have tables too.
  if (code?.language === 'python') return 'Python';
  if (code?.language === 'dax') return 'Power BI';
  if (code?.language === 'r') return 'R';
  if (code?.language === 'excel' || objects.some((object) => object.type === 'table' && object.look === 'sheet')) return 'Excel';
  if (code?.language === 'sql') return 'SQL';
  if (objects.some((object) => object.type === 'chart')) return 'Charts';
  if (objects.some((object) => object.type === 'table')) return 'SQL';
  if (objects.some((object) => object.type === 'dist')) return 'Statistics';
  if (objects.some((object) => object.type === 'three')) return '3D';
  return 'Explainer';
}

const ICONS: Record<string, string> = {
  play: 'M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z',
  pause: 'M7 5h3.2v14H7zM13.8 5H17v14h-3.2z',
  replay: 'M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7Z',
  previous: 'M6 5h2.4v14H6zM18 6.2v11.6a1 1 0 0 1-1.55.83L9.6 13.1a1.3 1.3 0 0 1 0-2.2l6.85-5.53A1 1 0 0 1 18 6.2Z',
  recap: 'M4 5h3v3H4zM9 5.5h11v2H9zM4 10.5h3v3H4zM9 11h11v2H9zM4 16h3v3H4zM9 16.5h11v2H9z',
  chevron: 'M6.7 14.7 12 9.4l5.3 5.3 1.4-1.4L12 6.6l-6.7 6.7z',
  next: 'M15.6 5H18v14h-2.4zM6 6.2v11.6a1 1 0 0 0 1.55.83l6.85-5.53a1.3 1.3 0 0 0 0-2.2L7.55 5.37A1 1 0 0 0 6 6.2Z',
};
function navButton(name: 'previous' | 'next', label: string, onClick: () => void) {
  const button = el('button', 'nlk-nav') as HTMLButtonElement;
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(icon(name));
  button.addEventListener('click', onClick);
  return button;
}
function icon(name: keyof typeof ICONS) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  path.setAttribute('fill', 'currentColor');
  svg.append(path);
  return svg;
}

/**
 * The pointer-lit border of the app's chat cards: one listener sets each
 * card's --spot-x/--spot-y (rects read before any write) and --spot-xp for
 * the hue drift. Off with reduced motion and for touch-only pointers.
 */
function spotlight(root: HTMLElement, reduced: boolean) {
  if (reduced || !matchMedia('(hover: hover)').matches) return;
  let frame = 0;
  let pointer: { x: number; y: number } | undefined;
  const paint = () => {
    frame = 0;
    if (!pointer) return;
    const cards = [...root.querySelectorAll<HTMLElement>('.nlk-card, .nlk-rail')];
    const rects = cards.map((card) => card.getBoundingClientRect());
    const xp = (pointer.x / innerWidth).toFixed(3);
    cards.forEach((card, i) => {
      card.style.setProperty('--spot-x', `${pointer!.x - rects[i].left}px`);
      card.style.setProperty('--spot-y', `${pointer!.y - rects[i].top}px`);
      card.style.setProperty('--spot-xp', xp);
    });
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  addEventListener('pointermove', (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    schedule();
  }, { passive: true });
  addEventListener('scroll', schedule, { passive: true, capture: true });
}
