import * as z from 'zod';
import { defineArtifactTemplate } from './templates.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const milestone = z.strictObject({
  title: text(80),
  topic: text(48).optional(),
  language: text(24).optional(),
  track: text(32).optional(),
  learn: text(260),
  why: text(200),
  example: text(420),
  practice: text(260),
  ready: text(200),
  pitfall: text(160).optional(),
});

// Position is identity. Each phase depends on the entire previous phase.
// This makes cycles and orphaned references impossible, including after edits.
export const roadmapSchema = z
  .strictObject({
    format: z.literal('roadmap'),
    title: text(90),
    goal: text(220),
    start: text(220),
    phases: z
      .array(
        z.strictObject({
          title: text(80),
          timing: text(50).optional(),
          steps: z.array(milestone).min(1).max(3),
        }),
      )
      .min(2)
      .max(8),
    project: z.strictObject({
      topic: text(48).optional(),
      title: text(90),
      brief: text(340),
      deliverable: text(260),
      check: text(220),
    }),
  })
  .superRefine(({ phases }, ctx) => {
    const seen = new Set<string>();
    const tracks = new Set<string>();
    phases.forEach(({ steps }, i) => {
      const row = new Set<string>();
      steps.forEach(({ title, track }, j) => {
        const path = ['phases', i, 'steps', j];
        const key = title.toLowerCase();
        if (seen.has(key))
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'title'],
            message: 'Give each milestone a unique skill title',
          });
        seen.add(key);
        const lane = track?.toLowerCase();
        if (steps.length > 1 && (!lane || row.has(lane)))
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'track'],
            message:
              'Parallel steps need distinct track labels. Put sequential steps in consecutive phases.',
          });
        if (lane) {
          row.add(lane);
          tracks.add(lane);
        }
      });
    });
    if (tracks.size > 3)
      ctx.addIssue({
        code: 'custom',
        path: ['phases'],
        message:
          'Use at most three consistent tracks. Omit track for shared steps.',
      });
  });
export type Roadmap = z.infer<typeof roadmapSchema>;

