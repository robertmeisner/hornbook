// world-play.mjs <folder> <three>: the part of check-world.mjs in which the world runs. Its last line is { must, better, unread, told };
// unread: a file could not be loaded, and nobody knows where the mistake is.
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { aimOf, isAside } from './world-text.mjs';

const [folder, three] = process.argv.slice(2), SHARED = path.dirname(path.dirname(fileURLToPath(import.meta.url))), say = console.log, { exit } = process;
const ROOTS = [folder, SHARED, path.dirname(three)], urlOf = (file) => pathToFileURL(file).href;
const inside = (url) => url.startsWith('file:') && ROOTS.some((root) => fileURLToPath(url).startsWith(root + path.sep));
registerHooks({
  resolve(name, context, next) {
    if (name === 'three') return { url: urlOf(three), shortCircuit: true };
    // a world may lie anywhere while it is checked: the kit is the one of these tools, seen from the place of the file that asks
    if (/^\.\.?\//.test(name) && context.parentURL?.startsWith(`${urlOf(folder)}/`)) {
      const { own, kit } = aimOf(path.relative(folder, fileURLToPath(context.parentURL)).split(path.sep).join('/'), name);
      if (kit) return next(urlOf(path.join(SHARED, 'stage/kit', kit)));
      if (!own || isAside(own)) throw new Error(`the import of ${name} leads to no part of the world`);
    }
    const found = next(name, context); if (!inside(found.url)) throw new Error(`the import of ${name} leads out of the folder`);
    return found;
  },
});
const THREE = await import('three'), { Act } = await import('../stage/act.js'), { Echo } = await import('../stage/echo.js');
const { finishedWork } = await import('../stage/finished.js'), { day, moments } = await import('../sample.js');
const { lookAtExports, lookAtEye, lookAtFinished, lookAtThings, poseOf } = await import('./world-look.mjs');
const said = { must: new Set(), better: new Set() }, { must, better } = said;

// ----- stand-ins: a page that can only make a canvas, and a renderer that counts -----
const quiet = (own) => new Proxy(own, { get: (t, k) => (k in t ? t[k] : () => undefined) });
const pixels = (w, h, light) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(light) }), gradient = () => ({ addColorStop() {} });
function canvas() {
  const c = { width: 300, height: 150, style: {} }, pen = quiet({
    canvas: c, measureText: (t) => ({ width: String(t).length * 12 }), getImageData: (x, y, w, h) => pixels(w, h, 255),
    createImageData: (w, h) => pixels(w, h, 0), createLinearGradient: gradient, createRadialGradient: gradient, createConicGradient: gradient,
  });
  return Object.assign(c, { getContext: () => pen });
}
// a picture of the folder's own never arrives here, which is no mistake
globalThis.document = { createElement: canvas, createElementNS: () => quiet({}) };
for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'fetch', 'WebSocket', 'addEventListener']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: () => { must.add(`It called ${name} while it was played. Take that out.`); } });
}
globalThis.Path2D = function Path2D() { return quiet({}); };
globalThis.ImageData = function ImageData(a, b, c) {                 // new ImageData(width, height) or new ImageData(bytes, width, height)
  return typeof a === 'number' ? pixels(a, b, 0) : { width: b, height: c ?? a.length / 4 / b, data: a };
};
// what breaks while a world goes is only written to the console: here it counts
console.error = (e) => { if (e instanceof Error) must.add(`dispose(): it stopped with “${e.message}”${whereOf(e, ' at ')}.`); };
delete globalThis.process;

