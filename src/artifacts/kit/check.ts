/**
 * The validator's scene-kit checks: what a page's scripts reference (read
 * statically, never run) and the page as a whole (its scene script, by the
 * same compiler the browser runs; registered drawings; the 3D opt-in).
 */
import { compileStoredScript } from './core/scene.js';
import { scenesId, type KitNames } from './core/names.js';
import type { Format } from './core/formats.js';
import type { KitPackConfig } from './core/packs.js';

type AstNode = Record<string, any>;

/** What a page's scripts reference, collected while the validator walks them. */
export type ScriptFacts = {
  /** Globals the scripts read without declaring them (e.g. `Kit`, `Chart`, `THREE`). */
  free: Set<string>;
  /** Names passed to `<global>.register('<name>', …)`. */
  registered: string[];
  /** What each registered drawing does (`drawingFacts`). */
  drawings: Map<string, DrawingFacts>;
  problems: KitProblem[];
};

/** A registered drawing: whether it draws with ctx.three, and motion certain to overrun. */
type DrawingFacts = { three: boolean; motion: string[] };

/** A problem with its fixed rule (never page text) and the message for the model. */
export type KitProblem = { rule: string; message: string };

/** What one request asks of its page, beyond the kit's own rules. */
export type KitChecks = {
  /** The page must be a kit page: it needs a scene script. */
  requireScenes?: boolean;
  /** A kit page's body holds only the stage and the kit's scripts. */
  checkShell?: boolean;
  /** The format its scene script must have. */
  format?: Format;
};

/** The kit checks' state for one page. */
export type KitScan = {
  names: KitNames;
  packs: KitPackConfig;
  checks: KitChecks;
  /** 3D is allowed. */
  three: boolean;
  threeMeta: boolean;
  /** The text of each scene block found. */
  scenes: string[];
  facts: ScriptFacts;
};

/** What to inject into a page that uses the kit. */
export type KitPlan = {
  three: boolean;
  /** Globals the page's scripts read, so unused libraries can be left out of a 3D page. */
  globals: ReadonlySet<string>;
};

export const newKitScan = (names: KitNames, three: boolean, packs: KitPackConfig = {}, checks: KitChecks = {}): KitScan => ({
  names,
  packs,
  checks,
  three,
  threeMeta: false,
  scenes: [],
  facts: { free: new Set(), registered: [], drawings: new Map(), problems: [] },
});

/** Timers that run outside the player's pause, step jumps and drawing time limit. */
export const KIT_TIMERS = ['setTimeout', 'setInterval', 'requestAnimationFrame'];

/** Longest single motion a drawing may ask for: the player stops a drawing at 5 s. */
const MOTION_LIMIT_MS = 4_000;

/** A number the source states outright: a literal, a numeric constant, Infinity, or + and * of those. */
function staticNumber(node: AstNode | undefined, constants: Map<string, number>): number | undefined {
  if (!node) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'number') return node.value;
  if (node.type === 'Identifier') return node.name === 'Infinity' ? Infinity : constants.get(node.name);
  if (node.type === 'MemberExpression' && node.object?.name === 'Number' && node.property?.name === 'POSITIVE_INFINITY') return Infinity;
  if (node.type === 'BinaryExpression' && (node.operator === '*' || node.operator === '+')) {
    const left = staticNumber(node.left, constants);
    const right = staticNumber(node.right, constants);
    if (left === undefined || right === undefined) return undefined;
    return node.operator === '*' ? left * right : left + right;
  }
  return undefined;
}

/** Every node under `root`, iteratively (generated code can nest deeply). */
function* nodesOf(root: AstNode) {
  const pending: AstNode[] = [root];
  while (pending.length) {
    const node = pending.pop()!;
    yield node;
    for (const value of Object.values(node))
      for (const child of Array.isArray(value) ? value : [value])
        if (child && typeof child === 'object' && typeof child.type === 'string') pending.push(child as AstNode);
  }
}

