// index.js: First Light. Work comes in as white light, passes the lenses of the stations, lands in the prism and leaves it as stars.
import * as THREE from 'three';
import { near } from '../../stage/kit/ease.js';
import { LeftOut } from '../../stage/kit/left-out.js';
import { Arm } from './arm.js';
import { Crew } from './crew.js';
import { Heart } from './heart.js';
import { DIAL, SHELL } from './light.js';
import { Others } from './others.js';
import { CROWN, EXIT_NAME, TALL_AZ, WAYS, goesBack, landingLine, lightOf, onArm, onLight, ringBody, wayPoints } from './places.js';
import { River } from './river.js';
import { Sky } from './sky.js';
import { Veil } from './veil.js';
import { Waits } from './waits.js';

const SOME = 6, LINKS = 140, ROUND = [1, 10, 100], MILESTONE = 500, STARS_VIEW = { at: [0, 8, -22], az: 0.35, el: 0.42 };
const v = (p) => new THREE.Vector3(...p);

class FirstLight {
  constructor({ renderer, camera, kit, finished, tall }) {
    Object.assign(this, { kit, camera, book: finished, tall, dim: { value: 1 }, state: null, chain: [], many: false });
    this.light = lightOf(tall); this.sky = new Sky(kit, renderer);
    this.heart = new Heart(kit, { sky: this.sky.texture, dim: this.dim, turn: tall ? 0.16 : 0.3 });
    this.ways = {}; this.crew = new Crew(kit, { light: this.light, heart: this.heart, dim: this.dim, sky: this.sky.texture, ways: this.ways, tall,
      starOf: (key) => this.#starOf(key) });
    this.waits = new Waits(kit, { gems: this.crew.gems, tall }); this.others = new Others(kit, { dim: this.dim, sky: this.sky.texture, tall }); this.#lay(WAYS);
    this.veil = new Veil(kit); this.seeks = false;
    this.river = new River(kit, { light: this.light, dim: this.dim });
    this.shell = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), kit.light(SHELL, { uLife: { value: 0 } }, { side: THREE.DoubleSide }));
    this.shell.visible = false; this.shell.renderOrder = 8; this.shell.frustumCulled = false; kit.scene.add(this.shell); this.born = -99;
    this.dial = kit.pool(kit.own(new THREE.PlaneGeometry(1, 1)), { aPos: 4, aCol: 4, aArg: 4 }, 2, kit.light(DIAL), { order: 7 });
    this.fixed = [{ id: 'landing', along: landingLine().map(v), size: 2.8, body: ringBody() },
      { id: 'station:landing', at: v([0, 0, 0]), size: 4.4, label: false },
      { id: 'station:version', at: v(CROWN), size: 1.5, label: false },
      { id: 'station:accept', at: v(onArm(0.075, 0, 1)), size: 1.8, side: 'below', anchor: tall ? v(EXIT_NAME) : undefined },
      { id: 'station:done', at: v(tall ? onArm(0.2, -0.7, 0) : onArm(0.16, 0, 0)), size: 3, side: 'above' }];   // clear of the page's buttons
    this.star = { id: '', at: this.fixed[2].at, size: 1.45, label: !tall, side: 'right' };          // the active version by its number
    this.kept = { id: 'extra:milestone', at: v(tall ? onArm(0.062, 1.55, 1) : onArm(0.085, 1.05, 1)), size: 0.95, label: false };
    this.entry = v(onLight(0, this.light));
    this.since = { id: 'extra:since', at: v(onLight(this.light.at[0] + 6, this.light)), size: 0.9, label: true, side: 'above' };
    this.crowd = new LeftOut(kit, v(onLight(this.light.at[0] + 6, this.light)), 'There are more than the lenses and the prism can hold');
  }
  /** The lines of the ways. One that nobody expected is laid when somebody takes it; its line goes with the next that is laid. */
  #lay(names) {
    for (const w of names) this.ways[w] ??= this.kit.path(wayPoints(...w.split('>'), this.light));
    if (this.streams) for (const x of [this.streams.root, this.streams.root.material]) this.kit.drop(x);
    this.streams = this.kit.streams(Object.fromEntries(names.map((w) => [w, this.ways[w]])), { width: 0.115, base: 0.1, colour: (w) => this.#tone(w) });
  }
  /** Lights on the way have the colour of the work that is next; a way back is amber. */
  #tone(way) { const { ink } = this.kit, [from, to] = way.split('>'); return goesBack(from, to) ? ink.amber : to === 'version' ? ink.gold : ink.station(to); }
  #starOf(key) { const f = this.book.get(key); return f && this.arm && f.n <= this.arm.room ? this.arm.star(f.n - 1, {}) : null; }

  // ----- what is told -----
  show(state, { flows, since, moments, past, fast, instant }) {
    this.state = state; if (!this.arm) this.#build(state); if (this.arm.count(state.done.count) && (instant || !fast)) this.sky.old = true;
    this.arm.uniforms.uHot.value = past ? 1 : 0.45;
    this.heart.set(state.landing, instant); this.crew.show(state, instant);
    this.star.id = `version:${state.project.release}`;
    this.waits.set(state.project.needsYou); this.veil.show(state, { moments, gems: this.waits.holds() });
    this.others.show(state.others, instant); this.#flows(flows, since, instant); for (const m of moments) this.#play(m);
  }
  /** What went along the ways in the last hour. since: nobody wrote down what went before it; that is told, for a dark way looks untaken. */
  #flows(flows, since, instant) {
    const names = flows.map((f) => f.id.slice(4)), taken = new Set(names);
    if (names.some((w) => !this.streams.names.includes(w))) this.#lay([...new Set([...names, ...WAYS])]);
    for (const w of this.streams.things()) w.hidden = !taken.has(w.id.slice(4)) && !USUAL.has(w.id);    // nobody means a way back that nobody took
    this.streams.set(flows, instant); this.river.set(flows, instant); const n = since === null ? 0 : Math.max(0, Math.round((this.state.time - since) / 60000));
    this.since.words = since === null ? null : { head: `Ways of ${n} ${n === 1 ? 'minute' : 'minutes'}`, text: 'before that is not known' };
  }
  /** shortcut: the arm has room for 300 tasks that are finished while one watches; the page makes the world anew long before that. */
  #build(state) { this.arm = new Arm(this.kit, { list: this.book.list, count: state.done.count, dim: this.dim, dust: this.kit.tall ? 9 : 13 }); }

