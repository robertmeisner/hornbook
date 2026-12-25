// book.js: the book itself: two pages, the block of sheets under them, the cover, the leaf that turns, the wheel of the hours, and the
// desk around it. What stands on the page asks `fold` how far it is up: everything lies flat while a leaf passes over it.
import * as THREE from 'three';
import { TAU, clamp, spring } from '../../stage/kit/ease.js';
import { PIECES, leafLine, leafShare } from './leaf.js';
import { INK, card, cut, glue, oval, poly, printed } from './paper.js';
import { printDesk, printEdge, printSky } from './prints.js';
import { printSpread } from './spread.js';
import { canvas, plain, texture } from './sheets.js';
import { Shade } from './shade.js';
import { RISES, foldOf, noted, turnTo } from './turn.js';

const FINE = { wide: 74, tall: 92 }; // pixels of print for one unit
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
      const m = mesh(this.#page(s), paper(this.sheets.now.map));
      m.castShadow = false;
      return m;
    });
    this.leafs = [0, 1].map(() => {
      const m = mesh(this.#leafShape(), paper(this.sheets.now.map));
      m.visible = false;
      m.frustumCulled = false;
      return m;
    });
    this.blank = own(printEdge([], 0, this.dice));
    this.edges = [-1, 1].map((s) => mesh(this.#edge(s), paper(this.blank)));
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
    const { W, D, tall } = this.layout,
      d = this.dice,
      pencil = glue(
        cut(
          poly([
            [0, -0.16],
            [5.2, -0.16],
            [5.2, 0.16],
            [0, 0.16],
          ]),
          '#ff7dbd',
          { depth: 0.3, edge: 0 },
        ),
        cut(
          poly([
            [5.2, -0.16],
            [5.95, 0],
            [5.2, 0.16],
          ]),
          '#ffe0b8',
          { z: 0.02, depth: 0.26, edge: 0 },
        ),
        cut(
          poly([
            [5.75, -0.045],
            [5.98, 0],
            [5.75, 0.045],
          ]),
          INK,
          { depth: 0.32, edge: 0 },
        ),
        cut(
          poly([
            [-0.5, -0.16],
            [0, -0.16],
            [0, 0.16],
            [-0.5, 0.16],
          ]),
          '#8b5cff',
          { depth: 0.3, edge: 0 },
        ),
      );
    pencil
      .rotateX(-Math.PI / 2)
      .rotateY(1.9)
      .translate(W + 1.5, 0, tall ? 9 : 5.4);
    const scraps = Array.from({ length: 30 }, (_, i) => {
      const a = d() * TAU,
        r = 1.06 + d() * 0.32,
        s = 0.14 + d() * 0.3;
      return cut(
        i % 2
          ? poly([
              [0, 0],
              [s, s * 0.3],
              [s * 0.4, s],
            ])
          : oval(0, 0, s * 0.42, s * 0.42, 10),
        ['#ff7dbd', '#8b5cff', '#36c9ff', '#fff3e2', '#7cf0c4'][i % 5],
        { depth: 0.02 },
      )
        .rotateX(-Math.PI / 2)
        .rotateY(d() * 6)
        .translate(clamp(Math.cos(a) * 1.5, -1, 1) * W * r, 0.01, clamp(Math.sin(a) * 1.5, -1, 1) * D * r);
    });
    this.desk = new THREE.Group();
    this.kit.scene.add(this.desk);
    this.top = mesh(new THREE.PlaneGeometry(170, 170), printed(this.kit.own(printDesk(d)), '#ffffff', this.shade));
    this.top.rotation.x = -Math.PI / 2;
    this.top.castShadow = false;
    this.desk.add(this.top, mesh(glue(pencil, scraps), card));
  }

  // ----- shapes -----
  #dip(x) {
    return -0.3 * Math.exp(-Math.abs(x) / 0.42);
  }
  #page(side) {
    const { W, D } = this.layout,
      p = [],
      u = [],
      index = [];
    for (let i = 0; i <= 20; i++) {
      const x = side * (i / 20) ** 2.2 * W;
      for (const z of [-D, D]) {
        p.push(x, this.#dip(x), z);
        u.push((x + W) / (2 * W), z < 0 ? 1 : 0);
      }
      if (i) {
        const a = i * 2 - 2;
        index.push(...(side > 0 ? [a, a + 1, a + 2, a + 1, a + 3, a + 2] : [a, a + 2, a + 1, a + 1, a + 2, a + 3]));
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
    g.setIndex(index);
    g.computeVertexNormals();
    return g;
  }
  /** The front and the outer side of the block of sheets; it is one high and is stretched to the thickness of the book. */
  #edge(side) {
    const { W, D } = this.layout,
      p = [],
      u = [],
      quad = (...c) => {
        for (const i of [0, 1, 2, 0, 2, 3]) {
          p.push(...c[i].slice(0, 3));
          u.push(c[i][3], c[i][1] < -0.9 ? 0 : 1);
        }
      };
    for (let i = 0; i < 14; i++) {
      const [a, b] = [i, i + 1].map((n) => side * (n / 14) ** 2 * W).sort((x, y) => x - y),
        h = (x) => this.#dip(x) * 0.8;
      quad([a, -1, D, (a + W) / W / 2], [b, -1, D, (b + W) / W / 2], [b, h(b), D, (b + W) / W / 2], [a, h(a), D, (a + W) / W / 2]);
    }
    const f = side < 0 ? -D : D;
    quad([side * W, -1, f, 0], [side * W, -1, -f, 1], [side * W, 0, -f, 1], [side * W, 0, f, 0]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
    g.computeVertexNormals();
    return g;
  }
  #leafShape() {
    const g = new THREE.PlaneGeometry(1, 1, PIECES, 1);
    g.attributes.position.setUsage(THREE.DynamicDrawUsage);
    return g;
  }

  // ----- what is printed -----
  /** Prints the spread of now; again only when the project was blank and is no longer. */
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
  /** The show of a new version: a leaf goes over and everything unfolds again. */
  leaf() {
    if (!this.turn && this.open === 'now' && !this.kit.still && this.age > 4) this.#start('now', { back: false });
  }
  #start(to, { instant = false, back }) {
    const { turn: old, open, flyer } = this,
      { W } = this.layout;
    this.open = to;
    this.then = null;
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
    this.thick += ((this.goal ?? this.thick) - this.thick) * (kit.still || instant ? 1 : 1 - Math.exp(-dt * 3));
    for (const e of this.edges) e.scale.y = this.thick;
    for (const p of this.pages) p.scale.y = Math.min(1, this.thick / 0.4); // a thin book has no deep fold
    this.cover.position.y = -this.thick - 0.08;
    this.desk.position.y = -this.thick - 0.17;
    if (turn) {
      turn.s += dt * this.haste;
      if (turn.s >= turn.flat && this.then) this.#start(this.then.to, this.then);
      else if (turn.s >= turn.flat + RISES) this.#end();
      else this.#bend(turn, dt * this.haste);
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
  /** In the replay everything that has to do with a leaf is over in about a second. */
  get haste() {
    return this.kit.pace > 1 ? this.kit.pace * 1.5 : 1;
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
