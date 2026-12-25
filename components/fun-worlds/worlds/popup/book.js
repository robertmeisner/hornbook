// book.js: the book itself: two pages, the block of sheets under them, the cover, the leaf that turns, the wheel of the hours, and the
// desk around it. What stands on the page asks `fold` how far it is up: everything lies flat while a leaf passes over it.
import * as THREE from 'three';
import { TAU, spring } from '../../stage/kit/ease.js';
import { clutter } from './clutter.js';
import { PIECES, leafLine, leafShare } from './leaf.js';
import { card, printed } from './paper.js';
import { printDesk, printEdge, printSky } from './prints.js';
import { printSpread } from './spread.js';
import { canvas, plain, texture } from './sheets.js';
import { edge, leafShape, page } from './sheet-shapes.js';
import { Shade } from './shade.js';
import { RISES, foldOf, noted, turnTo } from './turn.js';

const FINE = { wide: 74, tall: 92 }; // pixels of print for one unit
const REST = 2, // seconds that the book lies still before a new version turns the next page, so that the open one can be read
  CALM = 1.4; // so fast is such a turn in the replay: the eye can follow it
const thickness = (done) => (done ? 0.2 + 1.15 * (1 - Math.exp(-done / 1500)) : 0.12);

export class Book {
  constructor(kit, layout, { card, river, seats }) {
    Object.assign(this, {
      kit,
      layout,
      river,
      seats,
      turn: null, // the leaf in the air: its spreads, its seconds (leaf.js), and how far everything stood when it began (turn.js)
      then: null, // where it goes when this leaf lies
      flyer: null, // who flies over the leaf: is asked how long it must wait, and told where it goes
      calm: false, // the last leaf rose for a new version, and not to a day or back
      rest: 0, // seconds since the last turn
      lag: 1,
      line: new Float32Array((PIECES + 1) * 3), // the leaf as it is now
      share: 0,
      open: 'now',
      left: 'now',
      right: 'now',
      age: 0,
      thick: thickness(0),
      hour: null,
      edged: -1,
    });
    const { W, D, tall } = layout;
    const k = FINE[tall ? 'tall' : 'wide'],
      own = (x) => kit.own(x),
      mesh = (g, m) => {
        const x = new THREE.Mesh(g, m);
        x.castShadow = x.receiveShadow = true;
        kit.scene.add(x);
        return x;
      };
    this.shade = new Shade(); // of whom flies over the paper
    const paper = (map, colour) => printed(map, colour, this.shade);
    this.sheets = { now: this.#sheet(k) }; // and `day`, `next` and `third`, when they are needed
    this.fine = k;
    this.dice = kit.dice(11);
    this.pages = [-1, 1].map((s) => {
      const m = mesh(page(layout, s), paper(this.sheets.now.map));
      m.castShadow = false;
      return m;
    });
    this.leafs = [0, 1].map(() => {
      const m = mesh(leafShape(), paper(this.sheets.now.map));
      m.visible = false;
      m.frustumCulled = false;
      return m;
    });
    this.blank = own(printEdge([], 0, this.dice));
    this.edges = [-1, 1].map((s) => mesh(edge(layout, s), paper(this.blank)));
    this.cover = mesh(new THREE.BoxGeometry(W * 2 + 0.7, 0.16, D * 2 + 0.6), paper(own(texture(plain())), '#5a36b4'));
    this.sky = own(printSky(this.dice));
    this.sky.center.set(0.5, 0.5);
    const half = new THREE.CircleGeometry(layout.wheel.r, 56, 0, Math.PI),
      a = half.attributes.position,
      uv = half.attributes.uv;
    for (let i = 0; i < a.count; i++) uv.setXY(i, a.getX(i) / layout.wheel.r / 2 + 0.5, a.getY(i) / layout.wheel.r / 2 + 0.5);
    this.wheel = mesh(half, paper(this.sky));
    this.wheel.material.color.setScalar(1.35); // the sky is brighter than paper
    this.wheel.position.z = layout.wheel.z;
    this.#desk(mesh, card);
  }
  #sheet(k) {
    const c = canvas(this.layout.W * 2 * k, this.layout.D * 2 * k);
    return { c, map: this.kit.own(texture(c)) };
  }
  #desk(mesh, card) {
    const d = this.dice;
    this.desk = new THREE.Group();
    this.kit.scene.add(this.desk);
    this.top = mesh(new THREE.PlaneGeometry(170, 170), printed(this.kit.own(printDesk(d)), '#ffffff', this.shade));
    this.top.rotation.x = -Math.PI / 2;
    this.top.castShadow = false;
    this.desk.add(this.top, mesh(clutter(this.layout, d), card));
  }

  print(name, blank) {
    if (this.printed === `${name}/${blank}`) return;
    this.printed = `${name}/${blank}`;
    const { c, map } = this.sheets.now;
    printSpread(c, this.layout, { name, blank, river: this.river, seats: this.seats, dice: this.kit.dice(5) });
    map.needsUpdate = true;
    this.blankProject = blank;
  }
  /** The edge gets a new print when a few more tasks are done, not for each one, and in another look (anew). */
  count(done, days, anew = false) {
    this.goal = thickness(done);
    if (Math.abs(done - this.edged) < 12 && this.edged >= 0 && !anew) return;
    this.edged = done;
    const old = this.edges[0].material.map,
      m = this.edges[0].material;
    m.map = this.kit.own(printEdge(days, done, this.kit.dice(9), `#${this.kit.ink.gold.getHexString()}`));
    if (old !== this.blank) this.kit.drop(old);
  }
  /**
   * Turn to the spread of a day; paint draws it. key: which day it is; back: it is earlier than what is open. Answers the name of its sheet: a sheet
   * that lies open is never printed anew, a day that is opened from another one has a sheet of its own until the leaf has passed.
   */
  toDay(paint, { key, instant = false, back = true } = {}) {
    const on = instant ? 'day' : this.#sheetFor(key),
      sheet = (this.sheets[on] ??= this.#sheet(this.fine));
    paint(sheet.c);
    sheet.key = key;
    sheet.map.needsUpdate = true;
    if (this.open !== on || instant) this.#start(on, { instant, back });
    return on;
  }
  #sheetFor(key) {
    const { turn, open, sheets } = this,
      air = turn && turn.s < turn.flat ? turn : null;
    const seen = air ? [air.from, air.to] : [open],
      same = air && seen.find((on) => on !== 'now' && sheets[on].key === key);
    if (same) return same; // the same day once more: the leaf goes on, or back
    if (air && open !== 'now' && (this.then || leafShare(air, air.s) <= 0)) return open; // nobody has seen it yet
    return ['day', 'next', 'third'].find((on) => !seen.includes(on)); // what the leaf in the air carries stays as it is
  }
  toNow(instant) {
    if (this.open !== 'now') this.#start('now', { instant, back: false });
  }
  /** The show of a new version: a leaf goes over and everything unfolds again. A version that comes soon after a turn has no leaf of its own. */
  leaf() {
    if (this.rest >= REST && this.open === 'now' && !this.kit.still && this.age > 4) this.#start('now', { back: false, calm: true });
  }
  #start(to, { instant = false, back, calm = false }) {
    const { turn: old, open, flyer } = this,
      { W } = this.layout;
    this.open = to;
    this.then = null;
    this.calm = calm;
    this.rest = 0;
    if (instant || this.kit.still) {
      this.#end();
      flyer?.stand(to);
      return;
    }
    const stands = (on) => noted((x) => (old ? foldOf(old, x, on, W) : on === open ? this.opening(x) : 0), W);
    Object.assign(this, turnTo(to, { old, open, back, wait: flyer?.wait() ?? 0, stands }));
    const { turn } = this;
    if (turn !== old && !turn.begin) this.lag = turn.back ? -1 : 1; // a new leaf
    flyer?.fly({ ...turn, rise: turn.rise - turn.s, flat: turn.flat - turn.s });
  }
  #end() {
    this.left = this.right = this.open;
    this.turn = null;
    this.share = 0;
    this.#wear();
    for (const l of this.leafs) l.visible = false;
  }
  #wear() {
    this.pages[0].material.map = this.sheets[this.left].map;
    this.pages[1].material.map = this.sheets[this.right].map;
  }
  /** Can anything of this spread be seen now? */
  shows(on) {
    return this.turn ? on === this.turn.from || on === this.turn.to : on === this.open;
  }

  /** How far a thing at x stands up on the spread `on` ('now', or the sheet of a day): 1 it stands, 0 it lies flat, 1.1 for a moment when it springs up. */
  fold(x, on = 'now') {
    if (this.turn) return foldOf(this.turn, x, on, this.layout.W);
    return on === this.open ? this.opening(x) : 0;
  }
  /** At the first sight the whole book unfolds. */
  opening(x) {
    return this.age > 5 ? 1 : spring((this.age - 0.25 - Math.abs(x) * 0.045) / 1.3);
  }

  // ----- each picture -----
  frame(dt, { hour, instant }) {
    const { kit, layout, turn } = this;
    this.age += kit.still ? 9 : dt;
    this.rest = turn ? 0 : this.rest + dt;
    this.thick += ((this.goal ?? this.thick) - this.thick) * (kit.still || instant ? 1 : 1 - Math.exp(-dt * 3));
    for (const e of this.edges) e.scale.y = this.thick;
    for (const p of this.pages) p.scale.y = Math.min(1, this.thick / 0.4); // a thin book has no deep fold
    this.cover.position.y = -this.thick - 0.08;
    this.desk.position.y = -this.thick - 0.17;
    if (turn) {
      const step = dt * this.haste;
      turn.s += step;
      if (!turn.begin && turn.s > turn.rise && turn.s - step <= turn.rise) this.kit.sound('page'); // a new leaf rises
      if (turn.s >= turn.flat && this.then) this.#start(this.then.to, this.then);
      else if (turn.s >= turn.flat + RISES) this.#end();
      else this.#bend(turn, step);
    }
    const up = this.fold(0.01);
    this.wheel.scale.set(1, Math.max(0.001, up), 1);
    this.wheel.visible = up > 0.01;
    this.hour ??= hour;
    let way = hour - this.hour;
    way -= Math.round(way / 24) * 24;
    this.hour = (this.hour + way * (kit.still || instant ? 1 : 1 - Math.exp(-dt * 6)) + 24) % 24;
    this.sky.rotation = -(this.hour / 24 - 0.5) * TAU;
  }
  /** In the replay a turn to a day or back is over in about a second. That for a new version takes its time. */
  get haste() {
    if (this.kit.pace <= 1) return 1;
    return this.calm ? CALM : this.kit.pace * 1.5;
  }
  /** The leaf hangs behind its own edge while it moves. Its front carries what is turned away, its back what comes. */
  #bend(turn, dt) {
    const { W, D } = this.layout,
      { s, rise, flat, back } = turn,
      on = s > rise - 0.04 && s < flat + 0.04;
    this.left = this.right = turn.from;
    if (s > rise) this[back ? 'left' : 'right'] = turn.to;
    if (s > flat) this[back ? 'right' : 'left'] = turn.to;
    this.#wear();
    this.lag += ((back ? -1 : 1) - this.lag) * (1 - Math.exp(-dt * 7));
    this.share = leafShare(turn, s);
    const line = leafLine(this.share, back, this.lag, W, this.line),
      right = back ? turn.to : turn.from,
      left = back ? turn.from : turn.to; // the print on its two sides
    this.leafs.forEach((l, side) => {
      l.visible = on;
      if (!on) return;
      l.material.map = this.sheets[side ? left : right].map;
      const p = l.geometry.attributes.position,
        uv = l.geometry.attributes.uv;
      for (let i = 0; i <= PIECES; i++) {
        const off = side ? -0.012 : 0.012, // the two prints lie back to back and must not touch
          b = line[i * 3 + 2],
          high = Math.max(0.04, line[i * 3 + 1] + 0.04 + Math.cos(b) * off),
          wide = line[i * 3] - Math.sin(b) * off,
          u = side ? 0.5 - i / PIECES / 2 : 0.5 + i / PIECES / 2;
        p.setXYZ(i, wide, high, -D);
        p.setXYZ(i + PIECES + 1, wide, high, D);
        uv.setXY(i, u, 1);
        uv.setXY(i + PIECES + 1, u, 0);
      }
      p.needsUpdate = uv.needsUpdate = true;
      l.geometry.computeVertexNormals();
    });
  }
}
