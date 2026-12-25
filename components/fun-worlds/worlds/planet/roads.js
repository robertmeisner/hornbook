// roads.js: the ways between the stations. A road shines and carries sledges with small trees: exactly as many as tasks went along it in the last hour.
import * as THREE from 'three';
import { FLYING, WAYS, dirOf, isBack, placeOf, pointAt } from './places.js';
import { C, Shape, at, ball, box, cone, cyl, soft, standAt } from './shape.js';

const MOST = 16,
  BUSIEST = 40,
  STEP = 24,
  QUIET = new THREE.Color('#8d83b5'), // a way back that nobody took: amber says that a task did go back
  A = {},
  B = {},
  M = new THREE.Matrix4(),
  T = new THREE.Matrix4();
const NAMES = Object.keys(WAYS);

/** A way over the round ground: the places are joined softly, then laid on the planet. */
function roadPath(kit, places) {
  const flat = kit.path(places.map(([p, a, h = 0]) => ({ x: p, y: a, z: h }))),
    out = [];
  for (let i = 0; i <= STEP; i++) {
    flat.at(i / STEP, A);
    out.push({ ...pointAt(A.x, A.y, A.z + 0.05, {}) });
  }
  return kit.path(out, { per: 3 });
}
/** A journey through the air between two points, over the bend of the planet. */
export function hop(kit, from, to, rise = 1.4) {
  const p = placeOf(from, {}),
    q = placeOf(to, {}),
    a = new THREE.Vector3().copy(dirOf(p.p, p.a)),
    b = new THREE.Vector3().copy(dirOf(q.p, q.a)),
    out = [],
    w = Math.max(1e-3, a.angleTo(b)),
    far = Math.min(1.6, 0.35 + w);
  for (let i = 0; i <= 14; i++) {
    const k = i / 14,
      u = Math.sin((1 - k) * w) / Math.sin(w),
      v = Math.sin(k * w) / Math.sin(w),
      h = kit.mix(p.h, q.h, k) + Math.sin(k * Math.PI) * rise * far;
    out.push([0, 1, 2].map((c) => (a.getComponent(c) * u + b.getComponent(c) * v) * (8 + h)));
  }
  return kit.path(out, { per: 3 });
}

