// stage.js: the one stage for all worlds. It owns the canvas, the clock, the eye, the labels and the pointer; a world only draws.
// WORLD.md says how the page talks to it and what a world is.
import * as THREE from 'three';
import { fit, freeArea } from './camera-pose.js';
import { Rig } from './camera.js';
import { Kit } from './kit.js';
import { clamp } from './kit/ease.js';
import { kindOf, labelItems, roomFor } from './label-items.js';
import { Labels } from './labels.js';
import { Overlay } from './overlay.js';
import { Pointer } from './pointer.js';
import { around } from './pointing.js';
import { sameScene } from './same-scene.js';
import { Pace } from './stage-pace.js';
import { sweep } from './stage-sweep.js';
import { WORLDS } from '../worlds/index.js';

const FADE = 220;                                                   // milliseconds between two worlds
const LENS = { fov: [38, 52], near: 0.5, far: 900 };
const wait = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

export function hasWebGL() {
  try { const c = document.createElement('canvas'), gl = c.getContext('webgl2'); gl?.getExtension('WEBGL_lose_context')?.loseContext(); return Boolean(gl);
    } catch { return false; }
}
export const makeStage = (options) => new Stage(options);

class Stage {
  #spots = []; #lit = []; #litSet = new Set(); #walls = []; #free = null; #raf = 0; #near = null; #turn = 0; #v = new THREE.Vector3();
  #matrix = new THREE.Matrix4();

