// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { createManifest } from '../core/manifest.js';
import { defineTool } from '../core/tool.js';
import { createToolRegistry, toolRenderers, type ToolTypeMap } from '../react/registry.js';
import { ToolPreview } from './preview.js';

afterEach(cleanup);

const cart = defineTool({
  name: 'add-to-cart',
  description: 'Adds a product.',
  input: z.object({ productId: z.string(), quantity: z.number() }),
  output: z.object({ added: z.string() }),
  ui: { kind: 'card', labels: { pending: 'Adding to cart', done: 'Added', failed: "Couldn't add" } },
  annotations: { destructive: true },
  execute: async () => ({ added: 'x' }),
});
const manifest = createManifest([cart]);
interface Types extends ToolTypeMap {
  'add-to-cart': { input: { productId: string; quantity: number }; output: { added: string } };
}

it('renders designed states and builds the rest in', () => {
  const renderers = toolRenderers<Types>({
    'add-to-cart': { done: ({ call }) => <p>Added {call.output?.added}</p> },
  });
  render(<ToolPreview tools={manifest} tool="add-to-cart" renderers={renderers} sample={{ output: { added: '2 shoes' } }} />);
  expect(screen.getByText('Added 2 shoes')).toBeTruthy();
  // Built in: the approval prompt, the failure, the declined line, the running line.
  expect(screen.getByRole('alert').textContent).toContain('The service did not answer in time.');
  expect(screen.getByText('You said no, so nothing was done.')).toBeTruthy();
  expect(screen.getAllByText('Adding to cart').length).toBeGreaterThan(0);
  expect(screen.getByText('Waiting for an OK')).toBeTruthy();
});

it('offers Try again on a failed call', () => {
  const { ToolPart } = createToolRegistry<Types>(manifest, { 'add-to-cart': { done: () => null } });
  const onRetry = vi.fn();
  render(
    <ToolPart
      part={{ type: 'tool-add-to-cart', toolCallId: 'c1', state: 'output-error', input: { productId: 'p', quantity: 1 }, errorText: 'Out of stock' }}
      onRetry={onRetry}
    />,
  );
  expect(screen.getByRole('alert').textContent).toContain('Out of stock');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(onRetry).toHaveBeenCalledWith({ name: 'add-to-cart', toolCallId: 'c1', input: { productId: 'p', quantity: 1 } });
});
