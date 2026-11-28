/**
 * Motion durations shared by the compiler (which budgets every scene and
 * caps the whole presentation) and the browser player (which animates with
 * the same numbers). Every effect whose length depends on row counts is
 * bounded here, so a compiled budget is an upper bound on what plays.
 */
export const MOTION = {
  // A keyed table transformation: rows leave, then rows arrive staggered.
  leave: 450,
  leavePause: 250,
  arrive: 620,
  stagger: 35,
  staggerRows: 12,
  settle: 150,
  // One-input steps first show their input rows arriving in the frame.
  inputPause: 350,
  // WHERE / HAVING verdict chips: a sweep whose total length is capped.
  verdictRow: 240,
  verdictSweep: 2000,
  verdictChip: 320,
  verdictTail: 600,
  // GROUP BY aggregates counting up.
  countUp: 700,
  // A stepwise join beat per left row.
  curve: 380,
  joinPause: 160,
  joinStagger: 80,
  joinRowPause: 260,
  tailPause: 300,
  // compute: the first rows are evaluated one by one (referenced cells, the
  // formula with their values, then the result), the rest fill together.
  computeRows: 3,
  computeRefs: 300,
  computeEval: 650,
  computeFill: 350,
  computeRest: 450,
  // A chart drawing its bars or line in, after its table is built.
  chartGrow: 900,
  // A window column filling row by row (a running total accumulating).
  runningRow: 220,
  runningSweep: 2600,
  runningTail: 300,
} as const;

/** Delay between rows of a running column, tightened so the sweep stays within its cap. */
export const runningPace = (rows: number) => Math.min(MOTION.runningRow, MOTION.runningSweep / Math.max(1, rows));
/** A whole running-column sweep over `rows` rows. */
export const runningMs = (rows: number) => runningPace(rows) * rows + MOTION.runningTail;

/** A compute step filling its new column: stepwise evaluates the first rows one by one. */
export const computeMs = (rows: number, stepwise: boolean) =>
  (stepwise ? Math.min(rows, MOTION.computeRows) * (MOTION.computeRefs + MOTION.computeEval + MOTION.computeFill) : 0) + MOTION.computeRest;

/** One keyed transformation, at most (leaving rows plus a staggered arrival). */
export const morphMs = () =>
  MOTION.leave + MOTION.leavePause + MOTION.arrive + MOTION.stagger * MOTION.staggerRows + MOTION.settle;

/** Delay between verdict chips: a fixed pace, tightened so the sweep never exceeds its cap. */
export const verdictPace = (rows: number) => Math.min(MOTION.verdictRow, MOTION.verdictSweep / Math.max(1, rows));

/** A whole verdict sweep over `rows` rows. */
export const verdictMs = (rows: number) => verdictPace(rows) * rows + MOTION.verdictChip + MOTION.verdictTail;

/** One stepwise join beat that produces `results` rows. */
export const joinBeatMs = (results: number) =>
  MOTION.curve + MOTION.joinPause + MOTION.arrive + MOTION.joinStagger * Math.max(0, results - 1) + MOTION.joinRowPause;

/** The right-only rows of a RIGHT/FULL join, arriving together at the end. */
export const joinTailMs = (rows: number) => MOTION.arrive + MOTION.joinStagger * Math.max(0, rows - 1) + MOTION.tailPause;
