import { useMemo, type ReactNode } from 'react';
import { sampleToolPart, statesOf } from '../client/samples.js';
import type { Manifest, ManifestTool } from '../core/manifest.js';
import type { ToolStatus } from '../core/status.js';
import { createToolRegistry, type ToolDesign } from '../react/registry.js';
import { ActivityLine } from './activity.js';
import { builtinRenderers, ToolApproval } from './index.js';

const STATE_NAMES: Record<ToolStatus, string> = {
  'streaming-input': 'Filling in',
  'awaiting-approval': 'Waiting for an OK',
  'awaiting-answer': 'Waiting for an answer',
  running: 'Working',
  done: 'Done',
  failed: "Didn't work",
  denied: 'Declined or stopped',
};

export interface ToolPreviewProps {
  /** The manifest (`nitrolus generate`'s `manifest`). */
  tools: Manifest;
  /** The tool to show. */
  tool: string;
  /** Your renderers, as `AssistantPanel` takes them. */
  renderers?: Record<string, ToolDesign<any, any>>;
  /** Data that reads better than the generated samples, merged over them. */
  sample?: { input?: unknown; output?: unknown; errorText?: string };
  /** Which states to show (default: every state the tool goes through). */
  states?: ToolStatus[];
}

/**
 * Every state of one tool's card, side by side, filled with sample data
 * from its schemas: designers and the screen team check a card without the
 * model, the server, or the turn that reaches each state. Mount it on a dev
 * route or in a Storybook story. Buttons do nothing here.
 */
export function ToolPreview({ tools, tool, renderers = {}, sample, states }: ToolPreviewProps) {
  const registry = useMemo(
    () => createToolRegistry(tools, renderers, { builtins: builtinRenderers, Approval: ToolApproval, Activity: ActivityLine }),
    [tools, renderers],
  );
  const found = tools.tools.find((each) => each.name === tool);
  if (!found) return <p role="alert">No tool named {tool} in the manifest.</p>;
  return (
    <section className="nl-preview" aria-label={`${tool} in every state`}>
      <h3 className="nl-preview-title">{tool}</h3>
      <div className="nl-preview-grid">
        {(states ?? statesOf(found)).map((status) => (
          <figure key={status} className="nl-preview-state" data-status={status}>
            <figcaption>{STATE_NAMES[status]}</figcaption>
            <registry.ToolPart
              part={sampleToolPart(found, status, sample)}
              onAnswer={noop}
              onApprove={noop}
              onRetry={noop}
            />
          </figure>
        ))}
      </div>
    </section>
  );
}

const noop = () => undefined;

/** Every tool in a manifest, each in every state: one page to review all
 * cards. `samples` by tool name overrides the generated data. */
export function ToolGallery({
  tools,
  renderers,
  samples = {},
  filter = (tool) => tool.ui?.kind !== 'hidden',
}: {
  tools: Manifest;
  renderers?: Record<string, ToolDesign<any, any>>;
  samples?: Record<string, { input?: unknown; output?: unknown; errorText?: string }>;
  /** Which tools to show (default: all but hidden ones). */
  filter?: (tool: ManifestTool) => boolean;
}): ReactNode {
  return (
    <div className="nl-gallery">
      {tools.tools.filter(filter).map((tool) => (
        <ToolPreview key={tool.name} tools={tools} tool={tool.name} renderers={renderers} sample={samples[tool.name]} />
      ))}
    </div>
  );
}