  constructor({ canvas, labels, look = 'dark', still = false, calm = false, walls = '[data-wall]', finished, worlds = WORLDS, on = {} }) {
    Object.assign(this, { canvas, look, still, on, book: finished, worlds, wallsOf: walls, def: null, live: null, following: null, state: null, told: null });
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
    this.renderer.info.autoReset = false; this.camera = new THREE.PerspectiveCamera(); this.overlay = new Overlay();
    this.labels = new Labels(labels); this.labels.look(look); this.pace = new Pace(still);
    this.rig = new Rig({ still, calm, onTaken: () => { this.following = null; on.taken?.(); } });
    this.pointer = new Pointer(canvas, { move: (x, y) => this.#hover(x, y), tap: (x, y, touch, twice) => this.#tap(x, y, touch, twice),
      leave: () => this.#hover(null),
      turn: (dx, dy) => this.rig.turn(dx, dy), slide: (dx, dy) => this.rig.slide(dx / this.w, dy / this.h, this.#view()),
        zoom: (by, x, y) => this.rig.zoom(by, ...this.#spotOf(x, y), this.#view()),
      wake: () => this.pace.wake() });
    canvas.stage = this;                                             // for looks and tests: document.getElementById('stage').stage.info()
    canvas.style.transition = `opacity ${FADE}ms`; canvas.addEventListener('webglcontextlost', this.#lost);
    this.sizes = new ResizeObserver(() => this.size()); this.sizes.observe(canvas); this.size(); this.#raf = requestAnimationFrame(this.#loop);
  }
  #lost = (e) => { e.preventDefault(); this.on.lost?.(); };
  /** The world on show: { id, name, about, legend }. */
  get current() { return this.def; }

  // ----- worlds -----
  /** Loads a world by its id and puts it on the stage. Rejects when it cannot be loaded or made; the old one is still there after a failed load. */
  async world(id) {
    const turn = ++this.#turn, entry = this.worlds.find((w) => w.id === id); if (!entry) throw new Error(`no world called ${id}`);
    const def = (await entry.load()).default; if (turn !== this.#turn) return this.def;
    if (this.live) { this.canvas.style.opacity = 0; await wait(this.still ? 0 : FADE); if (turn !== this.#turn) return this.def; }
    this.#make({ ...def, id: entry.id, name: entry.name, about: entry.about });
    await this.renderer.compileAsync?.(this.scene, this.camera); this.canvas.style.opacity = 1; this.on.world?.(id); return this.def;
  }
  #make(def) {
    this.#clear(); this.def = def; const lens = this.lens = { ...LENS, ...def.lens }, r = this.renderer,
      p = { managed: true, shadows: false, exposure: 1, tone: THREE.NoToneMapping, ...def.picture };
    THREE.ColorManagement.enabled = p.managed; r.outputColorSpace = p.managed ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
    r.toneMapping = p.tone; r.toneMappingExposure = p.exposure; r.shadowMap.enabled = p.shadows; r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.autoUpdate = true; r.setClearColor(0, 1); r.autoClear = true;
    this.scene = new THREE.Scene(); Object.assign(this.camera, { near: lens.near, far: lens.far });
    const kit = this.kit = new Kit({ scene: this.scene, look: this.look, still: this.still, tall: this.tall, finished: this.book });
    this.live = def.create({ THREE, renderer: r, scene: this.scene, camera: this.camera, kit, look: this.look, still: this.still, tall: this.tall,
      finished: this.book });
    this.size(); this.labels.clear(); this.pace.wake(3);
    this.rig.use({ home: () => this.#home(), stops: () => this.#stops(), limits: this.live.limits, guard: this.live.guard, breathe: this.live.breathe });
    if (this.told) this.#tell({ ...this.told, moments: [], instant: true });
    if (this.lamps) this.live.finished?.(this.lamps);
  }
  #clear() {
    if (!this.live) return; this.live.dispose?.(); this.kit.dispose(); sweep(this.scene); this.renderer.renderLists.dispose();
    this.renderer.setRenderTarget(null);
    this.live = this.kit = this.scene = null; this.#spots = []; this.#lit = [];
  }

  // ----- what the page tells -----
  show(state, { flows = [], moments = [], fast = false, finished = this.book } = {}) {
    const other = finished !== this.book; this.book = finished; const before = this.told;
    const instant = !before || other || before.state.past !== state.past || before.state.project.key !== state.project.key
      || (!moments.length && !sameScene(before.state, state));
    this.state = state; this.told = { state, flows, moments, fast, instant };
    if (!this.live) return; if (other) this.#make(this.def); else this.#tell(this.told);
  }
  #tell({ state, flows, moments, fast, instant }) {
    this.live.show(state, { work: state.work, flows, moments, past: state.past, fast, instant }); if (moments.length || instant) this.pace.wake(4);
    if (instant) this.kit.work = state.work;
  }
  setLook(look) {
    if (look === this.look) return; this.look = look; this.labels.look(look); if (!this.live) return;
    if (this.live.setLook) { this.kit.setLook(look); this.live.setLook(look); this.pace.wake(); } else this.#make(this.def);
  }
  point(id) { if (!this.kit) return; this.kit.hover = id; this.mouse = false; this.pace.wake(); }
  /** Light up finished tasks by their names, or none. */
  finished(ids) {
    this.lamps = ids?.length ? ids : null; this.#litSet = new Set(this.lamps ?? []); this.live?.finished?.(this.lamps); this.pace.wake(2);
  }

  // ----- where things are -----
  size() {
    const w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight, tall = w / h < 0.8,
      turned = this.live && tall !== this.tall;
    Object.assign(this, { w, h, tall, narrow: w < 640 }); this.labels.narrow(this.narrow); this.#resize(); this.#readWalls();
    if (turned) this.#make(this.def); this.pace.wake();
  }
  #resize() {
    const { w, h } = this, ratio = this.ratio = Math.min(1.5, devicePixelRatio || 1) * this.pace.quality, fov = (this.lens ?? LENS).fov;
    this.renderer.setPixelRatio(ratio); this.renderer.setSize(w, h, false); this.camera.fov = fov[this.tall ? 1 : 0]; this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.kit) { this.kit.tall = this.tall; this.kit.quality = this.pace.quality; } this.live?.size?.({ w, h, ratio, tall: this.tall });
  }
  /** The parts of the page that lie over the picture. Asked a few times a second, because panels open and close. */
  #readWalls() {
    const origin = this.canvas.getBoundingClientRect(), list = typeof this.wallsOf === 'function' ? this.wallsOf() : document.querySelectorAll(this.wallsOf);
    this.#walls = [...list].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 1
      && b.height > 1).map((b) => [b.left - origin.left - 6, b.top - origin.top - 6, b.right - origin.left + 6, b.bottom - origin.top + 6]);
    this.#free = freeArea(this.#walls, this.w, this.h);
  }
  /** What was just chosen must not lie behind the card that tells about it: then the eye goes there. */
  #uncover() {
    if (!this.fresh || this.pace.count < this.fresh) return; this.fresh = 0;
    const id = this.kit.chosen, s = this.#spots.find((x) => x.id === id) ?? this.#lit.find((x) => x.id === id);
    if (s && (this.rig.mode === 'home' || this.rig.mode === 'visit')
      && this.#walls.some(([l, t, r, b]) => s.hit.x > l && s.hit.x < r && s.hit.y > t && s.hit.y < b)) this.go(id);
  }
  /** Half the width and height of the picture at distance one: of all of it, or of what the page leaves free. */
  #view(free = false) {
    const ty = Math.tan(this.camera.fov * Math.PI / 360), f = this.#free ?? [0, 0, this.w, this.h];
    return free ? { tx: ty * (f[2] - f[0]) / this.h, ty: ty * (f[3] - f[1]) / this.h } : { tx: ty * this.w / this.h, ty };
  }
  #spotOf(x, y) { const f = this.#free; return [(x - (f[0] + f[2]) / 2) / this.w * 2, -(y - (f[1] + f[3]) / 2) / this.h * 2]; }

