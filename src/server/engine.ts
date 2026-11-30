import {
  APICallError,
  experimental_streamLanguageModelCall as streamModelCall,
  generateId,
  parsePartialJson,
  type LanguageModel,
  type ModelMessage,
  type Tool,
  type ToolChoice,
  type ToolSet,
  type UIMessage,
  type UIMessageChunk,
} from 'ai';

type Part = Record<string, any> & { type: string };
type ToolResultOutput =
  | { type: 'text'; value: string }
  | { type: 'json'; value: unknown }
  | { type: 'error-text'; value: string };

export interface TurnInput {
  model: LanguageModel;
  system: string;
  /** The thread before this reply. */
  history: UIMessage[];
  /** The assistant message this turn continues (answers, approvals), if any. */
  continues?: UIMessage;
  /** UI messages to model messages (attachments resolved, tools applied). */
  convert: (messages: UIMessage[]) => Promise<ModelMessage[]>;
  tools: ToolSet;
  maxSteps: number;
  signal: AbortSignal;
  /** Tools offered on a step (discovery); all when undefined. */
  activeTools?: (step: number) => string[] | undefined;
  toolChoice?: (step: number) => ToolChoice<ToolSet> | undefined;
  /** Messages sent while the turn runs (steering), read at step boundaries. */
  inbox?: () => UIMessage[];
  /** The tool output as the browser may see it (sealed fields removed). */
  forClient: (toolName: string, output: unknown) => unknown;
  /** What the user sees of a failed tool call. Default: its message. */
  toolErrorText?: (error: unknown) => string;
  /** Every chunk, once, in order. */
  emit: (chunk: UIMessageChunk) => void;
  /** Called when the reply first produces text or a tool call. */
  onProduced?: () => void;
  /** Data parts to add once the reply is done (e.g. suggestions). */
  enrich?: (reply: { text: string }) => Promise<{ name: string; data: unknown }[]>;
  /** A model call that fails with a retryable error (rate limit, overload,
   * a 5xx) is tried again, up to `max` times (default 2), after the
   * provider's `retry-after` or `initialDelayMs` (default 2 s) doubling. */
  retries?: { max?: number; initialDelayMs?: number };
}

export interface TurnResult {
  /** The reply: the continued message with its new parts, or a new one. */
  message: UIMessage;
  /** Messages that joined the turn while it ran. */
  steered: UIMessage[];
  totalTokens: number;
  aborted: boolean;
  error?: unknown;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const defaultModelOutput = (output: unknown): ToolResultOutput =>
  typeof output === 'string' ? { type: 'text', value: output } : { type: 'json', value: output ?? null };

/** How long the provider asked us to wait, if it said and it's under a minute. */
function retryAfterMs(error: APICallError): number | undefined {
  const headers = error.responseHeaders ?? {};
  const ms = Number(headers['retry-after-ms']);
  if (Number.isFinite(ms) && ms > 0 && ms < 60_000) return ms;
  const seconds = Number(headers['retry-after']);
  if (Number.isFinite(seconds) && seconds > 0 && seconds < 60) return seconds * 1000;
  const date = Date.parse(headers['retry-after'] ?? '');
  if (Number.isFinite(date) && date - Date.now() > 0 && date - Date.now() < 60_000) return date - Date.now();
  return undefined;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

/** Starts a model call, trying again on errors the provider says are worth
 * retrying, as `streamText` does. */
async function withRetries<T>(start: () => Promise<T>, signal: AbortSignal, { max = 2, initialDelayMs = 2000 } = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await start();
    } catch (error) {
      if (signal.aborted || attempt >= max || !APICallError.isInstance(error) || !error.isRetryable) throw error;
      await pause(retryAfterMs(error) ?? initialDelayMs * 2 ** attempt, signal);
      if (signal.aborted) throw error;
    }
  }
}

/** Provider metadata (reasoning signatures, thought signatures, item ids),
 * as the next step's model message carries it back. */
const withProviderOptions = <T extends object>(content: T, metadata: unknown) =>
  metadata ? { ...content, providerOptions: metadata } : content;

/**
 * The single-pass engine: one loop from the provider's parts to UI chunks.
 * Per step it makes one model call, turns each part into a chunk as it
 * arrives, runs tools as soon as their input is complete, and builds the
 * stored message and the next step's model messages as it goes. There is
 * no second pass to rebuild the message, and chunks are encoded once by the
 * caller. Tool approvals, answers and steering messages are handled at
 * step boundaries.
 */
