// stage.js: the one stage for all worlds. It owns the canvas, the clock, the eye, the labels and the pointer; a world only draws.
// WORLD.md says how a page talks to it and what a world is. Whatever a world does wrong ends in #fail: the page is told and the picture goes back.
import * as THREE from 'three';
import { fit, freeArea } from './camera-pose.js';
import { Rig } from './camera.js';
import { finishedWork } from './finished.js';
import { Kit } from './kit.js';
import { clamp } from './kit/ease.js';
import { kindOf, labelItems, roomFor } from './label-items.js';
import { Labels } from './labels.js';
import { Overlay } from './overlay.js';
import { Pointer, Taps } from './pointer.js';
import { sameScene } from './same-scene.js';
import { Pace } from './stage-pace.js';
import { Spots } from './stage-spots.js';
import { sweep } from './stage-sweep.js';

const FADE = 220;                                                   // milliseconds between two worlds
const LENS = { fov: [38, 52], near: 0.5, far: 900 };
const wait = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
const rgb = (c) => [c.r, c.g, c.b];
const fault = ({ id, name }, error) => ({ id, name, reason: String(error?.message || error) });

export function hasWebGL() {
  try { const gl = document.createElement('canvas').getContext('webgl2'); gl?.getExtension('WEBGL_lose_context')?.loseContext(); return Boolean(gl); }
  catch { return false; }
}
export const makeStage = (options) => new Stage(options);

export class Stage {
  #canvas; #worlds; #on; #look; #still; #book; #wallsOf; #renderer; #camera = new THREE.PerspectiveCamera(); #overlay = new Overlay(); #labels; #pace; #rig;
  #pointer; #sizes; #raf = 0; #gone = false; #turn = 0;             // turn: the last call of world() counts
  #def = null; #before = null; #live = null; #kit = null; #scene = null; #lens = LENS;            // the world on show, and the one shown before it
  #state = null; #told = null; #lamps = null; #lit = new Set(); #following = null; #mouse = false; #fresh = 0;
  #w = 1; #h = 1; #tall = false; #narrow = false; #ratio = 1; #walls = []; #free = null; #spots = new Spots(); #taps = new Taps(); #near = null;

