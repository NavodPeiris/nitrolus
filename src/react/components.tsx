import { createElement, type ComponentType } from 'react';
import type { BuiltinRenderer } from './registry.js';

export interface ComponentRendererOptions {
  /** Components that can render with partial props while the model is
   * still writing them (they must cope with missing fields). The others
   * show a placeholder until their props are complete. */
  streaming?: readonly string[];
  /** Shown while props stream for components not in `streaming`. */
  Placeholder?: ComponentType<{ component: string }>;
  /** Shown for a component this client doesn't have. */
  Missing?: ComponentType<{ component: string }>;
}

const DefaultPlaceholder = ({ component }: { component: string }) =>
  createElement('div', { className: 'nl-surface nl-pending', 'aria-busy': 'true', 'data-component': component },
    createElement('span', { className: 'nl-skeleton' }),
    createElement('span', { className: 'nl-skeleton nl-skeleton-short' }));

const DefaultMissing = ({ component }: { component: string }) =>
  createElement('div', { className: 'nl-surface nl-invalid', role: 'note' }, `This content (${component}) can't be shown here.`);

/**
 * The renderer for a `renderTool`: pass it as the `render` built-in,
 * `builtins: { ...builtinRenderers, render: componentRenderer({ RoadmapCard }) }`.
 * Props were checked against the catalog on the server.
 */
export function componentRenderer(
  components: Record<string, ComponentType<any>>,
  { streaming = [], Placeholder = DefaultPlaceholder, Missing = DefaultMissing }: ComponentRendererOptions = {},
): BuiltinRenderer {
  return function RenderedComponent({ call, props }) {
    const value = (props ?? {}) as { component?: string; props?: Record<string, unknown> };
    if (!value.component) return createElement(Placeholder, { component: '' });
    const Component = components[value.component];
    if (call.status === 'streaming-input' && !(Component && streaming.includes(value.component)))
      return createElement(Placeholder, { component: value.component });
    if (!Component) return createElement(Missing, { component: value.component });
    return createElement(Component, value.props ?? {});
  };
}