/** A member's property name, also when written as obj['name'] or obj[`name`]; undefined when computed at run time. */
export function memberName(member: AstNode): string | undefined {
  const property = member.property;
  if (!member.computed) return property.name as string;
  if (property.type === 'Literal' && typeof property.value === 'string') return property.value;
  if (property.type === 'TemplateLiteral' && property.expressions.length === 0) return property.quasis[0].value.cooked as string;
  return undefined;
}

/** Motion in one drawing that is certain to overrun: durations the source states outright. */
function motionProblems(name: string, fn: AstNode, constants: Map<string, number>) {
  const problems: string[] = [];
  const over = (what: string, ms: number) =>
    problems.push(
      ms === Infinity
        ? `Drawing "${name}": ${what} never ends; a drawing's motion must finish (the player stops a drawing at 5 s). Give it a finite duration, at most ${MOTION_LIMIT_MS / 1000} s`
        : `Drawing "${name}": ${what} runs ${Math.round(ms) / 1000} s; one motion may run at most ${MOTION_LIMIT_MS / 1000} s (the player stops a drawing at 5 s). Shorten it; the 3D view already rotates on its own`,
    );
  // The drawing's ctx parameter, when it is a plain name (it can be destructured).
  const ctxName = fn.params?.[0]?.type === 'Identifier' ? (fn.params[0].name as string) : undefined;
  for (const node of nodesOf(fn)) {
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') continue;
    const method = memberName(node.callee);
    if (method === undefined) continue;
    const args = node.arguments as AstNode[];
    // element.animate(keyframes, options) runs outside the player: it ignores
    // pause, step jumps and the time limit, and nothing can stop it.
    const viaCtx = ctxName ? node.callee.object.type === 'Identifier' && node.callee.object.name === ctxName : args.length >= 3;
    if (method === 'animate' && !viaCtx) {
      problems.push(
        `Drawing "${name}": element.animate(…) is not tracked by the player (it ignores pause, step jumps and the time limit); use ctx.animate(element, keyframes, options)`,
      );
      continue;
    }
    if (method === 'wait' || method === 'tween') {
      const ms = staticNumber(args[0], constants);
      if (ms !== undefined && ms > MOTION_LIMIT_MS) over(`${method}(${ms === Infinity ? 'Infinity' : ms})`, ms);
    } else if (method === 'moveTo') {
      const ms = staticNumber(args[1], constants);
      if (ms !== undefined && ms > MOTION_LIMIT_MS) over(`moveTo(…, ${ms})`, ms);
    } else if (method === 'animate') {
      const options = args[2];
      if (options?.type === 'ObjectExpression') {
        const field = (key: string) =>
          options.properties.find((p: AstNode) => p.type === 'Property' && (p.key.name ?? p.key.value) === key)?.value as AstNode | undefined;
        const duration = staticNumber(field('duration'), constants) ?? 0;
        const iterations = staticNumber(field('iterations'), constants) ?? 1;
        const delay = staticNumber(field('delay'), constants) ?? 0;
        const total = iterations === Infinity ? Infinity : delay + duration * iterations;
        if (total > MOTION_LIMIT_MS) over('animate(…)', total);
      } else {
        const ms = staticNumber(options, constants);
        if (ms !== undefined && ms > MOTION_LIMIT_MS) over('animate(…)', ms);
      }
    }
  }
  return problems;
}

