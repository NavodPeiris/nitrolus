/**
 * Generation instructions for HTML artifacts that may use the scene kit,
 * composed from the core and the enabled packs: each pack replaces the core's
 * version of a section with its own (the data pack's sections are the full
 * table, SQL and statistics reference), or adds a section the core lacks.
 *
 * Each reference must match the compiler: a unit test per pack fails if one
 * of its object types, actions or values is missing. Each worked example
 * passes the real validator, and is deliberately a topic the demo explainers
 * don't cover, so the model learns the format rather than copying a page.
 *
 * `kitInstructions` (everything charts, code, tables and distributions need)
 * goes with every generation, `kitDrawingInstructions` (custom drawings and
 * 3D) only when `needsDrawing` says a drawing may be needed, and
 * `kitExplorerInstructions` (the what-if format) only when `needsExplorer`
 * says the request is a what-if. The text is
 * written with the default names (`Kit`, `nl`) and renamed to the runtime's
 * names.
 */
import { DATASETS, datasetReference } from './core/datasets.js';
import { DEFAULT_KIT_NAMES, scenesId, type KitNames } from './core/names.js';
import { isExplainer } from './page.js';
import { activeKit, packConfig, type KitPack, type KitPackConfig } from './core/packs.js';

type Section =
  | 'intro'
  | 'formats'
  | 'shape'
  | 'script'
  | 'objects'
  | 'scenes'
  | 'actions'
  | 'narrate'
  | 'placeholders'
  | 'tones'
  | 'vary'
  | 'details'
  | 'rules'
  | 'example';

