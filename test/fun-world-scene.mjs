// fun-world-scene.mjs: plays a 3D world in Node, without a browser: a page that can only make a canvas, a renderer that draws nothing, and the way the
// stage looks at the world. The tests of a world ask it what stands where. Import it before any file of a world, because it says what `three` is.
import './fixtures/fun-stage/three.mjs';

const THREE = await import('three'), { Act } = await import('../components/fun-worlds/stage/act.js');
const { finishedWork } = await import('../components/fun-worlds/stage/finished.js');
const { axes, eye, fit, freeArea } = await import('../components/fun-worlds/stage/camera-pose.js');

// Whatever a stand-in does not name is a call that answers nothing, so a world that reads a new name finds no fault here.
const quiet = (own) => new Proxy(own, { get: (t, k) => (k in t ? t[k] : () => undefined) }), gradient = () => ({ addColorStop() {} });
const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) });
function canvas() {
  const c = { width: 300, height: 150, style: {} }, pen = quiet({
    canvas: c, measureText: (t) => ({ width: String(t).length * 12 }), getImageData: (x, y, w, h) => pixels(w, h), createImageData: pixels,
    createLinearGradient: gradient, createRadialGradient: gradient, createConicGradient: gradient,
  });
  return Object.assign(c, { getContext: () => pen });
}
globalThis.document ??= { createElement: canvas, createElementNS: () => quiet({}) };
globalThis.Path2D ??= function Path2D() { return quiet({}); };
globalThis.ImageData ??= function ImageData(a, b, c) { return typeof a === 'number' ? pixels(a, b) : { width: b, height: c ?? a.length / 4 / b, data: a }; };

const renderer = () => quiet({
  shadowMap: { enabled: false, autoUpdate: true }, info: { render: {}, memory: {}, reset() {} }, renderLists: { dispose() {} }, xr: { enabled: false },
  capabilities: { getMaxAnisotropy: () => 4, maxTextureSize: 8192, isWebGL2: true, maxSamples: 4 }, extensions: { has: () => true, get: () => null },
  coordinateSystem: THREE.WebGLCoordinateSystem, getRenderTarget: () => null, getPixelRatio: () => 1,
  getSize: (v) => v.set(1440, 900), getDrawingBufferSize: (v) => v.set(1440, 900), getClearColor: (c) => c.set(0), getClearAlpha: () => 1,
});
const copy = (v) => JSON.parse(JSON.stringify(v)), pageOf = (tall) => (tall ? { w: 390, h: 844 } : { w: 1440, h: 900 });
export { copy, finishedWork, pageOf, THREE };

/** A world on the stage, wide or as on a phone, that nobody has told anything yet. finished: a finishedWork(). */
export function actOf(def, finished, { tall = false, look = 'dark', still = false } = {}) {
  const act = new Act(def, renderer(), { look, still, tall, finished });
  act.size({ ...pageOf(tall), ratio: 1, quality: 1 });
  return act;
}

/** One world in one shape of page. sample: { state, flows, finished } of components/fun-worlds/sample.js. */
export class Scene {
  constructor(def, sample, { tall = false, look = 'dark', still = false } = {}) {
    this.tall = tall; this.page = pageOf(tall);
    this.act = actOf(def, finishedWork(sample.finished), { tall, look, still }); this.live = this.act.live; this.show(sample);
  }
  /** What the page tells next. Without events it is a jump: everything stands where it belongs at once. */
  show({ state, flows }, { moments = [], since = null, seconds = 0.1 } = {}) {
    this.state = state; this.act.tell({ state, flows, since, moments, fast: false, instant: !moments.length }); this.run(seconds);
  }
  run(seconds) { for (let i = 0; i < Math.max(1, Math.round(seconds * 20)); i++) this.act.frame(0.05, { px: 1300, work: this.state.work, pace: 1 }); }
  /** What the world names now: id → a copy of the thing, so that a later picture does not change it. */
  things() {
    return new Map(this.live.things().filter((t) => !t.hidden).map((t) => {
      const { at, anchor, along, ...rest } = t, point = (p) => p && { x: p.x, y: p.y, z: p.z };
      return [t.id, { ...rest, at: point(at), anchor: point(anchor), along: along?.map(point) }];
    }));
  }
  /** Puts the eye where the first sight is, or where a thing is looked at from. walls: what of the page lies over the picture, as the stage gets it. */
  look(id = null, walls = []) {
    const { w, h } = this.page, ty = Math.tan(this.act.fov * Math.PI / 360), view = { ty, tx: ty * w / h }, answer = this.live.view(id);
    const [l, t, r, b] = this.free = freeArea(walls, w, h);        // the stage fits the view into the free part, and its middle is the middle of that
    const pose = fit(answer, answer.holds ?? [], { tx: ty * (r - l) / h, ty: ty * (b - t) / h }, answer.room), from = eye(pose), { right, up, back } = axes(pose);
    this.act.camera.position.set(...from); this.from = from; this.eye = { right, up, back, ...view, shift: [(l + r - w) / 2, (t + b - h) / 2] }; return this;
  }
  /** Where a place is on the page after look(): pixels, how large a unit is there, and whether it lies in the picture. */
  spot(place) {
    const { right, up, back, tx, ty, shift } = this.eye, { w, h } = this.page, d = [place.x - this.from[0], place.y - this.from[1], place.z - this.from[2]];
    const along = (a) => d[0] * a[0] + d[1] * a[1] + d[2] * a[2], deep = -along(back), x = along(right) / deep / tx, y = along(up) / deep / ty;
    return { x: (x + 1) * w / 2 + shift[0], y: (1 - y) * h / 2 + shift[1], unit: h / 2 / deep / ty, seen: deep > 0 && Math.abs(x) < 1 && Math.abs(y) < 1 };
  }
  end() { this.act.dispose(); }
}
