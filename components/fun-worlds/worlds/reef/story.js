// story.js: what happens. The mark of each event at its place, the leap of the whale, the splash, a pearl that touches down, and a version that goes out.
import * as THREE from 'three';
import { DOOR } from './leap.js';

const A = new THREE.Vector3(), B = new THREE.Vector3();
const EVERY = 0.65, LONGEST = 1.2, AT_ONCE = 2;                      // in the replay: marks come this often, stay so long, and so many together

export class Story {
  constructor(world) { Object.assign(this, { world, marks: [], marked: 0, last: -99, held: null, next: false, fast: false }); }
  /** Another hour or another project: nothing of what happened a moment ago belongs there. */
  calm() { this.held = null; this.next = false; this.marks.length = 0; this.last = -99; this.world.paint.calm(); this.world.spray.clear(); }

  /**
   * The mark of an event. Several of one colour at one place and moment become one larger ring, so that what stands there stays visible. In the replay an
   * hour lasts seconds: there marks wait for each other, and red ones go first.
   */
  #mark(at, size, colour, kind = 'ring', seconds = 1.2) {
    const near = this.fast ? 12 : 7, m = this.marks.find((x) => x.colour === colour && x.kind === kind
      && Math.hypot(x.at.x - at.x, x.at.y - at.y, x.at.z - at.z) < near);
    if (!m) { this.marks.push({ at: { x: at.x, y: at.y, z: at.z }, size, colour, kind, seconds, n: 1 }); return; }
    m.n++; for (const c of ['x', 'y', 'z']) m.at[c] += (at[c] - m.at[c]) / m.n;
  }
  #stamps() {
    const { kit } = this.world, { ink, lights } = kit; if (!this.marks.length || (this.fast && kit.now - this.marked < EVERY)) return; this.marked = kit.now;
    const first = (m) => (m.colour === ink.red ? 0 : m.colour === ink.amber ? 1 : 2);
    const list = this.fast ? this.marks.sort((a, b) => first(a) - first(b)).slice(0, AT_ONCE) : this.marks;
    for (const m of list) lights.stamp(m.at, m.size * Math.min(2, 0.6 + 0.4 * Math.sqrt(m.n)) * (this.fast ? 0.7 : 1), m.colour, m.kind,
      this.fast ? Math.min(LONGEST, m.seconds) : m.seconds);
    this.marks.length = 0;
  }

  /** What the change from the last state to this one says of the landing. `end`: `outcome` of leap.js. Goes before the whale is told. */
  landed(end) {
    // The state says at once that a landing is through, the word of it (`landed`) may come up to three seconds later: until then the whale stays
    const { kit, whale } = this.world; if (end?.landed.length) { if (this.held) this.#leap(this.held.tasks);
      this.held = { tasks: end.landed, until: kit.now + (this.fast ? 0.2 : 3.6) }; whale.keep(); }
    else if (end?.dropped) whale.play('sag', this.fast);
  }
  /** Each event at its place. */
  play(m) {
    const w = this.world, { kit, whale, paint } = w, { ink, sparks } = kit, at = w.at(m.target), e = w.names.eddies.get(m.to), far = this.fast;
    if ((m.kind === 'move' || m.kind === 'new') && e) { e.pulse = 1; if (m.back) this.#mark(e.at, 4, ink.amber);
      if (m.kind === 'new') sparks.burst(e.at, paint.ink(ink.station(m.to)), 14, 2.4); }
    else if (m.kind === 'done') { const p = w.coralOf(m.task); if (!p || w.swarm.settles(m.task)) return;
      this.#mark(p, 3, ink.mint, 'burst', 2.2);
      if (!far) { paint.ring(p, ink.mint, 0.3); w.reef.open(w.book.get(m.task).n - 1); } }
    else if (m.kind === 'closed' && at) sparks.burst(at, ink.pale, 10, 1.6);
    else if (m.kind === 'agent-start' && at) this.#mark(at, 2.6, ink.pale);
    else if (m.kind === 'agent-step' && at) { this.#mark(at, 2.8, ink.cyan); sparks.burst(at, ink.pale, 10, 1.8); }
    else if (m.kind === 'agent-end' && at) this.#mark(at, 2.8, ink.mint);
    else if (m.kind === 'agent-stop' && at) { this.#mark(at, far ? 4 : 6, ink.red, 'burst', 1.8); this.#mark(at, far ? 5 : 9, ink.red, 'ring', 2.2); }
    else if (m.kind === 'landing') { whale.play('song'); if (!far) paint.ring(whale.at, ink.cyan); }
    else if (m.kind === 'landing-step') { whale.play('song'); this.#mark(whale.spot3(0.6, 0, 1.4, A), 7, ink.pale); }
    else if (m.kind === 'tests') this.#mark(whale.spot3(1 - Math.max(0, whale.uniforms.uLitTo.value) * 2, 0, 1.2, A), 2.4, ink.pale, 'ring', 0.9);
    else if (m.kind === 'test-failed') { whale.wound(0, w.camera.position, A);
      this.#mark(A, 7, ink.red, 'burst', 1.8); this.#mark(A, far ? 9 : 15, ink.red, 'ring', 2.4); }
    else if (m.kind === 'landed') { if (kit.still) whale.play('green');
      else if (!whale.leaping || this.held || far) this.#leap(m.tasks ?? this.held?.tasks ?? []); }
    // given up: red goes out from it, and what it carried falls off pale. Amber would say that it waits for the person
    else if (m.kind === 'dropped') { whale.play('sag', far); this.#mark(whale.at, far ? 9 : 15, ink.red, 'ring', 2);
      sparks.burst(whale.at, ink.pale, far ? 12 : 30, 7); }
    else if (m.kind === 'release') {
      if (this.held || (whale.leaping && whale.time < DOOR)) this.next = true; else this.#release(far); }
    else if (m.kind === 'needs') this.#mark(w.bottles[0], 8, ink.amber, 'ring', 2.2);
  }
  /** The landing is through: the whale leaves the water, and each of these tasks becomes a pearl of its lights. */
  #leap(tasks) {
    const all = this.held ? [...new Set([...this.held.tasks, ...tasks])] : tasks; this.held = null;
    this.world.whale.leap(this.world.swarm.shed(all, this.fast), this.fast);
  }
  /** What goes on by itself: a leap whose word never came, the water around the whale, and a version that waits until the whale has made room. */
  frame() {
    const { kit, whale } = this.world, fast = whale.rate > 1; if (this.held && kit.now > this.held.until) this.#leap(this.held.tasks);
    if (this.next && !this.held && (!whale.leaping || whale.time > DOOR)) { this.next = false; this.#release(this.fast); }
    if (whale.broke) { this.#splash(whale.tip, whale.broke > 0, fast); whale.broke = 0; }
    this.#stamps();
  }
  /** Water flies up where the whale comes out, and less of it where it falls back in. */
  #splash(at, out, fast) {
    const { kit, paint, spots, spray } = this.world, { ink, random } = kit, y = spots.surface, n = Math.round((fast ? 14 : out ? 190 : 50) * kit.quality);
    paint.breach(at.x, at.z, out ? 1 : 0.55, fast); A.set(at.x, y - 0.2, at.z); if (out) spray.flash(A, 4.2, ink.pale, fast ? 0.5 : 0.9);
    if (out && !fast) paint.ring(A, ink.mint); const s = (out ? 1 : 0.7) * spots.whale.size / 2.5;
    for (let i = 0; i < n; i++) {
      const a = random() * Math.PI * 2, r = (1.6 + random() * 3.6) * s; A.set(at.x + Math.cos(a) * 1.4 * s, y, at.z + Math.sin(a) * 1.4 * s);
      B.set(at.x + Math.cos(a) * r, y - 0.3, at.z + Math.sin(a) * r);
      spray.fly(A, B, ink.pale, { seconds: (fast ? 0.5 : 1.2) + random() * 0.9, size: 0.09 + random() * 0.2, arc: (1 + random() * 4.4) * s,
        wait: fast ? 0 : random() * 0.9 });
    }
    // and air goes down with it and comes back up as bubbles
    for (let i = 0; i < n / 3; i++) { A.set(at.x + (random() - 0.5) * 5 * s, y - 2 - random() * 5 * s, at.z + (random() - 0.5) * 4 * s);
      B.set(A.x, y - 0.2, A.z);
      spray.fly(A, B, ink.pale, { seconds: 1 + random() * 1.6, size: 0.07 + random() * 0.12, bubble: true, wait: random() * 0.8 }); }
  }
  /** A pearl has come down on its place in the reef: a puff of light and sand in front of the coral, and its polyp opens and stands out for a while. */
  touch(a) {
    const { kit, spray, reef, book, camera, paint } = this.world, { ink } = kit, n = book.get(a.data.key)?.n; if (n) reef.open(n - 1);
    A.copy(camera.position).sub(a.at).normalize().multiplyScalar(4.5).add(a.at);
    if (this.fast) { this.#mark(A, 2, ink.mint, 'ring', 0.6); spray.burst(A, ink.mint, 4, 1.2); return; }     // many come down one after the other
    spray.flash(A, 1.7, ink.mint, 1.3); this.#mark(A, 3.2, ink.mint, 'ring', 1.8); spray.burst(A, ink.mint, 16, 1.7);
    spray.burst(A, ink.gold, 16, 1.2, { seconds: 2.4, size: 0.12, up: 0.5 }); paint.ring(a.at, ink.mint, 0.3);
  }
  /** Lights that swim together from one place to another. */
  #shoal(from, to, colour, n, wide = 9) {
    const { kit, spray } = this.world;
    for (let i = 0; i < n; i++) {
      A.set(from.x + (kit.random() - 0.5) * wide * 2, from.y + (kit.random() - 0.5) * 3, from.z + 2);
      B.set(to.x + (kit.random() - 0.5) * 5, to.y + kit.random(), to.z + (kit.random() - 0.5) * 5);
      spray.fly(A, B, colour, { seconds: 1.2 + kit.random() * 1.6, size: 0.14 + kit.random() * 0.12, arc: 1 });
    }
  }
  /** A version leaves the water: light runs from the reef up through the golden door and spreads over the whole surface. */
  #release(far) {
    const { kit, paint, reef, names, whale } = this.world, { ink } = kit, door = names.door.at; this.#mark(door, kit.dark ? 9 : 5, ink.gold, 'burst', 2);
    if (kit.now - this.last < 2) return;
    this.last = kit.now;
    paint.surge(); whale.play('rise'); if (!far) paint.ring(reef.top, ink.gold);
    this.#shoal({ x: reef.top.x, y: reef.top.tip, z: 2 }, door, ink.gold, far ? 26 : 80, 5);
  }

  /** Small secrets: the whale sings, the clam opens for its pearl, the star twinkles, and a finished task sends a ring of light through the reef. */
  touched(id) {
    if (!id) return; const w = this.world, { kit, whale, paint } = w, { ink, sparks, lights } = kit, coral = id.startsWith('task:') && !w.swarm.get(id)
      ? w.coralOf(id.slice(5)) : null;
    if (id === 'landing' || id === 'station:landing') {
      whale.play('song'); paint.ring(whale.at, ink.cyan); whale.spot3(0.95, -0.2, 0, A);
      for (let i = 0; i < 26 && !kit.still; i++) { B.set(A.x - 2 - kit.random() * 4, Math.min(w.spots.surface, A.y + 3 + kit.random() * 6),
        A.z + (kit.random() - 0.5) * 5);
        sparks.fly(A, B, ink.pale, { seconds: 2 + kit.random() * 2, size: 0.08 + kit.random() * 0.16, bubble: true, wait: kit.random() * 0.8 }); }
    } else if (id === 'extra:clam') { w.finds.wide = 5; sparks.burst(w.finds.at, ink.mint, 26, 3, { up: 2 }); }
    else if (id === 'extra:star') { sparks.burst(w.star, ink.gold, 30, 3); lights.stamp(w.star, 5, ink.gold, 'burst', 1.6); }
    else if (coral) paint.ring(coral, ink.cyan);
  }
}
