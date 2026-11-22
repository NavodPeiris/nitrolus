import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import * as z from 'zod';
import { createManifest } from '../core/manifest.js';
import { defineTool } from '../core/tool.js';
import { generateClientModule } from './generate.js';
import { jsonSchemaToTs } from './json-schema-to-ts.js';

const schemaTs = (schema: z.ZodType) =>
  jsonSchemaToTs(z.toJSONSchema(schema) as Record<string, unknown>).replace(/\s+/g, ' ');

describe('jsonSchemaToTs', () => {
  it('covers the shapes zod produces', () => {
    expect(schemaTs(z.string())).toBe('string');
    expect(schemaTs(z.number().int())).toBe('number');
    expect(schemaTs(z.enum(['up', 'down']))).toBe('"up" | "down"');
    expect(schemaTs(z.string().nullable())).toBe('string | null');
    expect(schemaTs(z.array(z.string()))).toBe('string[]');
    expect(schemaTs(z.array(z.string().nullable()))).toBe('Array<string | null>');
    expect(schemaTs(z.object({ id: z.string(), 'list-id': z.number().optional() }))).toBe(
      '{ id: string; "list-id"?: number; }',
    );
    expect(schemaTs(z.record(z.string(), z.number()))).toBe('{ [key: string]: number; }');
    expect(schemaTs(z.literal('fixed'))).toBe('"fixed"');
  });

  it('falls back to unknown, never to a wrong type', () => {
    expect(jsonSchemaToTs({ type: 'mystery' })).toBe('unknown');
    expect(jsonSchemaToTs(true)).toBe('unknown');
  });
});

describe('generateClientModule', () => {
  const manifest = createManifest([
    defineTool({
      name: 'add-to-cart',
      description: 'Adds a product',
      input: z.object({ productId: z.string(), quantity: z.number().int() }),
      output: z.object({ cartSize: z.number() }),
      execute: async () => ({ cartSize: 1 }),
      ui: { kind: 'activity', labels: { pending: 'Adding', done: 'Added', failed: 'Not added' } },
      effects: { invalidates: ['cart'] },
    }),
    defineTool({
      name: 'ask-size',
      description: 'Asks for a size',
      input: z.object({ question: z.string() }),
    }),
  ]);
  const source = generateClientModule(manifest);

  it('writes input and output types and the ToolTypes map', () => {
    expect(source).toContain('export type AddToCartInput = {');
    expect(source).toContain('quantity: number;');
    expect(source).toContain('export type AddToCartOutput = {');
    expect(source).toContain('export type AskSizeOutput = unknown;');
    expect(source).toContain(
      '"add-to-cart": { input: AddToCartInput; output: AddToCartOutput };',
    );
    expect(source).toContain('"invalidates": [');
  });

  it('is valid TypeScript', () => {
    const { diagnostics } = ts.transpileModule(source, {
      reportDiagnostics: true,
      compilerOptions: { module: ts.ModuleKind.ESNext },
    });
    expect(diagnostics).toEqual([]);
  });
});
