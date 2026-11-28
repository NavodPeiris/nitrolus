/**
 * Pausable time and animation for one playback generation. Seek and replay
 * start a new generation; everything an old one scheduled is cancelled, and
 * any later use of it throws `Cancelled`, which the player swallows.
 */
export class Cancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

type Timer = { remaining: number; started: number; handle?: ReturnType<typeof setTimeout>; resolve: () => void; reject: (error: Error) => void };

const springEasing = (() => {
  // A critically-damped-ish spring sampled into CSS linear() where supported.
  try {
    if (typeof CSS === 'undefined' || !CSS.supports('animation-timing-function', 'linear(0, 1)')) return 'cubic-bezier(.2,.8,.2,1)';
  } catch {
    return 'cubic-bezier(.2,.8,.2,1)';
  }
  const stiffness = 170;
  const damping = 20;
  const points: string[] = [];
  let x = 0;
  let v = 0;
  const dt = 1 / 60;
  const samples = 40;
  const steps: number[] = [];
  for (let i = 0; i < 90; i++) {
    const force = -stiffness * (x - 1) - damping * v;
    v += force * dt;
    x += v * dt;
    steps.push(x);
  }
  for (let i = 0; i <= samples; i++) points.push(steps[Math.round((i / samples) * (steps.length - 1))].toFixed(3));
  points[points.length - 1] = '1';
  return `linear(0, ${points.slice(1).join(', ')})`;
})();

export const EASE = { spring: springEasing, out: 'cubic-bezier(.2,.8,.2,1)', inOut: 'cubic-bezier(.65,0,.35,1)' };

/** Applies a keyframe list's last frame as inline styles. */
function endState(element: Element, keyframes: Keyframe[]) {
  const last = keyframes[keyframes.length - 1];
  const style = (element as HTMLElement | SVGElement).style as unknown as Record<string, string> | undefined;
  if (!last || !style) return;
  for (const [property, value] of Object.entries(last))
    if (!['offset', 'easing', 'composite'].includes(property) && value !== undefined && value !== null) style[property] = String(value);
}

/**
 * One custom function's share of a generation: its own abort signal and
 * everything it started (timers, animations, tweens, cleanups), so the player
 * can stop that call alone when it overruns, without cancelling the rest.
 * Cancelled with its generation too.
 */
export class Scope {
  private readonly controller = new AbortController();
  private readonly stops = new Set<() => void>();
  reason?: Error;

  get signal() {
    return this.controller.signal;
  }

  get cancelled() {
    return this.reason !== undefined;
  }

  /** Registers a stop function; returns its unregister. */
  add(stop: () => void) {
    this.stops.add(stop);
    return () => this.stops.delete(stop);
  }

  cancel(reason: Error) {
    if (this.reason) return;
    this.reason = reason;
    this.controller.abort(reason);
    for (const stop of this.stops)
      try {
        stop();
      } catch {
        // A failing stop must not keep the others running.
      }
    this.stops.clear();
  }
}

export class Generation {
  readonly controller = new AbortController();
  readonly state: Record<string, Record<string, unknown>> = Object.create(null);
  private readonly animations = new Set<Animation>();
  private readonly timers = new Set<Timer>();
  private readonly disposers = new Set<() => void>();
  private paused = false;
  cancelled = false;

  constructor(
    /** No animation and no waiting: used to replay earlier scenes when seeking. */
    public instant: boolean,
    /** Transitions jump to their end state (reduced motion), but holds still wait. */
    public readonly still: boolean,
  ) {}

  get signal() {
    return this.controller.signal;
  }

  check(scope?: Scope) {
    if (this.cancelled) throw new Cancelled();
    if (scope?.reason) throw scope.reason;
  }

  /** A scope for one custom call; cancelling the generation cancels it too. */
  scope() {
    const scope = new Scope();
    if (this.cancelled) scope.cancel(new Cancelled());
    else this.signal.addEventListener('abort', () => scope.cancel(new Cancelled()), { once: true });
    return scope;
  }

  /** Pausable wait; resolves immediately in instant mode. */
  wait(ms: number, scope?: Scope): Promise<void> {
    this.check(scope);
    if (this.instant || ms <= 0) return Promise.resolve();
    let unregister = () => false;
    return new Promise<void>((resolve, reject) => {
      const timer: Timer = { remaining: ms, started: 0, resolve, reject };
      this.timers.add(timer);
      if (!this.paused) this.arm(timer);
      if (scope)
        unregister = scope.add(() => {
          if (timer.handle !== undefined) clearTimeout(timer.handle);
          this.timers.delete(timer);
          reject(scope.reason);
        });
    }).then(
      () => {
        unregister();
        this.check(scope);
      },
      (error) => {
        unregister();
        throw error;
      },
    );
  }