export class Roads {
  constructor(kit, look) {
    this.kit = kit;
    this.paths = Object.fromEntries(NAMES.map((n) => [n, roadPath(kit, WAYS[n])]));
    this.look = look;
    this.flows = new Map();
    this.traffic = new Map(NAMES.map((n) => [n, this.#way(n, this.paths[n])]));
    const f = () => new Float32Array(MOST);
    this.uniforms = {
      uPower: { value: f() },
      uHot: { value: f() },
      uRun: { value: f() },
      uTone: { value: Array.from({ length: MOST }, () => new THREE.Color()) },
    };
    this.mesh = new THREE.Mesh(
      this.#ribbons(),
      look.make({
        uniforms: this.uniforms,
        head: `@in vec3 aOut; @in vec4 aRoad; varying vec4 vRoad; varying vec3 vTone; varying vec3 vRun;
          uniform float uPower[${MOST}], uHot[${MOST}], uRun[${MOST}];
        uniform vec3 uTone[${MOST}];`,
        // on every road arrows point the way; where work goes along it, a running light takes over
        // aRoad: which way, how far along it in units, which side, how far from its nearer end
        vertex: `int w = int(aRoad.x + .5); vRoad = aRoad; vTone = uTone[w]; vRun = vec3(uPower[w], uHot[w], uRun[w]);
        transformed += aOut * aRoad.z * (.2 + .16 * uPower[w]);`,
        paint: `float s = abs(vRoad.z), mid = smoothstep(.5, .3, s), on = min(1., vRun.x * 3.);
        float dash = smoothstep(.0, .25, fract(vRoad.y * 1.6 - vRun.z)) * smoothstep(1., .55, fract(vRoad.y * 1.6 - vRun.z));
        float arrow = fract(vRoad.y * 1.25 + s * .42), sign = smoothstep(.0, .06, arrow) * smoothstep(.3, .24, arrow) * smoothstep(.62, .5, s);
        diffuseColor.rgb = mix(diffuseColor.rgb, vTone, .05 + .4 * smoothstep(.68, .84, s) + .5 * sign * (1. - .7 * on));
        shine = max(smoothstep(.66, .84, s) * (.12 + .6 * on), mid * dash * on * (.45 + .4 * vRun.x)) + vRun.y * .5;
        tone = mix(vTone, vec3(1.), .18 + .3 * vRun.y);`,
      }),
    );
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    kit.scene.add(this.mesh);
    const sledge = new Shape()
      .add(soft(0.66, 0.1, 0.46, 0.03), '#ffffff', at(0, 0.12, 0), { smooth: true, glow: 0.7 })
      .add(box(0.7, 0.05, 0.05), C.woodDark, at(0, 0.04, 0.17))
      .add(box(0.7, 0.05, 0.05), C.woodDark, at(0, 0.04, -0.17))
      .add(cyl(0.05, 0.05, 0.12, 5), C.wood, at(0, 0.2, 0))
      .add(cone(0.24, 0.36, 7), (x, y) => (y > 0 ? '#d9fff0' : '#8fe8c8'), at(0, 0.42, 0), { glow: 0.3 })
      .add(cone(0.17, 0.3, 7), (x, y) => (y > 0 ? '#ffffff' : '#b4f5dc'), at(0, 0.62, 0), { glow: 0.45 });
    const lantern = new Shape()
      .add(cyl(0.2, 0.14, 0.34, 8), C.candle, at(0, 0, 0), { glow: 1 })
      .add(cone(0.21, 0.14, 8), '#fffbe6', at(0, 0.24, 0), { glow: 1 })
      .add(ball(0.05, 0), C.magenta, at(0, -0.22, 0), { glow: 1 });
    this.sledges = kit.crowd(sledge.build(), look.solid, 420, { colour: true, cast: true });
    this.lanterns = kit.crowd(lantern.build(), look.solid, 60);
  }
  /** What goes on along one way. on: the sledges, k along it; thing: the way as something one can point at. */
  #way(name, path) {
    const along = Array.from({ length: 11 }, (_, i) => path.at(0.06 + i * 0.088, new THREE.Vector3()));
    return { path, on: [], goal: 0, strength: 0, power: 0, wait: 0, back: false, thing: { id: `way:${name}`, along, size: 0.24 } };
  }
  #ribbons() {
    const pos = [],
      out = [],
      road = [],
      index = [],
      u = new THREE.Vector3(),
      d = new THREE.Vector3(),
      s = new THREE.Vector3(),
      n = 40;
    NAMES.forEach((name, w) => {
      if (FLYING.has(name)) return;
      const p = this.paths[name],
        o = pos.length / 3;
      for (let i = 0; i <= n; i++) {
        p.at(i / n, u);
        p.ahead(Math.min(0.999, i / n), d);
        s.copy(u).normalize().cross(d).normalize();
        for (const side of [-1, 1]) {
          pos.push(u.x, u.y, u.z);
          out.push(s.x, s.y, s.z);
          road.push(w, (i / n) * p.length, side, 0);
        }
        if (i) {
          const k = o + i * 2;
          index.push(k - 2, k, k - 1, k - 1, k, k + 1);
        }
      }
    });
    const g = new THREE.BufferGeometry(),
      f = (a, k) => new THREE.Float32BufferAttribute(a, k),
      count = pos.length / 3;
    g.setIndex(index);
    g.setAttribute('position', f(pos, 3));
    g.setAttribute(
      'normal',
      f(
        pos.map((v) => v / 8),
        3,
      ),
    );
    g.setAttribute('aOut', f(out, 3));
    g.setAttribute('aRoad', f(road, 4));
    g.setAttribute('color', f(new Array(count).fill([0.66, 0.6, 0.86]).flat(), 3));
    g.setAttribute('glow', f(new Float32Array(count), 1));
    g.setAttribute('house', f(new Float32Array(count), 1));
    return g;
  }
  /** The way of a journey: a road if there is one, else through the air. */
  way(actor, from, to, end) {
    return this.paths[`${from}>${to}`] ?? hop(this.kit, actor.at, end);
  }
  /** What went along the ways in the last hour. Somebody may go where no road is: that way leads through the air, with as many sledges. */
  set(flows, instant) {
    this.flows = new Map(flows.map((w) => [w.id.slice(4), w]));
    for (const name of this.flows.keys()) {
      const [from, to] = name.split('>').map((key) => this.#endOf(key));
      if (!this.traffic.has(name) && from && to) this.traffic.set(name, this.#way(name, hop(this.kit, from, to)));
    }
    for (const [name, t] of this.traffic) {
      const w = this.flows.get(name);
      t.goal = Math.min(BUSIEST, w?.count ?? 0);
      t.strength = w?.strength ?? 0;
      if (w || !t.on.length) t.back = Boolean(w?.back);
      if (instant || this.kit.still) {
        t.on = Array.from({ length: t.goal }, (_, i) => ({ k: (i + 0.5) / t.goal, gone: false }));
        t.power = t.strength;
      }
    }
  }
  frame(dt) {
    const { kit, look, uniforms: u } = this,
      { ink, near } = kit;
    this.sledges.begin();
    this.lanterns.begin();
    for (const [name, t] of this.traffic) {
      const move = kit.still ? 0 : (0.3 + 0.3 * t.strength) * (kit.pace > 1 ? 2 : 1) * dt,
        tone = t.back ? ink.amber : isBack(name) ? QUIET : look.station(name.split('>')[1]),
        i = NAMES.indexOf(name);
      t.power = near(t.power, t.strength, 1.5, dt);
      if (i >= 0) {
        u.uPower.value[i] = t.power;
        u.uHot.value[i] = near(u.uHot.value[i], kit.marked(`way:${name}`) ? 1 : 0, 8, dt);
        u.uRun.value[i] = (u.uRun.value[i] + move * 1.6) % 64;
        u.uTone.value[i].copy(tone);
      }
      this.#drive(t, move / t.path.length, dt);
      for (const s of t.on) this.#carry(t, s.k, FLYING.has(name), tone);
    }
    this.sledges.end();
    this.lanterns.end();
  }
  /** One sledge, or one lantern, at its place on the way. */
  #carry({ path, on }, k, flies, tone) {
    const { kit } = this,
      ends = kit.smooth(k, 0, 0.09) * (1 - kit.smooth(k, 0.91, 1)),
      size = Math.min(0.72, Math.max(0.36, (path.length / on.length) * 1.1)) * ends;
    if (ends < 0.02) return;
    path.at(k, A);
    if (flies) {
      this.lanterns.put(standAt(A, 0, size * 1.1, M, Math.sin(kit.t * 1.6 + k * 21) * 0.05));
      kit.lights.glow(A, 0.5, this.look.candle, 0.5 * ends);
      return;
    }
    path.ahead(k, B);
    this.sledges.put(this.#facing(A, B, size), tone);
  }
  /** Sledges keep their place while the number changes: a new one starts at the beginning, one too many leaves at the end. */
  #drive(t, step, dt) {
    let extra = t.on.length - t.goal;
    for (const s of t.on) {
      s.k += step;
      if (s.k >= 1) {
        if (extra > 0) {
          s.gone = true;
          extra--;
        } else s.k -= 1;
      }
    }
    t.on = t.on.filter((s) => !s.gone);
    t.wait -= dt;
    if (t.on.length < t.goal && t.wait <= 0 && step > 0) {
      t.on.push({ k: 0, gone: false });
      t.wait = Math.min(0.6, dt / step / t.goal);
    }
  }
  /** Something that lies on the ground at a point and looks along a direction with its x axis. */
  #facing(point, ahead, size) {
    const e = M.elements,
      u = U.copy(point).normalize(),
      x = V.copy(ahead).addScaledVector(u, -u.dot(ahead)).normalize(),
      z = W.crossVectors(x, u);
    M.makeBasis(x, u, z);
    e[12] = point.x;
    e[13] = point.y;
    e[14] = point.z;
    return M.multiply(T.makeScale(size, size, size));
  }
  /** All roads, and the ways through the air that somebody took. */
  things() {
    return [...this.traffic].filter(([name]) => this.paths[name] || this.flows.has(name)).map(([, t]) => t.thing);
  }
  #endOf(key) {
    const name = NAMES.find((n) => n.startsWith(`${key}>`));
    if (name) return this.paths[name].at(0, {});
    const last = NAMES.find((n) => n.endsWith(`>${key}`));
    return last ? this.paths[last].at(1, {}) : null;
  }
}
const U = new THREE.Vector3(),
  V = new THREE.Vector3(),
  W = new THREE.Vector3();
