/**
 * The kit's `three`: an opt-in extension for 3D scenes, injected after the
 * kit only on pages that declare <meta name="<prefix>-kit" content="three">. It exposes
 * a small, capped surface (instanced points, line segments, labelled axes,
 * orbit) instead of raw Three.js, and tracks every resource it creates so
 * the player can dispose of them on seek, replay and pagehide.
 */
import {
  AmbientLight,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  Float32BufferAttribute,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  Vector3,
  WebGLRenderer,
  type Material,
  type Texture,
} from 'three';
import { DEFAULT_KIT_NAMES, type KitNames } from '../core/names.js';

type Vec = [number, number, number];
const CAPS = { instances: 5_000, segments: 5_000, geometries: 50, materials: 20, textures: 4, pixelRatio: 2, canvas: 2_048 };

type KitGlobal = { color(token: string): string; three?: unknown };
type ThemeApi = { onThemeChange(listener: () => void): void };
const globals = window as unknown as Record<string, unknown>;
const names: KitNames = { ...DEFAULT_KIT_NAMES };
/** Errors name the page's own global, e.g. `Kit.three: ...`. */
const fail = (message: string) => new Error(`${names.global}.three: ${message}`);

/** A 3D point from [x, y, z] or { x, y, z }; anything else is a clear error, not a crash deep in Three.js. */
function vec(value: unknown, what: string): Vec {
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  if (Array.isArray(value) && value.length === 3 && value.every(finite)) return [value[0], value[1], value[2]];
  if (value && typeof value === 'object') {
    const { x, y, z } = value as { x?: unknown; y?: unknown; z?: unknown };
    if (finite(x) && finite(y) && finite(z)) return [x, y, z];
  }
  throw fail(`${what} must be [x, y, z] numbers`);
}
const vecs = (values: unknown, what: string): Vec[] => {
  if (!Array.isArray(values)) throw fail(`${what} must be an array of [x, y, z]`);
  return values.map((value, i) => vec(value, `${what}[${i}]`));
};

function webglAvailable() {
  try {
    const canvas = document.createElement('canvas');
    // The pinned Three.js renderer needs WebGL2; WebGL1-only devices get the 2D fallback.
    return Boolean(canvas.getContext('webgl2'));
  } catch {
    return false;
  }
}

