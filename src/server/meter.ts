import { pipeUIMessageStreamToResponse } from "ai";

type Response = Parameters<typeof pipeUIMessageStreamToResponse>[0]["response"];

/** One request counted against an allowance, until it's given back. */
export interface MeterReservation {
  periodStart: Date;
  limit: number;
  used: number;
  /** null when unlimited. */
  remaining: number | null;
  resetsAt: Date | null;
  release(): Promise<void>;
}

/** Usage as the chat UI shows it; `remainingPrompts` is null when unlimited. */
export interface MeterStat {
  remainingPrompts: number | null;
  limit: number;
  used: number;
  resetsAt: Date | null;
}

/** What a meter needs from the app's allowance system, for one user and one
 * feature. */
export interface AllowancePort {
  /** Counts one request, or throws when none are left. */
  reserve(): Promise<MeterReservation>;
  /** Checks access without counting, and returns the current period's start. */
  requireAccess(): Promise<Date>;
  /** The current period's usage, read afresh. */
  currentStat(): Promise<MeterStat>;
  addTokens(periodStart: Date, tokens: number): Promise<void>;
}

/**
 * One request against an allowance. It's counted before any work, so running
 * out is a plain error before streaming starts, and given back when the reply
 * produced nothing (an error or an abort before any text or tool output). A
 * client disconnect stops the generation.
 */
export class Meter {
  readonly abort = new AbortController();
  private produced = false;
  private settle: () => void = () => {};
  /** Resolves once the watched stream is over: finished, failed or cancelled. */
  readonly settled = new Promise<void>((resolve) => {
    this.settle = resolve;
  });

  private constructor(
    private readonly allowance: AllowancePort,
    private reservation: MeterReservation | null,
    private periodStart: Date,
  ) {}

  /** Pass `count: false` only for a request that must not be charged but
   * still needs access, e.g. an answer to a question the server asked. */
  static async start(allowance: AllowancePort, count = true): Promise<Meter> {
    if (count) {
      const reservation = await allowance.reserve();
      return new Meter(allowance, reservation, reservation.periodStart);
    }
    return new Meter(allowance, null, await allowance.requireAccess());
  }

  /** Whether this request is currently counted against the allowance. */
  get counted(): boolean {
    return this.reservation !== null;
  }

  /** Counts a request that `start` let through uncounted. */
  async count(): Promise<void> {
    if (this.reservation) return;
    this.reservation = await this.allowance.reserve();
    this.periodStart = this.reservation.periodStart;
  }

  /** Notes that the reply produced text or a tool call, so it's kept. */
  markProduced(): void {
    this.produced = true;
  }

  /** Passes the agent's stream through, noting whether any text or tool call came out. */
  watch<PART extends { type: string }>(
    stream: ReadableStream<PART>,
  ): ReadableStream<PART> {
    const { readable, writable } = new TransformStream<PART, PART>({
      transform: (part, controller) => {
        if (part.type === "text-delta" || part.type === "tool-call") {
          this.produced = true;
        }
        controller.enqueue(part);
      },
    });
    // pipeTo settles however the stream ends, unlike a transform's flush
    const settle = () => this.settle();
    stream.pipeTo(writable).then(settle, settle);
    return readable;
  }

  /** Usage for the UI. Undefined when the request isn't counted. */
  stat(): MeterStat | undefined {
    if (!this.reservation) return undefined;
    const { remaining, limit, used, resetsAt } = this.reservation;
    return { remainingPrompts: remaining, limit, used, resetsAt };
  }

  /** `stat` read afresh, for after the request was given back. It reads the
   * current period, even if the request started in the previous one. */
  currentStat(): Promise<MeterStat> {
    return this.allowance.currentStat();
  }

  async recordTokens(tokens: number): Promise<void> {
    if (!tokens) return;
    await this.allowance.addTokens(this.periodStart, tokens);
  }

  async release(): Promise<void> {
    const reservation = this.reservation;
    this.reservation = null;
    await reservation?.release();
  }

  /** For the UI message stream's `onEnd`. */
  async end(): Promise<void> {
    if (!this.produced) await this.release();
  }

  pipe(res: Response, stream: ReadableStream) {
    res.on("close", () => this.abort.abort());
    return pipeUIMessageStreamToResponse({ response: res, stream });
  }
}
