// skyline.js: draws the calendar as a city. Houses and ground are one melted shape that grows with the number of finished tasks; the windows are one call.
import { calendar, windowAt } from './calendar.js';
import { groundParts, park, StreetLamps } from './ground.js';
import { LAND } from './map.js';
import { WINDOW } from './shade.js';

const WALLS = ['#7f6be6', '#5f7fe0', '#a468d8', '#4f93cf', '#c765b4', '#6a68cf', '#8c5fd6', '#547ac2'],
  OLD = ['#a06a9c', '#8a6fb4', '#7a78b8'],
  LINE = '#b9a8ff';

export class Skyline {
  constructor(kit, { parts, plan, solid, uniforms, finished, state }) {
    Object.assign(this, { kit, plan, solid, uniforms, book: finished, parts });
    this.lamps = kit.lamps({ spare: 700 });
    uniforms.uLit = this.lamps.uniforms.uLit;
    this.day = null;
    this.build(state);
  }
  /** The city as it is with all that is on record. Built anew when a day begins, or when today's tower is full. */
  build(state) {
    const { kit, book, plan, parts, uniforms } = this,
      last = book.days.at(-1)?.day,
      today = localDay(state.time),
      day = last && last > today ? last : today;
    const c = (this.city = calendar(book.days, Math.max(book.list.length, state.done.count), day));
    this.day = day;
    Object.assign(c, { x: plan.city[0], z: plan.city[1], pitch: [3.95, 4] });
    for (let i = 0; i < c.places.length; i += 3) {
      c.places[i] += c.x;
      c.places[i + 1] += LAND;
      c.places[i + 2] += c.z;
    }
    const ground = groundParts(kit, parts, plan, c);
    c.isle = ground.isle;
    const p = (...a) => parts.make(...a),
      list = ground.parts,
      dice = kit.dice(5);
    this.best = c.houses.reduce((a, b) => (b.day && b.count > (a?.count ?? 0) ? b : a), null);
    c.houses.forEach((h, i) => {
      h.house = i + 1;
      this.#house(list, (shape, at, size, colour, more) => p(shape, at, size, colour, { house: h.house, ...more }), h, dice);
    });
    for (const g of c.parks) list.push(...park(p, c.x + g.x, c.z + g.z, dice));
    this.streets ??= new StreetLamps(kit, plan, c, uniforms);
    list.push(...this.streets.poles(p));
    if (this.mesh) {
      kit.drop(this.mesh.geometry);
      this.mesh.geometry = parts.melt(list);
    } else {
      this.mesh = new kit.THREE.Mesh(parts.melt(list), this.solid);
      this.mesh.frustumCulled = false;
      this.mesh.layers.enable(1);
      kit.scene.add(this.mesh);
    }
    this.#windows(state);
    this.byDay = new Map(c.houses.filter((h) => h.day).map((h) => [h.day, this.#thing(h)]));
    this.dayThings = [...this.byDay.values()];
  }
  #thing(h) {
    const top = LAND + 0.4 + h.done * h.high,
      x = this.city.x + h.x,
      z = this.city.z + h.z;
    return { id: h.day, at: { x, y: top + 0.5, z }, size: 0.55, label: false, foot: [x, LAND, z], top, house: h };
  }
  #house(list, p, h, dice) {
    const x = this.city.x + h.x,
      z = this.city.z + h.z,
      wall = h.old ? OLD[h.column % 3] : h.now ? '#5fc7b0' : WALLS[(h.tint * 3 + h.column) % WALLS.length],
      foot = LAND + 0.05;
    list.push(p('box', [x, foot, z], [h.wide + 0.5, 0.14, h.deep + 0.5], '#4a3f7c', { house: 0 })); // stays when the house sinks
    if (!h.count && !h.now) return;
    list.push(p('box', [x, foot, z], [h.wide + 0.16, 0.32, h.deep + 0.16], wall, { from: h.now ? -1 : h.from, base: LAND }));
    for (let f = 0; f < h.floors; f++) {
      const y = LAND + 0.35 + f * h.high,
        s = h.slim(f),
        at = { from: h.from + f * h.each, base: y };
      list.push(p('box', [x, y, z], [h.wide * s, h.high, h.deep * s], wall, at));
      if (f % 3 === 2) list.push(p('box', [x, y + h.high - 0.05, z], [h.wide * s + 0.12, 0.07, h.deep * s + 0.12], LINE, at));
    }
    if (h.now) return;
    const top = LAND + 0.35 + h.floors * h.high,
      s = h.slim(h.floors - 1),
      at = { from: h.from + h.count - 1, base: top };
    list.push(p('box', [x, top, z], [h.wide * s + 0.14, 0.12, h.deep * s + 0.14], LINE, at));
    roof(list, p, h, [x, top + 0.12, z], [h.wide * s, h.deep * s], at, dice);
    if (h === this.best)
      list.push(
        p('cone', [x, top + 0.5, z], [0.5, 4.4, 0.5], 'gold', { ...at, glow: 0.75 }),
        p('ball', [x, top + 4.8, z], [0.34, 0.34, 0.34], '#f3eeff', { ...at, glow: 1 }),
      );
  }
  #windows(state) {
    const { kit, city, book, uniforms } = this,
      { THREE } = kit,
      n = city.total,
      pos = new Float32Array(n * 4),
      col = (this.colours = new Float32Array(n * 4)),
      dice = kit.dice(11);
    const unit = new Float32Array(n),
      house = new Float32Array(n);
    for (const h of city.houses) {
      unit.fill(h.unit, h.from, h.from + h.room);
      house.fill(h.house, h.from, h.from + h.room);
    }
    for (let i = 0; i < n; i++) {
      pos.set([city.places[i * 3], city.places[i * 3 + 1], city.places[i * 3 + 2], city.sides[i] + Math.min(0.49, unit[i] * 0.49)], i * 4);
      col[i * 4 + 3] = dice();
    }
    const cat = [2000, 1000, 500, 100, 10].find((k) => k <= state.done.listed);
    this.cat = cat ? { n: cat, key: book.list[cat - 1].key } : null;
    uniforms.uCat.value = cat ? cat - 1 : -9;
    const g = kit.own(new THREE.InstancedBufferGeometry()),
      q = kit.own(new THREE.PlaneGeometry(1, 1));
    g.index = q.index;
    for (const k in q.attributes) g.setAttribute(k, q.attributes[k]);
    g.setAttribute('aPos', new THREE.InstancedBufferAttribute(pos, 4));
    g.setAttribute('aCol', (this.tones = new THREE.InstancedBufferAttribute(col, 4)));
    g.setAttribute('aLit', this.lamps.attribute);
    g.setAttribute('aHouse', new THREE.InstancedBufferAttribute(house, 1));
    g.instanceCount = Math.min(n, this.lamps.attribute.count);
    this.paint();
    if (this.glass) {
      kit.drop(this.glass.geometry);
      this.glass.geometry = g;
      return;
    }
    this.glass = new THREE.Mesh(g, kit.solid(WINDOW, uniforms, { side: THREE.DoubleSide }));
    this.glass.frustumCulled = false;
    this.glass.layers.enable(1);
    kit.scene.add(this.glass);
  }
  /** Warm light in every window, with a breath of the colour of its urgency. */
  paint() {
    const { ink } = this.kit,
      gold = ink.seen.gold,
      warm = this.kit.dark ? [gold.r, gold.g, gold.b] : [1, 0.86, 0.6],
      pick = { high: ink.seen.magenta, medium: ink.seen.violet, low: ink.seen.cyan },
      c = this.colours;
    for (let i = 0; i < c.length / 4; i++) {
      const t = pick[this.book.list[i]?.priority],
        k = t ? 0.46 : 0;
      c[i * 4] = warm[0] + ((t?.r ?? 0) - warm[0]) * k;
      c[i * 4 + 1] = warm[1] + ((t?.g ?? 0) - warm[1]) * k;
      c[i * 4 + 2] = warm[2] + ((t?.b ?? 0) - warm[2]) * k;
    }
    this.tones.needsUpdate = true;
  }
  /** Is there still a window for the next finished task, and is it still the same day? */
  fits(state) {
    return state.past || (state.done.count < this.city.total - 4 && this.day >= localDay(state.time));
  }
  window(n, out) {
    return windowAt(this.city, n, out);
  }
  /** The top of today's tower, where the crane stands, at a number of finished tasks. */
  tip(count) {
    const h = this.city.current,
      floors = Math.max(0, Math.ceil(Math.min(h.room, count - h.from) / h.each));
    return { x: this.city.x + h.x, y: LAND + 0.42 + floors * h.high, z: this.city.z + h.z };
  }
}

