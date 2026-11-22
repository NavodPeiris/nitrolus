/** One lifecycle for every tool call, whatever the tool. */
export type ToolStatus =
  | 'streaming-input'
  | 'awaiting-approval'
  | 'awaiting-answer'
  | 'running'
  | 'done'
  | 'failed'
  | 'denied';

/** The AI SDK's tool-part states, plus what we know about the tool. */
export function toolStatus(
  state: string,
  execution: 'server' | 'client' | 'human' = 'server',
): ToolStatus {
  switch (state) {
    case 'input-streaming':
      return 'streaming-input';
    case 'approval-requested':
      return 'awaiting-approval';
    case 'input-available':
    case 'approval-responded':
      return execution === 'human' ? 'awaiting-answer' : 'running';
    case 'output-available':
      return 'done';
    case 'output-denied':
      return 'denied';
    default:
      return 'failed';
  }
}

/** Which label a status shows: still working, finished, or not. */
export function labelFor(status: ToolStatus): 'pending' | 'done' | 'failed' {
  if (status === 'done') return 'done';
  if (status === 'failed' || status === 'denied') return 'failed';
  return 'pending';
}
