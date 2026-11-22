/**
 * A way for the model to write an artifact other than raw HTML, such as a
 * compact UI language rendered by a reviewed runtime (`nitrolus/openui`).
 * The model writes a program; `check` validates it; `toDocument` turns it
 * into the self-contained page that is stored, served and downloaded;
 * `fromDocument` gets the program back for a revision.
 */
export interface ArtifactFormat {
  /** Recorded in the revision's runtime version, e.g. `openui:1`. */
  id: string;
  /** The system prompt for writing in this format. */
  instructions: string;
  /** The program from the model's reply (without fences or prose). */
  extract(reply: string): string;
  /** Merges a reply into a base program, for formats where the model
   * answers revisions and repairs with patches (OpenUI's Edit Mode). */
  merge?(base: string, patch: string): string;
  /** What's wrong with a program; empty when it can be shown. */
  check(program: string): string[];
  /** The stored page. Built from trusted parts only (the program as data
   * plus a reviewed runtime), so it isn't run through the HTML validator. */
  toDocument(program: string, meta: { title: string }): { html: string; runtimeVersion: string };
  /** The program from a stored page of this format. */
  fromDocument(html: string): string;
  /** Whether a revision's runtime version is this format's. */
  isVersion(runtimeVersion: string | undefined): boolean;
  /** The repair instruction sent with the problems. */
  repairInstruction?: string;
}

/**
 * The answer without the prose a model sometimes wraps around it: the body
 * of the only fenced block (``` or ~~~, optionally limited to `languages`),
 * or the whole answer when there isn't exactly one.
 */
export function extractFenced(text: string, languages: readonly string[] = []): string {
  const fences = [...text.matchAll(/(```|~~~)([\w-]*)[^\n]*\n([\s\S]*?)\n?\1/g)];
  const wanted = fences.filter((match) => !languages.length || !match[2] || languages.includes(match[2].toLowerCase()));
  if (wanted.length === 1) return wanted[0][3].trim();
  return text.trim();
}

/** Words that mean a page computes numbers (statistics, finance). A model
 * writing without reasoning tends to get those wrong, so keep some
 * reasoning on for such requests. */
const CALCULATION =
  /\b(margin of error|confidence interval|standard (deviation|error)|std\.? ?dev|variance|p-?value|t-?test|z-?score|chi-?square|regression|correlation|sample size|sqrt|square root|percentile|compound interest|cagr|npv|irr|amortization|forecast|probability|bayes|expected value)\b/i;

export const needsCalculation = (text: string) => CALCULATION.test(text);