  /** Each event at its place. */
  #play(m) {
    const { kit, heart } = this, { ink, lights } = kit, at = this.#at(m.target), shines = m.nth === 1;
    if (m.kind === 'move' || m.kind === 'new') this.crew.arrive(m.to);
    else if (m.kind === 'done') { const s = this.#starOf(m.task); if (s) lights.stamp(s, 2.6, ink.pale, shines ? 'burst' : 'ring', 1.6); }
    else if (m.kind === 'agent-start' && at && shines && !kit.still) kit.sparks.fly({ x: at.x - 9, y: at.y + 9, z: at.z + 14 }, at, ink.pale,
      { seconds: 1.1, size: 0.6 });
    else if (m.kind === 'agent-step' && at) lights.stamp(at, 2.4, ink.pale);
    else if (m.kind === 'agent-end' && at) lights.stamp(at, 2.4, ink.mint);
    else if (m.kind === 'agent-stop' && at) { lights.stamp(at, shines ? 9 : 4, ink.red, 'ring', 2);
      if (kit.pace === 1 && shines) lights.stamp(at, 6, ink.red, 'burst', 1.6); }                                    // in the replay many can stop at once
    else if (m.kind === 'landing' || m.kind === 'landing-step') { heart.play('step'); lights.stamp(this.entry, 5, ink.pale); }
    else if (m.kind === 'landed') { heart.play('landed'); lights.stamp(O, 30, ink.mint, 'ring', 1.8);
      lights.stamp({ x: 0, y: 0.5, z: 5 }, 11, ink.pale, 'burst'); }
    else if (m.kind === 'dropped') { heart.play('dropped'); lights.stamp(O, 24, ink.red, 'ring', 1.6); }
    else if (m.kind === 'test-failed') lights.stamp(O, 26, ink.red, 'burst', 1.6);
    else if (m.kind === 'needs') lights.stamp(this.waits.thing.at, 9, ink.amber, 'ring', 2);
    else if (m.kind === 'release') this.#version();
  }
  /** A new version goes out from the star over the prism, and runs along the arm. */
  #version() { const { kit } = this; kit.lights.stamp(this.fixed[2].at, 7, kit.ink.gold, 'burst', 1.8); if (kit.now - this.born < 1.2) return;
    this.born = kit.now; if (!kit.still) this.arm.wave(); }
  #at(id) { return !id ? null : id === 'landing' ? O : id === 'needs' ? this.waits.thing.at : this.crew.where(id) ?? this.fixed.find((f) => f.id === id)?.at
    ?? null; }

  // ----- each picture -----
  frame(dt, t) {
    const { kit, heart, arm, state } = this, { ink, lights } = kit; this.sky.bake([arm.root]); const word = arm.frame(dt, this.camera);
    this.veil.frame(dt, kit.chosen || this.seeks);
    this.quiet = word > 0.1 || this.many || this.veil.dark > 0.1;     // who looks at a day or a search looks at stars, not at the work at hand
    this.dim.value = near(this.dim.value, word > 0.05 ? 0.16 : 1, 3, dt);
    this.crew.gems.begin(); this.waits.frame(dt, t); heart.frame(dt, t); this.#light(dt); this.crew.frame(dt); this.crew.gems.end(); this.streams.frame(dt);
    this.others.frame(dt, t); this.#constellation();
    const waits = this.crew.piles.accept?.length ?? 0, root = state.done.count ? Math.min(1.15, 0.24 + waits * 0.03 + this.river.out * 0.75) : 0;
    arm.uniforms.uRoot.value = near(arm.uniforms.uRoot.value, root + heart.flash * 0.8, 3, dt);
    const age = (kit.now - this.born) / 3.4, on = age > 0 && age < 1 && !kit.still; this.shell.visible = on;
    this.sky.uniforms.uPulse.value = on ? (1 - age) * age * 2.4 : 0;
    if (on) { this.shell.scale.setScalar(3 + 17 * Math.sqrt(age)); this.shell.position.copy(this.fixed[2].at);
      this.shell.material.uniforms.uLife.value = (1 - age) ** 1.5 * (kit.pace > 1 ? 0.6 : 0.9); }
    if (state.project.release) { const hot = kit.marked('station:version') || kit.marked(this.star.id) ? 0.5 : 0;
      lights.glow(this.fixed[2].at, 1.5 + hot, ink.gold, 0.9);
      lights.glow(this.fixed[2].at, 3.2, ink.gold, 0.22 + hot, 'burst', 0.12, 0.3); }
    this.#milestone();
  }
  /** The light itself, and where it meets the glass. */
  #light(dt) {
    if (this.tall && this.crew.piles.accept) this.kit.lights.beam(this.fixed[3].at, this.fixed[3].anchor, 0.05, 0.05, this.kit.ink.pale, 0.3, 'line');
    const { kit, heart, state, river } = this, l = river.levels[5]; river.frame(dt, { swing: heart.swing,
      lit: state.tasks.length + state.agents.length > 0 });
    heart.uniforms.uFlow.value = Math.min(1, river.out);
    kit.lights.glow(this.entry, 1.2 + l * 1.9 + heart.uniforms.uShake.value * 8, kit.dark ? kit.ink.pale : kit.ink.violet, 0.2 + l * 0.55 + heart.flash * 0.6);
  }
  /** The finished tasks that are lit hang together as a constellation. */
  #constellation() { const { kit } = this, on = this.arm.lamps.uniforms.uLit.value; if (on < 0.05 || this.chain.length < 2) return;
    for (let i = 1; i < this.chain.length; i++) kit.lights.beam(this.chain[i - 1], this.chain[i], 0.05, 0.05, kit.dark ? kit.ink.pale : kit.ink.violet,
      0.34 * on, 'line'); }
  finished(ids) {
    this.arm?.lamps.set(ids); this.many = (ids?.length ?? 0) > SOME; this.seeks = Boolean(ids); if (!ids) return;
    const stars = ids.map((id) => this.#starOf(id.slice(5))).filter(Boolean); this.chain = [];
    if (stars.length > LINKS) return; let at = stars.shift(); while (at) { this.chain.push(at); let best = -1, far = Infinity; stars.forEach((s,
      i) => { const d = Math.hypot(s.x - at.x, s.y - at.y, s.z - at.z); if (d < far) { far = d; best = i; } });
      at = best < 0 ? null : stars.splice(best, 1)[0]; }
  }
  /** A place is kept free for the next round number of finished tasks: for the very first one, too. */
  #milestone() {
    const { kit, dial, kept } = this, n = this.state.done.count, next = ROUND.find((x) => x > n) ?? Math.ceil((n + 1) / MILESTONE) * MILESTONE,
      c = kit.seen(kit.ink.pale), name = next === 1 ? 'the first finished task' : `number ${next.toLocaleString('en-GB')}`;
    dial.begin(); const i = dial.next(); dial.set('aPos', i, kept.at.x, kept.at.y, kept.at.z, kit.marked(kept.id) ? 1.5 : 1);
    dial.set('aCol', i, c.r, c.g, c.b, 0.7); dial.set('aArg', i, 1); dial.end();
    kept.words = { head: `Kept for ${name}`, text: next === 1 ? 'It will shine here' : `${(next - n).toLocaleString('en-GB')} more finished tasks to go` };
  }

  // ----- for the stage -----
  things() {
    const failed = this.state.landing?.failed.length, ring = this.fixed[0]; ring.anchor = failed ? this.heart.wound : this.tall ? OVER : UNDER;
    ring.side = !this.tall ? 'below' : failed ? 'right' : 'above';                 // a phone has room over the ring, and none between ring and prism
    const out = this.state.landing ? [this.fixed[0]] : [this.fixed[1]];
    const { release, needsYou } = this.state.project; out.push(...this.fixed.slice(2), this.kept);
    if (release) out.push(this.star); if (needsYou) out.push(this.waits.thing, this.waits.bodies); if (this.since.words) out.push(this.since);
    this.crowd.things(out, this.crew.left);
    this.crew.things(out); if (this.tall) this.#short(out); out.push(...this.streams.things()); this.others.things(out); return out;
  }
  /** A phone shows nine names. Beside the alarm of an agent that stopped there is no room for all stations, so the first two share a name.
   * The first is placed before the names of agents, which otherwise push it onto its neighbour. */
  #short(out) {
    const [idea, refine] = ['idea', 'refine'].map((k) => out.find((e) => e.id === `station:${k}`)), joined = this.state.agents.some((a) => a.stopped);
    refine.label = joined ? false : undefined; idea.words = undefined; idea.rank = 580; if (!joined) return;
    const [a, b] = ['idea', 'refine'].map((k) => this.state.stations.find((s) => s.key === k)), number = (s) => (s.known ? s.count ?? 0 : '');
    idea.words = { head: a.name, text: `${number(a)} · ${b.name} ${number(b)}`.trim() };
  }
  finishedAt() { return this.arm && !this.arm.word ? { places: this.arm.places, count: this.state.done.listed, size: 0.3 } : null; }
  view(id) {
    const { tall } = this;
    if (id === null) return this.#first();
    if (id === 'landing' || id === 'station:landing' || id === 'station:version' || id.startsWith('version:'))
      return { az: -0.24, el: 0.16, holds: [[0, 0, 0, 17.5], ...this.waits.sight(1.6)] };
    if (id === 'done' || id === 'station:done') return { ...STARS_VIEW, dist: tall ? 190 : 150 };
    if (id === 'station:accept') return { at: onArm(0.08, 0, 1), az: 0.25, el: 0.2, dist: 36 };
    if (id === 'needs') return { az: 0.2, el: 0.12, holds: this.waits.sight(4.5) };
    if (id.startsWith('station:')) return { at: this.crew.centres[id.slice(8)], az: tall ? -0.4 : -0.7, el: 0.24,
      dist: 14 + 4.2 * this.crew.shapes[id.slice(8)].reach };
    // an agent is shown with the gem it works on, a task with the room its agents fly in
    const at = this.crew.where(id); if (at) return { az: -0.45, el: 0.2, holds: [[at.x, at.y, at.z, 1.6], ...this.crew.holds(id)], room: tall ? 1.7 : 1.9 };
    const o = id === 'extra:others' ? this.others.crowd : this.others.get(id.slice(id.indexOf(':') + 1));
    if (o) return { at: o.at.toArray(), az: 0.1, el: 0.14, dist: 62 };
    return null;
  }
  /** The first sight holds the ring, the whole way of the light, and what waits for the person. */
  #first() {
    const ring = Array.from({ length: 8 }, (_, i) => [Math.cos(i * 0.785) * 17.6, Math.sin(i * 0.785) * 17.6, 0]), waits = this.waits.holds();
    if (this.tall) ring.push([0, 25, 0]);                          // the name of a landing stands over the ring there
    return { az: this.tall ? TALL_AZ : -0.08, el: 0.09, holds: [...ring, [...this.crew.centres.idea, 3.6], [22, 3, 0, 1], ...waits], room: 1.07 };
  }
  /** Small secrets: a greeted bird rolls, the versions write their number, the kept place counts the stars, and on feast days the ring has candles. */
  touched(id) {
    if (id) this.crew.birds.greet(id);
    if ((id === 'station:version' || id === this.star.id) && this.state.project.release) this.arm.write(this.state.project.release);
    if (id === this.kept.id) this.arm.write(this.state.done.count.toLocaleString('en-GB'));
    const d = new Date(this.state.time); if ((id === 'station:landing' || id === 'landing') && d.getMonth() === 11 && d.getDate() >= 24
      && d.getDate() <= 26) this.heart.candles();
  }
  setLook() { this.sky.old = true; }
  dispose() { this.veil.dispose(); }
}
const O = new THREE.Vector3(), UNDER = new THREE.Vector3(0, -3.4, 0), OVER = new THREE.Vector3(0, 16.6, 0);
// the ways every task may take; the others go back or leap and are there when somebody took them
const USUAL = new Set(WAYS.slice(0, 11).map((w) => `way:${w}`));