const drawn = { calls: 0, triangles: 0 }, most = { calls: 0, triangles: 0, make: 0 }, shows = (o) => !o || (o.visible && shows(o.parent));
/** What a picture would cost, from the shapes that can be seen. */
function count(scene) {
  drawn.calls = drawn.triangles = 0;
  scene.traverse((o) => {
    const g = o.geometry; if (!g || !shows(o)) return;
    const corners = Math.min(g.drawRange.count, g.index?.count ?? g.attributes.position?.count ?? 0),
      times = o.isInstancedMesh ? o.count : g.isInstancedBufferGeometry ? g.instanceCount : 1; if (!times) return;
    drawn.calls++; if (o.isMesh && Number.isFinite(times)) drawn.triangles += Math.round(corners / 3) * times;
  });
}
const renderer = () => quiet({
  shadowMap: { enabled: false, autoUpdate: true, needsUpdate: false }, info: { render: {}, memory: {}, reset() {} }, renderLists: { dispose() {} },
  capabilities: { getMaxAnisotropy: () => 4, maxTextureSize: 8192, isWebGL2: true, maxSamples: 4 }, coordinateSystem: THREE.WebGLCoordinateSystem,
  extensions: { has: () => true, get: () => null }, xr: { enabled: false }, getRenderTarget: () => null, getPixelRatio: () => 1,
  getSize: (v) => v.set(1440, 900), getDrawingBufferSize: (v) => v.set(1440, 900), getClearColor: (c) => c.set(0), getClearAlpha: () => 1,
  render: (scene) => { if (scene.isScene) count(scene); },
});

// ----- the play -----
const SAMPLES = Object.fromEntries(Object.entries(moments).map(([key, sample]) => [key, { ...sample, finished: finishedWork(sample.finished) }]));
/** One event of every kind the day knows, and one of a kind that nobody has thought of yet. */
const EVENTS = [...new Map(day.flatMap((step) => step.moments).map((m) => [m.kind, m])).values()]; EVENTS.push({ ...EVENTS[0], kind: 'something-new' });
const MUST = ['show', 'frame', 'things', 'view', 'finishedAt', 'finished'], told = { moments: 0, pictures: 0 };
const CALLS = [...MUST, 'setLook', 'touched', 'draw', 'size', 'guard', 'hides', 'dispose'];
/** A world that keeps a value of its own under the name of a call: the stage would call that value. */
function clash(live) {
  const name = CALLS.find((k) => live?.[k] !== undefined && typeof live[k] !== 'function');
  if (name) throw new Error(`what create() answers keeps a value of its own under “${name}”. That name belongs to the stage, which calls ${name}(): give your value another name`);
  return live;
}
/** Where in the world's own files a mistake happened. */
const whereOf = (e, sign) => { const at = /^[^\s:)]+:\d+/.exec(String(e.stack).split(`${urlOf(folder)}/`)[1] ?? ''); return at ? sign + at[0] : ''; };
function part(when, play) {
  try { play(); return true; } catch (e) { must.add(`${when}: it stopped with “${e.message}”${whereOf(e, ' at ')}.`); return false; }
}