/** Every weekday has a roof of its own. */
function roof(list, p, h, [x, y, z], [w, d], at, dice) {
  const add = (shape, dx, dy, dz, size, colour, more) => list.push(p(shape, [x + dx, y + dy, z + dz], size, colour, { ...at, base: y, ...more }));
  if (h.roof === 0) {
    add('tube', w * 0.18, 0.3, 0, [0.9, 0.8, 0.9], '#c98fd0');
    add('cone', w * 0.18, 1.1, 0, [1, 0.4, 1], '#7a5cc8');
    add('box', w * 0.18, 0, 0, [0.6, 0.32, 0.6], '#4a3f7c');
  }
  if (h.roof === 1) add('pyramid', 0, 0, 0, [w * 0.92, 1.5, d * 0.92], '#7fd6ff', { glow: 0.42 });
  if (h.roof === 2) {
    add('box', 0, 0, 0, [w * 0.5, 0.36, d * 0.5], '#5b4d96');
    add('tube', 0, 0.3, 0, [0.09, 2.3, 0.09], '#d9d0ff');
    add('ball', 0, 2.5, 0, [0.2, 0.2, 0.2], '#9fe8ff', { glow: 1 });
  }
  if (h.roof === 3) {
    add('dome', 0, 0, 0, [Math.min(w, d) * 0.94, 2, Math.min(w, d) * 0.94], '#69d8c8', { glow: 0.22 });
    add('tube', 0, 0.98, 0, [0.07, 0.7, 0.07], '#f3eeff', { glow: 0.8 });
  }
  if (h.roof === 4)
    for (let i = 0; i < 4; i++) {
      const s = 0.5 + dice() * 0.4;
      add('ball', ((i % 2) - 0.5) * w * 0.5, -0.08, (Math.floor(i / 2) - 0.5) * d * 0.5, [s, s, s], i % 3 ? '#3fa587' : '#69c79a');
    }
  if (h.roof === 5)
    for (const k of [-0.4, 0, 0.4]) add('box', k * w, 0, d * 0.42, [0.1, 0.9 + (k ? 0 : 0.4), 0.1], k ? '#b06ad0' : '#36c9ff', { glow: 0.95 });
  if (h.roof === 6) {
    add('gable', 0, 0, 0, [w * 0.96, 0.9, d * 0.96], '#b06ad0');
    add('cone', -w * 0.3, 0.2, 0, [0.5, 1.9, 0.5], '#d9d0ff');
  }
  if (h.roof === 7) add('gable', 0, 0, 0, [w * 1.04, 0.95, d * 1.06], h.column % 2 ? '#8f6fc0' : '#7f62b8');
}
/** A day as text in the time of this computer, as finished.js names it. */
function localDay(time) {
  const d = new Date(time),
    two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