/** The core: films, walkthroughs and snapshots of charts of declared numbers, code and drawings. */
const CORE: Partial<Record<Section, string>> = {
  intro: `Scene kit: an animated explainer library is loaded in every page. Use it for any request to explain, show, visualize or animate a concept. It presents the page in the format you choose, with captions,
navigation, reduced motion, theming and a phone layout, so write none of that yourself.`,
  formats: `Choose the format first, from the whole request (not its keywords), before planning any scene:
- snapshot: the request asks to see a result, not how it comes about ("show me how 1000 grows at 5% a year").
- film (the default for explaining one idea or how something works: "explain compound interest", "how does a hash map work"): plays like a
  short video the learner just watches. Each scene is one visual, a short headline, one sentence, at most 1 to 3 lines of code.
- walkthrough: the request asks to step through code or a process, or a step needs two visuals side by side.`,
  shape: `Page shape (in <body>; extra <style> rules allowed):
<main id="stage">One sentence describing the explainer</main>
<script type="application/json" id="nl-scenes">{ ...scene script... }</script>
<script>Kit.present(document.getElementById('stage'));</script>`,
  script: `Scene script (JSON): { "version": 1, "format"?: "film" | "walkthrough" | "snapshot", "title": "...",
  "takeaway": "one or two sentences, at most 200 characters", "ideas": [2 to 4 key ideas, at most 120 characters each],
  "pitfall"?: "one common mistake, at most 140", "objects": [1 to 12 objects], "scenes": [as the format needs] }`,
  objects: `Objects (ids like "q_sales2": a lowercase letter, then a-z, 0-9 or _, at most 24; "title" optional everywhere):
- Chart: { "id", "type": "chart", "kind": "bar" | "line", "x": "year", "y": "balance" | ["a", "b"], "columns": ["year:int", "balance:number"],
  "rows": [[0, 1000], [1, 1050], ...] } plots the numbers you declare, one point per row in that order (at most 6 columns and 24 points,
  every cell its column's type: int, number, text or bool; x unique; two series only on the same scale).
- Code: { "id", "type": "code", "language": @LANGUAGES@, "code": "one\\nline\\nper\\nstatement" }
- Custom drawing ("custom") and 3D ("three"): only with the drawing rules below.`,
  scenes: `Scenes: { "title": "a few words naming the step", "caption": "1 or 2 sentences: what happens and why", "show": [1 to 4 object ids],
  "actions": [0 to 6 actions], "why"?: "why it matters, at most 160, shown after the actions", "layout"?: "stack", "hold"?: ms }.
  The title is the headline; the caption says what is about to happen.`,
  actions: `Actions run in order, each animated:
  { "do": "highlight", "target": chart, "rows": [0, 2] | "max": "balance" | "min": "balance" (the highest or lowest point, found for you),
    "tone": "left" | "right" | "both" | "drop" | "warn" | "accent" }
  { "do": "lines", "target": code, "lines": [3], "tone"? }   { "do": "note", "target": id, "text", "row"? | "max"? | "min"?, "tone"? }
  { "do": "clear", "target"? }   { "do": "focus", "target": id }
Every target must be in that scene's show list. Highlights stay until clear.`,
  narrate: `Narrate: give every highlight and code highlight a "say", one sentence (at most 90) shown as it finishes, stating what it
showed ("Year 2 earns 10% on 1100, not on 1000").`,
  tones: `Tones: left and right for two things compared, both for what they share, drop for what is removed, warn for gotchas, accent otherwise.`,
  details: `Format details (prefer the lightest format that answers):
- film: 3 to 10 scenes. Each shows one chart or drawing (or 2: a before and an after), plus optionally one code object of 1 to 3 lines;
  a title of at most 48 characters, a one-sentence caption (at most 140) and at most 4 actions.
- walkthrough (the default when "format" is left out): 2 to 14 scenes that build the idea step by step.
- snapshot: exactly one scene showing 1 to 3 objects (a chart, or code and a chart), with highlight and note only, each with a "say";
  the takeaway leads. Claim only what is shown. A snapshot never draws.`,
  rules: `Rules: one idea per scene, usually 4 to 8 scenes in a walkthrough. Show what carries the idea: one chart or one drawing can be a whole scene;
show 2 to 4 objects when the step compares them. Every scene has a short title (like "Interest on interest") and a caption
in plain words about the idea, not what the screen does. For a code topic, include a code object with the code, and use "lines"
to point at the running part. Use a "note" for the key gotcha. Chart only numbers the user or lesson gave, or a small example you
label as illustrative; never present made-up numbers as real. Add no quiz or practice question unless the user asked for one.
When editor.currentCode is given, show it as the code object.`,
  example: `Example film, cut to 3 scenes (write more; adapt the format, don't copy the topic):
<!DOCTYPE html><html lang="en"><head><title>Compound interest</title></head><body>
<main id="stage">How interest on interest makes savings grow faster each year (illustrative numbers)</main>
<script type="application/json" id="nl-scenes">{"version":1,"format":"film","title":"Compound interest","takeaway":"Each year's interest is paid on the whole balance, earlier interest included, so the yearly gain keeps growing.",
"objects":[{"id":"growth","type":"chart","kind":"line","title":"Balance at 10% a year","x":"year","y":"balance","columns":["year:int","balance:number"],"rows":[[0,1000],[1,1100],[2,1210],[3,1331],[4,1464.1]]},
{"id":"loop","type":"code","language":"javascript","code":"let balance = 1000;\\nfor (let year = 1; year <= 4; year++)\\n  balance = balance * 1.1;"}],
"scenes":[{"title":"Start with 1000","caption":"You save 1000 at 10% interest a year.","show":["growth"],"actions":[{"do":"highlight","target":"growth","rows":[0],"tone":"accent","say":"Year 0: the 1000 you put in."}]},
{"title":"Interest on interest","caption":"Each year multiplies the whole balance by 1.1.","show":["growth","loop"],"actions":[{"do":"lines","target":"loop","lines":[3],"say":"The new balance is the old one times 1.1."},{"do":"highlight","target":"growth","rows":[1,2],"tone":"left","say":"Year 2 earns 10% on 1100, not on 1000."}],"why":"Simple interest would add the same 100 every year."},
{"title":"The curve bends up","caption":"The yearly gain grows from 100 to 133.1.","show":["growth"],"actions":[{"do":"note","target":"growth","max":"balance","text":"464.1 of interest after 4 years, not 400.","tone":"warn"}]}],
"ideas":["Interest is paid on the whole balance.","The gain grows every year."],"pitfall":"Adding the same interest each year is simple interest, not compound."}</script>
<script>Kit.present(document.getElementById('stage'));</script></body></html>`,
};

