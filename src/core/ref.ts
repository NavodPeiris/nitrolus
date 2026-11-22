/** What the model gets instead of a `byRef` tool's output. */
export interface OutputRef {
  ref: string;
  summary: string;
  note: string;
}

export const refFor = (toolCallId: string, summary: string): OutputRef => ({
  ref: toolCallId,
  summary,
  note: 'The full output is stored. Read the parts you need with the inspect tool.',
});
