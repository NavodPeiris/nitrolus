import ts from 'typescript';
import { expect, it } from 'vitest';
import { migrateSource } from './migrate.js';

const before = `import { streamText, tool } from 'ai';
import { z } from 'zod';

export const tools = {
  getWeather: tool({
    description: 'Weather for a city',
    inputSchema: z.object({ city: z.string() }),
    outputSchema: z.object({ temp: z.number() }),
    execute: async ({ city }, { abortSignal }) => fetchWeather(city, abortSignal),
  }),
  'ask-size': tool({
    description: 'Asks the user for their size',
    inputSchema: z.object({ sizes: z.array(z.string()) }),
  }),
};

const deleteOrder = tool({
  description: 'Deletes an order',
  inputSchema,
  needsApproval: (input, { messages }) => messages.length > 2,
  execute: async (input, options) => remove(input, options.abortSignal),
});
`;

it('rewrites AI SDK tools as defineTool and says what to check', () => {
  const result = migrateSource(ts, 'tools.ts', before);
  expect(result.tools).toBe(3);
  expect(result.text).toBe(`import { streamText } from 'ai';
import { defineTool } from 'nitrolus';
import { z } from 'zod';

export const tools = {
  getWeather: defineTool({ name: "getWeather",
    description: 'Weather for a city',
    input: z.object({ city: z.string() }),
    output: z.object({ temp: z.number() }),
    execute: async ({ city }, { signal: abortSignal }) => fetchWeather(city, abortSignal),
  }),
  'ask-size': defineTool({ name: "ask-size",
    description: 'Asks the user for their size',
    input: z.object({ sizes: z.array(z.string()) }),
  }),
};

const deleteOrder = defineTool({ name: "deleteOrder",
  description: 'Deletes an order',
  input: inputSchema,
  approval: (input, { messages }) => messages.length > 2,
  execute: async (input, options) => remove(input, options.signal),
});
`);
  expect(result.notes.map((note) => note.message)).toEqual([
    expect.stringContaining('ask-size has no execute'),
    expect.stringContaining("approval's second argument is now the tool's context"),
    expect.stringContaining('createChat takes tools as an array'),
  ]);
});

it('leaves files without AI SDK tools alone', () => {
  const text = "import { streamText } from 'ai';\nconst tool = () => 1;\ntool();\n";
  expect(migrateSource(ts, 'x.ts', text)).toEqual({ text, tools: 0, notes: [] });
});