  /** World place → pixels, into out: { x, y, deep }; deep <= 0 is behind the eye. */
  #project(x, y, z, out) {
    const e = this.#matrix.elements, w = e[3] * x + e[7] * y + e[11] * z + e[15];
    out.x = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w * 0.5 + 0.5) * this.w; out.y = (0.5 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w * 0.5) * this.h;
    out.deep = w; return out;
  }
  #look() {
    const px = this.h / 2 / Math.tan(this.camera.fov * Math.PI / 360), live = this.live, o = {};
    this.#matrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse); this.px = px;
    this.#spots = this.live.things().map((t) => {
      const anchor = t.anchor ?? t.at ?? t.along[t.along.length >> 1]; this.#project(anchor.x, anchor.y, anchor.z, o);
      const s = { id: t.id, x: o.x, y: o.y, r: t.size * px / Math.max(0.1, o.deep), label: t.label, rank: t.rank, side: t.side, words: t.words };
      s.seen = o.deep > 0 && !t.hidden && !live.hides?.(anchor); s.hit = s;
      if (t.along && s.seen) { s.line = []; for (const p of t.along) { this.#project(p.x, p.y, p.z, o); if (o.deep > 0) s.line.push(o.x, o.y);
        } s.r = Math.max(3, s.r); }
      else if (t.anchor && t.at) { this.#project(t.at.x, t.at.y, t.at.z, o); s.hit = { ...s, x: o.x, y: o.y }; s.r = 4; }
      return s;
    });
    this.#lit = []; if (this.lamps && this.lamps.length <= 60) for (const id of this.lamps) { const s = this.#finishedSpot(id); if (s) this.#lit.push(s); }
    for (const id of [this.kit.hover, this.kit.chosen]) if (id && !this.#spots.some((s) => s.id === id)
      && !this.#lit.some((s) => s.id === id)) { const s = this.#finishedSpot(id); if (s) this.#lit.push(s); }
  }
  #finishedPlace(id) {
    const f = id.startsWith('task:') ? this.book?.get(id.slice(5)) : null, at = f && this.live.finishedAt?.(); if (!at || f.n > at.count) return null;
    const i = (f.n - 1) * 3; return at.places[i + 2] === undefined ? null : [at.places[i], at.places[i + 1], at.places[i + 2]];
  }
  #finishedSpot(id) {
    const p = this.#finishedPlace(id); if (!p) return null; const o = this.#project(...p, {}), seen = o.deep > 0 && !this.live.hides?.(this.#v.set(...p));
    const s = { id, x: o.x, y: o.y, r: Math.max(4, (this.live.finishedAt().size ?? 0.2) * this.px / Math.max(0.1, o.deep)), seen }; s.hit = s; return s;
  }

  // ----- the eye -----
  #home() { return this.#pose(this.live.view(null) ?? {}); }
  /** A pose of a world may name points it wants to hold instead of a distance: then the distance follows from the free part of the page. */
  #pose(v) { return v.holds ? fit(v, v.holds, this.#view(true), v.room) : v; }
  #goalOf(id) {
    const own = this.live.view(id); if (own) return this.#pose(own);
    const home = this.#home(), ids = id === 'done' ? this.book.list.map((f) => f.id) : id.startsWith('day:')
      ? this.book.days.find((d) => d.id === id)?.items.map((f) => f.id) : null;
    if (ids) { const at = ids.map((x) => this.#finishedPlace(x)).filter(Boolean); if (!at.length) return null;
      const p = fit({ ...home, at: at[0] }, at, this.#view(true), 1.25); p.dist = Math.max(p.dist, home.dist * 0.3); return p; }
    const t = this.live.things().find((x) => x.id === id), done = t ? null : this.#finishedPlace(id); if (!t && !done) return null;
    const p = t ? t.at ?? t.along[t.along.length >> 1] : null, { ty } = this.#view(true), size = t ? t.size : 0;
    return { ...home, at: t ? [p.x, p.y, p.z] : done, dist: clamp(size / (ty * 0.16), home.dist * 0.16, home.dist) };
  }
  go(id = null) {
    this.following = null; if (!this.live) return; if (id === null) return this.rig.goHome();
    if (kindOf(id) !== 'day' && id !== 'done') this.kit.chosen = id;
    if (this.#goalOf(id)) this.rig.fly(() => this.#goalOf(id), { seconds: 2.8 }); this.pace.wake(3.2);
  }
  follow(id = null) {
    if (id === null) return this.go(null); if (!this.live || !this.#goalOf(id)) return;
    this.following = id; this.rig.fly(() => this.#goalOf(id), { mode: 'follow', seconds: 2.6 });
  }
  /** The idle flight visits what is wrong, then the landing, some agents, and the finished work. */
  #stops() {
    const s = this.state; if (!s || s.past || this.kit.chosen || this.lamps) return [];
    const ids = [...s.alarms.map((a) => a.target), s.landing && !s.landing.failed.length ? 'landing' : null,
      ...s.agents.filter((a) => !a.stopped).slice(0, 4).map((a) => a.id), s.done.count > 100 ? 'done' : null];
    return [...new Set(ids)].filter((id) => id && this.#goalOf(id)).map((id) => ({ goal: () => this.#goalOf(id) }));
  }

  // ----- pointing -----
  #found(x, y, reach, most) {
    const spots = [...this.#spots.filter((s) => s.seen).map((s) => ({ ...s.hit, id: s.id, line: s.line })), ...this.#finishedNear(x, y, reach)];
    return around(spots, x, y, reach, most);
  }
  /** The finished tasks within reach of a point: thousands of places, looked through only when somebody points. */
  #finishedNear(x, y, reach) {
    const at = this.live.finishedAt?.(), out = [], o = {}; if (!at) return out; const n = Math.min(at.count, this.book.list.length, at.places.length / 3);
    for (let i = 0; i < n; i++) {
      this.#project(at.places[i * 3], at.places[i * 3 + 1], at.places[i * 3 + 2], o); if (o.deep <= 0) continue;
      const r = Math.max(2, (at.size ?? 0.2) * this.px / o.deep), far = Math.hypot(o.x - x, o.y - y) - r; if (far > reach) continue;
      if (this.live.hides?.(this.#v.fromArray(at.places, i * 3))) continue; out.push({ id: this.book.list[i].id, x: o.x, y: o.y, r });
    }
    return out;
  }
  #hit(s) { const words = this.#spots.find((x) => x.id === s?.id)?.words;
    return s ? { id: s.id, kind: kindOf(s.id), x: s.x, y: s.y, ...(words && { words }) } : null; }
  #hover(x, y) {
    if (!this.live) return; const s = x === null ? null : this.#found(x, y, 9, 1)[0] ?? null, id = s?.id ?? null; if (id === this.kit.hover) return;
    this.kit.hover = id; this.mouse = true; this.canvas.style.cursor = id ? 'pointer' : ''; this.on.point?.(this.#hit(s));
  }
  #tap(x, y, touch, twice) {
    if (!this.live) return; const list = this.#found(x, y, touch ? 26 : 9, 12), s = list[0] ?? null; this.#near = { list: list.map((l) => l.id), i: 0 };
    if (twice && s) return kindOf(s.id) === 'agent' ? this.follow(s.id) : this.go(s.id);
    this.on.choose?.(this.#hit(s));
  }
  /** Mark a thing as chosen. A tap only tells the page, which answers with this. */
  choose(id) { if (this.kit) { this.kit.chosen = id; if (id !== this.kit.hover) this.kit.hover = null; this.live.touched?.(id);
    this.fresh = id ? this.pace.count + 14 : 0; this.pace.wake(1.5); } }
  /** The next or the last one of the things around the finger. */
  next(step = 1) {
    const n = this.#near; if (!n?.list.length) return null; n.i = (n.i + step + n.list.length) % n.list.length;
    const id = n.list[n.i], s = [...this.#spots, ...this.#lit].find((x) => x.id === id) ?? this.#finishedSpot(id);
    return s ? { ...this.#hit(s), i: n.i, of: n.list.length } : null;
  }

  // ----- the clock -----
  #loop = (ms) => {
    this.#raf = requestAnimationFrame(this.#loop); if (!this.live || !this.told || document.hidden) return;
    const dt = this.pace.next(ms, this.rig.stir > 0.02 || this.pointer.busy); if (!dt) return;
    if (this.pace.changed) this.#resize(); if (this.pace.count % 12 === 0) { this.#readWalls(); this.#uncover(); }
    this.#draw(dt);
  };
  #draw(dt) {
    const { renderer: r, camera, kit, live, w, h } = this, told = this.told; r.info.reset();
    this.rig.frame(dt, camera, { w, h, free: this.#free });
    kit.tick(dt, { px: h * this.ratio / 2 / Math.tan(camera.fov * Math.PI / 360), work: told.state.work, pace: told.fast ? 2.6 : 1 });
    live.frame(dt, kit.t); kit.flush(); if (live.draw) live.draw(r); else r.render(this.scene, camera);
    this.#look(); this.#label(dt); r.setRenderTarget(null); this.overlay.draw(r, w, h);
  }
  /** Under the mouse the page itself says what a thing is, so the thing gets no label of its own for that. */
  #label(dt) {
    const { kit, state, w, h, narrow } = this, light = this.look === 'light', all = [...this.#spots, ...this.#lit];
    const items = labelItems(all, { state, flows: this.told.flows, finished: this.book },
      { hover: this.mouse ? null : kit.hover, chosen: kit.chosen, follow: this.following, lit: this.#litSet }, { narrow, fast: this.told.fast });
    const f = [8, 8, w - 8, h - 8], inside = (i) => i.x > -i.r && i.y > -i.r && i.x < w + i.r && i.y < h + i.r;
    for (const i of items) { i.r = Math.min(i.r, i.style === 'big' ? 170 : 70);
      if (i.must && !inside(i)) { i.x = clamp(i.x, 24, w - 24); i.y = clamp(i.y, 24, h - 24); i.r = 0; } }
    const things = all.filter((s) => s.seen && !s.line && s.r < 90 && s.x > 0 && s.x < w && s.y > 0 && s.y < h).slice(0,
      80).map((s) => [s.x, s.y, s.r, s.id]);
    this.labels.frame(dt, items.filter(inside),
      { walls: this.#walls, frame: f, things, most: narrow ? 9 : roomFor(w, h), reach: narrow ? 80 : 120, quiet: this.rig.stir > 1.2 || this.live.quiet });
    const seen = kit.ink.seen, tone = { plain: rgb(light ? seen.violet : seen.pale), bad: rgb(seen.red), wait: rgb(seen.amber) };
    this.labels.leads(this.overlay, tone);
    for (const id of new Set([kit.hover, kit.chosen])) {
      const s = id && all.find((x) => x.id === id); if (!s?.seen || s.line || s.hit.r > 150) continue;
      this.overlay.ring(s.hit.x, s.hit.y, clamp(s.hit.r + 5, 9, 155), tone.plain, id === kit.chosen ? 0.95 : 0.7, id === kit.chosen ? 2 : 1.4);
    }
  }
  /** Numbers for looks and tests. */
  info() {
    const { render, memory, programs } = this.renderer.info;
    return { world: this.def?.id, fps: Math.round(this.pace.fps), quality: this.pace.quality, ratio: this.ratio, calls: render.calls,
      triangles: render.triangles, geometries: memory.geometries, textures: memory.textures,
      programs: programs?.length, labels: this.labels.standing(), things: this.#spots.length, mode: this.rig.mode };
  }
  /** Where a thing stands on the screen right now, for looks and tests. */
  where(id) { const s = [...this.#spots, ...this.#lit].find((x) => x.id === id) ?? (this.live && this.#finishedSpot(id));
    return s ? { x: Math.round(s.hit.x), y: Math.round(s.hit.y), r: Math.round(s.hit.r), seen: s.seen } : null; }
  dispose() {
    cancelAnimationFrame(this.#raf); this.sizes.disconnect(); this.pointer.dispose(); this.#clear(); this.overlay.dispose(); this.labels.dispose();
    this.canvas.removeEventListener('webglcontextlost', this.#lost); this.renderer.dispose();
  }
}
const rgb = (c) => [c.r, c.g, c.b];
