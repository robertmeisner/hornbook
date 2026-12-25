// index.js: the living pop-up book. One river of paper runs through an open book: tasks go down it from harbour to harbour, ride a dragon
// through the landing and become trees on the hills. Everything that happens unfolds, sails, flies or is folded away again.
import * as THREE from 'three';
import { clamp } from '../../stage/kit/ease.js';
import { BALLOON_PIECES, Balloon } from './balloon.js';
import { Book } from './book.js';
import { Confetti } from './confetti.js';
import { Crew } from './crew.js';
import { OpenDay } from './day.js';
import { DRAGON_PIECES } from './dragon-parts.js';
import { Dragon } from './dragon.js';
import { pieces } from './figures.js';
import { Fleet } from './fleet.js';
import { Forest } from './forest.js';
import { ridge } from './hills.js';
import { Lamp } from './lamp.js';
import { layoutOf } from './layout.js';
import { Bits, card, stand } from './paper.js';
import { frontRow, seatsFor } from './places.js';
import { fibre, lampLight } from './prints.js';
import { Puff } from './puff.js';
import { River } from './river.js';
import { Shelf } from './shelf.js';
import { MASTS, Strings } from './strings.js';
import { mast } from './ways.js';

const LETTERS = 5,
  MOST = 1500,
  GOLDEN = 500,
  FEW = 6, // so many finished tasks that are sought are never left out as hidden
  RUSH = 0.12, // a label that is placed while the eye flies or the book unfolds keeps a bad place
  EL = 0.34, // how steeply the eye looks at an animal that nobody sits in front of
  FLAG = 2, // so high over its scale ends the flag of a failed test
  HERE = new THREE.Vector3(),
  M = new THREE.Matrix4(),
  v = (x, y, z) => new THREE.Vector3(x, y, z);
const keyOf = (id) => id.slice(id.indexOf(':') + 1);
const flagSize = (dragon) => 0.35 + 0.65 * dragon.size; // on the page of a day the dragon is smaller, but the flag must be seen
const DRAGON = new Set(['landing', 'station:landing']),
  ON_A_DAY = new Set(['landing', 'landed', 'dropped', 'test-failed']); // the dragon lies on the page of a day too: what it lives through is told there