/** Reads each register(name, fn, options) call in a program into DrawingFacts. */
export function drawingFacts(ast: AstNode, registrations: AstNode[]) {
  const constants = new Map<string, number>();
  const functions = new Map<string, AstNode>();
  for (const node of nodesOf(ast)) {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
      const value = staticNumber(node.init, new Map());
      // A name declared several times keeps its largest value: conservative for limits.
      if (value !== undefined) constants.set(node.id.name, Math.max(value, constants.get(node.id.name) ?? -Infinity));
      if (node.init?.type === 'FunctionExpression' || node.init?.type === 'ArrowFunctionExpression') functions.set(node.id.name, node.init);
    }
    if (node.type === 'FunctionDeclaration' && node.id) functions.set(node.id.name, node);
  }
  const drawings = new Map<string, DrawingFacts>();
  for (const call of registrations) {
    const [name, fnArg] = call.arguments as AstNode[];
    const fn = fnArg?.type === 'Identifier' ? functions.get(fnArg.name) : fnArg;
    // A function the scanner can't find is given the benefit of the doubt.
    if (!fn) {
      drawings.set(name.value, { three: true, motion: [] });
      continue;
    }
    let three = false;
    for (const node of nodesOf(fn)) if (node.type === 'MemberExpression' && memberName(node) === 'three') three = true;
    drawings.set(name.value, { three, motion: motionProblems(name.value, fn, constants) });
  }
  return drawings;
}

/** A loop with a constant-true condition and no break, return or throw in its own body. */
export function unboundedLoop(node: AstNode) {
  const constant =
    ((node.type === 'WhileStatement' || node.type === 'DoWhileStatement') && node.test.type === 'Literal' && Boolean(node.test.value)) ||
    (node.type === 'ForStatement' && !node.test);
  if (!constant) return false;
  const pending: AstNode[] = [node.body];
  while (pending.length) {
    const current = pending.pop()!;
    // Only a way out counts. An await can't prove the browser gets control back
    // (ctx.wait resolves at once while seeking; a resolved await is a microtask),
    // and a yield returns to its caller, not to the browser.
    if (['BreakStatement', 'ReturnStatement', 'ThrowStatement'].includes(current.type)) return false;
    if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(current.type)) continue;
    for (const value of Object.values(current))
      for (const child of Array.isArray(value) ? value : [value])
        if (child && typeof child === 'object' && typeof child.type === 'string') pending.push(child);
  }
  return true;
}

/**
 * Collects one script node's kit facts during the validator's scope-aware
 * walk. `isBound` says whether a name is declared in scope; `reference` is
 * true for an identifier that reads a variable.
 */
export function collectFacts(
  facts: ScriptFacts,
  names: KitNames,
  node: AstNode,
  { isBound, reference, registrations }: { isBound: (name: string) => boolean; reference: boolean; registrations: AstNode[] },
) {
  // window.setTimeout, globalThis['setInterval'] and the like count as the
  // timer itself, so the timer rule can't be stepped around.
  if (node.type === 'MemberExpression' && ['window', 'globalThis', 'self'].includes(node.object.name) && !isBound(node.object.name)) {
    const member = memberName(node);
    if (typeof member === 'string' && KIT_TIMERS.includes(member)) facts.free.add(member);
  }
  if (node.type === 'Identifier' && reference && !isBound(node.name)) facts.free.add(node.name);
  const callee = node.type === 'CallExpression' ? node.callee : undefined;
  if (
    callee?.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === names.global &&
    !isBound(names.global) &&
    callee.property.name === 'register'
  ) {
    const name = node.arguments[0];
    if (name?.type === 'Literal' && typeof name.value === 'string') {
      facts.registered.push(name.value);
      registrations.push(node);
    } else
      facts.problems.push({
        rule: 'kit-register',
        message: `${names.global}.register needs a literal function name, e.g. ${names.global}.register('drawSample', async (ctx, args) => { ... })`,
      });
  }
  if (unboundedLoop(node))
    facts.problems.push({
      rule: 'kit-unbounded-loop',
      message:
        'A loop with a constant condition has no break; it would freeze the page, even with an await inside. Bound it, e.g. for (let i = 0; i < 20; i++) await ctx.wait(100)',
    });
}