/** The data pack's sections: tables computed with a PostgreSQL subset, built-in datasets, distributions and the compare format. */
const DATA: Partial<Record<Section, string>> = {
  formats: `Choose the format first, from the whole request (not its keywords), before planning any scene:
- compare: the request sets 2 or 3 approaches against each other ("X vs Y", "the difference between X and Y", "compare"), joins and
  window functions included. Each side shows one approach's result on the same inputs, so the difference is visible at once.
- snapshot: the request asks to see data or a result, not how it is computed ("show me monthly sales", "total salary per department").
- film (the default for explaining one idea or how something works: "explain aggregations", "how does GROUP BY work"): plays like a
  short video the learner just watches. Each scene is one visual (or an input and its result), a short headline, one sentence, at most a 1 to 3 line query.
- walkthrough: the request asks to step through a query, or a step needs tables side by side ("show me how joins work": both inputs and the result).

`,
  script: `Scene script (JSON): { "version": 1, "format"?: "film" | "walkthrough" | "compare" | "snapshot", "title": "...",
  "takeaway": "one or two sentences, at most 200 characters", "ideas": [2 to 4 key ideas, at most 120 characters each],
  "pitfall"?: "one common mistake, at most 140", "objects": [1 to 12 objects], "scenes": [as the format needs], "vary"?: {...} }
`,
  objects: `Objects (ids like "q_sales2": a lowercase letter, then a-z, 0-9 or _, at most 24; "title" optional everywhere):
- Source table: { "id", "type": "table", "alias": "e", "columns": ["id:int", "name:text", "price:number", "active:bool"],
  "rows": [[1, "Ana", 9.5, null], ...] } (at most 6 columns and 12 rows; every cell its column's type, or null)
- Built-in table, no rows to type: { "id", "type": "table", "dataset": "employees", "alias": "e", "columns"?: ["name", "salary"]
  (keep only these), "rows"?: [0, 3] (keep these row indexes), "add"?: [[...]] (up to 4 extra rows for an edge case) }.
  Use one when the request names it or gives no rows (never invent rows then). Each has realistic values and these edge cases:
@DATASETS@
- Computed table: { "id", "type": "table", "derive": {...} }. Results are computed for you; never write result rows.
  derive is one of:
  { "op": "join", "left": id, "right": id, "on": ["left_col", "right_col"], "kind": "inner" | "left" | "right" | "full" }
  { "op": "cross", "left": id, "right": id }   { "op": "union" | "union_all", "left": id, "right": id }   { "op": "distinct", "source": id }
  { "op": "filter", "source": id, "where": condition }
  { "op": "group", "source": id, "by": ["col"], "aggs": [{ "fn": "count", "as": "n" }, { "fn": "sum" | "avg" | "min" | "max" | "count_distinct", "col": "amount", "as": "total" }], "having": condition }
    (a NULL key is its own group, as in SQL; beside python code it is dropped, as pandas groupby does; "dropna": false keeps it)
  { "op": "rank", "source": id, "fn": "row_number" | "rank" | "dense_rank", "partitionBy"?: ["col"], "orderBy": [{ "col": "score", "dir": "desc" }], "as": "rnk" }
  { "op": "window", "source": id, "fn": "sum" | "avg" | "count" | "min" | "max" | "lag" | "lead", "col": "revenue", "orderBy"?: [...], "partitionBy"?: [...], "offset"?: 1, "as": "running" }
    (with orderBy: a running value, tied rows sharing it; without: the partition's total; lag/lead read an earlier/later row)
  Time order comes from ISO dates ("2024-01") or a number, never month names: text sorts "Feb" before "Jan". With labels like
  Jan/Feb, give the source a month_no column and order (or sort, before a chart) by it.
  { "op": "pivot", "source": id, "rows": "month", "columns": "region", "value": "revenue", "fn": "sum" } (an Excel PivotTable or Power BI matrix; at most 5 column values)
  { "op": "compute", "source": id, "as": "bonus", "expr": E, "formula"?: "sql" | "excel" | "pandas" } adds a column computed per row.
    E is a value, { "col": "salary" }, { "fn": "+" | "-" | "*" | "/" | "safe_divide", "args": [E, E] }, { "fn": "round", "args": [E], "digits": 2 },
    { "fn": "coalesce" | "concat", "args": [E, E, ...] } or { "case": [{ "when": condition, "then": E }], "else": E }.
    The formula the learner sees is generated from E. SQL's int / int truncates (5 / 2 = 2); use safe_divide when a divisor can be 0.
  { "op": "sort", "source": id, "by": [{ "col": "total", "dir": "desc" }] }   { "op": "limit", "source": id, "n": 3 }
  { "op": "select", "source": id, "columns": ["e.name", "d.name"] }
  Columns of a source table are named alias.column (e.name); refer to them by the bare name (name) when it's unambiguous.
  A condition is { "col", "op": "=" | "!=" | "<" | "<=" | ">" | ">=", "value" }, { "col", "op": "in" | "not_in", "value": [...] },
  { "col", "op": "is_null" | "not_null" }, or { "all": [conditions] } / { "any": [conditions] }. NULL follows SQL rules.
  "look": "sheet" on a table shows it as a spreadsheet (column letters, row numbers, a formula bar): use it for Excel.
- Chart: { "id", "type": "chart", "source": table id, "x": "month", "y": "revenue" | ["a", "b"], "kind": "bar" | "line" }
  plots a table's computed rows, one point per row in the table's order: group first so x is unique, sort to set the order;
  two series only on the same scale. A caption that walks through values follows that same order.
  Numbers the user or lesson states can be a chart of its own data: "columns" and "rows" instead of "source" (at most 24 points).
- Code: { "id", "type": "code", "language": @LANGUAGES@, "code": "one\\nline\\nper\\nclause" }
- Distribution: { "id", "type": "dist", "population": { "kind": "normal", "mean", "sd" } | { "kind": "uniform", "min", "max" }
  | { "kind": "exponential", "rate" } | { "kind": "binomial", "n", "p" }, "unit"?: "min" (the measurement unit of the values, never "mean"),
  "seed"?, "domain"?: [lo, hi] (the axis range; narrow it for sample means) } (a histogram that samples itself)
- Custom drawing ("custom") and 3D ("three"): only with the drawing rules below.
`,
  actions: `Actions run in order, each animated:
  { "do": "highlight", "target": table or chart, "rows": [0, 2] | "where": condition | "columns": ["dept_id"]
    | "max": "revenue" | "min": "revenue" (the highest or lowest row, computed), "tone": "left" | "right" | "both" | "drop" | "warn" | "accent" }
  { "do": "build", "target": computed table or chart, "mode": "all" | "stepwise" } (stepwise animates a join row by row, a compute
  cell by cell and a running window row by row; unbuilt inputs build first; charts on screen draw in when their table is built)
  { "do": "lines", "target": code, "lines": [3], "tone"? }   { "do": "note", "target": id, "text", "row"? | "max"? | "min"?, "column"?, "tone"? } (where is highlight-only)
  { "do": "clear", "target"? }   { "do": "focus", "target": id }
  { "do": "sample", "target": dist, "n": 30, "repeats": 4000, "stat"?: "mean" | "value" }   { "do": "fit", "target": dist }
Every target must be in that scene's show list (build adds its object). Highlights stay until clear.
`,
  narrate: `Narrate: give every build and code highlight a "say", one sentence (at most 90) shown as it finishes, stating what it
showed ("COUNT(*) counts all {rows:orders} rows, NULL included").
`,
  placeholders: `In any text, {rows:table_id} becomes a table's row count and {value:table_id:column:row} the cell in the row whose
first cell reads row ({value:totals:revenue:Electronics}); {row:totals:month:2} reads the 2nd row, and {max:totals:month:revenue} /
{min:totals:month:revenue} the month of the highest / lowest revenue. Use them for every number the data produces; never write
which row is highest, lowest, best or worst. When a join, filter or group drops rows, say how many it keeps with {rows:...}
and which ones it drops; never say "every" or "all" rows unless none are dropped.
`,
  tones: `Tones: left and right for the two sides of a join, both for matches, drop for removed rows, warn for gotchas, accent otherwise.
`,
  vary: `"vary" (optional, one per page): { "target": computed table id, "field": "kind" | "where.value" | "n" | "by.0.dir", "options": [2 to 4 values,
  including the current one] } adds a "try it" control after playback that switches that one value (join kinds, a threshold).
  Add it to a walkthrough when switching one value is the lesson (a compare shows approaches side by side instead); never phrase it as a question.
`,
  details: `Format details (prefer the lightest format that answers):
- film: 3 to 10 scenes. Each shows one table, chart or drawing (or 2: an input and its result), plus optionally one code object of 1 to 3 lines;
  a title of at most 48 characters, a one-sentence caption (at most 140), at most 4 actions, tables of at most 10 rows and 4 columns, inputs included (trim sources: "columns"/"rows"). Give a scene
  its one big result as "answer": { "text": "{row:totals:total:1}", "label"?: "in total" } (placeholders, at most 12 characters shown).
- walkthrough (the default when "format" is left out): 2 to 14 scenes that build results step by step.
- compare: "compare": { "inputs": [ids of the shared tables], "sides": [{ "label": "UNION ALL", "show": [code id, result table or chart id],
  "why": "why its rows differ, at most 120" }, ...] }
  the kit marks rows only one side has and cells that differ. Sides have the same columns: name a
  computed column the same on every side ("as": "position"). "scenes" is optional there: up to 3 short points on objects in the inputs or sides
  (highlight, note, focus, clear; no build). {diff:a:b} in a caption counts the rows of table a that table b lacks. For example:
  "format": "compare", "objects": [scores, RANK and DENSE_RANK tables of it, both "as": "position"], "compare": { "inputs": ["scores"],
  "sides": [{ "label": "RANK", "show": ["ranked"] }, { "label": "DENSE_RANK", "show": ["dense"] }] }, "scenes": [{ "title": "After the tie",
  "caption": "RANK skips to 3; DENSE_RANK goes on with 2.", "show": ["ranked", "dense"], "actions": [{ "do": "highlight", ... }] }]
- snapshot: exactly one scene showing 1 to 3 objects (a chart and its table, or code and its result), final results with highlight
  and note only, each with a "say"; the takeaway leads; "facts": [up to 4 { "label": "Best month", "text": "{max:t:month:revenue}" }]
  are computed headline numbers. Claim only what is shown.
compare and snapshot never sample or draw.

`,
  rules: `Rules: one idea per scene, usually 4 to 8 scenes in a walkthrough. Show what carries the idea: one chart or one highlighted table can be a whole scene;
show 2 to 4 objects when the step compares them. Every scene has a short title (like "Match the keys") and a caption
in plain words about the data, not what the screen does. For a code topic, include a code object with the query,
formula or code, and use "lines" to point at the running part. Use a "note" for the key gotcha (a NULL, a duplicate
key, a tie). For Excel use a "sheet" table and compute; for Power BI, DAX calculated columns are compute, but measures depend on filter
context, which isn't modelled: show a measure as the rows each visual cell sums (filter, group or pivot), never as CALCULATE semantics.
Compute every result with derive, sample or compute; never type a number that the data or a computation must produce. Keep the code
consistent with the derive chain (for HAVING, repeat the aggregate expression rather than its alias; name computed columns as the
code does). Use small data; label invented data as illustrative. Add no quiz or practice
question unless the user asked for one.
When page data includes datasetRows, build source tables from those rows (the learner's own exercise data) and say in a caption that
the results are computed on a sample of it, not the exercise's full answer. When editor.currentCode is given, show it as the code object.

`,
  example: `Example film, cut to 3 scenes (write more; adapt the format, don't copy the topic):
<!DOCTYPE html><html lang="en"><head><title>Top scorer per team</title></head><body>
<main id="stage">How ROW_NUMBER with PARTITION BY finds each team's top scorer (illustrative data)</main>
<script type="application/json" id="nl-scenes">{"version":1,"format":"film","title":"Top scorer per team","takeaway":"PARTITION BY restarts the numbering for each team, so keeping row 1 keeps one top scorer per team.",
"objects":[{"id":"scores","type":"table","alias":"s","columns":["player:text","team:text","points:int"],"rows":[["Ana","Red",90],["Ben","Blue",85],["Cy","Red",70],["Dee","Blue",95]]},
{"id":"sql","type":"code","language":"sql","code":"SELECT player, team, ROW_NUMBER() OVER (\\n  PARTITION BY team ORDER BY points DESC) AS rn\\nFROM scores;"},
{"id":"keep","type":"code","language":"sql","code":"... WHERE rn = 1;"},
{"id":"numbered","type":"table","title":"Numbered per team","derive":{"op":"rank","source":"scores","fn":"row_number","partitionBy":["team"],"orderBy":[{"col":"points","dir":"desc"}],"as":"rn"}},
{"id":"top","type":"table","derive":{"op":"filter","source":"numbered","where":{"col":"rn","op":"=","value":1}}}],
"scenes":[{"title":"Two teams, one table","caption":"Each team needs its own top scorer.","show":["scores"],"actions":[{"do":"highlight","target":"scores","where":{"col":"team","op":"=","value":"Red"},"tone":"left"}]},
{"title":"Number within each team","caption":"PARTITION BY team restarts the count at 1.","show":["numbered","sql"],"actions":[{"do":"lines","target":"sql","lines":[2]},{"do":"build","target":"numbered","say":"Each team counts 1, 2 from its highest scorer down."}],"why":"Without PARTITION BY, one count: one top scorer overall."},
{"title":"Keep row 1","caption":"One top scorer per team.","show":["top","keep"],"actions":[{"do":"build","target":"top","say":"rn = 1 keeps {rows:top} rows: {row:top:player:1} and {row:top:player:2}."}],"answer":{"text":"{rows:top}","label":"top scorers"}}],
"ideas":["ROW_NUMBER numbers rows in the ORDER BY order.","PARTITION BY restarts it per group."],"pitfall":"ROW_NUMBER splits ties; RANK keeps them."}</script>
<script>Kit.present(document.getElementById('stage'));</script></body></html>`,
};