  constructor({ canvas, labels, worlds, look = 'dark', still = false, calm = false, walls = '[data-wall]', finished = finishedWork([]), on = {} }) {
    this.#canvas = canvas; this.#worlds = worlds; this.#on = on; this.#look = look; this.#still = still; this.#book = finished; this.#wallsOf = walls;
    this.#renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
    this.#renderer.info.autoReset = false; this.#labels = new Labels(labels); this.#labels.look(look); this.#pace = new Pace(still);
    this.#rig = new Rig({ still, calm, onTaken: () => { this.#following = null; on.taken?.(); } });
    this.#pointer = new Pointer(canvas, {
      move: (x, y) => this.#hover(x, y), leave: () => this.#hover(null), tap: (x, y, touch, time) => this.#tap(x, y, touch, time),
      turn: (dx, dy) => this.#rig.turn(dx, dy), slide: (dx, dy) => this.#rig.slide(dx / this.#w, dy / this.#h, this.#view()),
      zoom: (by, x, y) => this.#rig.zoom(by, ...this.#spotOf(x, y), this.#view()), wake: () => this.#pace.wake() });
    canvas.style.transition = `opacity ${still ? 0 : FADE}ms`; canvas.addEventListener('webglcontextlost', this.#lost); this.#size();
    this.#sizes = new ResizeObserver(() => this.#safe(() => this.#size())); this.#sizes.observe(canvas); this.#raf = requestAnimationFrame(this.#loop);
  }
  #lost = (e) => { e.preventDefault(); this.#on.lost?.(); };
  /** The world on show: { id, name, about, legend }, or null. */
  get current() { return this.#def; }
  /** Is there a world that has been told something? Before that nothing is asked of it. */
  get #shown() { return Boolean(this.#live && this.#told); }

  // ----- worlds -----
  /**
   * Puts a world on the stage by its id and answers with the world that then is on show, null when there is none. A world that cannot be
   * loaded or made is told by on.failed, and the one before stays or comes back. Only an id that nobody handed in is refused.
   */
  async world(id) {
    const turn = ++this.#turn, entry = this.#worlds.find((w) => w.id === id); if (!entry) throw new Error(`no world called ${id}`);
    let def;
    try { def = (await entry.load()).default; if (typeof def?.create !== 'function') throw new Error('its file exports no world with create()'); }
    catch (error) { if (turn === this.#turn) { this.#open(); this.#tellFaults([fault(entry, error)]); } return this.#def; }
    if (turn !== this.#turn) return this.#def;
    if (this.#live) { this.#canvas.style.opacity = 0; await wait(this.#still ? 0 : FADE); if (turn !== this.#turn) return this.#def; }
    if (this.#def && this.#def.id !== id) this.#before = this.#def;
    if (this.#safe(() => this.#make({ ...def, id, name: entry.name, about: entry.about }))) { this.#open(); this.#on.world?.(id); }
    return this.#def;
  }
  #open() { this.#canvas.style.opacity = this.#live ? 1 : 0; }

  #make(def) {
    const chosen = def === this.#def ? this.#kit?.chosen : null;    // the same world made anew, for another look or shape of the window
    this.#clear(); this.#def = def; const lens = this.#lens = { ...LENS, ...def.lens }, r = this.#renderer,
      p = { managed: true, shadows: false, exposure: 1, tone: THREE.NoToneMapping, ...def.picture };
    THREE.ColorManagement.enabled = p.managed; r.outputColorSpace = p.managed ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
    r.toneMapping = p.tone; r.toneMappingExposure = p.exposure; r.shadowMap.enabled = p.shadows; r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.autoUpdate = true; r.setClearColor(0, 1); r.autoClear = true; r.setScissorTest(false);
    const scene = this.#scene = new THREE.Scene(), camera = this.#camera; Object.assign(camera, { near: lens.near, far: lens.far });
    const about = { look: this.#look, still: this.#still, tall: this.#tall, finished: this.#book }, kit = this.#kit = new Kit({ scene, ...about });
    const live = this.#live = def.create({ THREE, renderer: r, scene, camera, kit, ...about });
    for (const call of ['show', 'frame', 'things', 'view']) if (typeof live?.[call] !== 'function') throw new Error(`create() answers without ${call}()`);
    this.#spots.use(live, this.#book); this.#size(); this.#labels.clear(); this.#pace.wake(3); this.#following = null; kit.chosen = chosen ?? null;
    this.#rig.use({ home: () => this.#home(), stops: () => this.#stops(),
      limits: live.limits, guard: (pose) => live.guard?.(pose), breathe: live.breathe });
    if (this.#told) this.#tell({ ...this.#told, moments: [], instant: true });
  }
  /** Everything of a world goes, also of one that was only half made. One that breaks while it goes is not on show any more: only the console hears. */
  #clear() {
    if (!this.#scene) return; const { renderLists } = this.#renderer;
    for (const step of [() => this.#live?.dispose?.(), () => this.#kit?.dispose(), () => sweep(this.#scene), () => renderLists.dispose()]) {
      try { step(); } catch (error) { console.error(error); }
    }
    this.#renderer.setRenderTarget(null); this.#live = this.#kit = this.#scene = null; this.#spots.use();
  }

  // ----- when a world breaks -----
  /** Everything that calls the world goes through here, once and from outside. Answers whether it went well. */
  #safe(work) { if (this.#gone) return false; try { work(); return true; } catch (error) { this.#fail(error); return false; } }
  /** Back to the world shown before, told all it needs. When that one fails too, the picture stays empty. */
  #fail(error) {
    const faults = [];
    for (let why = error; why;) {
      console.error(why); faults.push(fault(this.#def, why)); why = null; this.#clear();
      const back = this.#before; this.#before = this.#def = null; if (back) try { this.#make(back); } catch (next) { why = next || new Error('no reason'); }
    }
    if (!this.#live) { this.#renderer.setClearColor(0, 0); this.#renderer.clear(); this.#labels.clear(); }
    this.#open(); this.#tellFaults(faults); this.#on.world?.(this.#def?.id ?? null);
  }
  #tellFaults(faults) { for (const f of faults) this.#on.failed?.(f); }

  // ----- what the page tells -----
  show(state, { flows = [], moments = [], fast = false, finished = this.#book } = {}) {
    const other = finished !== this.#book, before = this.#told; this.#book = finished;
    const instant = !before || other || before.state.past !== state.past || before.state.project.key !== state.project.key
      || (!moments.length && !sameScene(before.state, state));
    this.#state = state; this.#told = { state, flows, moments, fast, instant };
    if (this.#live) this.#safe(() => { if (other) this.#make(this.#def); else this.#tell(this.#told); });
  }
  #tell({ state, flows, moments, fast, instant }) {
    this.#live.show(state, { work: state.work, flows, moments, past: state.past, fast, instant }); if (moments.length || instant) this.#pace.wake(4);
    if (instant) { this.#kit.work = state.work; if (this.#lamps) this.#live.finished?.(this.#lamps); }
  }
  setLook(look) {
    if (look === this.#look) return; this.#look = look; this.#labels.look(look); if (!this.#live) return;
    this.#safe(() => { if (this.#live.setLook) { this.#kit.setLook(look); this.#live.setLook(look); this.#pace.wake(); } else this.#make(this.#def); });
  }
  /** The page points at a thing, for example from its list. */
  point(id = null) { if (!this.#kit) return; this.#kit.hover = id; this.#mouse = false; this.#pace.wake(); }
  /** Light up finished tasks by their names, or none. */
  finished(ids = null) {
    this.#lamps = ids?.length ? ids : null; this.#lit = new Set(this.#lamps ?? []); this.#pace.wake(2);
    if (this.#shown) this.#safe(() => this.#live.finished?.(this.#lamps));
  }

  // ----- the size of the picture and what the page lays over it -----
  #size() {
    const w = this.#canvas.clientWidth || innerWidth, h = this.#canvas.clientHeight || innerHeight, tall = w / h < 0.8,
      turned = this.#live && tall !== this.#tall;
    this.#w = w; this.#h = h; this.#tall = tall; this.#narrow = w < 640; this.#labels.narrow(this.#narrow); this.#resize(); this.#readWalls();
    if (turned) this.#make(this.#def); this.#pace.wake();
  }
  #resize() {
    const w = this.#w, h = this.#h, camera = this.#camera, { quality } = this.#pace; this.#ratio = Math.min(1.5, devicePixelRatio || 1) * quality;
    this.#renderer.setPixelRatio(this.#ratio); this.#renderer.setSize(w, h, false);
    camera.fov = this.#lens.fov[this.#tall ? 1 : 0]; camera.aspect = w / h; camera.updateProjectionMatrix();
    if (this.#kit) { this.#kit.tall = this.#tall; this.#kit.quality = quality; }
    this.#live?.size?.({ w, h, ratio: this.#ratio, tall: this.#tall });
  }
  /** The parts of the page that lie over the picture. Asked a few times a second, because panels open and close. */
  #readWalls() {
    const from = this.#canvas.getBoundingClientRect(), list = typeof this.#wallsOf === 'function' ? this.#wallsOf() : document.querySelectorAll(this.#wallsOf);
    this.#walls = [...list].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 1 && b.height > 1)
      .map((b) => [b.left - from.left - 6, b.top - from.top - 6, b.right - from.left + 6, b.bottom - from.top + 6]);
    this.#free = freeArea(this.#walls, this.#w, this.#h);
  }
  /** Half the width and height of the picture at distance one: of all of it, or of what the page leaves free. */
  #view(free = false) {
    const ty = Math.tan(this.#camera.fov * Math.PI / 360), f = this.#free;
    return free ? { tx: ty * (f[2] - f[0]) / this.#h, ty: ty * (f[3] - f[1]) / this.#h } : { tx: ty * this.#w / this.#h, ty };
  }
  #spotOf(x, y) { const f = this.#free; return [(x - (f[0] + f[2]) / 2) / this.#w * 2, -(y - (f[1] + f[3]) / 2) / this.#h * 2]; }

  // ----- the eye -----
  #home() { return this.#pose(this.#live.view(null) ?? {}); }
  /** A pose of a world may name points it wants to hold instead of a distance: then the distance follows from the free part of the page. */
  #pose(v) { return v.holds ? fit(v, v.holds, this.#view(true), v.room) : v; }
  #goalOf(id) {
    const own = this.#live.view(id); if (own) return this.#pose(own);
    const home = this.#home(), { list, days } = this.#book, items = id === 'done' ? list : id.startsWith('day:') ? days.find((d) => d.id === id)?.items : null;
    if (items) {
      const at = items.map((f) => this.#spots.placeOf(f.id)).filter(Boolean); if (!at.length) return null;
      const p = fit({ ...home, at: at[0] }, at, this.#view(true), 1.25); p.dist = Math.max(p.dist, home.dist * 0.3); return p;
    }
    const t = this.#live.things().find((x) => x.id === id), p = t && (t.at ?? t.along[t.along.length >> 1]), at = p ? [p.x, p.y, p.z] : this.#spots.placeOf(id);
    return at && { ...home, at, dist: clamp((t?.size ?? 0) / (this.#view(true).ty * 0.16), home.dist * 0.16, home.dist) };
  }
  /** Fly to a thing, a day or 'done' (all finished work), or home. */
  go(id = null) { if (this.#shown) this.#safe(() => this.#go(id)); }
  #go(id) {
    this.#following = null; this.#pace.wake(3.2); if (id === null) return this.#rig.goHome();
    if (kindOf(id) !== 'day' && id !== 'done') this.#kit.chosen = id;
    if (this.#goalOf(id)) this.#rig.fly(() => this.#goalOf(id), { seconds: 2.8 });
  }
  /** Stay with a thing that moves, or go home. */
  follow(id = null) {
    if (this.#shown) this.#safe(() => {
      if (id === null) return this.#go(null); if (!this.#goalOf(id)) return;
      this.#following = id; this.#rig.fly(() => this.#goalOf(id), { mode: 'follow', seconds: 2.6 }); this.#pace.wake(3);
    });
  }
  /** The idle flight visits what is wrong, then the landing, some agents, and the finished work. */
  #stops() {
    const s = this.#state; if (!s || s.past || this.#kit.chosen || this.#lamps) return [];
    const ids = [...s.alarms.map((a) => a.target), s.landing && !s.landing.failed.length ? 'landing' : null,
      ...s.agents.filter((a) => !a.stopped).slice(0, 4).map((a) => a.id), s.done.count > 100 ? 'done' : null];
    return [...new Set(ids)].filter((id) => id && this.#goalOf(id)).map((id) => ({ goal: () => this.#goalOf(id) }));
  }
  /** What was just chosen must not lie behind the card that tells about it: then the eye goes there. */
  #uncover() {
    if (!this.#fresh || this.#pace.count < this.#fresh) return; this.#fresh = 0;
    const id = this.#kit.chosen, s = id && this.#spots.find(id); if (!s || (this.#rig.mode !== 'home' && this.#rig.mode !== 'visit')) return;
    if (this.#walls.some(([l, t, r, b]) => s.hit.x > l && s.hit.x < r && s.hit.y > t && s.hit.y < b)) this.#go(id);
  }

  // ----- pointing -----
  #hit(s) { const words = s && this.#spots.things.find((x) => x.id === s.id)?.words;
    return s ? { id: s.id, kind: kindOf(s.id), x: s.x, y: s.y, ...(words && { words }) } : null; }
  #hover(x, y) {
    if (!this.#shown) return; let s = null; if (x !== null && !this.#safe(() => { [s = null] = this.#spots.near(x, y, 9, 1); })) return;
    const id = s?.id ?? null; if (id === this.#kit.hover) return;
    this.#kit.hover = id; this.#mouse = true; this.#canvas.style.cursor = id ? 'pointer' : ''; this.#on.point?.(this.#hit(s));
  }
  #tap(x, y, touch, time) {
    if (!this.#shown) return; let list; if (!this.#safe(() => { list = this.#spots.near(x, y, touch ? 26 : 9, 12); })) return;
    const s = list[0] ?? null; this.#near = { list: list.map((l) => l.id), i: 0 };
    if (this.#taps.twice(s?.id ?? null, time)) return kindOf(s.id) === 'agent' ? this.follow(s.id) : this.go(s.id);
    this.#on.choose?.(this.#hit(s));
  }
  /** Mark a thing as chosen, or nothing. A tap only tells the page, which answers with this. */
  choose(id = null) {
    if (!this.#shown) return; const kit = this.#kit; kit.chosen = id; if (id !== kit.hover) kit.hover = null;
    this.#fresh = id ? this.#pace.count + 14 : 0; this.#pace.wake(1.5); this.#safe(() => this.#live.touched?.(id));
  }
  /** The next or the last one of the things around the finger. */
  next(step = 1) {
    const n = this.#near; if (!n?.list.length) return null; n.i = (n.i + step + n.list.length) % n.list.length;
    let s = null; this.#safe(() => { s = this.#spots.find(n.list[n.i]); }); return s && { ...this.#hit(s), i: n.i, of: n.list.length };
  }

  // ----- the clock -----
  #loop = (ms) => {
    this.#raf = requestAnimationFrame(this.#loop); if (!this.#shown) return;
    const dt = this.#pace.next(ms, { moving: this.#rig.stir > 0.02 || this.#pointer.busy, hidden: document.hidden }); if (!dt) return;
    this.#safe(() => {
      if (this.#pace.changed) this.#resize(); if (this.#pace.count % 12 === 0) { this.#readWalls(); this.#uncover(); }
      this.#draw(dt);
    });
  };
  #draw(dt) {
    const r = this.#renderer, camera = this.#camera, kit = this.#kit, live = this.#live, told = this.#told, w = this.#w, h = this.#h; r.info.reset();
    this.#rig.frame(dt, camera, { w, h, free: this.#free });
    kit.tick(dt, { px: h * this.#ratio / 2 / Math.tan(camera.fov * Math.PI / 360), work: told.state.work, pace: told.fast ? 2.6 : 1 });
    live.frame(dt, kit.t); kit.flush(); if (live.draw) live.draw(r); else r.render(this.#scene, camera);
    this.#spots.read(camera, { w, h, lamps: this.#lamps, marks: [kit.hover, kit.chosen] }); this.#label(dt);
    r.setRenderTarget(null); this.#overlay.draw(r, w, h);
  }
  /** Under the mouse the page itself says what a thing is, so the thing gets no label of its own for that. */
  #label(dt) {
    const kit = this.#kit, w = this.#w, h = this.#h, narrow = this.#narrow, { flows, fast } = this.#told, all = [...this.#spots.things, ...this.#spots.lit];
    const items = labelItems(all, { state: this.#state, flows, finished: this.#book },
      { hover: this.#mouse ? null : kit.hover, chosen: kit.chosen, follow: this.#following, lit: this.#lit }, { narrow, fast });
    const inside = (i) => i.x > -i.r && i.y > -i.r && i.x < w + i.r && i.y < h + i.r;
    for (const i of items) { i.r = Math.min(i.r, i.style === 'big' ? 170 : 70);
      if (i.must && !inside(i)) { i.x = clamp(i.x, 24, w - 24); i.y = clamp(i.y, 24, h - 24); i.r = 0; } }
    const things = all.filter((s) => s.seen && !s.line && s.r < 90 && s.x > 0 && s.x < w && s.y > 0 && s.y < h).slice(0, 80)
      .map((s) => [s.x, s.y, s.r, s.id]);
    this.#labels.frame(dt, items.filter(inside), { walls: this.#walls, frame: [8, 8, w - 8, h - 8], things, most: narrow ? 9 : roomFor(w, h),
      reach: narrow ? 80 : 120, quiet: this.#rig.stir > 1.2 || this.#live.quiet });
    const { seen } = kit.ink, tone = { plain: rgb(this.#look === 'light' ? seen.violet : seen.pale), bad: rgb(seen.red), wait: rgb(seen.amber) };
    this.#labels.leads(this.#overlay, tone);
    for (const id of new Set([kit.hover, kit.chosen])) {
      const s = id && all.find((x) => x.id === id), strong = id === kit.chosen; if (!s?.seen || s.line || s.hit.r > 150) continue;
      this.#overlay.ring(s.hit.x, s.hit.y, clamp(s.hit.r + 5, 9, 155), tone.plain, strong ? 0.95 : 0.7, strong ? 2 : 1.4);
    }
  }

  // ----- for looks and tests -----
  info() {
    const { render, memory, programs } = this.#renderer.info;
    return { world: this.#def?.id ?? null, fps: Math.round(this.#pace.fps), quality: this.#pace.quality, ratio: this.#ratio, pictures: this.#pace.count,
      calls: render.calls, triangles: render.triangles, geometries: memory.geometries, textures: memory.textures, programs: programs?.length ?? 0,
      labels: this.#labels.standing(), things: this.#spots.things.length, mode: this.#rig.mode };
  }
  /** Where a thing stands on the screen right now: { x, y, r, seen }, or null. */
  where(id) {
    let s = null; if (this.#shown) this.#safe(() => { s = this.#spots.find(id); });
    return s && { x: Math.round(s.hit.x), y: Math.round(s.hit.y), r: Math.round(s.hit.r), seen: s.seen };
  }
  dispose() {
    this.#gone = true; this.#turn++; cancelAnimationFrame(this.#raf); this.#sizes.disconnect(); this.#pointer.dispose(); this.#clear(); this.#def = null;
    this.#overlay.dispose(); this.#labels.dispose(); this.#canvas.removeEventListener('webglcontextlost', this.#lost); this.#renderer.dispose();
  }
}
