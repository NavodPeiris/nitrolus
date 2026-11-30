import {
  artifactRoutes,
  artifactRuntime,
  artifactTools,
  dataPack,
  memoryArtifactStore,
  viewerShellHtml,
  VIEWER_SHELL_HEADERS,
} from 'nitrolus/artifacts';
import { DATASETS } from '../data/lessons';
import { chatModel } from '../llm/model';

/**
 * Code walkthroughs and visual explainers, as AB makes them: the model
 * writes a scene script, and the scene kit plays it step by step, with the
 * query on one side and each step's table computed from the lesson data.
 * Pages are kept in memory; a real app uses `postgresArtifactStore`.
 */
const store = memoryArtifactStore();

/** The kit with the data pack, over the lesson's own tables. */
const runtime = artifactRuntime({ kit: { packs: [dataPack({ datasets: DATASETS })] } });

const { create, revise } = artifactTools({
  store,
  runtime,
  model: chatModel,
  // A page is long, structured output: reasoning at length first mostly
  // costs time. OpenRouter maps `effort` onto each model's own setting.
  providerOptions: () => ({ openrouter: { reasoning: { effort: 'low' } } }),
  // When reasoning still eats the whole output budget, the attempt is sent
  // again with reasoning off (unless the request needs it).
  generation: () => ({ reasoningOff: { openrouter: { reasoning: { enabled: false } } } }),
  limits: { timeoutMs: 180_000 },
  instructions: [
    'These pages are for a SQL learner on a lesson about the orders and customers tables.',
    'A request to walk through, step through or watch a query run is a scene-kit walkthrough: show the query as code,',
    'and give one scene per clause in the order the database runs it (FROM, JOIN, WHERE, GROUP BY, HAVING, SELECT, ORDER BY),',
    'each with the table that clause produces, computed from the orders and customers datasets.',
    'Use the learner\'s own query when there is one.',
  ].join(' '),
  descriptions: {
    create:
      'Make an interactive page: a step-by-step walkthrough of a query running on the lesson tables, or a visual explainer of a concept. ' +
      'Use it when the learner asks to see, watch, step through or visualize something. Not for plain answers.',
  },
});

/** `create-artifact`: any interactive page (a cheat sheet, a calculator, a
 * visual explainer), `/artifact` in the message box. */
export const createArtifact = {
  ...create,
  command: { slash: 'artifact', hint: 'Make an interactive page', icon: 'sparkle', tone: 'accent' as const },
};
export const reviseArtifact = revise;


/** `/api/artifacts/...`: list, read and the pages' content, for the viewer. */
export const artifactsApi = artifactRoutes({ store, authenticate: async () => ({ id: 'demo-user' }) });

/** The sandboxed viewer shell, served from the app's own origin. */
export const viewerShell = () => new Response(viewerShellHtml(), { headers: VIEWER_SHELL_HEADERS });