const ORDER: Section[] = ['intro', 'formats', 'shape', 'script', 'objects', 'scenes', 'actions', 'narrate', 'placeholders', 'tones', 'vary', 'details', 'rules', 'example'];

const configOf = (packs?: readonly KitPack[] | KitPackConfig): KitPackConfig => (Array.isArray(packs) ? packConfig(packs) : ((packs as KitPackConfig | undefined) ?? {}));

/** The kit reference for the generator: page shape, scene script, formats, rules and a worked example, for the core and the given packs. */
export function kitInstructions(names: KitNames = DEFAULT_KIT_NAMES, options: { three?: boolean; packs?: readonly KitPack[] | KitPackConfig } = {}): string {
  const config = configOf(options.packs);
  const kit = activeKit(config);
  const languages = Object.keys(kit.languages)
    .map((name) => `"${name}"`)
    .join(' | ');
  // A pack's section keeps its own spacing; the core's are separated by a blank line.
  const text = ORDER.map((section) =>
    config.data && DATA[section] !== undefined ? DATA[section] : CORE[section] !== undefined ? `${CORE[section]}\n\n` : '',
  )
    .join('')
    .trimEnd()
    .replace('@LANGUAGES@', languages)
    .replace('@DATASETS@', datasetReference(config.data?.datasets ?? DATASETS));
  const named$ = named(text, names);
  return options.three === false ? `${named$}\n\n3D is not available: never use a "three" object.` : named$;
}

