import { experimental_getRealtimeToolDefinitions, type ToolSet } from 'ai';
import { toolSet, type DefinedTool } from '../core/tool.js';

/**
 * The same tools for a realtime voice session. Only server tools are
 * offered: a voice session can't show a card or a question form, so
 * `human` and `client` tools are left out. `execute` checks the model's
 * input, runs the tool and returns what the model may hear (sealed fields
 * removed, `toModel` and `byRef` applied), so voice keeps the guarantees
 * the chat has.
 */
export async function realtimeTools<CONTEXT>(
  tools: readonly DefinedTool<any, any, CONTEXT>[],
  context: CONTEXT,
  pageKind?: string,
) {
  const voice = tools.filter((tool) => tool.execution === 'server');
  const bound = toolSet(voice, context, pageKind) as ToolSet;
  const byName = new Map(voice.map((tool) => [tool.name, tool]));

  return {
    /** Tool definitions for the realtime session's setup. */
    definitions: await experimental_getRealtimeToolDefinitions({ tools: bound }),

    /** Runs one call from the session and returns the text to send back. */
    async execute(name: string, input: unknown, toolCallId: string): Promise<string> {
      const tool = byName.get(name);
      const sdkTool = bound[name];
      if (!tool || !sdkTool?.execute) return JSON.stringify({ error: `There is no tool named ${name}` });
      const parsed = tool.input.safeParse(typeof input === 'string' ? JSON.parse(input || '{}') : input);
      if (!parsed.success) return JSON.stringify({ error: `That input to ${name} isn't valid: ${parsed.error.issues[0]?.message}` });
      try {
        const output = await (sdkTool.execute as (i: unknown, o: unknown) => Promise<unknown>)(parsed.data, {
          toolCallId,
          messages: [],
        });
        const forModel = sdkTool.toModelOutput
          ? await sdkTool.toModelOutput({ toolCallId, input: parsed.data, output } as never)
          : { type: 'json', value: output };
        return typeof (forModel as { value: unknown }).value === 'string'
          ? ((forModel as { value: string }).value)
          : JSON.stringify((forModel as { value: unknown }).value);
      } catch (error) {
        return JSON.stringify({ error: String((error as Error)?.message ?? error) });
      }
    },
  };
}