class PopUp {
  constructor({ renderer, camera, kit, look, tall }) {
    const layout = layoutOf(tall),
      { W, D, at } = layout;
    Object.assign(this, { picked: null, sought: [], sight: null, rung: new Map(), marks: [], rush: 1, reach: 0, last: v(0, 0, 0) });
    Object.assign(this, { kit, layout, tall, look, eye: camera.position, state: null, hour: 12, needs: 0, whirl: 0, sails: 0, hop: 0 });
    this.lamp = new Lamp(kit, renderer, tall);
    const line = kit.path(layout.river.map(([x, z]) => [x, 0.02, z])),
      points = Array.from({ length: 90 }, (_, i) => {
        line.at(i / 89, HERE);
        return [HERE.x, HERE.z];
      });
    this.paper = kit.own(card(this.lamp.light, { map: kit.own(fibre(kit.dice(3))) }));
    this.book = new Book(kit, layout, { card: this.paper, river: points, seats: frontRow(seatsFor(1, tall).seats) });
    this.river = new River(kit, line, layout);
    this.bits = new Bits({ ...pieces(), ...DRAGON_PIECES, ...BALLOON_PIECES }, this.paper, MOST);
    kit.scene.add(this.bits.mesh);
    this.dragon = this.book.flyer = new Dragon(kit, this.paper, layout);
    this.puff = new Puff(kit);
    this.dragon.touches = () => this.puff.rise(this.dragon);
    this.crew = new Crew(kit, layout);
    this.fleet = new Fleet(kit, layout, {
      crew: this.crew,
      dragon: this.dragon,
      treeOf: (key) => this.forest?.tree(kit.finished.get(key)?.n),
    });
    this.strings = new Strings(kit, layout);
    this.balloon = new Balloon(kit, layout);
    this.shelf = new Shelf(kit, layout);
    this.confetti = new Confetti(kit, this.paper);
    this.fold = (x) => this.book.fold(x);
    const hill = v(tall ? -2.6 : -5.6, tall ? 4.4 : 4.1, layout.hills.front - layout.hills.step * 3.4);
    // on a phone the names of the stations go before those of the agents: without them the way of the work cannot be read
    this.stations = MASTS.map((k) => ({
      id: `station:${k}`,
      at: v(at[k].x, 0.4, at[k].z),
      anchor: v(...mast(k, layout)),
      size: 1.5,
      ...(tall && { rank: 525 }),
    }));
    // the whole body is the landing, from the nose to the tail; its name hangs under the middle and leaves the face free
    const body = { along: this.dragon.along, size: 0.8, side: 'below', anchor: v(0, 0, 0) };
    this.landing = { id: 'landing', ...body };
    // the flag of a failed test belongs to the body: whoever points at it means the landing
    this.flag = v(0, 0, 0);
    this.body = this.dragon.along;
    const sore = this.body[this.dragon.sore];
    this.flagged = this.body.toSpliced(this.dragon.sore, 1, sore, this.flag, sore);
    this.sleeper = { id: 'station:landing', ...body, side: 'above' };
    this.nest = { id: 'station:landing', at: v(0, 1.4, tall ? -3.9 : -2.6), size: 1.8, side: 'below' };
    this.wood = { id: 'station:done', at: hill, size: 2.4, side: 'above', anchor: v(hill.x, hill.y + 1.7, hill.z - 1) };
    this.waits = { id: 'needs', at: v(0, 0, layout.letters.z), anchor: v(0, 0, layout.letters.z), size: 1.4, side: tall ? 'below' : 'right' };
    this.mill = { id: 'extra:mill', at: v(layout.mill.x, 2.2, layout.mill.z + 0.6), size: 1.1, label: false, words: null };
    this.worm = { id: 'extra:worm', at: v(-W + 1.5, 0.2, D + 0.4), size: 0.6, label: false, words: null };
    this.star = {
      id: 'extra:star',
      at: v(0, 0, 0),
      size: 0.5,
      label: false,
      words: { head: 'A star on the highest hill', text: 'It hangs there from 20 to 26 December' },
    };
    this.limits = {
      el: [0.12, 1.45],
      dist: [6, 95],
      box: [
        [-W - 8, -1, -D - 4],
        [W + 8, 9, D + 8],
      ],
    };
    this.breathe = 0.05;globalThis.POP=this;
  }

