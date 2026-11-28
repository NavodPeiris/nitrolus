// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kitScript, type KitBundle } from '../bundles.js';

// jsdom's URL isn't Node's, so read by path.
const kitDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const KIT: KitBundle = JSON.parse(readFileSync(join(kitDir, 'kit.generated.json'), 'utf8'));
const THREE: KitBundle = JSON.parse(readFileSync(join(kitDir, 'three.generated.json'), 'utf8'));
const run = (code: string) => (0, eval)(code);
const globals = window as unknown as Record<string, any>;

describe('the injected kit bundle', () => {
  it('installs under the page’s own global without leaking its bundle name, and the 3D extension attaches to it', () => {
    run(kitScript(KIT, { global: 'Kit', prefix: 'nl', namespace: 'nitrolus-artifact', themeGlobal: 'Artifact' }, { data: {} }));
    expect(globals.Kit.version).toBe('kit@1');
    expect(typeof globals.Kit.register).toBe('function');
    expect(typeof globals.Kit.present).toBe('function');
    expect(globals[KIT.global]).toBeUndefined();
    run(kitScript(THREE, { global: 'Kit', prefix: 'nl', namespace: 'nitrolus-artifact', themeGlobal: 'Artifact' }));
    expect(globals.Kit.three.version).toBe('three@0.186.1');
    expect(globals[THREE.global]).toBeUndefined();
    expect(() => globals.Kit.register('x', 1)).toThrow('Kit.register(name, fn)');
  });
});
