// day.js: an opened day. The book turns to the spread of that day, and every task that was finished on it stands there as a tree of its own,
// with its number printed under it. While the spread is open, the places of the finished work are those on the pages.
import * as THREE from 'three';
import { smooth } from '../../stage/kit/ease.js';
import { steady } from './chance.js';
import { daySpread, nestOf } from './places.js';
import { jitter, printDay } from './prints.js';

const GONE = -80,
  SHAPE = { high: 'pine', medium: 'fir', low: 'round' },
  C = new THREE.Color(),
  WHITE = new THREE.Color(1, 1, 1),
  M = new THREE.Matrix4(),
  O = new THREE.Vector3(),
  Q = new THREE.Quaternion(),
  E = new THREE.Euler(),
  S = new THREE.Vector3();

export class OpenDay {
  constructor(kit, layout, book, forest) {
    Object.assign(this, { kit, layout, book, forest, day: null, places: null, spreads: new Map(), nest: nestOf(layout) });
  }
  /** The day that all of these finished tasks make together, or null when they are something else (one task, a search). */
  dayOf(ids) {
    if (!ids?.length) return null;
    const { finished } = this.kit,
      one = finished.get(ids[0].slice(ids[0].indexOf(':') + 1));
    if (!one) return null;
    const day = finished.days.find((d) => d.day === one.day);
    return day && day.count === ids.length && ids.every((id) => finished.get(id.slice(id.indexOf(':') + 1))?.day === one.day) ? day : null;
  }
  open(day, name, instant) {
    if (this.day === day) return;
    const back = !this.day || (day.day ?? '') < (this.day.day ?? '');
    this.day = day;
    const items = day.items,
      spread = (this.spread = daySpread(items.length, this.layout));
    this.places ??= new Float32Array(this.forest.places.length);
    this.places.fill(GONE);
    items.forEach((t, i) => {
      const { x, z } = spread.spots[i];
      this.places.set([x, spread.size * 0.6, z], (t.n - 1) * 3);
    });
    const sub = `${items.length.toLocaleString('en-GB')} ${items.length === 1 ? 'task' : 'tasks'} finished`;
    const on = this.book.toDay(
      (c) =>
        printDay(c, this.layout, {
          heading: day.day ? day.name : 'Before the days were counted',
          sub,
          items,
          spread,
          name,
          dice: this.kit.dice(steady(day.id) * 1e6),
        }),
      { key: day.id, instant, back },
    );
    // the trees of two days can be seen for a moment, when one day is opened straight from another
    const was = this.spreads.get(on),
      seen = was && this.book.fold(-1, on) > 0.02;
    this.spreads.set(on, { id: day.id, items, spread, since: seen ? (was.id === day.id ? was.since : this.kit.now) : -9 });
  }
  close(instant) {
    if (!this.day) return;
    this.day = null;
    this.book.toNow(instant);
  }
  /** Is a place away because another spread is open? */
  away(place) {
    return place.y < GONE / 2;
  }
  view() {
    const { W, D, tall } = this.layout;
    return {
      az: 0,
      el: tall ? 0.82 : 0.8,
      holds: [
        [-W, 0, D],
        [W, 0, D],
        [-W, 0, -D],
        [W, 0, -D],
        [0, 1.4, -D],
        [this.nest.x + 4.2 * this.nest.size, (tall ? 12 : 7.4) * this.nest.size, this.nest.z], // the head of the dragon; on a phone under the headline
      ],
      room: 1.03,
    };
  }
  /** The dragon on this page, for who has chosen it. */
  nestView() {
    const { x, z, size } = this.spread.nest,
      { tall } = this.layout;
    return {
      az: 0.12,
      el: 0.5,
      holds: [
        [x - 9.2 * size, 1, z, 0.5],
        [x + 9.8 * size, 6.5 * size, z, 0.5],
        [x, 0, z + (tall ? 3.4 : 3), 0.4],
      ],
    };
  }
  frame(bits) {
    for (const [on, spread] of this.spreads) if (this.book.shows(on)) this.#trees(bits, on, spread);
  }
  #trees(bits, on, { items, spread, since }) {
    const { kit } = this,
      wind = kit.still ? 0 : 1,
      grown = smooth(kit.now - since, 0, 0.4); // when the page was printed anew in the air, new trees grow
    items.forEach((t, i) => {
      const { x, z } = spread.spots[i],
        up = this.book.fold(x, on) * grown;
      if (up < 0.01) return;
      const s = spread.size * 0.78 * jitter(t.key, 0.88, 1.1) * (kit.marked(t.id) ? 1.22 : 1),
        a = steady(t.key);
      E.set(-(1 - up) * 1.5, (a - 0.5) * 0.5, Math.sin(kit.t * 1.1 + a * 20) * 0.02 * wind);
      C.copy(kit.ink.priority(t.priority)).lerp(WHITE, 0.22);
      bits.put(SHAPE[t.priority] ?? 'pine', M.compose(O.set(x, 0, z), Q.setFromEuler(E), S.set(s, s, s * Math.max(0.05, up))), C);
    });
  }
}