const DRAWING_RULES = `Scene kit drawing rules (only for what tables, charts, code and distributions can't show):
Objects: { "id", "type": "custom", "title"?, "height"?: 160 to 640 } (a drawing area) and { "id", "type": "three", "title"?, "height"? } (a 3D view;
put <meta name="nl-kit" content="three"> in <head>). Draw them with the action { "do": "call", "target": custom or three object, "fn": "registeredName", "args"?: {...} }.
Register before Kit.present: Kit.register('name', async function (ctx, args) {...}) with a literal name. Draw into ctx.stage with
createElement or createElementNS (SVG), never innerHTML. Use only ctx.random() (seeded), ctx.wait(ms), ctx.animate(element, keyframes,
options), ctx.tween(ms, function (t) {...}) and ctx.state (an object that survives between calls in one playback) instead of Math.random,
timers, Date or outer variables, so replays and step jumps stay exact. Colors come from CSS variables, e.g. node.style.fill = 'var(--nl-chart-1)'.
For a "three" object, ctx.three offers (every position is an array [x, y, z]) points([[x, y, z], ...], { color, colors, size }) returning { setColors(colors),
moveTo(positions, ms) }, segments(pairs, { color }) returning { remove() }, axes({ x: "label", y: "label", z: "label" }, size), view([x, y, z], distance)
and describe(text); colors are CSS variable names such as '--nl-chart-2'. Register a 2D fallback:
Kit.register('name', fn3d, { fallback: async function (ctx, args) {...} }).
A "three" object is drawn only with ctx.three: the view rotates, pauses and can be dragged on its own, so never project 3D
yourself or animate a rotation. Each drawing finishes its motion within 4 s (every duration at most 4000 ms; nothing endless); the player
stops a drawing at 5 s. Put longer motion in the next scene.
Never use setTimeout, setInterval, requestAnimationFrame or element.animate (they ignore pause and steps).
Use a "three" object only when the learner asks for 3D or the idea needs a third dimension (three features at once, a surface);
SQL, pandas and statistics explainers are 2D.`;

