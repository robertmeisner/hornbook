// stage-spots.js: where the things of a world stand on the screen, in pixels, and which of them a point of the screen means.
import * as THREE from 'three';
import { around } from './pointing.js';

const DOT = 4;                                                      // pixels: a label that hangs on an anchor stands this near to it

export class Spots {
  #matrix = new THREE.Matrix4(); #v = new THREE.Vector3(); #live = null; #book = null; #w = 1; #h = 1; #px = 1;
  /** All things of the last picture, and the finished tasks that are lit, pointed at or chosen. */
  things = []; lit = [];
  /** The world whose things are looked at and the finished work, or nothing. */
  use(live = null, book = null) { this.things = []; this.lit = []; this.#live = live; this.#book = book; }

  /** After each picture. lamps: the lit finished tasks by name, or null; marks: the ids that are pointed at and chosen. */
  read(camera, { w, h, lamps = null, marks = [] }) {
    const live = this.#live; this.lit = []; this.#w = w; this.#h = h;
    this.#px = h / 2 / Math.tan(camera.fov * Math.PI / 360); this.#matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.things = live.things().map((t) => this.#spot(t));
    const ids = new Set([...(lamps && lamps.length <= 60 ? lamps : []), ...marks.filter((id) => id && !this.things.some((s) => s.id === id))]);
    for (const id of ids) { const s = this.#finished(id); if (s) this.lit.push(s); }
  }
  /** World place → pixels, into out: { x, y, deep }; deep <= 0 is behind the eye. */
  #project(x, y, z, out) {
    const e = this.#matrix.elements, w = e[3] * x + e[7] * y + e[11] * z + e[15];
    out.x = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w * 0.5 + 0.5) * this.#w;
    out.y = (0.5 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w * 0.5) * this.#h;
    out.deep = w; return out;
  }
  #radius(size, deep) { return size * this.#px / Math.max(0.1, deep); }

  /** x, y, r: where the label belongs; hit: what a pointer finds; big: how large the thing itself is, whatever its label hangs on. */
  #spot(t) {
    const anchor = t.anchor ?? t.at ?? t.along[t.along.length >> 1], o = this.#project(anchor.x, anchor.y, anchor.z, {}), r = this.#radius(t.size, o.deep);
    const s = { id: t.id, x: o.x, y: o.y, r, big: r, label: t.label, rank: t.rank, side: t.side, words: t.words };
    s.seen = o.deep > 0 && !t.hidden && !this.#live.hides?.(anchor); s.hit = s;
    if (t.along) {
      s.line = []; s.r = Math.max(3, r); if (s.seen) for (const p of t.along) { this.#project(p.x, p.y, p.z, o); if (o.deep > 0) s.line.push(o.x, o.y); }
    } else if (t.anchor && t.at) {
      this.#project(t.at.x, t.at.y, t.at.z, o); s.big = this.#radius(t.size, o.deep); s.hit = { x: o.x, y: o.y, r: s.big }; s.r = DOT;
    }
    return s;
  }

  // ----- the finished tasks: thousands of places in one row of numbers, looked at only when somebody asks for one -----
  /** The place of a finished task in the world, or null. */
  placeOf(id) {
    const f = id.startsWith('task:') ? this.#book?.get(id.slice(5)) : null, at = f && this.#live?.finishedAt?.(), i = f ? (f.n - 1) * 3 : 0;
    return !at || f.n > at.count || at.places[i + 2] === undefined ? null : [at.places[i], at.places[i + 1], at.places[i + 2]];
  }
  #finished(id) {
    const p = this.placeOf(id); if (!p) return null; const o = this.#project(...p, {});
    const s = { id, x: o.x, y: o.y, r: Math.max(4, this.#radius(this.#live.finishedAt().size ?? 0.2, o.deep)),
      seen: o.deep > 0 && !this.#live.hides?.(this.#v.set(...p)) };
    s.big = s.r; s.hit = s; return s;
  }
  #finishedNear(x, y, reach) {
    const at = this.#live.finishedAt?.(), out = [], o = {}; if (!at) return out; const n = Math.min(at.count, this.#book.list.length, at.places.length / 3);
    for (let i = 0; i < n; i++) {
      this.#project(at.places[i * 3], at.places[i * 3 + 1], at.places[i * 3 + 2], o); if (o.deep <= 0) continue;
      const r = Math.max(2, this.#radius(at.size ?? 0.2, o.deep)); if (Math.hypot(o.x - x, o.y - y) - r > reach) continue;
      if (this.#live.hides?.(this.#v.fromArray(at.places, i * 3))) continue; out.push({ id: this.#book.list[i].id, x: o.x, y: o.y, r });
    }
    return out;
  }

  // ----- asking -----
  /** The things within reach of a point, the best first: [{ id, x, y, r }]. */
  near(x, y, reach, most) {
    if (!this.#live) return []; const seen = this.things.filter((s) => s.seen).map((s) => ({ ...s.hit, id: s.id, line: s.line }));
    return around([...seen, ...this.#finishedNear(x, y, reach)], x, y, reach, most);
  }
  /** One thing by its name, a finished task too, or null. */
  find(id) { return this.things.find((s) => s.id === id) ?? this.lit.find((s) => s.id === id) ?? (this.#live && this.#finished(id)); }
}
