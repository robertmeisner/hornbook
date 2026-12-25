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
import { Lamp } from './lamp.js';
import { layoutOf } from './layout.js';
import { legend } from './legend.js';
import { DRAGON, keyOf, things } from './names.js';
import { Bits, card } from './paper.js';
import { frontRow, seatsFor } from './places.js';
import { fibre } from './sheets.js';
import { Puff } from './puff.js';
import { River } from './river.js';
import { Shelf } from './shelf.js';
import { MASTS, Strings } from './strings.js';
import { letters, masts, mill, small, wound } from './small.js';
import { view } from './views.js';
import { mast } from './ways.js';

const MOST = 1500,
  GOLDEN = 500,
  FEW = 6, // so many finished tasks that are sought are never left out as hidden
  RUSH = 0.12, // a label that is placed while the eye flies or the book unfolds keeps a bad place
  HERE = new THREE.Vector3(),
  v = (x, y, z) => new THREE.Vector3(x, y, z);
const ON_A_DAY = new Set(['landing', 'landed', 'dropped', 'test-failed']); // the dragon lies on the page of a day too: what it lives through is told there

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
    this.breathe = 0.05;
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
    masts(this, bits, fold, t);
    mill(this, dt, bits, fold(this.layout.mill.x));
    letters(this, dt, bits, t);
    small(this, dt, bits, t, up);
    if (state.landing?.failed.length && book.opening(4) > 0.5) wound(this, bits, t);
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
    return things(this);
  }
  view(id) {
    return view(this, id);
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
export default {
  lens: { fov: [29, 35], near: 1, far: 260 },
  picture: { managed: true, shadows: true },
  legend,
  create: (given) => new PopUp(given),
};