/** The kit contract's theme rule, for an explainer page (the kit draws every object). */
const THEME_RULE = `Theme: light and dark are switched by the viewer without regenerating. Extra CSS uses only the provided variables
(--nl-page for body, --nl-bg, --nl-surface, --nl-text, --nl-muted, --nl-border, --nl-accent, --nl-positive, --nl-negative, --nl-warning,
--nl-chart-1 to --nl-chart-6); never hard-code colors, define --nl-* variables or use prefers-color-scheme.`;

const DESIGN_SKILL = `Design: build the explainer around the one idea the learner should understand by the end.
Data: use data from the lesson, page or request, never placeholder text. Never invent statistics or present made-up numbers as real:
when no data is given, use a small example (or a built-in dataset) and label it as illustrative.
Words: write for a student, in plain language, two or three sentences per idea at most. No emoji, no filler phrases ("Let's dive in!"),
no marketing tone.
Colour: only the theme tokens; in extra CSS, one accent (--nl-accent) and the chart series --nl-chart-1 to --nl-chart-6 in order.`;

const CUSTOM_PAGE = `If the request needs a page the kit can't express, write a custom page instead: controls that respond instantly, short motion only in
response to an action, everything working at 360px wide and in both themes.`;
const ALWAYS_KIT = `Always use nl-scenes, custom drawings included; never replace the kit with hand-built HTML. Pair --nl-text with --nl-surface, not white on chart colours.`;

