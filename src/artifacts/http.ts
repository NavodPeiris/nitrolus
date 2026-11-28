import type { ArtifactStore } from './store.js';

/** Most steps an explainer reports: the kit's scene limit (kept in step
 * with `MAX_PLAYBACK_STEPS` in the React viewer, which the server can't import). */
const MAX_PLAYBACK_STEPS = 14;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * The owner's artifacts over HTTP, as one Fetch handler mounted at a path
 * ending in `/artifacts`: `GET /artifacts`, `GET /artifacts/:id`,
 * `GET /artifacts/:id/revisions`, `GET /artifacts/:id/revisions/:rev/content`,
 * `PATCH /artifacts/:id` (`{ name }`), `DELETE /artifacts/:id`.
 */
export function artifactRoutes({ store, authenticate }: { store: ArtifactStore; authenticate: (request: Request) => Promise<{ id: string } | null> }) {
  return async (request: Request): Promise<Response> => {
    const user = await authenticate(request);
    if (!user) return json(401, { error: 'Sign in first' });
    const segments = new URL(request.url).pathname.replace(/\/+$/, '').split('/').map(decodeURIComponent);
    const at = segments.lastIndexOf('artifacts');
    const [id, sub, rev, leaf] = at === -1 ? [] : segments.slice(at + 1);
    if (request.method === 'GET' && !id) return json(200, { artifacts: await store.list(user.id) });
    if (!id) return json(405, { error: `${request.method} is not allowed here` });
    if (request.method === 'GET' && !sub) {
      const artifact = await store.get(user.id, id);
      return artifact ? json(200, artifact) : json(404, { error: 'No such artifact' });
    }
    if (request.method === 'GET' && sub === 'revisions' && !rev) return json(200, { revisions: await store.revisions(user.id, id) });
    if (request.method === 'GET' && sub === 'revisions' && leaf === 'content') {
      const content = await store.content(user.id, id, Number(rev));
      if (!content) return json(404, { error: 'No such revision' });
      return new Response(content.html, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'x-artifact-runtime': content.runtimeVersion,
        },
      });
    }
    if (request.method === 'PATCH' && !sub) {
      const body = (await request.json().catch(() => ({}))) as { name?: unknown };
      if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 200) return json(400, { error: 'Send a name of 1–200 characters' });
      return (await store.rename(user.id, id, body.name.trim())) ? json(200, { ok: true }) : json(404, { error: 'No such artifact' });
    }
    if (request.method === 'DELETE' && !sub)
      return (await store.delete(user.id, id)) ? new Response(null, { status: 204 }) : json(404, { error: 'No such artifact' });
    return json(405, { error: `${request.method} is not allowed here` });
  };
}

/** Headers for the viewer shell page. `default-src` and `script-src` are
 * left out on purpose: the page inside inherits the shell's policy, and
 * carries its own. */
export const VIEWER_SHELL_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "frame-src 'none'; child-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  'x-frame-options': 'SAMEORIGIN',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

/**
 * The viewer shell: a tiny page the app serves from its own origin (e.g.
 * `/artifact-viewer`) with `VIEWER_SHELL_HEADERS`, and frames with
 * `sandbox="allow-scripts"` (so it runs in an opaque origin). It receives
 * the page from the parent, shows it in a second sandboxed frame, relays
 * theme changes, and reports `ready`, `blocked` or `theme-state`.
 *
 * A scene-script explainer's `playback` (numbers and booleans only) is
 * validated and relayed up; when the app's init said `playbackHost`, the
 * shell answers once with `playback-host` so the page hides its own
 * progress, and relays validated `playback-command`s (seek, toggle) down.
 */
export function viewerShellHtml({
  namespace = 'nitrolus-artifact',
  maxBytes = 1024 * 1024,
  maxSteps = MAX_PLAYBACK_STEPS,
}: { namespace?: string; maxBytes?: number; maxSteps?: number } = {}) {
  const ns = namespace;
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Artifact</title>
<style>html,body{margin:0;height:100%;background:transparent}iframe{border:0;width:100%;height:100%;display:block}</style></head>
<body><script>(function(){
var frame=null,channel=null,loads=0,host=false,steps=0;
function up(m){m.channel=channel;window.parent.postMessage(m,'*')}
function int(v,min,max){return typeof v==='number'&&Math.floor(v)===v&&v>=min&&v<=max}
window.addEventListener('message',function(e){
  var d=e.data;if(!d||typeof d!=='object')return;
  if(e.source===window.parent&&d.type==='${ns}:init'&&!frame){
    if(typeof d.channel!=='string'||typeof d.html!=='string'||d.html.length>${maxBytes}||(d.title&&String(d.title).length>250)||(d.playbackHost!==undefined&&typeof d.playbackHost!=='boolean'))return;
    channel=d.channel;host=d.playbackHost===true;var theme=d.theme==='dark'?'dark':'light';
    frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts');frame.setAttribute('referrerpolicy','no-referrer');
    frame.name=d.themeable?'${ns}-theme-'+theme:'';frame.title=d.title?String(d.title):'Artifact';
    frame.addEventListener('load',function(){loads++;if(loads>1)up({type:'${ns}:blocked',reason:'navigation'});else up({type:'${ns}:ready'})});
    frame.srcdoc=d.html;document.body.appendChild(frame);return;
  }
  if(e.source===window.parent&&d.type==='${ns}:theme'&&frame&&d.channel===channel){frame.contentWindow.postMessage({type:'${ns}:theme',theme:d.theme==='dark'?'dark':'light'},'*');return}
  if(e.source===window.parent&&d.type==='${ns}:playback-command'&&frame&&d.channel===channel&&steps){
    if(d.command==='toggle')frame.contentWindow.postMessage({type:'${ns}:playback-command',command:'toggle'},'*');
    else if(d.command==='seek'&&int(d.step,0,steps-1))frame.contentWindow.postMessage({type:'${ns}:playback-command',command:'seek',step:d.step},'*');
    return;
  }
  if(frame&&e.source===frame.contentWindow&&d.type==='${ns}:playback'){
    if(!int(d.steps,1,${maxSteps})||!int(d.step,0,d.steps-1)||typeof d.progress!=='number'||!(d.progress>=0&&d.progress<=1)||typeof d.playing!=='boolean'||typeof d.ended!=='boolean')return;
    if(!steps&&host)frame.contentWindow.postMessage({type:'${ns}:playback-host'},'*');
    steps=d.steps;up({type:'${ns}:playback',steps:d.steps,step:d.step,progress:d.progress,playing:d.playing,ended:d.ended});return;
  }
  if(frame&&e.source===frame.contentWindow&&d.type==='${ns}:theme-state'){up({type:'${ns}:theme-state',theme:d.theme==='dark'?'dark':'light',locked:d.locked===true})}
});
document.addEventListener('securitypolicyviolation',function(e){if(/frame-src|child-src/.test(e.violatedDirective))up({type:'${ns}:blocked',reason:'policy'})});
})();</script></body></html>`;
}