export async function runTurn(input: TurnInput): Promise<TurnResult> {
  const { tools, emit, signal } = input;
  const message: UIMessage = input.continues
    ? { ...input.continues, parts: input.continues.parts.map((part) => ({ ...part })) }
    : { id: generateId(), role: 'assistant', parts: [] };
  const parts = message.parts as Part[];
  /** Tool parts by call id: looked up on every streamed chunk. */
  const toolParts = new Map<string, Part>(parts.filter((part) => part.toolCallId).map((part) => [part.toolCallId as string, part]));
  const steered: UIMessage[] = [];
  let finishReason: string | undefined;
  let totalTokens = 0;
  let produced = false;
  const markProduced = () => {
    if (produced) return;
    produced = true;
    input.onProduced?.();
  };
  const shown = (error: unknown) => input.toolErrorText?.(error) ?? errorText(error);
  const execOptions = (toolCallId: string, messages: ModelMessage[]) =>
    ({ toolCallId, messages, abortSignal: signal, context: {} }) as never;

  emit({ type: 'start', messageId: message.id });

  try {
    // Approvals the user answered: run or deny those calls first.
    for (const part of parts) {
      if (part.state !== 'approval-responded') continue;
      const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5);
      const tool = tools[name];
      if (!part.approval?.approved || !tool?.execute) {
        Object.assign(part, { state: 'output-denied' });
        emit({ type: 'tool-output-denied', toolCallId: part.toolCallId });
        continue;
      }
      try {
        const output = await (tool.execute as (i: unknown, o: unknown) => Promise<unknown>)(
          part.input,
          execOptions(part.toolCallId, await input.convert(input.history)),
        );
        Object.assign(part, { state: 'output-available', output });
        emit({ type: 'tool-output-available', toolCallId: part.toolCallId, output: input.forClient(name, output) });
      } catch (error) {
        Object.assign(part, { state: 'output-error', errorText: shown(error) });
        emit({ type: 'tool-output-error', toolCallId: part.toolCallId, errorText: shown(error) });
      }
    }

    let modelMessages = await input.convert(parts.length ? [...input.history, message] : input.history);

    for (let step = 0; step < input.maxSteps; step++) {
      if (signal.aborted) break;
      const joined = input.inbox?.() ?? [];
      if (joined.length) {
        steered.push(...joined);
        modelMessages = [...modelMessages, ...(await input.convert(joined))];
      }

      const active = input.activeTools?.(step);
      const offered = active ? Object.fromEntries(active.filter((name) => tools[name]).map((name) => [name, tools[name]])) : tools;
      const choice = input.toolChoice?.(step);
      const stepMessages = modelMessages;

      emit({ type: 'start-step' });
      parts.push({ type: 'step-start' });

      const { stream } = await withRetries(
        () =>
          streamModelCall({
            model: input.model,
            system: input.system,
            messages: stepMessages,
            tools: offered,
            ...(choice && { toolChoice: choice }),
            abortSignal: signal,
          }),
        signal,
        input.retries,
      );

      const assistant: Part[] = [];
      const results = new Map<string, { toolName: string; output: ToolResultOutput }>();
      const running: Promise<void>[] = [];
      const open = new Map<string, Part>();
      const inputs = new Map<string, string>();
      let waiting = false;
      let toolCalls = 0;

      const toolPart = (toolCallId: string, toolName: string) => {
        let part = toolParts.get(toolCallId);
        if (!part) {
          part = tools[toolName]
            ? { type: `tool-${toolName}`, toolCallId, state: 'input-streaming', input: undefined }
            : { type: 'dynamic-tool', toolName, toolCallId, state: 'input-streaming', input: undefined };
          parts.push(part);
          toolParts.set(toolCallId, part);
        }
        return part;
      };

      const runTool = (toolCallId: string, toolName: string, args: unknown, part: Part) => {
        const tool = tools[toolName] as Tool;
        running.push(
          (async () => {
            try {
              let output = await (tool.execute as (i: unknown, o: unknown) => Promise<unknown>)(
                args,
                execOptions(toolCallId, stepMessages),
              );
              // A tool that streams its progress (an async iterable): each
              // value goes out as a preliminary result, the last is the result.
              if (output && typeof (output as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
                let last: unknown;
                for await (const value of output as AsyncIterable<unknown>) {
                  last = value;
                  Object.assign(part, { state: 'output-available', output: value, preliminary: true });
                  emit({ type: 'tool-output-available', toolCallId, output: input.forClient(toolName, value), preliminary: true });
                }
                output = last;
                delete (part as { preliminary?: boolean }).preliminary;
              }
              Object.assign(part, { state: 'output-available', output });
              emit({ type: 'tool-output-available', toolCallId, output: input.forClient(toolName, output) });
              const forModel = tool.toModelOutput
                ? ((await tool.toModelOutput({ toolCallId, input: args, output } as never)) as ToolResultOutput)
                : defaultModelOutput(output);
              results.set(toolCallId, { toolName, output: forModel });
            } catch (error) {
              Object.assign(part, { state: 'output-error', errorText: shown(error) });
              emit({ type: 'tool-output-error', toolCallId, errorText: shown(error) });
              results.set(toolCallId, { toolName, output: { type: 'error-text', value: errorText(error) } });
            }
          })(),
        );
      };

      for await (const chunk of stream as AsyncIterable<any>) {
        if (signal.aborted) break;
        switch (chunk.type) {
          case 'text-start':
          case 'reasoning-start': {
            const kind = chunk.type === 'text-start' ? 'text' : 'reasoning';
            const part: Part = { type: kind, text: '', state: 'streaming', ...(chunk.providerMetadata && { providerMetadata: chunk.providerMetadata }) };
            parts.push(part);
            open.set(`${kind}:${chunk.id}`, part);
            emit({ type: chunk.type, id: chunk.id, ...(chunk.providerMetadata && { providerMetadata: chunk.providerMetadata }) });
            break;
          }
          case 'text-delta':
          case 'reasoning-delta': {
            const kind = chunk.type === 'text-delta' ? 'text' : 'reasoning';
            const part = open.get(`${kind}:${chunk.id}`);
            const delta: string = chunk.text ?? chunk.delta ?? '';
            if (!part) break;
            // A signature can arrive on a delta with no text (Anthropic's thinking).
            if (chunk.providerMetadata) part.providerMetadata = chunk.providerMetadata;
            if (!delta && !chunk.providerMetadata) break;
            part.text += delta;
            if (kind === 'text' && delta) markProduced();
            emit({ type: chunk.type, id: chunk.id, delta, ...(chunk.providerMetadata && { providerMetadata: chunk.providerMetadata }) });
            break;
          }
          case 'text-end':
          case 'reasoning-end': {
            const kind = chunk.type === 'text-end' ? 'text' : 'reasoning';
            const part = open.get(`${kind}:${chunk.id}`);
            if (part) {
              if (chunk.providerMetadata) part.providerMetadata = chunk.providerMetadata;
              part.state = 'done';
              open.delete(`${kind}:${chunk.id}`);
              assistant.push(withProviderOptions({ type: kind, text: part.text }, part.providerMetadata));
            }
            emit({ type: chunk.type, id: chunk.id, ...(chunk.providerMetadata && { providerMetadata: chunk.providerMetadata }) });
            break;
          }
          case 'tool-input-start': {
            toolPart(chunk.id, chunk.toolName);
            inputs.set(chunk.id, '');
            emit({ type: 'tool-input-start', toolCallId: chunk.id, toolName: chunk.toolName });
            await tools[chunk.toolName]?.onInputStart?.(execOptions(chunk.id, stepMessages));
            break;
          }
          case 'tool-input-delta': {
            const part = toolParts.get(chunk.id);
            if (!part) break;
            // Kept as text: parsing the whole input on every delta grows with
            // the square of its length. It's parsed once, when the call is
            // complete (or the turn stops before that).
            inputs.set(chunk.id, (inputs.get(chunk.id) ?? '') + chunk.delta);
            emit({ type: 'tool-input-delta', toolCallId: chunk.id, inputTextDelta: chunk.delta });
            const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5);
            await tools[name]?.onInputDelta?.({ inputTextDelta: chunk.delta, ...(execOptions(chunk.id, stepMessages) as object) } as never);
            break;
          }
          case 'tool-call': {
            const { toolCallId, toolName } = chunk;
            toolCalls++;
            markProduced();
            const part = toolPart(toolCallId, toolName);
            inputs.delete(toolCallId);
            if (chunk.providerMetadata) part.callProviderMetadata = chunk.providerMetadata;
            assistant.push(withProviderOptions({ type: 'tool-call', toolCallId, toolName, input: chunk.input }, chunk.providerMetadata));
            if (chunk.invalid) {
              const text = errorText(chunk.error);
              Object.assign(part, { state: 'output-error', input: chunk.input, errorText: text });
              emit({ type: 'tool-input-error', toolCallId, toolName, input: chunk.input, errorText: text });
              results.set(toolCallId, { toolName, output: { type: 'error-text', value: text } });
              break;
            }
            Object.assign(part, { state: 'input-available', input: chunk.input });
            emit({
              type: 'tool-input-available',
              toolCallId,
              toolName,
              input: chunk.input,
              ...(chunk.providerMetadata && { providerMetadata: chunk.providerMetadata }),
            });
            const tool = tools[toolName] as Tool | undefined;
            await tool?.onInputAvailable?.({ input: chunk.input, ...(execOptions(toolCallId, stepMessages) as object) } as never);
            const approval = tool?.needsApproval;
            const needsApproval =
              typeof approval === 'function'
                ? await (approval as (i: unknown, o: unknown) => Promise<boolean> | boolean)(chunk.input, execOptions(toolCallId, stepMessages))
                : !!approval;
            if (needsApproval) {
              const approvalId = generateId();
              Object.assign(part, { state: 'approval-requested', approval: { id: approvalId } });
              emit({ type: 'tool-approval-request', approvalId, toolCallId });
              waiting = true;
            } else if (tool?.execute) runTool(toolCallId, toolName, chunk.input, part);
            else waiting = true; // the user (or the browser) answers it
            break;
          }
          case 'source': {
            if (chunk.sourceType === 'url') {
              parts.push({ type: 'source-url', sourceId: chunk.id, url: chunk.url, title: chunk.title });
              emit({ type: 'source-url', sourceId: chunk.id, url: chunk.url, ...(chunk.title && { title: chunk.title }) });
            }
            break;
          }
          case 'model-call-end':
            totalTokens += chunk.usage?.totalTokens ?? 0;
            finishReason = chunk.finishReason;
            break;
          case 'error':
            throw chunk.error;
          default:
            break; // tool-error for invalid input is already handled
        }
      }

      // Inputs the turn stopped in the middle of: what was written so far.
      for (const [toolCallId, json] of inputs) {
        const part = toolParts.get(toolCallId);
        if (part && part.state === 'input-streaming') part.input = (await parsePartialJson(json)).value;
      }
      await Promise.all(running);
      emit({ type: 'finish-step' });
      if (signal.aborted) break;

      const resultParts = [...results.entries()].map(([toolCallId, { toolName, output }]) => ({
        type: 'tool-result' as const,
        toolCallId,
        toolName,
        output,
      }));
      modelMessages = [
        ...modelMessages,
        ...(assistant.length ? [{ role: 'assistant', content: assistant } as ModelMessage] : []),
        ...(resultParts.length ? [{ role: 'tool', content: resultParts } as ModelMessage] : []),
      ];

      const pendingSteer = input.inbox && step + 1 < input.maxSteps;
      if (waiting) break;
      if (!toolCalls) {
        // Done, unless someone steered in the meantime.
        const late = pendingSteer ? input.inbox!() : [];
        if (!late.length) break;
        steered.push(...late);
        modelMessages = [...modelMessages, ...(await input.convert(late))];
        // The next iteration reads the inbox again; nothing is lost.
      }
    }

    if (signal.aborted) emit({ type: 'abort' });
    else if (input.enrich) {
      const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('');
      for (const { name, data } of await input.enrich({ text }).catch(() => [])) {
        parts.push({ type: `data-${name}`, data });
        emit({ type: `data-${name}`, data } as UIMessageChunk);
      }
    }
    emit({ type: 'finish', ...(finishReason && !signal.aborted && { finishReason }) } as UIMessageChunk);
    return { message, steered, totalTokens, aborted: signal.aborted };
  } catch (error) {
    if (signal.aborted) {
      emit({ type: 'abort' });
      return { message, steered, totalTokens, aborted: true };
    }
    emit({ type: 'error', errorText: errorText(error) });
    return { message, steered, totalTokens, aborted: false, error };
  }
}