/** The text with the runtime's names in place of the defaults `Kit.`, `nl-scenes`, `nl-kit` and `--nl-*`. */
function named(text: string, names: KitNames) {
  return text
    .replace(/\bKit\./g, `${names.global}.`)
    .replace(/\bnl-scenes\b/g, scenesId(names))
    .replace(/\bnl-kit\b/g, `${names.prefix}-kit`)
    .replace(/--nl-/g, `--${names.prefix}-`);
}

/** Custom drawing and 3D rules; send them when `needsDrawing` says so. */
export const kitDrawingInstructions = (names: KitNames = DEFAULT_KIT_NAMES): string => named(DRAWING_RULES, names);

const EXPLORER_RULES = `Scene kit explorer format (for a what-if: the learner changes one value and watches the result):
- "format": "explorer" with a "vary" control and exactly one scene showing the varied table or its chart (optionally the code),
  highlight and note only, each with a "say". The control leads the page; every option is computed when the page is saved.
- Choose it over a walkthrough when the request is about changing a value (a threshold, a LIMIT, a join kind, a sort order) rather
  than stepping through a query.
- "facts" (up to 4), the caption, why, takeaway, ideas and pitfall are recomputed for every option, so use placeholders that hold
  for any option: {rows:t}, {max:t:col:by}, {min:t:col:by}, {row:t:col:1}; never {value:t:col:row} for a row an option may drop.
  Titles and labels stay fixed: never put a count or a value in them.
- "How to read this" points describe the script's own option; the kit marks the rows each other option adds or removes.
- Name the control with "label" (like "Threshold"). An explorer never samples or draws.`;

/** The explorer format's rules (data pack); send them when `needsExplorer` says so. */
export const kitExplorerInstructions = (names: KitNames = DEFAULT_KIT_NAMES): string => named(EXPLORER_RULES, names);