  // ----- what is told -----
  show(state, { flows, since, moments, fast, instant }) {
    const { kit, book } = this,
      first = !this.state,
      done = state.done.count;
    this.state = state;
    this.fast = fast;
    this.hour = kit.daylight(state.time).hour;
    if (first) this.forest = new Forest(kit, this.layout, { count: done, days: kit.finished.days, paper: this.paper });
    if (first) {
      this.days = new OpenDay(kit, this.layout, book, this.forest);
      this.lamp.set(this.look, book.top.material, state.others.length > 0);
    }
    book.print(state.project.name, !done && !state.landing);
    book.count(done, kit.finished.days);
    this.crew.show(state, moments, instant);
    this.dragon.set(state.landing, !done, instant);
    this.fleet.show(state, instant);
    this.forest.set(done, instant, 1.5 / kit.pace);
    this.strings.set(flows, since, instant);
    this.balloon.set(state.project.release, instant);
    this.shelf.show(state.others);
    this.limits.box[1][2] = Math.max(this.layout.D + 8, ...this.shelf.spots().map(([, z]) => z + 2)); // the eye can go to each of them
    this.jump = instant || this.jump;
    for (const m of moments) this.#play(m);
    this.#words();
    if (instant) this.needs = state.project.needsYou ? 1 : 0;
  }
  /** Each event at its place. In the replay the paper itself tells it, and the light over it is small. */
  #play(m) {
    const { kit, dragon, fast } = this,
      { ink, lights } = kit,
      at = this.#at(m.target) ?? this.#at(m.place);
    if (this.days.day && !ON_A_DAY.has(m.kind)) return;
    if (m.kind === 'done') {
      const n = kit.finished.get(m.task)?.n,
        tree = this.forest.tree(n);
      if (tree) {
        HERE.set(...tree);
        this.#ring('done', HERE, 1.6, ink.mint, 2.2);
        if (n % GOLDEN === 0) this.confetti.throw(HERE, 160, { gold: true });
      }
    } else if (m.kind === 'landed') {
      dragon.play('landed', fast);
      this.confetti.throw({ x: 0, y: 5.5, z: -2 }, fast ? 24 : 170);
    } else if (m.kind === 'dropped') this.#mark('ring', fast ? 4 : 8, ink.red, 1.6);
    else if (m.kind === 'test-failed') {
      this.#mark('burst', 7, ink.red, 1.6, dragon.wound);
      this.#mark('ring', 9, ink.red, 2, dragon.wound);
    } else if (m.kind === 'landing') fast ? this.#ring('landing', this.landing.anchor, 7, ink.mint, 1.6) : this.#mark('ring', 7, ink.mint, 1.6);
    else if (m.kind === 'release') {
      if (!fast && !this.tall) this.book.leaf();
      if (!fast) lights.stamp(this.balloon.at, 4.5, ink.gold, 'burst', 1.6);
      this.confetti.throw(this.balloon.at, fast ? 10 : 60, { gold: true, wide: 0.5 });
    } else if (m.kind === 'needs') lights.stamp(this.waits.at, 5, ink.amber, 'ring', 2);
    else if (!at) return;
    else if (m.kind === 'agent-stop') {
      if (!fast) lights.stamp(at, 4, ink.red, 'burst', 1.4);
      this.#ring('stop', at, 5, ink.red, 1.8);
    } else if (m.kind === 'agent-step') {
      this.crew.hello(m.agent);
      lights.stamp(at, 2.4, ink.pale);
    } else if (m.kind === 'agent-start') {
      if (!fast) lights.stamp(at, 2.2, ink.cyan); // in the replay the animal that pops up says it
    } else if (m.kind === 'new') this.#ring('idea', at, 1.8, ink.cyan, 1.2);
    else if (m.kind === 'move')
      this.#ring(m.to, this.stations.find((s) => s.id === `station:${m.to}`)?.at ?? at, 1.7, m.back ? ink.amber : ink.station(m.to), 1.1);
  }
  /** A mark of the landing: it opens where the dragon is, and while the dragon flies it goes with it. */
  #mark(kind, size, colour, seconds, at = this.dragon.aloft ? this.dragon.middle : this.landing.anchor) {
    this.marks.push({ kind, size, colour, seconds, at, start: this.kit.now });
  }
  /** A ring at a place. In the replay it is small and dim, and each place has only one at a time. */
  #ring(place, at, size, colour, seconds) {
    const { kit, rung } = this;
    if (!this.fast) return kit.lights.stamp(at, size, colour, 'ring', seconds);
    if (kit.now < (rung.get(place) ?? 0)) return;
    rung.set(place, kit.now + 0.8);
    kit.lights.stamp(at, size * 0.6, new THREE.Color().copy(colour).multiplyScalar(0.45), 'ring', 0.8);
  }
  #at(id) {
    return !id
      ? null
      : id.startsWith('agent:')
        ? (this.crew.get(id)?.at ?? null)
        : id.startsWith('task:')
          ? this.fleet.where(id)
          : (this.stations.find((s) => s.id === id)?.at ?? null);
  }
  #words() {
    const { computer: c, done } = this.state;
    this.busy = c ? clamp(c.load / Math.max(1, c.cores), 0, 3) : 0;
    this.mill.words = {
      head: 'The mill turns with the computer',
      text: c ? `Its load is ${c.load.toFixed(0)} on ${c.cores} cores` : 'How busy the computer was then is not on record',
    };
    this.worm.words = {
      head: 'The bookworm',
      text: done.count
        ? `It lives between ${done.count.toLocaleString('en-GB')} pages, one for each finished task`
        : 'It waits for the first finished page',
    };
  }

  // ----- each picture -----
  frame(dt, t) {
    const { kit, book, bits, state } = this,
      fold = this.fold;
    book.frame(dt, { hour: this.hour, instant: this.jump });
    this.jump = false;
    bits.begin();
    const left = fold(-4),
      right = fold(4),
      up = Math.min(left, right);
    this.crew.frame(dt, bits, fold);
    this.dragon.frame(dt, bits, book);
    book.shade.follow(this.dragon, this.dragon.high);
    this.puff.frame(dt, bits);
    this.fleet.frame(dt, bits, fold);
    this.forest.frame(dt, left, right);
    this.river.frame(dt, left, right);
    this.strings.frame(dt, bits, left, right);
    this.balloon.frame(dt, bits, right);
    this.shelf.frame(bits, -book.thick - 0.17);
    this.days.frame(bits);
    this.#masts(bits, fold, t);
    this.#mill(dt, bits, fold(this.layout.mill.x));
    this.#letters(dt, bits, t);
    this.#small(dt, bits, t, up);
    if (state.landing?.failed.length && book.opening(4) > 0.5) this.#wound(bits, t);
    this.#marks();
    bits.end();
    this.confetti.frame(dt);
    const far = this.eye.distanceTo(this.last) / Math.max(0.001, dt) / 30;
    this.rush = book.turn || (book.age < 2.2 && !kit.still) ? 1 : kit.near(this.rush, Math.min(1, far), 5, dt);
    this.last.copy(this.eye);
    this.quiet = this.rush > RUSH;
    this.lamp.frame(this.eye, book.turn);
  }
  /** At each harbour a mast with a flag in the colour of the station; the flag flies when something went in or out lately. */
  #masts(bits, fold, t) {
    const { kit, layout } = this;
    for (const s of this.stations) {
      const k = keyOf(s.id),
        [x, , z] = mast(k, layout),
        up = fold(x);
      if (up < 0.01) continue;
      const wind = Math.min(1, this.strings.busy(k) / 10),
        big = (kit.marked(s.id) ? 1.15 : 1) * (layout.mast.high / 1.95);
      bits.put('mast', stand(x, 0, z, { fold: up, s: big }));
      bits.put(
        'pennant',
        stand(x, 0, z, { fold: up, s: big, yaw: 0.15 + Math.sin(t * (1 + 2.5 * wind) + x) * (0.08 + 0.35 * wind) }),
        kit.ink.station(k),
      );
    }
  }
  #mill(dt, bits, up) {
    if (up < 0.01) return;
    const { kit, layout } = this,
      { x, z, s } = layout.mill,
      y = ridge(0, x, layout) * 0.6 * up;
    this.whirl = Math.max(0, this.whirl - dt * 1.6);
    if (!kit.still) this.sails += dt * (this.busy * 0.8 + this.whirl * 5);
    bits.put('mill', stand(x, y, z, { yaw: 0.25, fold: up, s: s * (kit.marked(this.mill.id) ? 1.06 : 1) }));
    M.makeRotationY(0.25)
      .multiply(MILL.makeRotationZ(-this.sails))
      .scale(HERE.setScalar(s * Math.max(0.001, up)))
      .setPosition(x + 0.2 * s, y + 2.85 * s * up, z + 0.92 * s);
    bits.put('sails', M);
    const lit = lampLight(this.hour) * (kit.dark ? 0.7 : 0);
    if (lit > 0.05) kit.lights.glow(HERE.set(x + 0.16, y + 1.35 * s * up, z + 0.72 * s), 0.7, kit.ink.pale, lit);
  }
  /** What waits for the person lies in front of the book as amber letters. */
  #letters(dt, bits, t) {
    const n = Math.min(LETTERS, this.state.project.needsYou ?? 0),
      { kit } = this,
      { z, gap } = this.layout.letters,
      low = -this.book.thick - 0.15;
    this.needs = kit.near(this.needs, n ? 1 : 0, 3, dt);
    if (!n) return;
    for (let i = 0; i < n; i++) {
      const x = (i - (n - 1) / 2) * gap,
        nod = Math.max(0, Math.sin(t * 2.2 - i * 0.7)) * 0.16,
        big = kit.marked('needs') ? 1.1 : 1;
      bits.put('letter', stand(x, low + nod, z, { yaw: (i % 2 ? -1 : 1) * 0.07, s: 1.2 * this.needs * big, fold: 0.74 }));
      kit.lights.glow(HERE.set(x, low + 0.9 + nod, z), 2.4, kit.ink.amber, 0.55 * this.needs, 'call', i * 0.2);
    }
    this.waits.at.set(0, low + 0.8, z);
    if (this.tall) this.waits.anchor.set(0, low, z + 1.1);
    else this.waits.anchor.set(((n - 1) / 2) * gap + 1.25, low + 0.6, z);
    this.waits.size = 0.9 + n * 0.25;
  }
  #small(dt, bits, t, up) {
    const { kit, layout, tall } = this,
      { W, D } = layout,
      d = new Date(this.state.time);
    this.hop = Math.max(0, this.hop - dt);
    const low = -this.book.thick - 0.1,
      peep = 0.62 + Math.sin(t * 0.7) * 0.1 + Math.abs(Math.sin(this.hop * 7)) * 0.5;
    bits.put(
      'worm',
      stand(-W + 1.5, low + this.book.thick * 0.35 + peep - 0.62, D + 0.18, { s: tall ? 0.85 : 0.8, tip: Math.sin(t * 0.9) * 0.08 }),
    );
    this.festive = d.getMonth() === 11 && d.getDate() >= 20 && d.getDate() <= 26 && this.state.done.count > 0;
    if (!this.festive || up < 0.01) return;
    const r = layout.hills.sheets - 1,
      x = tall ? 0.5 : 1.2,
      y = ridge(r, x, layout) + 1.35;
    this.star.at.set(x, y, layout.hills.front - r * layout.hills.step - 0.3);
    bits.put('star', stand(x, y * up, this.star.at.z, { yaw: t * 0.7, fold: up, s: 1.1 }));
    kit.lights.glow(HERE.set(x, y * up, this.star.at.z), 1.1, kit.ink.gold, kit.dark ? 0.6 : 0.25);
  }
  /** A failed test: its scale is red, and a red flag stands on it, so that it is seen beside so many colours. */
  #wound(bits, t) {
    const { kit, dragon } = this,
      w = dragon.wound,
      s = flagSize(dragon);
    bits.put('flag', stand(w.x, w.y - 0.1, w.z, { yaw: Math.sin(t * 2.9) * 0.12, s: 0.95 * s }));
    kit.lights.glow(w, 3.2 * s, kit.ink.red, 0.95, 'call');
    kit.lights.glow(w, 1.4 * s, kit.ink.red, 0.6);
    kit.lights.beam(w, HERE.set(w.x, w.y + 7, w.z), 0.16, 0.03, kit.ink.red, 0.85, 'pillar');
  }

  #marks() {
    const { kit, marks, dragon } = this;
    for (let i = marks.length - 1; i >= 0; i--) {
      const { kind, size, colour, seconds, at, start } = marks[i],
        k = (kit.now - start) / seconds;
      if (k >= 1) marks.splice(i, 1);
      else kit.lights.glow(at, size * dragon.size, colour, 1, kind, k);
    }
  }

  // ----- finished work -----
  finished(ids) {
    this.picked = ids;
    this.sought = ids && ids.length <= FEW ? ids.map((id) => this.forest?.tree(this.kit.finished.get(keyOf(id))?.n)).filter(Boolean) : [];
    this.reach = Math.max(0, ...(ids ?? []).map((id) => Math.abs(this.forest?.tree(this.kit.finished.get(keyOf(id))?.n)?.[0] ?? 0)));
    this.forest?.lamps.set(ids);
    if (!this.days) return;
    const day = ids?.length > 1 ? this.days.dayOf(ids) : null;
    if (day) this.days.open(day, this.state.project.name, this.jump);
    else this.days.close(this.jump);
  }
  finishedAt() {
    return this.forest
      ? {
          places: this.days.day ? this.days.places : this.forest.places,
          count: this.state.done.listed,
          size: this.days.day ? this.days.spread.size * 0.45 : 0.2,
        }
      : null;
  }
  /** What an agent or the dragon stands before cannot be meant, unless it is one of the few trees that somebody looks for. */
  hides(place) {
    if (place.y < -40 || (!this.days.day && this.crew.covers(place, this.eye))) return true;
    if (place.z > this.layout.hills.front || place === this.wood.anchor || place === this.balloon.thing.at || place === this.star.at) return false;
    return this.dragon.covers(place, this.eye) && !this.sought.some(([x, , z]) => x === place.x && z === place.z);
  }

  // ----- for the stage -----
  things() {
    const { state, fleet, tall } = this,
      out = (this.out ??= []);
    out.length = 0;
    this.shelf.things(out);
    if (state.project.needsYou) out.push(this.waits);
    const lies = this.#lies();
    if (this.days.day) {
      if (!this.dragon.egg) out.push(lies);
      return out;
    }
    // the name stands beside the mast on the bank, under its flag; a high pile hides the bank, so there it lies on the boats
    const { mast: m, at } = this.layout;
    for (const s of this.stations) {
      const k = keyOf(s.id),
        over = fleet.height(k) + (tall ? 0 : 0.3) > m.high,
        [x, , z] = mast(k, this.layout);
      if (over) s.anchor.set(at[k].x, 0.4, at[k].z);
      else s.anchor.set(x, m.high * (tall ? 0.8 : 0.42), z);
      s.side = over ? 'below' : (this.layout.names?.[k] ?? 'right');
      out.push(s);
    }
    out.push(lies, this.wood, this.balloon.thing, this.mill, this.worm);
    if (this.festive) out.push(this.star);
    this.crew.things(out);
    fleet.things(out);
    out.push(...this.strings.things());
    return out;
  }
  /** The dragon as a thing: the landing, or who sleeps. In the air it is not named. */
  #lies() {
    const { dragon, landing, state, tall } = this,
      bad = state.landing?.failed.length > 0;
    if (dragon.egg) return this.nest;
    this.flag.copy(dragon.wound).y += FLAG * flagSize(dragon);
    landing.along = bad ? this.flagged : this.body;
    const small = tall && this.days.day; // on a phone the trees are near below: the name stands left of the tail, over the heading
    if (small && state.landing) dragon.at(0.98, landing.anchor).y += 0.4;
    else if (bad) landing.anchor.copy(tall ? this.flag : dragon.wound);
    else if (state.landing) dragon.at(tall ? 0.5 : 0.62, landing.anchor).y += (tall ? 1.4 : 0.5) * dragon.size;
    else if (this.days.day) dragon.at(0.6, landing.anchor).y += 0.6;
    else landing.anchor.set(0.8, 2, tall ? -5.2 : -4); // over the back of the sleeper, not over its face
    landing.side = small || (bad && !tall && !this.days.day) ? 'left' : tall && state.landing ? 'above' : 'below'; // on a day the heading stands to the left
    landing.size = this.sleeper.size = 0.8 * dragon.size;
    landing.label = this.sleeper.label = this.quiet || dragon.aloft ? false : undefined;
    return state.landing ? landing : this.sleeper;
  }
  view(id) {
    const { tall, layout, days } = this,
      { at, hills, W } = layout;
    if (id?.startsWith('day:')) {
      if (!days.day && this.picked?.length === 1) this.#single(id);
      return days.view();
    }
    if (days?.day && DRAGON.has(id)) return days.nestView();
    if (days?.day && (id === null || !this.#shown(id))) return id === null ? days.view() : null;
    if (id === null) return this.#first();
    if (days?.day) return null;
    if (DRAGON.has(id))
      return tall
        ? {
            az: 0.1,
            el: 0.62,
            holds: [
              [-6.6, 3, -4.5, 0.8],
              [6.4, 4, -4.3, 0.8],
              [0, 0, -2, 0.4],
            ],
          }
        : {
            az: 0.2,
            el: 0.32,
            holds: [
              [-7.4, 2.4, -3, 0.7],
              [11, 4, -2.7, 1],
              [2, 0, 0.4, 0.4],
            ],
          };
    if (id === 'done' || id === 'station:done') {
      // the trees that somebody looks for are in the picture, wherever they stand
      const wide = Math.max(W * 0.66, this.reach + 0.6);
      return {
        // over the back of the dragon, near enough that the front rows are trees and not a pattern
        az: -0.12,
        el: tall ? 0.72 : 0.6,
        holds: [
          [-wide, 2.8, hills.front],
          [wide, 2.8, hills.front],
          [0, hills.base.at(-1) + 1, hills.front - hills.step * hills.sheets],
        ],
      };
    }
    if (id === 'station:version') {
      const b = this.balloon.at;
      return { at: [b.x, b.y - 0.3, b.z], az: -0.25, el: 0.14, dist: tall ? 15 : 13 };
    }
    if (id === 'needs') return { at: [0, 0.3, layout.letters.z], az: 0.16, el: 0.42, dist: tall ? 22 : 16 };
    if (id.startsWith('station:')) {
      const s = at[keyOf(id)];
      return { at: [s.x, 0.7, s.z], az: clamp(s.x * -0.03, -0.3, 0.3), el: 0.5, dist: (tall ? 17 : 13) + this.fleet.height(keyOf(id)) * 2 };
    }
    if (id.startsWith('way:')) {
      const w = this.strings.places.find((x) => x.id === id);
      if (!w) return null;
      const ends = [w.along[0], w.along[7], w.along[14]].map((p) => [p.x, p.y, p.z, 1.2]);
      return { az: 0.12, el: 0.4, holds: ends };
    }
    const a = this.crew.get(id),
      task = a ? null : this.fleet.where(id);
    if (a) {
      const s = a.size ?? 1;
      return {
        at: [a.at.x, 1.15 * s, a.at.z + 0.5],
        az: clamp(a.at.x * -0.03, -0.3, 0.3) + 0.14,
        el: Math.max(EL, this.crew.above(a)),
        dist: (tall ? 18 : 15) * Math.max(0.75, s),
      };
    }
    if (task) {
      const desk = this.crew.get(this.crew.agentOf(id));
      return { at: [task.x, task.y + 0.3, task.z], az: 0.2, el: Math.max(0.45, desk ? this.crew.above(desk) : 0), dist: tall ? 12 : 9 };
    }
    return this.#treeView(id);
  }
  /** A finished task: from the side and the height from which the dragon does not stand before it. */
  #treeView(id) {
    const tree = this.forest?.tree(this.kit.finished.get(keyOf(id))?.n);
    if (!tree) return null;
    if (this.sight?.id !== id) {
      const dist = this.tall ? 12 : 9,
        place = HERE.set(...tree),
        from = new THREE.Vector3(),
        views = [0.5, 0.7, 0.9, 1.1, 1.3].flatMap((el) => [0, -0.35, 0.35].map((az) => ({ at: tree, az, el, dist })));
      const free = views.find(({ az, el }) => {
        from.set(tree[0] + dist * Math.cos(el) * Math.sin(az), tree[1] + dist * Math.sin(el), tree[2] + dist * Math.cos(el) * Math.cos(az));
        return !this.dragon.covers(place, from);
      });
      this.sight = { id, pose: free ?? views.at(-1) };
    }
    return this.sight.pose;
  }
  #shown(id) {
    return this.kit.finished.get(keyOf(id))?.day === this.days.day.day;
  }
  /** A day on which only one task was finished: only the wish to go to the day tells it from the search for that task. */
  #single(id) {
    const day = this.kit.finished.days.find((d) => d.id === id);
    if (day?.count === 1) this.days.open(day, this.state.project.name, false);
  }
  /** The first sight holds the whole book, the balloon, the letters for the person and the books of the other projects. */
  #first() {
    const { W, D, balloon: b, wheel, letters } = this.layout,
      n = this.state?.project.needsYou ?? 0,
      low = -(this.book.goal ?? 1),
      holds = [
        [-W, low, D + 0.3],
        [W, low, D + 0.3],
        [-W - 0.2, 0, -D],
        [W + 0.2, 0, -D],
        [0, wheel.r, wheel.z],
        [b.x, b.y + 1.6, b.z],
      ];
    if (n) holds.push([0, low, letters.z + 0.7]);
    this.shelf
      .spots(this.tall ? 6 : 13)
      .forEach(([x, z]) => holds.push([x + Math.sign(x) * 3.3, low, z], [x, low, z + 2.4]));
    return { az: 0, el: this.tall ? 0.98 : 0.7, holds, room: 1.02 };
  }
  /** Small surprises, each of them true: the animals greet, the dragon sneezes scraps of paper, the egg moves, the mill whirls, the worm looks out. */
  touched(id) {
    // a chosen tree shines and stands higher than its neighbours, as those of a search do
    this.forest?.lamps.set(id && this.kit.finished.get(keyOf(id)) ? [id] : this.picked);
    if (!id) return;
    if (this.days.day && !this.kit.finished.get(keyOf(id)) && !id.startsWith('day:') && !DRAGON.has(id)) this.days.close(false);
    if (id.startsWith('agent:')) this.crew.hello(id);
    if (id === this.mill.id) this.whirl = 4;
    if (id === this.worm.id) this.hop = 1.2;
    if (DRAGON.has(id)) {
      if (this.dragon.egg) this.dragon.play('wobble');
      else if (!this.dragon.red.size) {
        this.dragon.play('sneeze');
        this.confetti.throw(this.dragon.at(0, HERE), 26, { wide: 0.6 });
      }
    }
  }
  setLook(look) {
    this.look = look;
    this.lamp.set(look, this.book.top.material, this.state.others.length > 0);
    this.book.count(this.state.done.count, this.kit.finished.days, true);
  }
}
const MILL = new THREE.Matrix4();

