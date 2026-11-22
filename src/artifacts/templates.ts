import * as z from 'zod';

/** A reviewed page the model fills with data instead of writing HTML. */
export interface ArtifactTemplate<DATA = unknown> {
  id: string;
  version: number;
  /** When to use it, for the model choosing a template. */
  purpose: string;
  /** How to fill it well. */
  guidance: string;
  schema: z.ZodType<DATA>;
  /** The page. It reads its data from `<script type="application/json"
   * id="artifact-data">`, which `renderTemplate` fills. */
  html: string;
  /** Example data, for previews and tests. */
  sample: DATA;
}

export function defineArtifactTemplate<DATA>(template: ArtifactTemplate<DATA>): ArtifactTemplate<DATA> {
  if (!template.html.includes(DATA_SLOT)) throw new Error(`Template ${template.id} needs the data slot ${DATA_SLOT}`);
  return template;
}

/** Where the data goes in a template's HTML. */
export const DATA_SLOT = '<script type="application/json" id="artifact-data"></script>';

/** JSON that's safe inside a `<script>` element. */
const LINE_SEPARATOR = new RegExp(String.fromCharCode(0x2028), 'g');
const PARAGRAPH_SEPARATOR = new RegExp(String.fromCharCode(0x2029), 'g');

export const jsonForScript = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, BACKSLASH + 'u003c')
    .replace(/>/g, BACKSLASH + 'u003e')
    .replace(/&/g, BACKSLASH + 'u0026')
    .replace(LINE_SEPARATOR, BACKSLASH + 'u2028')
    .replace(PARAGRAPH_SEPARATOR, BACKSLASH + 'u2029');

/** One backslash, spelled so no tool rewrites it. */
const BACKSLASH = String.fromCharCode(92);

/** The template's page with `data` in its slot. Checks the data first. */
export function renderTemplate<DATA>(template: ArtifactTemplate<DATA>, data: unknown): string {
  const parsed = template.schema.parse(data);
  return template.html.replace(DATA_SLOT, `<script type="application/json" id="artifact-data">${jsonForScript(parsed)}</script>`);
}

/** The data from a rendered template page. */
export function dataFromTemplatePage(html: string): unknown {
  const match = /<script type="application\/json" id="artifact-data">([\s\S]*?)<\/script>/.exec(html);
  return match ? JSON.parse(match[1]) : undefined;
}

const label = z.string().min(1).max(40);

export const chartSchema = z
  .object({
    title: z.string().min(1).max(120),
    takeaway: z.string().max(300).optional(),
    kind: z.enum(['bar', 'line', 'pie']),
    labels: z.array(label).min(1).max(24),
    series: z.array(z.object({ name: label, values: z.array(z.number()) })).min(1).max(4),
    notes: z.array(z.string().max(200)).max(5).optional(),
  })
  .superRefine((chart, ctx) => {
    chart.series.forEach((series, i) => {
      if (series.values.length !== chart.labels.length)
        ctx.addIssue({ code: 'custom', path: ['series', i, 'values'], message: `needs one value per label (${chart.labels.length})` });
    });
    if (chart.kind === 'pie') {
      if (chart.series.length !== 1) ctx.addIssue({ code: 'custom', path: ['series'], message: 'a pie chart has exactly one series' });
      if (chart.series[0]?.values.some((v) => v < 0)) ctx.addIssue({ code: 'custom', path: ['series', 0, 'values'], message: 'a pie chart has no negative values' });
      if (!chart.series[0]?.values.some((v) => v > 0)) ctx.addIssue({ code: 'custom', path: ['series', 0, 'values'], message: 'a pie chart needs a value above 0' });
    }
  });

export type ChartData = z.infer<typeof chartSchema>;

