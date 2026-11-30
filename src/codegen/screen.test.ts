import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { manifestSamples, sampleFromSchema, sampleToolPart, statesOf } from '../client/samples.js';
import { createManifest } from '../core/manifest.js';
import { defineTool } from '../core/tool.js';
import { generateClientModule } from './generate.js';
import { checkScreen, embeddedManifest, generateSamplesModule, scaffoldCard } from './screen.js';

const cart = (output: z.ZodType) =>
  defineTool({
    name: 'add-to-cart',
    description: 'Adds a product to the cart.',
    input: z.object({ productId: z.string(), quantity: z.number().int().min(1) }),
    output,
    ui: { kind: 'card' },
    annotations: { destructive: true },
    execute: async () => ({}) as never,
  });
const before = createManifest([cart(z.object({ cart: z.array(z.object({ id: z.string() })), quantity: z.number() }))]);
const after = createManifest([cart(z.object({ cart: z.array(z.object({ id: z.string() })), count: z.number() }))]);

describe('samples', () => {
  it('fills every field from the schema, by format and field name', () => {
    const value = sampleFromSchema(
      z.toJSONSchema(
        z.object({
          email: z.string().email(),
          title: z.string(),
          when: z.string().datetime(),
          tags: z.array(z.string()),
          size: z.enum(['s', 'm']),
          count: z.number().int().min(3),
          note: z.string().optional(),
        }),
      ) as never,
    );
    expect(value).toEqual({
      email: 'ada@example.com',
      title: 'A sample title',
      when: '2026-01-15T09:40:00.000Z',
      tags: ['Sample tag', 'Sample tag 2'],
      size: 's',
      count: 3,
      note: 'Sample note',
    });
  });

  it('makes a part for each state a tool goes through', () => {
    const tool = after.tools[0]!;
    expect(statesOf(tool)).toEqual(['streaming-input', 'awaiting-approval', 'running', 'done', 'failed', 'denied']);
    expect(sampleToolPart(tool, 'done').output).toEqual({ cart: [{ id: 'item-1' }, { id: 'item-1' }], count: 2 });
    expect(sampleToolPart(tool, 'streaming-input').input).toEqual({ productId: 'item-1' });
    expect(sampleToolPart(tool, 'failed').state).toBe('output-error');
    expect(manifestSamples(after, { 'add-to-cart': { output: { count: 9 } } })['add-to-cart']!.output).toMatchObject({ count: 9 });
  });

  it('writes a typed samples module', () => {
    const module = generateSamplesModule(after, { typesFrom: './tools.gen' });
    expect(module).toContain("import type { ToolTypes } from './tools.gen';");
    expect(module).toContain('"add-to-cart": {');
    expect(module).toContain('"quantity": 1');
  });
});

describe('checkScreen', () => {
  it('lists renamed fields with the screen code that still uses them', () => {
    const issues = checkScreen({
      manifest: after,
      generated: generateClientModule(before),
      files: [
        { path: 'src/cart.tsx', text: "'add-to-cart': { done: ({ call }) => <b>{call.output?.quantity}</b> },\n" },
        { path: 'src/other.tsx', text: 'const quantity = 1;\n' },
      ],
    });
    expect(issues.map((issue) => issue.message)).toEqual([
      'was renamed to "count"; clients that show it will break. 1 place(s) still use "quantity": src/cart.tsx:1',
      'the client module is out of date: run nitrolus generate',
    ]);
  });

  it('reads the manifest back from a generated module', () => {
    expect(embeddedManifest(generateClientModule(after))).toEqual(after);
    expect(checkScreen({ manifest: after, generated: generateClientModule(after) })).toEqual([]);
  });

  it('flags card tools with no screen piece', () => {
    const issues = checkScreen({ manifest: after, files: [{ path: 'src/a.tsx', text: 'const renderers = { quiz: QuizCard };' }] });
    expect(issues).toEqual([
      expect.objectContaining({ tool: 'add-to-cart', message: expect.stringContaining('nitrolus scaffold add-to-cart') }),
    ]);
    expect(checkScreen({ manifest: after, files: [{ path: 'src/a.tsx', text: "{ 'add-to-cart': AddToCartCard }" }] })).toEqual([]);
  });
});

describe('scaffoldCard', () => {
  it('writes the states that make the tool special, typed by the generated module', () => {
    const card = scaffoldCard(after.tools[0]!, { typesFrom: './tools.gen' });
    expect(card).toContain('type Tool = ToolTypes["add-to-cart"];');
    expect(card).toContain("export const AddToCartCard: ToolStates<Tool['input'], Tool['output']> = {");
    // A destructive tool asks first.
    expect(card).toContain('approval: ({ call }) =>');
    expect(card).toContain('{show(call.output?.count)}');
  });
});
