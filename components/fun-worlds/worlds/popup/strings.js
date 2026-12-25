// strings.js: the ways between the stations: a twisted string from mast to mast, and on it one small paper bird for each task that took
// this way in the last hour. A string is thicker and the birds are quicker where much goes; strings that lead back are amber and hang
// lower. Where the records of the hour have a gap the strings that nobody is known to have taken are only pencilled: a dashed line, and a
// word that says so.
import * as THREE from 'three';
import { HARBOURS } from './layout.js';
import { USUAL, WAYS, isBack, wayPoints } from './ways.js';

const MOST = 90, // one for each two stations, there and back
  BIRDS = 120, // shortcut: more tasks than that on one way in an hour show no more birds, until a project moves so many
  PIECES = 40,
  AT = {},
  TO = {},
  M = new THREE.Matrix4(),
  Q = new THREE.Quaternion(),
  E = new THREE.Euler(0, 0, 0, 'YZX'),
  P = new THREE.Vector3(),
  S = new THREE.Vector3();
const STRING = {
  v: /* glsl */ `attribute vec3 aAhead, aWay; uniform vec4 uTone[${MOST}];
    uniform vec2 uFold; varying vec4 vTone; varying vec2 vAt;
    void main() { int i = int(aWay.x + .5); vec3 q = position; q.y *= position.x < 0. ? uFold.x : uFold.y; vec4 m = viewMatrix * vec4(q, 1.);
      vec3 s = normalize(cross(mat3(viewMatrix) * aAhead, m.xyz));
      float wide = abs(uTone[i].w), w = step(.001, wide) * step(.02, position.x < 0. ? uFold.x : uFold.y) * max(wide, .75 * -m.z / uPx);
      m.xyz += s * aWay.z * w; gl_Position = projectionMatrix * m; vTone = uTone[i];
      vAt = aWay.yz; }`,
  f: /* glsl */ `varying vec4 vTone; varying vec2 vAt; // a width below 0: only pencilled
    void main() { if (vTone.w < 0. && fract(vAt.x * 2.2) > .55) discard;
      float twist = step(.5, fract(vAt.x * 5. + vAt.y * .35));
      gl_FragColor = vec4(mix(vTone.rgb, vTone.rgb * .72 + .02, twist), 1.); }`,
};