/** Scene-script diagnostics by kind. They quote ids and text from the page, so only the kind is a rule. */
const SCENE_CATEGORIES: [RegExp, string][] = [
  [/(is not an object|is not a table|is a \w+; expected|not in this scene's show list|is not built yet|is used before|needs a computed table|depends on itself)/, 'kit-scene-reference'],
  [/(unknown column|is ambiguous|can't be compared|can't join|both sides have|output columns are named|already exists)/, 'kit-scene-column'],
  [/(more than|exceeds|longer than|at most|runs \d+ s|too large)/, 'kit-scene-limit'],
  [/not valid JSON/, 'kit-scene-json'],
];
/** Keys of a scene script: a rule's field family names only these, never a key the model wrote. */
const KIT_FIELDS = new Set(
  (
    'version format title takeaway ideas pitfall objects scenes compare inputs sides facts vary target field options label id type alias ' +
    'derive columns rows dataset add look source left right on kind where all any by aggs having dropna fn col as partitionBy orderBy offset ' +
    'value expr formula args digits case when then else op n dir x y language code population unit seed domain mean sd min max p rate ' +
    'show actions caption why answer text say hold layout do mode lines tone row column repeats stat call height'
  ).split(' '),
);
/** Why a scene script was sent back, as a fixed reason. */
const KIT_REASONS: [RegExp, string][] = [
  [/unknown field/, 'unknown-field'],
  [/missing required field/, 'missing-field'],
  [/expected an? (?:object )?id matching/, 'id-pattern'],
  [/is typed/, 'typed'],
  [/is used before/, 'used-before'],
  [/is not built yet/, 'not-built'],
  [/unknown column/, 'unknown-column'],
  [/is ambiguous/, 'ambiguous'],
  [/not in this scene's show list/, 'not-shown'],
  [/more than|exceeds|longer than|at most|runs \d+ s|too large/, 'limit'],
];

/**
 * A scene-script diagnostic's rule: its kind, plus `:reason@field.family`
 * when it names a field, e.g. `kit-scene-shape:unknown-field` or
 * `kit-scene-column:unknown-column@objects.derive.on`. Never page text.
 */
export function sceneRule(diagnostic: string): string {
  const kind = SCENE_CATEGORIES.find(([pattern]) => pattern.test(diagnostic))?.[1] ?? 'kit-scene-shape';
  const path = /^([\w.()]+): ([\s\S]*)$/.exec(diagnostic);
  if (!path || !/^[\w.]+$/.test(path[1])) return kind;
  const reason = KIT_REASONS.find(([pattern]) => pattern.test(path[2]))?.[1] ?? 'other';
  // An unknown field's name is the model's own key; with dots or digits in it
  // any part could pass for schema, so only the reason is kept.
  if (reason === 'unknown-field') return `${kind}:unknown-field`;
  const family = path[1]
    .split('.')
    .filter((part) => !/^\d+$/.test(part))
    .map((part) => (KIT_FIELDS.has(part) ? part : '?'))
    .join('.');
  return `${kind}:${reason}@${family}`;
}

/**
 * Checks a kit page as a whole and returns what to inject, or undefined when
 * the page doesn't use the kit (nothing is injected then).
 */
export function kitPlan(scan: KitScan, add: (problem: KitProblem) => void): KitPlan | undefined {
  const { facts, scenes, names } = scan;
  const g = names.global;
  const id = scenesId(names);
  const meta = `<meta name="${names.prefix}-kit" content="three">`;
  if (scenes.length > 1) add({ rule: 'kit-scene-count', message: `Use exactly one <script type="application/json" id="${id}"> block` });
  const uses = scenes.length > 0 || facts.free.has(g);
  let calls = new Set<string>();
  let needsThree = false;
  const threeCalls = new Set<string>();
  if (scenes.length === 1) {
    const result = compileStoredScript(scenes[0], scan.packs);
    if ('diagnostics' in result) for (const d of result.diagnostics) add({ rule: sceneRule(d), message: `${id}: ${d}` });
    else {
      if (scan.checks.format && result.compiled.format !== scan.checks.format)
        add({ rule: 'kit-scene-format', message: `${id}: format: use the requested format "${scan.checks.format}"` });
      calls = result.compiled.calls;
      needsThree = result.compiled.three;
      for (const scene of result.compiled.scenes)
        for (const action of scene.actions)
          if (action.do === 'call' && result.compiled.objects.get(action.target)?.type === 'three') threeCalls.add(action.fn);
    }
  }
  if (scan.checks.requireScenes && scenes.length === 0 && !uses)
    add({
      rule: 'kit-scene-count',
      message: `Make this page a scene-kit explainer with a valid <script type="application/json" id="${id}"> block. Replace the standalone page with the kit, custom drawings included`,
    });
  // A page that uses the kit needs its scene script, or it saves and shows the
  // player's error card. Starting is the kit's: it plays the scene block once
  // the page has loaded, whether or not the page's own present() ran.
  if (uses && scenes.length === 0)
    add({
      rule: 'kit-scene-count',
      message: `${g}.present plays a <script type="application/json" id="${id}"> block, and the page has none; add the scene script`,
    });
  facts.problems.forEach(add);
  const seen = new Set<string>();
  for (const name of facts.registered) {
    if (seen.has(name)) add({ rule: 'kit-register', message: `${g}.register('${name}') appears twice` });
    seen.add(name);
  }
  for (const name of calls)
    if (!seen.has(name))
      add({ rule: 'kit-unregistered-function', message: `${id} calls "${name}", but no ${g}.register('${name}', async (ctx, args) => { ... }) defines it` });
  if (uses) {
    // Caught before saving, so the repair loop fixes them instead of the
    // reader meeting them: motion past the per-drawing time limit, a 3D step
    // that isn't drawn in 3D, and timers that escape pause, seek and the time
    // limit. A missing 2D fallback is not rejected: without WebGL2 the player
    // shows a clear "3D isn't available" card, which costs less than a repair.
    for (const drawing of facts.drawings.values()) for (const message of drawing.motion) add({ rule: 'kit-drawing-motion', message });
    for (const name of threeCalls) {
      const drawing = facts.drawings.get(name);
      if (drawing && !drawing.three)
        add({
          rule: 'kit-drawing',
          message: `Drawing "${name}" draws a "three" object without ctx.three; draw it with ctx.three.points, segments and axes (the view rotates and pauses on its own), or make the object "custom" and draw in 2D`,
        });
    }
    const timers = KIT_TIMERS.filter((timer) => facts.free.has(timer));
    if (timers.length)
      add({
        rule: 'kit-timer',
        message: `Use ctx.wait or ctx.tween instead of ${timers.join(', ')} in an explainer: timers ignore pause, step jumps and the drawing time limit`,
      });
  }
  if (facts.free.has('THREE')) add({ rule: 'kit-three-global', message: 'THREE is not a global; draw 3D inside a registered function with ctx.three' });
  if (needsThree && !scan.threeMeta)
    add({
      rule: 'kit-three-optin',
      message: scan.three
        ? `A "three" object needs ${meta} in <head>`
        : '3D artifacts are not enabled; replace the "three" object with a "custom" one and draw in 2D',
    });
  if (scan.threeMeta && !uses) add({ rule: 'kit-three-optin', message: `${meta} needs a scene script that uses a "three" object` });
  if (!uses) return undefined;
  return { three: scan.threeMeta, globals: facts.free };
}

/** Checks a `<meta name="<prefix>-kit">` opt-in. */
export function checkKitMeta(scan: KitScan, content: string | undefined, add: (problem: KitProblem) => void) {
  const name = `${scan.names.prefix}-kit`;
  if (content !== 'three') add({ rule: 'kit-three-optin', message: `<meta name="${name}"> only accepts content="three"` });
  else if (!scan.three)
    add({ rule: 'kit-three-optin', message: `3D artifacts are not enabled; remove <meta name="${name}" content="three"> and draw in 2D` });
  else scan.threeMeta = true;
}