/** The reviewed page. Its script reads the validated data at DOMContentLoaded and builds everything with textContent. */
const roadmapPage = (p: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Learning roadmap</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:clamp(12px,3vw,32px)}
.${p}-roadmap{max-width:960px;margin:auto;overflow-wrap:anywhere;line-height:1.55;color:var(--${p}-text);font-size:15px}
h1,h2,h3,p{margin:0}
h1{font-size:clamp(1.5rem,4vw,2.25rem);letter-spacing:-.035em;line-height:1.15;margin:.45rem 0}
header>p{max-width:66ch;color:var(--${p}-muted)}
.kicker,dt,.label{font-size:.75rem;font-weight:700;letter-spacing:.065em;text-transform:uppercase;color:var(--${p}-muted)}
.kicker{color:var(--${p}-accent)}
.start{margin-top:1.2rem;background:var(--${p}-surface);padding:14px 18px;border-radius:0 12px 12px 0;border-left:3px solid var(--${p}-accent)}
.start strong{display:block;margin-bottom:2px}
.toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:16px;border-bottom:1px solid var(--${p}-border)}
.toolbar button{background:none;border:0;color:var(--${p}-accent);font:inherit;font-weight:600;min-height:44px;cursor:pointer}
.toolbar button:focus-visible{outline:3px solid var(--${p}-focus)}
ol{list-style:none;margin:0;padding:0}
li{max-width:none;position:relative;padding:24px 0 0 44px}
li:not(:last-child)::before{content:"";position:absolute;left:15px;top:55px;bottom:-24px;border-left:2px dashed var(--${p}-border)}
.phase{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;min-height:32px;margin-bottom:12px}
h2{font-size:1.1rem;line-height:1.35;letter-spacing:-.015em}
.index{position:absolute;top:24px;left:0;display:grid;place-items:center;width:32px;height:32px;border-radius:10px;background:var(--${p}-surface-2);font-weight:700;font-size:13px}
li:first-child .index,li:last-child .index{color:var(--${p}-accent-text);background:var(--${p}-accent)}
.cards{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,248px),1fr));align-items:start}
details,.project{min-width:0;border:1px solid var(--${p}-border);border-radius:14px;background:var(--${p}-surface)}
details[open]{border-color:var(--${p}-accent)}
summary{list-style:none;cursor:pointer;padding:15px 42px 15px 16px;position:relative;border-radius:14px;min-height:48px}
summary::-webkit-details-marker{display:none}
summary:focus-visible{outline:3px solid var(--${p}-focus);outline-offset:2px}
summary::after{content:"+";position:absolute;top:10px;right:15px;color:var(--${p}-accent);font-size:1.4rem}
details[open] summary::after{content:"−"}
summary strong{display:block;font-size:1rem;line-height:1.4}
details:not([open]) summary small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
summary small{display:block;color:var(--${p}-muted);font-size:.875rem;margin-top:5px}
.track{display:inline-block;background:var(--${p}-surface-2);border-radius:6px;padding:2px 8px;font-size:.76rem;font-weight:650;margin-bottom:7px;border-left:3px solid var(--${p}-chart-1)}
.track[data-lane="1"]{border-color:var(--${p}-chart-2)}
.track[data-lane="2"]{border-color:var(--${p}-chart-4)}
dl{margin:0 16px 16px;border-top:1px solid var(--${p}-border)}
dt{margin-top:14px}
dd{margin:3px 0 0}
.example{font: .84rem/1.6 ui-monospace,monospace;background:var(--${p}-bg);white-space:pre-wrap;padding:12px;border-radius:9px;tab-size:2}
.resource{font-size:.92rem;font-weight:400;color:var(--${p}-text)}
.project{padding:18px;border-top:3px solid var(--${p}-accent)}
.project h3{font-size:1.15rem;margin-bottom:.4rem}
.project dl{margin:14px 0 0}
@media(max-width:540px){li{padding-left:32px}.index{height:24px;width:24px;border-radius:7px;top:28px}li:not(:last-child)::before{left:11px;top:52px;bottom:-28px}.cards{grid-template-columns:minmax(0,1fr)}summary{padding-left:12px}dl{margin:0 12px 14px}}
@media(prefers-reduced-motion:no-preference){details[open] dl{animation:reveal .18s ease-out}@keyframes reveal{from{opacity:0;transform:translateY(-3px)}}}
</style></head><body>
<main class="${p}-roadmap" id="stage"></main>
<script>
document.addEventListener('DOMContentLoaded',function(){
  const data=JSON.parse(document.getElementById('${p}-data').textContent);
  const refs=JSON.parse(document.getElementById('${p}-resources')?.textContent || '{}');
  function recommendations(dl,key){
    for(const item of refs[key] || []){
      pair(dl,item.type,item.title,'resource');
    }
  }
  document.title=data.title;
  const root=document.getElementById('stage');
  function add(parent,tag,value,cls){
    const el=document.createElement(tag);
    if(cls) el.className=cls;
    if(value) el.textContent=value;
    parent.appendChild(el);
    return el;
  }
  function pair(dl,title,value,cls){
    if(!value) return;
    add(dl,'dt',title);
    add(dl,'dd',value,cls);
  }
  const header=add(root,'header');
  add(header,'div','Learning path  /  '+data.phases.length+' phases + project','kicker');
  add(header,'h1',data.title);
  add(header,'p',data.goal);
  const start=add(root,'div','','start');
  add(start,'strong','Start here');
  add(start,'span',data.start);
  const bar=add(root,'div','','toolbar');
  add(bar,'strong','Your milestones');
  const expand=add(bar,'button','Expand all');
  expand.type='button';
  const path=add(root,'ol');
  const allOpen=()=>!path.querySelector('details:not([open])');
  const sync=()=>{expand.textContent=allOpen()?'Collapse all':'Expand all'};
  path.addEventListener('toggle',sync,true);
  expand.addEventListener('click',()=>{
    const show=!allOpen();
    path.querySelectorAll('details').forEach(card=>{card.open=show});
    sync();
  });
  const tracks=new Map();
  function phase(title,index,note){
    const row=add(path,'li');
    const heading=add(row,'div','','phase');
    add(heading,'span',String(index+1).padStart(2,'0'),'index');
    add(heading,'h2',title);
    if(note) add(heading,'span',note,'label');
    return row;
  }
  data.phases.forEach(function(group,i){
    const note=[group.timing,group.steps.length>1?'In parallel':''].filter(Boolean).join(' · ');
    const cards=add(phase(group.title,i,note),'div','','cards');
    group.steps.forEach(function(step,j){
      const card=add(cards,'details');
      const summary=add(card,'summary');
      if(step.track){
        const lane=step.track.toLowerCase();
        if(!tracks.has(lane)) tracks.set(lane,tracks.size);
        add(summary,'span',step.track,'track').dataset.lane=tracks.get(lane);
      }
      summary.setAttribute('aria-label',[step.track,step.title].filter(Boolean).join(': '));
      add(summary,'strong',step.title);
      add(summary,'small',step.learn);
      const dl=add(card,'dl');
      pair(dl,'Why it matters',step.why);
      pair(dl,'Example',step.example,'example');
      pair(dl,'Try it',step.practice);
      pair(dl,'Watch out',step.pitfall);
      pair(dl,'Ready when',step.ready);
      recommendations(dl,i+'.'+j);
    });
  });
  const project=add(phase('Final project',data.phases.length),'div','','project');
  add(project,'h3',data.project.title);
  add(project,'p',data.project.brief);
  const dl=add(project,'dl');
  pair(dl,'Deliver',data.project.deliverable);
  pair(dl,'Check your work',data.project.check);
  recommendations(dl,'project');
});
</script></body></html>`;

/**
 * A learning path the user works through: ordered phases, up to three parallel
 * tracks and a final project, as native disclosures (no libraries). Resources
 * your app finds for its topics (`references`, keyed `phase.step` by index, or
 * `project`) are shown on their milestone. Written for one runtime `prefix`.
 */
export const createRoadmapTemplate = ({ prefix = 'nl' }: { prefix?: string } = {}) => defineArtifactTemplate<Roadmap>({
  id: 'roadmap',
  version: 1,
  purpose:
    'A learning path with milestones, parallel tracks and an applied final project',
  guidance: `Build a self-paced path to the learner's goal, respecting prior knowledge. Give timing only for a schedule the learner specified.