/**
 * Whether a request reads as a what-if, so the explorer rules are sent: a
 * value to change, adjust or try, or a page that already is an explorer.
 * Never without the data pack, which owns the format.
 */
export function needsExplorer(request: string, previousHtml?: string, options: { packs?: readonly KitPack[] | KitPackConfig } = {}) {
  if (options.packs !== undefined && !configOf(options.packs).data) return false;
  if (previousHtml && /"format"\s*:\s*"explorer"/.test(previousHtml)) return true;
  return WHAT_IF.test(request);
}
const WHAT_IF =
  /\b(explorers?|what[- ]if|what happens (if|when)|threshold|cut-?off|adjust|tweak|explore|play with|try (different|other|changing)|change (the|a) (value|threshold|limit|filter)|slider|vary|varying|sensitivity)\b/i;

/** The design rules for an explainer, with the kit contract's theme rule. With `required` the page must use the kit, so there is no way out to a custom page. */
export function kitDesignSkill(names: KitNames = DEFAULT_KIT_NAMES, options: { packs?: readonly KitPack[] | KitPackConfig; required?: boolean } = {}): string {
  const skill = configOf(options.packs).data ? DESIGN_SKILL : DESIGN_SKILL.replace(' (or a built-in dataset)', '');
  return named(`${skill}\n${options.required ? ALWAYS_KIT : CUSTOM_PAGE}\n\n${THEME_RULE}`, names);
}

/** A page that registers drawings or has a custom or 3D object. */
export function drawsCustom(source: string, names: KitNames = DEFAULT_KIT_NAMES) {
  const global = names.global.replace(/[$]/g, '\\$&');
  return new RegExp(String.raw`(^|[^\w$])${global}\.register\s*\(|"type"\s*:\s*"(custom|three)"`).test(source);
}

export { isExplainer };

/**
 * A request for an animated explainer: the kit's reference goes out for it
 * even when the page being revised or converted isn't one yet.
 */
export const asksForExplainer = (request: string) => EXPLAINER_REQUEST.test(request);
const EXPLAINER_REQUEST =
  /\b(?:explainers?|animat(?:e|ed|ion|ions)|walk ?through|step[- ]by[- ]step|film|snapshot|side[- ]by[- ]side|compare|comparison|visuali[sz]e|visual explainer|try it)\b/i;

/**
 * Whether a request may need a custom drawing or 3D, so the drawing rules are
 * sent. Errs towards sending: a 3D or diagram word, a topic that names no data
 * (tables, charts, code, statistics), or a page that already draws. Without
 * the data pack, anything but a chart or code topic may need a drawing.
 */
export function needsDrawing(request: string, previousHtml?: string, names: KitNames = DEFAULT_KIT_NAMES, options: { packs?: readonly KitPack[] | KitPackConfig } = {}) {
  if (previousHtml && drawsCustom(previousHtml, names)) return true;
  if (DRAWING.test(request)) return true;
  if (options.packs !== undefined && !configOf(options.packs).data) return !CHART_OR_CODE.test(request);
  return !DATA_TOPIC.test(request);
}
const DRAWING =
  /\b(3-?d|three[- ]d(imensional)?|diagram|draw(ing)?|shape|geometr|network|graph theory|nodes?|edges?|tree|flow ?chart|venn|vector|neural|k-?means|cluster|surface|plane|rotat|orbit|physics|simulat|animation of|map\b|matrix multiplication|gradient descent)/i;
const DATA_TOPIC =
  /\b(sql|query|quer(y|ies)|table|join|select|where|group(ing)? by|having|order by|pandas|python|data ?frame|excel|spreadsheet|formula|vlookup|xlookup|pivot|power ?bi|dax|tableau|chart|plot|bar|line|histogram|distribution|sampl|mean|median|average|statistic|probabilit|regression|dataset|column|rows?|window|rank|union|null|index|aggregat|sum|count|code|function|clt|central limit)/i;
const CHART_OR_CODE = /\b(chart|plot|graph of|trend|growth|over time|per (year|month)|code|function|loop|snippet|javascript|typescript|python|sql|java|rust|go|bash)\b/i;