export default {
  lens: { fov: [29, 35], near: 1, far: 260 },
  picture: { managed: true, shadows: true },
  legend: [
    {
      sign: '≈',
      means: 'The river is the way of the work: ideas, refining, ready, building, review, waiting to land. A pile of paper is a jam.',
    },
    {
      sign: '△',
      means:
        'A task is a sheet, then a folded sheet, then a boat. The hull tells the urgency: pink is urgent, violet medium, blue can wait.',
    },
    {
      sign: '✂',
      means:
        'Animals are agents: foxes build and repair, owls review, herons write, hedgehogs join changes. Lids sink after 10 quiet minutes, after 25 it sleeps.',
    },
    { sign: '▮', means: 'The tabs on a desk are the steps of a run: mint is done, the tall one is now, pale is still to come.' },
    {
      sign: '➳',
      means: 'The birds on a string are the tasks that took this way in the last hour, one bird each. Amber strings lead back.',
    },
    {
      sign: '≋',
      means:
        'The dragon is the landing. A scale is a test file and turns its colour when it has passed. It sleeps when nothing lands. ' +
        'When a page turns, it flies over and lies down on the open one.',
    },
    {
      sign: '⚑',
      means:
        'A red flag: at a desk an agent stopped, on the dragon a test failed. Which file it was is known; its place on the dragon says nothing.',
    },
    {
      sign: '♠',
      means:
        'Every tree is a finished task, the newest in front; a day has one colour, every 500th tree is golden.',
    },
    { sign: '❒', means: 'An opened day is a page of its own. There the colour of a tree tells the urgency, as with the boats.' },
    { sign: '◯', means: 'The balloon carries the version in use. A new version blows up a new one.' },
    { sign: '✉', means: 'Amber letters in front of the book wait for you.' },
  ],
  create: (given) => new PopUp(given),
};
