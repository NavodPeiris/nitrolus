import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { compileScript as compileScriptWith } from '../core/scene.js';
import { ALL_PACKS } from '../core/packs.js';
import { snapshotOf } from './recap.js';
/** Every pack on: these tests cover the whole compiler. */
const compileScript = (input: unknown) => compileScriptWith(input, ALL_PACKS);

const script = (file: string) => {
  const html = readFileSync(new URL(`../fixtures/${file}`, import.meta.url), 'utf8');
  const result = compileScript(JSON.parse(/<script type="application\/json" id="nl-scenes">([\s\S]*?)<\/script>/.exec(html)![1]));
  if (!('compiled' in result)) throw new Error('did not compile');
  return result.compiled;
};

describe('recap snapshots', () => {
  it('shows what each step produced: its source first, then each built table', () => {
    const compiled = script('query-order.html');
    const picked = compiled.scenes.map((scene) => {
      const snapshot = snapshotOf(compiled, scene);
      return snapshot?.kind === 'table' ? snapshot.object.title : snapshot?.kind;
    });
    expect(picked).toEqual(['orders', 'After WHERE', 'After GROUP BY', 'After HAVING', 'After ORDER BY', 'After LIMIT 2']);
  });
});