/** The world in one shape of page and one look, from its beginning to its end. */
class Session {
  constructor(def, shape) {
    Object.assign(this, { def, shape, act: null }); this.name = `${shape.tall ? 'Phone' : 'Wide'}, ${shape.look}${shape.still ? ', reduced motion' : ''}`;
  }
  begin(finished) {
    return part(`${this.name}, create()`, () => {
      const start = performance.now(), act = this.act = new Act({ ...this.def, create: (given) => clash(this.def.create(given)) }, renderer(), { ...this.shape, finished });
      most.make = Math.max(most.make, performance.now() - start);
      const lack = MUST.filter((k) => typeof act.live?.[k] !== 'function');
      if (lack.length) throw new Error(`what create() answers has no ${lack.join('(), ')}()`);
      act.size({ w: this.shape.tall ? 390 : 1440, h: this.shape.tall ? 844 : 900, ratio: 1, quality: 1 });
    });
  }
  tell({ state, flows }, moments = [], fast = false) { this.act.tell({ state, flows, since: null, moments, fast, instant: !moments.length }); }
  run(seconds, work, pace = 1) {
    for (let i = 0; i < seconds * 20; i++) { this.act.frame(0.05, { px: 1300, work, pace }); told.pictures++; }
    for (const k of ['calls', 'triangles']) most[k] = Math.max(most[k], drawn[k]);
  }
  /** A moment that stands still: everything is asked, and somebody points, chooses and lights up a finished task. */
  still(key, sample) {
    const when = `${this.name}, “${key}”`, { act } = this, { live, kit } = act, { state, finished } = sample;
    this.tell(sample); clash(live); this.run(2, state.work); told.moments++;
    lookAtThings(live, sample, said, when); lookAtEye(act, sample, said, when); lookAtFinished(live, sample, said, when);
    const pose = poseOf(act, live.view(null)); if (pose) live.guard?.(pose);        // as the stage does in every picture
    for (const { at } of live.things()) if (at) live.hides?.(new THREE.Vector3(at.x, at.y, at.z));
    live.finished([finished.list.at(-1)?.id ?? 'task:nobody', 'task:nobody']); kit.hover = state.tasks[0]?.id ?? null; live.touched?.(kit.hover);
    this.run(0.3, state.work); live.finished(null); live.touched?.(null); kit.hover = null;
  }
  /** From one moment to the next, with all that can happen between them. */
  change(a, b, echo, at, fast) {
    this.tell(a); this.tell(b, echo.number(EVENTS, at), fast); this.run(3, b.state.work, fast ? 2.6 : 1);
    lookAtThings(this.act.live, b, said, `${this.name}, three seconds after a change`);
  }
  /** The sample day as the replay shows it. */
  replay(echo) {
    day.forEach((step, i) => { this.tell(step, echo.number(step.moments, 100 + i / 2), true); this.run(0.5, step.state.work, 2.6); });
    lookAtThings(this.act.live, day.at(-1), said, `${this.name}, after a day in the replay`);
  }
  otherLook() {
    const { kit, live } = this.act, look = this.shape.look === 'dark' ? 'light' : 'dark'; if (!live.setLook) return;
    kit.setLook(look); live.setLook(look); this.run(0.3, 0.5);
  }
  /** One project from its beginning to its end; then does what else there is to do. Answers false when a moment broke: the same mistake once is enough. */
  project(samples, then = () => {}) {
    if (!this.begin(Object.values(samples)[0].finished)) return false;
    const good = Object.entries(samples).every(([key, sample]) => part(`${this.name}, “${key}”`, () => this.still(key, sample)));
    if (good) then(); part(`${this.name}, at the end`, () => this.act.dispose()); return good;
  }
  play({ begun, several, ...bakery }) {
    const { name } = this, { quiet: calm, busy, failed, pile } = bakery, order = [calm, busy, failed, pile, calm], echo = new Echo(); let at = 0;
    return this.project(bakery, () => {
      for (let i = 1; i < order.length; i++) for (const fast of [false, true]) {
        part(`${name}, change ${i}${fast ? ' in the replay' : ''}`, () => this.change(order[i - 1], order[i], echo, at += 9, fast));
      }
      part(`${name}, a day in the replay`, () => this.replay(echo)); part(`${name}, setLook()`, () => this.otherLook());
    }) && this.project({ begun }) && this.project({ several });
  }
}

let def = null, unread = false;
try { def = (await import(urlOf(path.join(folder, 'index.js')))).default; } catch (e) {
  const where = whereOf(e, ' at '); must.add(`index.js cannot be loaded: ${e.message}${where}.`); unread = !where;
}
const many = (n) => n.toLocaleString('en');
if (!must.size && lookAtExports(def, said)) {
  const shapes = [{ tall: false, look: 'dark', still: false }, { tall: true, look: 'dark', still: false }, { tall: false, look: 'light', still: true }];
  shapes.every((shape) => new Session({ ...def, id: path.basename(folder) }, shape).play(SAMPLES));
  if (most.calls > 120) better.add(`The fullest picture takes ${most.calls} draw calls. Bring it under 120: kit.crowd draws equal shapes in one call.`);
  if (most.triangles > 4e5) better.add(`The fullest picture has ${many(most.triangles)} triangles. Bring it under 400,000 with simpler shapes.`);
  if (most.make > 1000) better.add(`Making the world took ${(most.make / 1000).toFixed(1)} seconds. One second is the most a person waits gladly.`);
}
const story = `It was shown ${told.moments} moments in ${many(told.pictures)} pictures; `
  + `the fullest one takes ${most.calls} draw calls and ${many(most.triangles)}`;
say(JSON.stringify({ must: [...must], better: [...better], unread, told: told.pictures ? `${story} triangles.` : null }));
exit(0);
