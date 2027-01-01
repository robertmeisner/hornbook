// stage.js: the one stage for all worlds. It owns the canvas, the clock, the eye, the labels and the pointer; a world only draws.
// WORLD.md says how a page talks to it and what a world is. Whatever a world does wrong ends in #fail: the page is told and the picture goes back.
// The page may be the one that shows it, or the inner side of a frame (frame.js), which hands on what the page around it says.
import * as THREE from 'three';
import { Act } from './act.js';
import { fit, freeArea } from './camera-pose.js';
import { Rig } from './camera.js';
import { Echo } from './echo.js';
import { finishedWork } from './finished.js';
import { clamp } from './kit/ease.js';
import { kindOf, labelItems, roomFor } from './label-items.js';
import { Labels } from './labels.js';
import { Overlay } from './overlay.js';
import { Pointer, Taps } from './pointer.js';
import { kinFirst } from './pointing.js';
import { sameScene } from './same-scene.js';
import { Spots } from './spots.js';
import { Pace } from './stage-pace.js';
import { wallsOver } from './walls.js';
export { hasWebGL } from './webgl.js';

const FADE = 220;                                                   // milliseconds between two worlds
const EDGE = 6;                                                     // pixels labels keep away from a part of the page
const NAMED = 6;                                                    // more finished tasks that are lit shine without a label each
const CLOSE = 0.55;                                                 // nearer than this share of the way from home to the picture, the eye is close
const wait = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
const rgb = (c) => [c.r, c.g, c.b];
const fault = ({ id, name }, error) => ({ id, name, reason: String(error?.message || error) });