export default {
  picture: { managed: false }, lens: { fov: [38, 56], near: 0.5, far: 900 },
  legend: [
    { sign: '△', means: 'The prism is the main branch. Work comes in as white light and leaves it as stars.' },
    { sign: '○', means: 'A lens is a station: idea, refining, ready, building, review, waiting to land. Many waiting tasks grow around it like a flower.' },
    { sign: '◆', means: 'A gem is an open task, cut finer from station to station. Magenta is urgent, violet medium, blue can wait, white is not rated.' },
    { sign: '➤', means: 'A bird of glass is an agent. Builders circle their gem and cut it, reviewers hover and look. Slow wings: silent for a while.' },
    { sign: '◔', means: 'The ring of segments round a gem shows the steps of the run on it.' },
    { sign: '⁖', means: 'Each light on a way is a task that took it in the last hour. Much traffic makes a stretch bright; amber ones went back.' },
    { sign: '◍', means: 'The wide ring is a landing: one blade of glass for each test file, lit when it passed. Red: a test failed.' },
    { sign: '✦', means: 'Every star is a finished task, the newest nearest to the prism. The golden star over the prism is the version in use.' },
    { sign: '◌', means: 'The small dotted ring keeps a place free for the next round number of finished tasks.' },
    { sign: '●', means: 'Amber rings in front wait for you; for something new, in the dark look, all else gets dark for a moment. Red pillar: something stopped or failed.' },
  ],
  create: (given) => new FirstLight(given),
};