  private arm(timer: Timer) {
    timer.started = performance.now();
    timer.handle = setTimeout(() => {
      this.timers.delete(timer);
      timer.resolve();
    }, timer.remaining);
  }

  animate(element: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions = {}, scope?: Scope): Promise<void> {
    this.check(scope);
    // Without motion (seeking, reduced motion, no WAAPI), jump to the end
    // state: content that fades in must still end up visible.
    if (this.instant || this.still || typeof element.animate !== 'function') {
      endState(element, keyframes);
      return Promise.resolve();
    }
    const animation = element.animate(keyframes, { duration: 450, easing: EASE.spring, ...options });
    this.animations.add(animation);
    if (this.paused) animation.pause();
    // Stopped by its scope: cancelled, but left in its end state.
    const unregister = scope?.add(() => {
      animation.cancel();
      endState(element, keyframes);
    });
    const settle = () => {
      this.animations.delete(animation);
      unregister?.();
      this.check(scope);
    };
    return animation.finished.then(settle, settle);
  }

  /**
   * Frame-by-frame progress from 0 to 1 over `ms` of *playing* time, for
   * things WAAPI can't animate (canvas, WebGL, SVG paths). Pauses with the
   * generation; jumps to 1 in instant or still mode.
   */
  tween(ms: number, step: (progress: number) => void, scope?: Scope): Promise<void> {
    this.check(scope);
    if (this.instant || this.still || ms <= 0) {
      step(1);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      let elapsed = 0;
      let last = performance.now();
      let settled = false;
      // Stopped by its scope: land on the last frame at once, synchronously,
      // so the final write happens before playback moves on to the next
      // drawing (on a later animation frame it could overwrite that drawing).
      const unregister = scope?.add(() => {
        if (settled) return;
        settled = true;
        try {
          step(1);
        } catch {
          // The drawing's own frame code failing must not hide the stop.
        }
        reject(scope.reason);
      });
      const frame = (now: number) => {
        if (settled) return;
        if (this.cancelled) {
          settled = true;
          unregister?.();
          return reject(new Cancelled());
        }
        if (!this.paused) elapsed += now - last;
        last = now;
        const t = Math.min(1, elapsed / ms);
        try {
          // Ease in-out cubic.
          step(t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
        } catch (error) {
          // A throwing frame fails the tween instead of leaving it pending.
          settled = true;
          unregister?.();
          return reject(error);
        }
        if (t < 1) requestAnimationFrame(frame);
        else {
          settled = true;
          unregister?.();
          resolve();
        }
      };
      requestAnimationFrame(frame);
    });
  }

  /** Registers cleanup for resources created during this generation (charts, WebGL). */
  track(dispose: () => void, scope?: Scope) {
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      this.disposers.delete(once);
      dispose();
    };
    this.disposers.add(once);
    scope?.add(once);
  }

  pause() {
    if (this.paused) return;
    this.paused = true;
    for (const animation of this.animations) animation.pause();
    for (const timer of this.timers)
      if (timer.handle !== undefined) {
        clearTimeout(timer.handle);
        timer.handle = undefined;
        timer.remaining = Math.max(0, timer.remaining - (performance.now() - timer.started));
      }
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    for (const animation of this.animations) animation.play();
    for (const timer of this.timers) this.arm(timer);
  }

  get isPaused() {
    return this.paused;
  }

  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    this.controller.abort();
    for (const animation of this.animations) animation.cancel();
    this.animations.clear();
    for (const timer of this.timers) {
      if (timer.handle !== undefined) clearTimeout(timer.handle);
      timer.reject(new Cancelled());
    }
    this.timers.clear();
    for (const dispose of this.disposers)
      try {
        dispose();
      } catch {
        // A failing cleanup must not stop the others.
      }
    this.disposers.clear();
  }
}

/** Deterministic PRNG (mulberry32), so replays draw the same values. */
export function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Measures elements, runs a DOM change, then animates each from its old place (FLIP). */
export function rects(elements: Iterable<[string, Element]>) {
  const result = new Map<string, DOMRect>();
  for (const [key, element] of elements) result.set(key, element.getBoundingClientRect());
  return result;
}