const chartScript = `(function(){
var d=JSON.parse(document.getElementById('artifact-data').textContent),A=window.Artifact,NS='http://www.w3.org/2000/svg';
function el(n,a,p){var e=document.createElementNS(NS,n);for(var k in a)e.setAttribute(k,a[k]);if(p)p.appendChild(e);return e}
function h(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
var root=document.getElementById('chart');
function draw(){root.textContent='';var W=640,H=320,P=40,svg=el('svg',{viewBox:'0 0 '+W+' '+H,role:'img','aria-label':d.title});svg.style.width='100%';
var colors=[1,2,3,4,5,6].map(function(i){return A?A.color('chart-'+i):'#2563eb'});var muted=A?A.color('muted'):'#666',border=A?A.color('border'):'#ddd';
if(d.kind==='pie'){var v=d.series[0].values,total=v.reduce(function(a,b){return a+b},0),ang=-Math.PI/2,cx=W/2,cy=H/2,r=H/2-20;v.forEach(function(x,i){if(x<=0)return;var a2=ang+x/total*2*Math.PI,large=a2-ang>Math.PI?1:0;
var p=el('path',{d:'M'+cx+' '+cy+' L'+(cx+r*Math.cos(ang))+' '+(cy+r*Math.sin(ang))+' A'+r+' '+r+' 0 '+large+' 1 '+(cx+r*Math.cos(a2))+' '+(cy+r*Math.sin(a2))+' Z',fill:colors[i%6]},svg);el('title',{},p).textContent=d.labels[i]+': '+x;ang=a2})}
else{var all=[].concat.apply([],d.series.map(function(s){return s.values})),max=Math.max.apply(null,all.concat([0])),min=Math.min.apply(null,all.concat([0])),span=max-min||1,n=d.labels.length,bw=(W-2*P)/n;
function y(v){return H-P-(v-min)/span*(H-2*P)}el('line',{x1:P,x2:W-P,y1:y(0),y2:y(0),stroke:border},svg);
d.series.forEach(function(s,si){if(d.kind==='bar'){var w=bw*0.7/d.series.length;s.values.forEach(function(v,i){var r=el('rect',{x:P+i*bw+bw*0.15+si*w,y:Math.min(y(v),y(0)),width:w,height:Math.abs(y(v)-y(0)),fill:colors[si%6]},svg);el('title',{},r).textContent=s.name+', '+d.labels[i]+': '+v})}
else{el('polyline',{points:s.values.map(function(v,i){return(P+i*bw+bw/2)+','+y(v)}).join(' '),fill:'none',stroke:colors[si%6],'stroke-width':2},svg)}});
d.labels.forEach(function(l,i){if(i%Math.ceil(n/12))return;var t=el('text',{x:P+i*bw+bw/2,y:H-P+16,'text-anchor':'middle','font-size':11,fill:muted},svg);t.textContent=l})}
root.appendChild(svg);var legend=h('div','nl-row nl-muted');(d.kind==='pie'?d.labels:d.series.map(function(s){return s.name})).forEach(function(n,i){var s=h('span','nl-badge',n);s.style.borderLeft='10px solid '+colors[i%6];legend.appendChild(s)});root.appendChild(legend)}
document.getElementById('title').textContent=d.title;document.title=d.title;
if(d.takeaway)document.getElementById('takeaway').textContent=d.takeaway;
(d.notes||[]).forEach(function(n){document.getElementById('notes').appendChild(h('li','',n))});
var table=document.getElementById('data'),head=h('tr');head.appendChild(h('th','','Label'));d.series.forEach(function(s){head.appendChild(h('th','',s.name))});table.appendChild(head);
d.labels.forEach(function(l,i){var r=h('tr');r.appendChild(h('td','',l));d.series.forEach(function(s){r.appendChild(h('td','',String(s.values[i])))});table.appendChild(r)});
draw();if(A)A.onThemeChange(draw);
})();`;

/** A bar, line or pie chart with a title, a takeaway, notes and the data
 * as a table. No libraries: SVG drawn from the theme's chart colors. */
export const chartTemplate = defineArtifactTemplate<ChartData>({
  id: 'chart',
  version: 1,
  purpose: 'One chart of numbers: a comparison (bar), a trend (line) or a share of a whole (pie).',
  guidance:
    'Pick bar for comparing categories, line for change over time, pie only for parts of one whole. Keep labels short. Put the one thing the reader should notice in takeaway.',
  schema: chartSchema,
  sample: { title: 'Minutes studied', kind: 'bar', labels: ['Mon', 'Tue', 'Wed'], series: [{ name: 'Minutes', values: [30, 45, 20] }], takeaway: 'Tuesday was your best day.' },
  html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Chart</title>
${DATA_SLOT}
</head><body><main class="nl-stack">
<h1 id="title" class="nl-title">Chart</h1><p id="takeaway" class="nl-muted"></p>
<div id="chart" class="nl-card nl-stack"></div>
<ul id="notes" class="nl-muted"></ul>
<details><summary>Data</summary><table id="data" class="nl-table"></table></details>
</main><script>${chartScript}</script></body></html>`,
});