const clock = (time) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export class Strings {
  constructor(kit, layout) {
    Object.assign(this, { kit, layout, names: [], paths: {}, now: [], places: [], told: [], open: false });
    this.fold = { value: new THREE.Vector2(1, 1) };
    this.tones = Array.from({ length: MOST }, () => new THREE.Vector4());
    this.mesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      kit.solid(STRING, { uTone: { value: this.tones }, uFold: this.fold }, { side: THREE.DoubleSide }),
    );
    this.mesh.frustumCulled = false;
    kit.scene.add(this.mesh);
    // with a gap in the records the hour is a thing of its own, on the string from which most of the work goes on
    this.hour = { id: 'extra:hour', at: new THREE.Vector3(), size: 0.7, side: 'above', rank: 320, words: null };
    this.#tie(WAYS);
    this.hour.at.copy(this.places[WAYS.indexOf('ready>build')].along[7]);
  }
  /** Ties these ways too: each string is a ribbon that turns its flat side to the eye. */
  #tie(ways) {
    const { kit, layout, paths } = this;
    for (const name of ways) {
      const path = (paths[name] = kit.path(wayPoints(name, layout)));
      this.names.push(name);
      this.now.push({ count: 0, power: 0, goal: 0 });
      this.places.push({ id: `way:${name}`, along: Array.from({ length: 15 }, (_, i) => path.at(i / 14, new THREE.Vector3())), size: 0.16 });
    }
    const pos = [],
      ahead = [],
      way = [],
      index = [];
    this.names.forEach((name, i) => {
      const path = paths[name];
      for (let j = 0; j <= PIECES; j++)
        for (const side of [-1, 1]) {
          path.at(j / PIECES, AT);
          path.ahead(j / PIECES, TO);
          pos.push(AT.x, AT.y, AT.z);
          ahead.push(TO.x, TO.y, TO.z);
          way.push(i, (j / PIECES) * path.length, side);
          if (side > 0 && j < PIECES) {
            const k = pos.length / 3 - 2;
            index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
          }
        }
    });
    const g = new THREE.BufferGeometry();
    g.setIndex(index);
    for (const [k, a] of [
      ['position', pos],
      ['aAhead', ahead],
      ['aWay', way],
    ])
      g.setAttribute(k, new THREE.Float32BufferAttribute(a, 3));
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }
  tone(way) {
    const { ink } = this.kit;
    return isBack(way) ? ink.amber : way === 'done>version' ? ink.gold : ink.station(way.split('>')[1]);
  }
  /** The ways of the last hour. since: from when on they are on record, or null for the whole hour; none at all: nobody knows of any. */
  set(flows, since, instant) {
    const fresh = flows.map((f) => f.id.slice(4)).filter((name) => !this.paths[name]);
    if (fresh.length) this.#tie(fresh);
    this.open = !flows.length || since !== null;
    this.hour.words = !this.open
      ? null
      : flows.length
        ? {
            head: 'A part of the last hour is not known',
            text: `The steps of the tasks are on record only from ${clock(since)}: few birds do not mean a calm hour`,
          }
        : { head: 'The last hour is not known', text: 'No step of a task is on record for it, so the strings between the flags are only pencilled' };
    this.names.forEach((name, i) => {
      const w = flows.find((x) => x.id === `way:${name}`),
        n = this.now[i];
      n.count = w?.count ?? 0;
      n.goal = w?.strength ?? 0;
      if (instant) n.power = n.goal;
    });
    this.told = this.names.map((name, i) => ({ id: `way:${name}`, count: this.now[i].count })).filter((w) => w.count);
  }
  frame(dt, bits, left, right) {
    const { kit } = this;
    this.fold.value.set(left, right);
    this.mesh.visible = left + right > 0.05;
    this.names.forEach((name, i) => {
      const n = this.now[i],
        hot = kit.marked(`way:${name}`);
      n.power = kit.near(n.power, n.goal, 1.5, dt);
      const used = n.count || hot,
        there = used || USUAL.has(name);
      const wide = there ? 0.014 + 0.04 * n.power + (hot ? 0.03 : 0) : 0;
      this.places[i].hidden = !there;
      const c = kit.seen(used ? this.tone(name) : kit.dark ? kit.ink.pale : kit.ink.violet),
        k = used ? 1 : 0.62;
      this.tones[i].set(c.r * k, c.g * k, c.b * k, this.open && !n.count ? -wide : wide);
      const path = this.paths[name],
        size = Math.min(0.34 + 0.16 * n.power, (0.8 * path.length) / Math.max(1, Math.min(BIRDS, n.count))),
        speed = (0.35 + 0.75 * n.power) / path.length;
      kit.travellers(Math.min(BIRDS, n.count), kit.t, speed, (at) => {
        path.at(at, AT);
        path.ahead(at, TO);
        const up = AT.x < 0 ? left : right,
          in_ = Math.min(1, at * 12, (1 - at) * 12),
          flap = 0.35 + 0.65 * Math.abs(Math.cos(kit.t * 5 + at * 40));
        if (up * in_ < 0.02) return;
        E.set(0, Math.atan2(-TO.z, TO.x), Math.asin(kit.clamp(TO.y, -1, 1)));
        const s = size * in_ * up;
        bits.put('bird', M.compose(P.set(AT.x, AT.y * up + 0.02, AT.z), Q.setFromEuler(E), S.set(s, s, s * flap)), this.tone(name));
      });
    });
  }
  /** What went into or out of a station lately: it says how lively its flag is. */
  busy(key) {
    let n = 0;
    this.names.forEach((w, i) => {
      if (w.split('>').includes(key)) n += this.now[i].count;
    });
    return n;
  }
  things() {
    return this.open ? [...this.places, this.hour] : this.places;
  }
}
export const MASTS = HARBOURS.filter((k) => k !== 'landing');
