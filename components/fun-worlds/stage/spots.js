// spots.js: where the things of a world stand on the screen, and which of them a pointer means. Everything here is in pixels of the page.
import * as THREE from 'three';
import { kindOf } from './label-items.js';
import { around } from './pointing.js';

const BIG = 90;                                                     // a thing with a larger radius is a background for labels and no obstacle
const KEPT = 120;                                                   // so many things labels keep off
const DOT = 4;                                                      // a label that hangs on an anchor stands this near to it

export class Spots {
  #matrix = new THREE.Matrix4(); #v = new THREE.Vector3();

  constructor() { this.clear(); this.w = this.h = 1; }
  clear() { this.all = []; this.lit = []; this.bodies = []; this.live = this.book = null; }

  /** World place → pixels, into out: { x, y, deep }; deep <= 0 is behind the eye. */
  project(x, y, z, out) {
    const e = this.#matrix.elements, w = e[3] * x + e[7] * y + e[11] * z + e[15];
    out.x = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w * 0.5 + 0.5) * this.w;
    out.y = (0.5 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w * 0.5) * this.h;
    out.deep = w; return out;
  }
  #radius(size, deep) { return size * this.px / Math.max(0.1, deep); }

  /** Reads the things of this picture. act: the world on show; book: the finished work; names: ids of finished tasks that need a place now. */
  read({ act, book, w, h, names }) {
    const { live, camera } = act;
    Object.assign(this, { live, book, w, h, px: h / 2 / Math.tan(camera.fov * Math.PI / 360) });
    this.#matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); this.bodies = [];
    this.all = live.things().map((t) => this.#spot(t));
    const there = new Set(this.all.map((s) => s.id));
    this.lit = [...names].filter((id) => !there.has(id)).map((id) => this.finished(id)).filter(Boolean);
  }
  /** x, y, r: where the label belongs; hit: what a pointer finds; big: how large the thing itself is, whatever its label hangs on. */
  #spot(t) {
    const anchor = t.anchor ?? t.at ?? t.along[t.along.length >> 1], o = this.project(anchor.x, anchor.y, anchor.z, {});
    const r = this.#radius(t.size, o.deep), s = { id: t.id, x: o.x, y: o.y, r, big: r, label: t.label, rank: t.rank, side: t.side, words: t.words };
    s.seen = o.deep > 0 && !t.hidden && !this.live.hides?.(anchor); s.hit = s;
    if (t.along) {
      s.line = []; s.r = Math.max(3, r); if (s.seen) for (const p of t.along) { this.project(p.x, p.y, p.z, o); if (o.deep > 0) s.line.push(o.x, o.y); }
    } else if (t.anchor && t.at) {
      this.project(t.at.x, t.at.y, t.at.z, o); s.big = this.#radius(t.size, o.deep); s.hit = { x: o.x, y: o.y, r: s.big }; s.r = DOT;
    }
    for (const [x, y, z, size] of t.body ?? []) { this.project(x, y, z, o); if (o.deep > 0) this.bodies.push([o.x, o.y, this.#radius(size, o.deep), t.id]); }
    return s;
  }
  /** What labels had better leave visible, as [x, y, radius, id]: named bodies, then what works, fails or lands, and the waiting tasks last. */
  obstacles() {
    const { w, h } = this, free = [...this.all, ...this.lit].filter((s) => s.seen && !s.line && s.hit.r < BIG && s.hit.x > 0 && s.hit.x < w && s.hit.y > 0
      && s.hit.y < h), waits = (s) => kindOf(s.id) === 'task';
    return [...this.bodies, ...[...free.filter((s) => !waits(s)), ...free.filter(waits)].slice(0, KEPT).map((s) => [s.hit.x, s.hit.y, s.hit.r, s.id])];
  }

  // ----- finished work: thousands of places, asked one by one or looked through when somebody points -----
  /** The place in the world of a finished task, as [x, y, z], or null. */
  finishedPlace(id) {
    const f = id.startsWith('task:') ? this.book?.get(id.slice(5)) : null, at = f && this.live?.finishedAt?.(); if (!at || f.n > at.count) return null;
    const i = (f.n - 1) * 3; return at.places[i + 2] === undefined ? null : [at.places[i], at.places[i + 1], at.places[i + 2]];
  }
  finished(id) {
    const p = this.finishedPlace(id); if (!p) return null;
    const o = this.project(...p, {}), s = { id, x: o.x, y: o.y, r: Math.max(4, this.#radius(this.live.finishedAt().size ?? 0.2, o.deep)),
      seen: o.deep > 0 && !this.live.hides?.(this.#v.set(...p)) };
    s.big = s.r; s.hit = s; return s;
  }
  #finishedNear(x, y, reach) {
    const at = this.live?.finishedAt?.(), out = [], o = {}; if (!at) return out;
    const n = Math.min(at.count, this.book.list.length, at.places.length / 3);
    for (let i = 0; i < n; i++) {
      this.project(at.places[i * 3], at.places[i * 3 + 1], at.places[i * 3 + 2], o); if (o.deep <= 0) continue;
      const r = Math.max(2, this.#radius(at.size ?? 0.2, o.deep)), far = Math.hypot(o.x - x, o.y - y) - r; if (far > reach) continue;
      if (!this.live.hides?.(this.#v.fromArray(at.places, i * 3))) out.push({ id: this.book.list[i].id, x: o.x, y: o.y, r });
    }
    return out;
  }

  // ----- pointing -----
  /** One thing by its name, a finished task too, or null. */
  get(id) { return this.all.find((s) => s.id === id) ?? this.lit.find((s) => s.id === id) ?? this.finished(id); }
  /** What lies within reach of a point, the best first. label: { id, x, y } of the label at this point, which means its thing. */
  under(x, y, { reach, most, touch = false, label = null }) {
    const spots = [...this.all.filter((s) => s.seen).map((s) => ({ ...s.hit, id: s.id, line: s.line })), ...this.#finishedNear(x, y, reach)],
      list = around(spots, x, y, reach, most);
    // a finger covers many small things: it means a way only where nothing else is
    if (touch) list.sort((a, b) => (kindOf(a.id) === 'way') - (kindOf(b.id) === 'way'));
    if (!label) return list;
    return [[...spots, ...this.lit].find((s) => s.id === label.id) ?? { ...label, r: 4 }, ...list.filter((s) => s.id !== label.id)];
  }
}
