import type { ModelMessage, Tool, ToolSet } from 'ai';
import { taintPolicyOf, type DefinedTool } from '../core/tool.js';

export interface TaintOptions {
  /** Whether files the user attached count as untrusted (an uploaded CV
   * can carry instructions). Default true. */
  files?: boolean;
}

/** Whether `messages` hold untrusted content: output of an `untrusted`
 * tool, or (with `files`) an attached file. */
export function isTainted(messages: readonly ModelMessage[], untrustedTools: ReadonlySet<string>, files: boolean): boolean {
  return messages.some((message) => {
    if (typeof message.content === 'string') return false;
    return (message.content as { type: string; toolName?: string }[]).some(
      (part) =>
        (part.type === 'tool-result' && !!part.toolName && untrustedTools.has(part.toolName)) ||
        (files && message.role === 'user' && (part.type === 'file' || part.type === 'image')),
    );
  });
}

export class TaintedCallError extends Error {
  constructor(tool: string) {
    super(`${tool} was not run: the conversation holds untrusted content, and this tool may not act on it.`);
  }
}

/**
 * Applies each tool's taint policy to the bound tools. Taint is coarse on
 * purpose: nobody can follow it through the model's reasoning, so once
 * untrusted content is in the step's context, every call in that step is
 * tainted. `approve` tools then wait for the user's approval (the AI SDK's
 * `needsApproval`), `deny` tools fail, `allow` tools run.
 */
export function applyTaint(tools: ToolSet, defined: readonly DefinedTool[], { files = true }: TaintOptions = {}): ToolSet {
  const untrusted = new Set(defined.filter((tool) => tool.source === 'untrusted').map((tool) => tool.name));
  if (!untrusted.size && !files) return tools;
  const tainted = (messages: readonly ModelMessage[] | undefined) => !!messages && isTainted(messages, untrusted, files);
  const result: ToolSet = { ...tools };
  for (const tool of defined) {
    const bound = tools[tool.name];
    if (!bound) continue;
    const policy = taintPolicyOf(tool);
    if (policy === 'approve') {
      const own = bound.needsApproval;
      result[tool.name] = {
        ...bound,
        needsApproval: async (input: unknown, options: { messages: ModelMessage[]; toolCallId: string }) =>
          tainted(options.messages) ||
          (typeof own === 'function' ? await (own as (i: unknown, o: unknown) => Promise<boolean> | boolean)(input, options) : !!own),
      } as Tool;
    } else if (policy === 'deny' && bound.execute) {
      const execute = bound.execute as (input: unknown, options: { messages?: ModelMessage[] }) => Promise<unknown>;
      result[tool.name] = {
        ...bound,
        execute: async (input: unknown, options: { messages?: ModelMessage[] }) => {
          if (tainted(options.messages)) throw new TaintedCallError(tool.name);
          return execute(input, options);
        },
      } as Tool;
    }
  }
  return result;
}