/** The graphics card as the browser names it; a browser that hides it names itself or nothing. */
function cardOf(gl) { const more = gl.getExtension('WEBGL_debug_renderer_info'); return String(gl.getParameter(more ? more.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ''); }

export const makeStage = (options) => new Stage(options);

export class Stage {
  #canvas; #card; #worlds; #on; #look; #still; #book; #wallsOf; #renderer; #overlay = new Overlay(); #labels; #pace; #rig; #pointer; #sizes;
  #raf = 0; #gone = false; #turn = 0;                               // turn: the last call of world() counts
  #act = null; #before = null;                                      // the world on show, and what the one shown before it exports
  #told = null; #echo = new Echo(); #lamps = null; #lit = new Set(); #following = null; #mouse = false; #homeDist = 1; #busy = 0; #drawn = 0;
  #fresh = 0; #lent = false;                                        // the picture at which a chosen thing must be seen; the eye went there by itself
  #w = 1; #h = 1; #tall = false; #narrow = false; #ratio = 1; #walls = []; #free = null; #spots = new Spots(); #taps = new Taps(); #near = null;

  constructor({ canvas, labels, worlds, look = 'dark', still = false, calm = false, walls = '[data-wall]', finished = finishedWork([]), on = {} }) {
    this.#canvas = canvas; this.#worlds = worlds; this.#on = on; this.#look = look; this.#still = still; this.#book = finished; this.#wallsOf = walls;
    this.#renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
    this.#renderer.info.autoReset = false; this.#card = cardOf(this.#renderer.getContext()); this.#labels = new Labels(labels, still); this.#labels.look(look); this.#pace = new Pace(still);
    this.#rig = new Rig({ still, calm, onTaken: () => { this.#following = null; on.taken?.(); } });
    this.#pointer = new Pointer(canvas, {
      move: (x, y) => this.#hover(x, y), leave: () => this.#hover(null), tap: (x, y, touch, time) => this.#tap(x, y, touch, time),
      turn: (dx, dy) => this.#rig.turn(dx, dy), slide: (dx, dy) => this.#rig.slide(dx / this.#w, dy / this.#h, this.#view()),
      zoom: (by, x, y) => this.#rig.zoom(by, ...this.#spotOf(x, y), this.#view()), wake: () => { this.#rig.attend(); this.#pace.wake(); } });
    canvas.style.transition = `opacity ${still ? 0 : FADE}ms`; canvas.addEventListener('webglcontextlost', this.#lost); this.#size();
    this.#sizes = new ResizeObserver(() => this.#safe(() => this.#size())); this.#sizes.observe(canvas); this.#raf = requestAnimationFrame(this.#loop);
  }
  #lost = (e) => { e.preventDefault(); this.#on.lost?.(); };
  /** The world on show: { id, name, about, legend }, or null. */
  get current() { return this.#act?.def ?? null; }
  /** Is there a world that has been told something? Before that nothing is asked of it. */
  get #shown() { return Boolean(this.#act && this.#told); }

  // ----- worlds -----
  /**
   * Puts a world on the stage by its id and answers with the world that then is on show, null when there is none. It is made ready beside the
   * last one, which plays on until then. A world that cannot be loaded or made is told by on.failed, and the one before stays or comes back. Only an
   * id that nobody handed in is refused.
   */
  async world(id) {
    const turn = ++this.#turn, entry = this.#worlds.find((w) => w.id === id); this.#open();       // a change it cuts short may have closed it
    if (!entry) throw new Error(`no world called ${id}`);
    let act = null;
    try {
      const file = (await entry.load()).default; if (turn !== this.#turn) return this.current;
      if (typeof file?.create !== 'function') throw new Error('its file exports no world with create()');
      const def = { ...file, id, name: entry.name, about: entry.about }; act = this.#prepare(def);
      if (this.#act) { await this.#warm(); if (turn === this.#turn) { this.#canvas.style.opacity = 0; await wait(this.#still ? 0 : FADE); } }
      if (turn !== this.#turn) { act.dispose(); this.#act?.wear(); return this.current; }
      if (act.look !== this.#look || act.tall !== this.#tall || act.book !== this.#book) { act.dispose(); act = this.#prepare(def); }     // changed meanwhile
    } catch (error) {
      if (turn !== this.#turn) return this.current;
      console.error(error); this.#open(); this.#on.failed?.(fault(entry, error)); this.#on.world?.(this.current?.id ?? null); return this.current;
    }
    if (this.#safe(() => this.#enter(act))) { this.#open(); this.#on.world?.(id); }
    return this.current;
  }
  #open() { this.#canvas.style.opacity = this.#act ? 1 : 0; }

  /** An act that nobody sees yet: it knows what is going on, and its programs are on their way to the graphics card. */
  #prepare(def) {
    try {
      let act = null; const heard = (name) => { if (act && act === this.#act) this.#on.sound?.(name); };        // only the world on show is heard
      act = new Act(def, this.#renderer, { look: this.#look, still: this.#still, tall: this.#tall, finished: this.#book }, heard);
      try {
        act.size({ w: this.#w, h: this.#h, ratio: this.#ratio, quality: this.#pace.quality });
        if (this.#told) act.tell({ ...this.#told, moments: [], instant: true }); act.warm(); return act;
      } catch (error) { act.dispose(); throw error; }
    } finally { this.#act?.wear(); }
  }
  /** Until the graphics card has all programs. */
  async #warm() { while (!this.#gone && this.#renderer.info.programs.some((p) => !p.isReady())) await wait(10); }
  #enter(act) {
    const last = this.#act, { live, kit } = act; if (last && last.def.id !== act.def.id) this.#before = last.def;
    if (last?.def === act.def) kit.chosen = last.kit.chosen;        // the same world made anew, for another look or shape of the window
    this.#act = act; last?.dispose(); act.wear(); this.#labels.clear(); this.#pace.wake(3); this.#following = null; this.#lent = false;
    this.#spots.clear(); Object.assign(this.#spots, { live, book: this.#book });       // so the eye finds finished work before the first picture
    act.size({ w: this.#w, h: this.#h, ratio: this.#ratio, quality: this.#pace.quality });
    this.#rig.use({ home: () => this.#home(), stops: () => this.#stops(),
      limits: live.limits, guard: (pose) => live.guard?.(pose), breathe: live.breathe });
    if (this.#told) this.#tell({ ...this.#told, moments: [], instant: true });
  }
  #again() { this.#enter(this.#prepare(this.#act.def)); }
  #leave() { this.#act?.dispose(); this.#act = null; this.#spots.clear(); }

  // ----- when a world breaks -----
  /** Everything that calls the world goes through here, once and from outside. Answers whether it went well. */
  #safe(work) { if (this.#gone) return false; try { work(); return true; } catch (error) { this.#fail(error); return false; } }
  /** Back to the world shown before, told all it needs. When that one fails too, the picture stays empty. */
  #fail(error) {
    const faults = []; let { def } = this.#act;
    for (let why = error; why;) {
      console.error(why); faults.push(fault(def, why)); why = null; this.#leave(); def = this.#before; this.#before = null;
      if (def) try { this.#enter(this.#prepare(def)); } catch (next) { why = next || new Error('no reason'); }
    }
    if (!this.#act) { this.#renderer.setClearColor(0, 0); this.#renderer.clear(); this.#labels.clear(); }
    this.#open(); for (const f of faults) this.#on.failed?.(f); this.#on.world?.(this.current?.id ?? null);
  }

  // ----- what the page tells -----
  show(state, { flows = [], since = null, moments = [], fast = false, finished = this.#book } = {}) {
    const other = finished !== this.#book, before = this.#told; this.#book = finished;
    const instant = !before || other || before.state.past !== state.past || before.state.project.key !== state.project.key
      || (!moments.length && !sameScene(before.state, state));
    this.#told = { state, flows, since, moments: this.#echo.number(moments, performance.now() / 1000), fast, instant };
    if (this.#act) this.#safe(() => { if (other) this.#again(); else this.#tell(this.#told); });
  }
  #tell(told) {
    this.#act.tell(told); if (told.moments.length || told.instant) this.#pace.wake(4);
    // Let an unattended viewer see a landing succeed, even in the middle of a visit elsewhere.
    if (!told.fast && !told.instant && !this.#rig.calm && !this.#pointer.busy && !this.#act.kit.chosen && !this.#lamps
      && ['home', 'visit'].includes(this.#rig.mode) && told.moments.some((m) => m.kind === 'landed')) this.#rig.goHome(1.6);
    if (told.instant && this.#lamps) this.#act.live.finished?.(this.#lamps);
  }
  setLook(look) {
    if (look === this.#look) return; this.#look = look; this.#labels.look(look); if (!this.#act) return;
    this.#safe(() => {
      const { live, kit } = this.#act; if (!live.setLook) { this.#again(); return; }
      kit.setLook(look); live.setLook(look); this.#act.look = look; this.#pace.wake();
    });
  }
  /** The page points at a thing, for example from its list. */
  point(id = null) { if (!this.#act) return; this.#act.kit.hover = id; this.#mouse = false; this.#pace.wake(); }
  /** Light up finished tasks by their names, or none. */
  finished(ids = null) {
    this.#lamps = ids?.length ? ids : null; this.#lit = new Set(this.#lamps ?? []); this.#pace.wake(2);
    if (this.#shown) this.#safe(() => this.#act.live.finished?.(this.#lamps));
  }

  // ----- the size of the picture and what the page lays over it -----
  #size() {
    const w = this.#canvas.clientWidth || innerWidth, h = this.#canvas.clientHeight || innerHeight, tall = w / h < 0.8, turned = tall !== this.#tall;
    this.#w = w; this.#h = h; this.#tall = tall; this.#narrow = w < 640; this.#labels.narrow(this.#narrow); this.#readWalls(); this.#pace.wake();
    if (turned && this.#act) { this.#ratios(); this.#again(); } else this.#resize();
  }
  #ratios() {
    this.#ratio = Math.min(1.5, devicePixelRatio || 1) * this.#pace.quality;
    this.#renderer.setPixelRatio(this.#ratio); this.#renderer.setSize(this.#w, this.#h, false);
  }
  #resize() { this.#ratios(); this.#act?.size({ w: this.#w, h: this.#h, ratio: this.#ratio, quality: this.#pace.quality }); }
  /** The parts of the page that lie over the picture. Asked a few times a second, because panels open and close. */
  #readWalls() {
    this.#walls = wallsOver(this.#wallsOf, this.#canvas.getBoundingClientRect()).map((b) => [b.left - EDGE, b.top - EDGE, b.right + EDGE, b.bottom + EDGE]);
    this.#free = freeArea(this.#walls, this.#w, this.#h);
  }
  /** Half the width and height of the picture at distance one: of all of it, or of what the page leaves free. */
  #view(free = false) {
    const ty = Math.tan((this.#act?.fov ?? 38) * Math.PI / 360), f = this.#free;
    return free ? { tx: ty * (f[2] - f[0]) / this.#h, ty: ty * (f[3] - f[1]) / this.#h } : { tx: ty * this.#w / this.#h, ty };
  }
  #spotOf(x, y) { const f = this.#free; return [(x - (f[0] + f[2]) / 2) / this.#w * 2, -(y - (f[1] + f[3]) / 2) / this.#h * 2]; }

  // ----- the eye -----
  #home() { return this.#pose(this.#act.live.view(null) ?? {}); }
  /** A pose of a world may name points it wants to hold instead of a distance: then the distance follows from the free part of the page. */
  #pose(v) { return v.holds ? fit(v, v.holds, this.#view(true), v.room) : v; }
  #goalOf(id) {
    const { live } = this.#act, own = live.view(id); if (own) return this.#pose(own);
    const home = this.#home(), { list, days } = this.#book, items = id === 'done' ? list : id.startsWith('day:') ? days.find((d) => d.id === id)?.items : null;
    if (items) {
      const at = items.map((f) => this.#spots.finishedPlace(f.id)).filter(Boolean); if (!at.length) return null;
      const p = fit({ ...home, at: at[0] }, at, this.#view(true), 1.25); p.dist = Math.max(p.dist, home.dist * 0.3); return p;
    }
    const t = live.things().find((x) => x.id === id), p = t && (t.at ?? t.along[t.along.length >> 1]), at = p ? [p.x, p.y, p.z] : this.#spots.finishedPlace(id);
    return at && { ...home, at, dist: clamp((t?.size ?? 0) / (this.#view(true).ty * 0.16), home.dist * 0.16, home.dist) };
  }
  /** Fly to a thing, a day or 'done' (all finished work), or home. */
  go(id = null) { if (this.#shown) this.#safe(() => this.#go(id)); }
  #go(id) {
    this.#following = null; this.#lent = false; this.#pace.wake(3.2); if (id === null) return this.#rig.goHome();
    if (kindOf(id) !== 'day' && id !== 'done') this.#act.kit.chosen = id;
    if (this.#goalOf(id)) this.#rig.fly(() => this.#goalOf(id), { seconds: 2.8 });
  }
  /** Stay with a thing that moves, or go home. */
  follow(id = null) {
    if (this.#shown) this.#safe(() => {
      if (id === null) return this.#go(null); if (!this.#goalOf(id)) return;
      this.#following = id; this.#lent = false; this.#rig.fly(() => this.#goalOf(id), { mode: 'follow', seconds: 2.6 }); this.#pace.wake(3);
    });
  }
  /** The idle flight visits what is wrong, then the landing, some agents, and the finished work. */
  #stops() {
    const s = this.#told?.state; if (!s || s.past || this.#act.kit.chosen || this.#lamps) return [];
    const ids = [...s.alarms.map((a) => a.target), s.landing && !s.landing.failed.length ? 'landing' : null,
      ...s.agents.filter((a) => !a.stopped).slice(0, 4).map((a) => a.id), s.done.count > 100 ? 'done' : null];
    return [...new Set(ids)].filter((id) => id && this.#goalOf(id)).map((id) => ({ goal: () => this.#goalOf(id) }));
  }
  /**
   * What was just chosen must not lie behind the card that tells about it: then the eye goes there. On a phone the card takes half of the page, so there
   * the eye always goes, and goes home when nothing is chosen any more. An eye that went by itself goes on to the next thing, also from halfway.
   */
  #uncover() {
    if (!this.#fresh || this.#pace.count < this.#fresh) return; this.#fresh = 0;
    const id = this.#act.kit.chosen, s = id && this.#spots.get(id), { mode } = this.#rig;
    if (!s || (mode !== 'home' && mode !== 'visit' && !(this.#lent && mode === 'go'))) return;
    const { x, y } = s.hit; if (this.#narrow || this.#walls.some(([l, t, r, b]) => x > l && x < r && y > t && y < b)) { this.#go(id); this.#lent = true; }
  }

  // ----- pointing -----
  #hit(s) { const words = s && this.#spots.all.find((x) => x.id === s.id)?.words;
    return s ? { id: s.id, kind: kindOf(s.id), x: s.x, y: s.y, ...(words && { words }) } : null; }
  /** The things at a point of the picture, the best first. Who touches a label means its thing. */
  #found(x, y, reach, most, touch = false) {
    const id = this.#labels.at(x, y); return this.#spots.under(x, y, { reach, most, touch, label: id && { id, x, y } });
  }
  #hover(x, y) {
    if (!this.#shown) return; let s = null; if (x !== null && !this.#safe(() => { [s = null] = this.#found(x, y, 9, 1); })) return;
    const { kit } = this.#act, id = s?.id ?? null; if (id === kit.hover) return;
    kit.hover = id; this.#mouse = true; this.#canvas.style.cursor = id ? 'pointer' : '';
    this.#on.point?.(this.#hit(s?.line ? { ...s, x, y } : s));      // the words about a long thing stand where one points
  }
  #tap(x, y, touch, time) {
    if (!this.#shown) return; let list; if (!this.#safe(() => { list = this.#found(x, y, touch ? 26 : 9, 12, touch); })) return;
    const s = list[0] ?? null, { state } = this.#told, place = (id) => [...state.agents, ...state.tasks].find((t) => t.id === id)?.station ?? null;
    this.#near = { list: kinFirst(list.map((l) => l.id), place), i: 0 }; const twice = this.#taps.twice(s?.id ?? null, time), kind = s && kindOf(s.id);
    if (twice && kind !== 'stops') return kind === 'agent' ? this.follow(s.id) : this.go(s.id);
    this.#on.choose?.(this.#hit(s));
  }
  /** Mark a thing as chosen, or nothing. A tap only tells the page, which answers with this. */
  choose(id = null) {
    if (!this.#shown) return; const { kit, live } = this.#act; kit.chosen = id; if (id !== kit.hover) kit.hover = null;
    this.#fresh = id ? this.#pace.count + 14 : 0; this.#pace.wake(1.5); this.#safe(() => live.touched?.(id)); if (!id && this.#lent) this.go(null);
  }
  /** The next or the last one of the things around the finger. */
  next(step = 1) {
    const n = this.#near; if (!n?.list.length) return null; n.i = (n.i + step + n.list.length) % n.list.length;
    let s = null; this.#safe(() => { s = this.#spots.get(n.list[n.i]); }); return s && { ...this.#hit(s), i: n.i, of: n.list.length };
  }

  // ----- the clock -----
  #loop = (ms) => {
    this.#raf = requestAnimationFrame(this.#loop); if (!this.#shown) return;
    const dt = this.#pace.next(ms, { moving: this.#rig.stir > 0.02 || this.#pointer.busy, hidden: document.hidden }); if (!dt) return;
    const start = performance.now();
    this.#safe(() => {
      if (this.#pace.changed) this.#resize();
      if (this.#pace.count % 12 === 0) { this.#readWalls(); this.#homeDist = this.#home().dist ?? this.#homeDist; this.#uncover(); }
      this.#draw(dt);
    });
    this.#busy += (Math.min(1, (performance.now() - start) / (dt * 1000)) - this.#busy) * 0.05;
  };
  #draw(dt) {
    const r = this.#renderer, act = this.#act, told = this.#told, w = this.#w, h = this.#h; r.info.reset();
    if (this.#pointer.busy || act.kit.chosen || this.#lamps) this.#rig.attend();
    this.#rig.frame(dt, act.camera, { w, h, free: this.#free });
    act.frame(dt, { px: h * this.#ratio / 2 / Math.tan(act.camera.fov * Math.PI / 360), work: told.state.work, pace: told.fast ? 2.6 : 1 });
    if (r.info.render.calls) this.#drawn++;
    const { hover, chosen } = act.kit, names = new Set([...(this.#lamps?.length <= NAMED ? this.#lamps : []), hover, chosen].filter(Boolean));
    this.#spots.read({ act, book: this.#book, w, h, names }); this.#label(dt); r.setRenderTarget(null); this.#overlay.draw(r, w, h);
  }
  /** Under the mouse the page itself says what a thing is, so the thing gets no label of its own for that. */
  #label(dt) {
    const { kit, live } = this.#act, w = this.#w, h = this.#h, narrow = this.#narrow, { state, flows, fast } = this.#told, spots = this.#spots;
    const items = labelItems([...spots.all, ...spots.lit], { state, flows, finished: this.#book },
      { hover: this.#mouse ? null : kit.hover, chosen: kit.chosen, follow: this.#following, lit: this.#lit, looking: Boolean(this.#lamps) },
      { narrow, fast, close: this.#rig.now.dist < this.#homeDist * CLOSE });
    const inside = (i) => i.x > -i.r && i.y > -i.r && i.x < w + i.r && i.y < h + i.r;
    for (const i of items) { i.r = Math.min(i.r, i.style === 'big' ? 170 : 70);
      if (i.must && !inside(i)) { i.x = clamp(i.x, 24, w - 24); i.y = clamp(i.y, 24, h - 24); i.r = 0; } }
    // a thing behind a panel or a card has no label, nor an agent half behind it: beside the panel it would name somebody else
    const covered = (i) => !i.must && this.#walls.some(([l, t, r, b]) => {
      const half = i.id.startsWith('agent:') ? i.r : 0; return i.x > l - half && i.x < r + half && i.y > t && i.y < b; });
    this.#labels.frame(dt, items.filter((i) => inside(i) && !covered(i)), { walls: this.#walls, frame: [8, 8, w - 8, h - 8], things: spots.obstacles(),
      most: narrow ? 9 : roomFor(w, h), reach: narrow ? 80 : 120, quiet: this.#rig.stir > 1.2 || live.quiet, moves: this.#rig.stir > 0.06 });
    const { seen } = kit.ink, tone = { plain: rgb(this.#look === 'light' ? seen.violet : seen.pale), bad: rgb(seen.red), wait: rgb(seen.amber) };
    this.#labels.leads(this.#overlay, tone);
    for (const id of new Set([kit.hover, kit.chosen])) {
      const s = id && [...spots.all, ...spots.lit].find((x) => x.id === id), strong = id === kit.chosen; if (!s?.seen || s.line || s.hit.r > 150) continue;
      this.#overlay.ring(s.hit.x, s.hit.y, clamp(s.hit.r + 5, 9, 155), tone.plain, strong ? 0.95 : 0.7, strong ? 2 : 1.4);
    }
  }

  // ----- for looks and tests -----
  info() {
    const { render, memory, programs } = this.#renderer.info;
    return { world: this.current?.id ?? null, card: this.#card, fps: Math.round(this.#pace.fps), busy: Math.round(this.#busy * 100), quality: this.#pace.quality,
      ratio: this.#ratio, pictures: this.#pace.count, drawn: this.#drawn, calls: render.calls, triangles: render.triangles, geometries: memory.geometries,
      textures: memory.textures, programs: programs?.length ?? 0, labels: this.#labels.standing(), things: this.#spots.all.length, mode: this.#rig.mode };
  }
  /** Where a thing stands on the screen right now: { x, y, r, seen }, or null. */
  where(id) {
    let s = null; if (this.#shown) this.#safe(() => { s = this.#spots.get(id); });
    return s && { x: Math.round(s.hit.x), y: Math.round(s.hit.y), r: Math.round(s.hit.r), seen: s.seen };
  }
  dispose() {
    this.#gone = true; this.#turn++; cancelAnimationFrame(this.#raf); this.#sizes.disconnect(); this.#pointer.dispose(); this.#leave(); this.#before = null;
    this.#overlay.dispose(); this.#labels.dispose(); this.#canvas.removeEventListener('webglcontextlost', this.#lost); this.#renderer.dispose();
  }
}
