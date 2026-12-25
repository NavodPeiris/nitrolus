import type { DefinedTool } from '../core/tool.js';
import { humanToolNames } from '../core/tool.js';
import { humanTools, type HumanToolsConfig } from './human-tools.js';

export {
  Meter,
  type AllowancePort,
  type MeterReservation,
  type MeterStat,
} from './meter.js';
export {
  INTERRUPTED_TOOL_ERROR,
  humanTools,
  type ContinuationState,
  type HumanToolsConfig,
} from './human-tools.js';
export {
  ThreadPolicyError,
  threadPolicies,
  type ClientPart,
  type ThreadPolicyConfig,
} from './threads.js';
export {
  memoryThreadStore,
  ThreadConflictError,
  type StoredThread,
  type ThreadListOptions,
  type ThreadStore,
  type ThreadSummary,
} from './thread-store.js';
export {
  ATTACHMENT_EXTENSIONS,
  ATTACHMENT_ID_PATTERN,
  ATTACHMENT_URL_PREFIX,
  AttachmentError,
  checkAttachments,
  matchesAttachmentSignature,
  memoryAttachmentStore,
  resolveAttachments,
  storeUpload,
  type AttachmentOptions,
  type AttachmentStore,
  type StoredAttachment,
} from './attachments.js';
export {
  appendAfterEnd,
  dedupeToolCalls,
  firstStepTools,
  reportModelErrors,
  startHeartbeat,
  type FirstStepToolConfig,
} from './runtime.js';
export { pickFields, renderPromptTemplate, type FieldLimits } from './prompt.js';
export {
  ChatError,
  createChat,
  type ActionRequestBody,
  type ChatRequestBody,
  type ToolOutcome,
  type ChatUser,
  type CreateChatOptions,
  type ThreadRole,
  type TurnInfo,
} from './chat.js';
export { toNodeHandler } from './node.js';

/** Ask-the-user verification for the `human` tools among `tools`. */
export function verifiedHumanTools(
  tools: readonly DefinedTool[],
  clientParts?: HumanToolsConfig['clientParts'],
) {
  return humanTools({ toolNames: humanToolNames(tools), clientParts });
}
export {
  postgresThreadSchema,
  postgresThreadStore,
  type PostgresQuery,
  type PostgresThreadStoreOptions,
} from './postgres.js';
export { FIND_TOOLS, toolDiscovery, type DiscoveryOptions } from './discovery.js';
export {
  memoryAllowance,
  periodBounds,
  postgresAllowance,
  postgresAllowanceSchema,
  type AllowanceOptions,
  type AllowancePeriod,
} from './allowance.js';
export { drizzleQuery, knexQuery, prismaQuery } from './sql.js';
export { agUiResponse, toAgUiEvents, type AgUiEvent, type AgUiOptions } from './ag-ui.js';
export { realtimeTools } from './realtime.js';
export {
  defineWorkflow,
  memoryRunStore,
  postgresRunSchema,
  postgresRunStore,
  workflowRunner,
  type RunResult,
  type RunStore,
  type StepOptions,
  type StoredRun,
  type Workflow,
  type WorkflowContext,
} from './workflow.js';
export { runTurn, type TurnInput, type TurnResult } from './engine.js';
export { encodeChunk, memoryRunHub, type LiveRun, type RunHub, type RunHubOptions } from './hub.js';
export { applyTaint, isTainted, TaintedCallError, type TaintOptions } from './taint.js';
export {
  fitReadables,
  promptBlock,
  renderReadables,
  withChatContext,
  MAX_READABLES,
  MAX_READABLE_DESCRIPTION,
  type ChatReadable,
  type ReadableLimits,
} from './readables.js';
export { mentionsNote, mentionsOf, resolveMentions, type ChatMention, type MentionResolver, type ResolvedMention } from './mentions.js';
export {
  codeModeTools,
  CodeModeError,
  defaultCodeModeRoute,
  DEFAULT_CODE_MODE_LIMITS,
  DISCOVER_TOOLS_TOOL,
  RUN_CODE_TOOL,
  runProgram,
  type CodeModeLimits,
  type CodeModeOptions,
  type CodeModeRoute,
  type CodeRun,
  type ProgramCall,
  type ProgramResult,
} from './code-mode.js';
export {
  instrumentTurn,
  memoryRecordingStore,
  postgresRecordingSchema,
  postgresRecordingStore,
  type Pricing,
  type Recording,
  type RecordingQuery,
  type RecorderOptions,
  type RecordingStore,
  type TraceSpan,
  type TurnTrace,
} from './recorder.js';
export {
  checksFrom,
  compareReports,
  evalFile,
  rerun,
  runRecordingEvals,
  type EvalFile,
  type Expectations,
  type RecordingReport,
  type Rerun,
  type RerunOptions,
} from './replay.js';
export { compactThread, estimateTokens, latestSummary, modelView, SUMMARY_PART, type CompactOptions } from './compact.js';
export {
  ioredisPort,
  memoryRedisPort,
  nodeRedisPort,
  redisRunHub,
  redisThreadStore,
  type RedisPort,
  type RedisRunHubOptions,
  type RedisThreadStoreOptions,
} from './redis.js';