For each step and project give a short searchable topic (e.g. "Inner joins", "Dictionaries"). Set a step's language (such as "python") where one applies. Never supply resource titles, links or identifiers. Keep topics for unchanged skills on revision.
Start with prerequisites and accessible setup. Each phase depends on the preceding phase. Steps within a phase are independent parallel tracks, never sequential tasks. Label each parallel step with a distinct consistent track (at most three across the path). Omit track for shared steps. Use unique milestone titles.
Show a small worked example with its expected result, then a different concrete practice task and an observable mastery check (ready). Explain why the skill matters. Mention a pitfall when useful. Provide tiny inline inputs or setup for any data used. Match the example to the milestone.
End with a specific project integrating the learned skills, its deliverable and how to verify it. No placeholder files, invented resources, progress claims, links or certificates. Keep examples concise and use plain text.`,
  schema: roadmapSchema,
  libraries: false,
  html: roadmapPage(prefix),
  sample: {
    format: 'roadmap',
    title: 'Python + SQL for analysis',
    goal: 'Turn raw orders into a sales report and verify the same result in SQL and Python.',
    start:
      'Open a Python notebook and import sqlite3. An in-memory database is enough. No external files needed.',
    phases: [
      {
        title: 'Set up your data',
        steps: [
          {
            title: 'Understand one order',
            learn:
              'Create a connection with db = sqlite3.connect(":memory:"). Each row is a sale in dollars.',
            why: 'Define the unit of a row before calculating a total.',
            example:
              'db.execute("CREATE TABLE sales(region TEXT, amount INTEGER)")\ndb.executemany("INSERT INTO sales VALUES (?, ?)", [("East", 8), ("West", 6), ("East", 4)])',
            practice:
              'Run the setup, then inspect db.execute("SELECT * FROM sales").fetchall().',
            ready: 'You can identify three sales across two regions.',
          },
        ],
      },
      {
        title: 'Solve it two ways',
        steps: [
          {
            track: 'SQL',
            title: 'Group rows',
            topic: 'Group By',
            learn: 'Use GROUP BY to make one summary per region.',
            why: 'You can summarize data before moving it into Python.',
            example:
              'SELECT region, SUM(amount) FROM sales GROUP BY region;\nEast 12 · West 6',
            practice:
              'Execute the query with db.execute, then replace SUM with COUNT.',
            ready: 'Explain why East has two orders but a total of 12.',
          },
          {
            track: 'Python',
            title: 'Accumulate totals',
            topic: 'Dictionaries',
            learn: 'Use a dictionary to store one total per region.',
            why: 'A running total lets you check a database result independently.',
            example:
              'totals = {}\nfor key, value in [("East", 8), ("East", 4)]:\n    totals[key] = totals.get(key, 0) + value\n# {"East": 12}',
            practice: 'Add the West sale and print the dictionary.',
            ready: 'Both regions appear and the amounts sum to 18.',
          },
        ],
      },
      {
        title: 'Bring the tracks together',
        steps: [
          {
            title: 'Check the result',
            learn: 'Convert SQL result pairs into a dictionary.',
            why: 'A comparison catches missing rows before publication.',
            example:
              'actual = dict(db.execute("SELECT region, SUM(amount) FROM sales GROUP BY region"))\nassert actual == totals',
            practice:
              'Change the West total in Python and run the check again.',
            ready: 'You can trigger and resolve the mismatch.',
            pitfall:
              'Only convert to a dictionary after grouping. Duplicate keys overwrite earlier rows.',
          },
        ],
      },
    ],
    project: {
      title: 'Publish a regional sales brief',
      brief:
        'Add two sales of your own. Calculate regional totals using both approaches and identify the leading region.',
      deliverable:
        'A runnable notebook with a regional summary and a short recommendation.',
      check:
        'Both dictionaries match and their totals equal the sum of all five orders.',
    },
  },
});
export const roadmapTemplate = createRoadmapTemplate();