function create(
  container: HTMLElement,
  options: {
    reducedMotion: boolean;
    track: (dispose: () => void) => void;
    tween?: (ms: number, step: (p: number) => void) => Promise<void>;
    /** Playback is paused: the camera stops drifting (dragging still works). */
    isPaused?: () => boolean;
  },
) {
  const kit = globals[names.global] as KitGlobal;
  const resolve = (value: string) => (value.startsWith('--') ? kit.color(value) || '#888888' : value);
  const token = (name: string) => `--${names.prefix}-${name}`;
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(CAPS.pixelRatio, window.devicePixelRatio || 1));
  const canvas = renderer.domElement;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '3D view; drag to rotate');
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.touchAction = 'none';
  container.replaceChildren(canvas);
  const scene = new Scene();
  const camera = new PerspectiveCamera(45, 1, 0.1, 1000);
  scene.add(new AmbientLight(0xffffff, 1.6));
  const sun = new DirectionalLight(0xffffff, 1.8);
  sun.position.set(5, 10, 7);
  scene.add(sun);

  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const themed: (() => void)[] = [];
  let instances = 0;
  let segments = 0;
  const own = <T extends BufferGeometry | Material | Texture>(item: T, set: Set<BufferGeometry> | Set<Material> | Set<Texture>, cap: number, what: string): T => {
    if (set.size >= cap) throw fail(`more than ${cap} ${what}`);
    (set as Set<T>).add(item);
    return item;
  };

  // Orbit: drag to rotate, wheel or pinch distance to zoom; auto-rotates gently unless motion is reduced.
  const orbit = { azimuth: 0.8, elevation: 0.45, distance: 18, target: new Vector3(0, 0, 0), auto: !options.reducedMotion };
  const place = () => {
    const { azimuth, elevation, distance, target } = orbit;
    camera.position.set(
      target.x + distance * Math.cos(elevation) * Math.sin(azimuth),
      target.y + distance * Math.sin(elevation),
      target.z + distance * Math.cos(elevation) * Math.cos(azimuth),
    );
    camera.lookAt(target);
  };
  let drag: { x: number; y: number } | undefined;
  const onDown = (event: PointerEvent) => {
    drag = { x: event.clientX, y: event.clientY };
    orbit.auto = false;
    canvas.setPointerCapture(event.pointerId);
  };
  const onMove = (event: PointerEvent) => {
    if (!drag) return;
    orbit.azimuth -= (event.clientX - drag.x) * 0.008;
    orbit.elevation = Math.max(-1.3, Math.min(1.3, orbit.elevation + (event.clientY - drag.y) * 0.008));
    drag = { x: event.clientX, y: event.clientY };
  };
  const onUp = () => (drag = undefined);
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    orbit.distance = Math.max(4, Math.min(80, orbit.distance * (1 + Math.sign(event.deltaY) * 0.08)));
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  let visible = true;
  const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => (visible = entries[0].isIntersecting)) : undefined;
  observer?.observe(canvas);
  const resize = () => {
    const width = Math.min(CAPS.canvas, container.clientWidth || 1);
    const height = Math.min(CAPS.canvas, container.clientHeight || 1);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  const sizer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : undefined;
  sizer?.observe(container);
  resize();

  let frame = 0;
  let disposed = false;
  const loop = () => {
    if (disposed) return;
    frame = requestAnimationFrame(loop);
    if (!visible || document.hidden) return;
    if (orbit.auto && !options.isPaused?.()) orbit.azimuth += 0.0025;
    canvas.dataset.azimuth = orbit.azimuth.toFixed(4);
    place();
    renderer.render(scene, camera);
  };
  loop();
  (globals[names.themeGlobal] as ThemeApi | undefined)?.onThemeChange(() => themed.forEach((apply) => apply()));

  const dispose = () => {
    disposed = true;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    sizer?.disconnect();
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onUp);
    canvas.removeEventListener('wheel', onWheel);
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
    textures.forEach((t) => t.dispose());
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  };
  options.track(dispose);

  const tween = options.tween ?? (async (_ms: number, step: (p: number) => void) => step(1));
  const matrix = new Matrix4();

  return {
    /** Instanced spheres. `colors` are per point (theme tokens like '--nl-chart-1' or CSS colors). */
    points(input: Vec[], style: { color?: string; colors?: string[]; size?: number } = {}) {
      const positions = vecs(input, 'points');
      if (instances + positions.length > CAPS.instances) throw fail(`more than ${CAPS.instances} points`);
      instances += positions.length;
      const geometry = own(new SphereGeometry(style.size ?? 0.18, 14, 10), geometries, CAPS.geometries, 'geometries');
      const material = own(new MeshStandardMaterial({ roughness: 0.45, metalness: 0.05 }), materials, CAPS.materials, 'materials');
      const mesh = new InstancedMesh(geometry, material, positions.length);
      let current = positions.map((p) => [...p] as Vec);
      let colorList = style.colors ?? positions.map(() => style.color ?? token('chart-1'));
      const write = (at: Vec[]) => {
        at.forEach((p, i) => mesh.setMatrixAt(i, matrix.makeTranslation(p[0], p[1], p[2])));
        mesh.instanceMatrix.needsUpdate = true;
      };
      const paint = () => {
        colorList.forEach((c, i) => mesh.setColorAt(i, new Color(resolve(c))));
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      };
      write(current);
      paint();
      themed.push(paint);
      scene.add(mesh);
      return {
        count: positions.length,
        setColors(colors: string[]) {
          colorList = colors;
          paint();
        },
        async moveTo(input: Vec[], ms = 700) {
          const target = vecs(input, 'moveTo');
          if (target.length !== positions.length) throw fail(`moveTo needs ${positions.length} positions`);
          const from = current.map((p) => [...p] as Vec);
          await tween(ms, (t) => write(from.map((p, i) => [0, 1, 2].map((k) => p[k] + (target[i][k] - p[k]) * t) as Vec)));
          current = target.map((p) => [...p] as Vec);
        },
      };
    },
    /** Line segments, e.g. from points to their cluster centre. */
    segments(input: [Vec, Vec][], style: { color?: string } = {}) {
      if (!Array.isArray(input)) throw fail('segments must be an array of [from, to] pairs');
      const pairs = input.map((pair, i) => [vec(pair?.[0], `segments[${i}][0]`), vec(pair?.[1], `segments[${i}][1]`)] as [Vec, Vec]);
      if (segments + pairs.length > CAPS.segments) throw fail(`more than ${CAPS.segments} segments`);
      segments += pairs.length;
      const geometry = own(new BufferGeometry(), geometries, CAPS.geometries, 'geometries');
      geometry.setAttribute('position', new Float32BufferAttribute(pairs.flatMap(([a, b]) => [...a, ...b]), 3));
      const material = own(new LineBasicMaterial({ transparent: true, opacity: 0.45 }), materials, CAPS.materials, 'materials');
      const paint = () => material.color.set(resolve(style.color ?? token('muted')));
      paint();
      themed.push(paint);
      const lines = new LineSegments(geometry, material);
      scene.add(lines);
      return {
        remove() {
          scene.remove(lines);
          segments -= pairs.length;
        },
      };
    },
    /** Three axes from the origin with text labels. */
    axes(labels: { x?: string; y?: string; z?: string } = {}, size = 8) {
      const geometry = own(new BufferGeometry(), geometries, CAPS.geometries, 'geometries');
      geometry.setAttribute('position', new Float32BufferAttribute([0, 0, 0, size, 0, 0, 0, 0, 0, 0, size, 0, 0, 0, 0, 0, 0, size], 3));
      const material = own(new LineBasicMaterial(), materials, CAPS.materials, 'materials');
      const paint = () => material.color.set(resolve(token('border')));
      paint();
      themed.push(paint);
      scene.add(new LineSegments(geometry, material));
      const label = (text: string, at: Vec) => {
        const canvas = document.createElement('canvas');
        canvas.width = 256;
        canvas.height = 64;
        const texture = own(new CanvasTexture(canvas), textures, CAPS.textures, 'labels');
        const spriteMaterial = own(new SpriteMaterial({ map: texture, transparent: true, depthWrite: false }), materials, CAPS.materials, 'materials');
        const draw = () => {
          const g = canvas.getContext('2d')!;
          g.clearRect(0, 0, 256, 64);
          g.font = '700 40px system-ui, sans-serif';
          g.fillStyle = resolve(token('text'));
          g.textBaseline = 'middle';
          g.fillText(text.slice(0, 18), 4, 32);
          texture.needsUpdate = true;
        };
        draw();
        themed.push(draw);
        const sprite = new Sprite(spriteMaterial);
        sprite.position.set(...at);
        sprite.scale.set(4.4, 1.1, 1);
        scene.add(sprite);
      };
      if (labels.x) label(labels.x, [size + 1.6, 0, 0]);
      if (labels.y) label(labels.y, [0, size + 0.8, 0]);
      if (labels.z) label(labels.z, [0, 0, size + 1.6]);
    },
    /** Points the camera at `target` from `distance`. */
    view(target: Vec = [0, 0, 0], distance = 18) {
      orbit.target.set(...vec(target, 'view target'));
      orbit.distance = distance;
    },
    describe(text: string) {
      canvas.setAttribute('aria-label', `${text.slice(0, 200)} (3D view; drag to rotate)`);
    },
  };
}

export const THREE_VERSION = 'three@0.186.1';
const extension = { version: THREE_VERSION, available: webglAvailable, create };

/** Attaches the extension to the page's kit global (injected after the kit). */
export function install(given?: Partial<KitNames>) {
  for (const key of Object.keys(names) as (keyof KitNames)[]) {
    const value = given?.[key];
    if (typeof value === 'string' && /^[A-Za-z_$][\w$-]*$/.test(value)) names[key] = value;
  }
  const kit = globals[names.global] as KitGlobal | undefined;
  if (kit) kit.three = extension;
}
