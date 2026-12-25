// forest.js: all finished work as a forest of folded paper trees on the hills, one tree for each task, day beside day. The graphics card
// folds, plants and lights them, so 2,500 trees cost one call and no work in a picture.
import * as THREE from 'three';
import { clamp } from '../../stage/kit/ease.js';
import { steady } from './chance.js';
import { forest, ridge } from './hills.js';
import { WHITE, cut, folded, glue, poly } from './paper.js';
import { dayHue } from './sheets.js';

const SPARE = 300,
  TALL = { high: 1.12, medium: 0.98, low: 0.84 },
  SHADE = '#ddd2f2',
  GOLDEN = 500,
  KINDS = { wide: [0, 0, 1, 1, 2], tall: [0, 0, 0, 2, 1] }; // pines, round ones and slim firs; small round ones look like gravel
const HEAD = /* glsl */ `attribute vec4 aAt, aTree; attribute float aLit, aShape; uniform float uNow, uLit; uniform vec2 uFold;
  float grown() { float k = clamp((uNow - aTree.z) / .9, 0., 1.); return k >= 1. ? 1. : 1. - cos(k * 7.5) * exp(-k * 4.6) * (1. - k); }
  float own(float k) { return fract(sin(aTree.x * k) * 437.5); }
  mat2 spun(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }`;
const PLACE = /* glsl */ `float up = aAt.x < 0. ? uFold.x : uFold.y;
  float big = step(.01, up) * aAt.w * grown() * step(abs(aShape - aTree.y), .5) * (1. + uLit * (aLit * .9 - .12));
  transformed = position * big; transformed.x *= .8 + .6 * own(91.7); transformed.xz = spun(aTree.x) * transformed.xz;
  transformed.x += transformed.y * (own(37.3) - .5) * .3; transformed += aAt.xyz; transformed.y *= up;`;

/** A tree of two halves with a crease; aShape says which of the three it is. */
function shapes() {
  const half = (pts, s) => folded([pts.map(([x, y, z = 0]) => [x * s, y, z])], s < 0 ? WHITE : SHADE),
    tier = (w, a, b) =>
      [-1, 1].map((s) =>
        half(
          [
            [0, a, 0.1],
            [w, a],
            [0, b],
          ],
          s,
        ),
      );
  const trunk = () =>
      folded(
        [
          [
            [-0.045, 0, 0],
            [0.045, 0, 0],
            [0.04, 0.34, 0],
            [-0.04, 0.34, 0],
          ],
        ],
        '#b99a86',
      ),
    crown = [
      [0, 0.24, 0.1],
      [0.27, 0.3],
      [0.44, 0.54],
      [0.4, 0.84],
      [0.2, 1.06],
      [0, 1.12, 0.06],
    ];
  const make = [
    glue(trunk(), tier(0.42, 0.22, 0.72), tier(0.33, 0.52, 1.0), tier(0.22, 0.8, 1.32)),
    glue(
      trunk(),
      [-1, 1].map((s) => half(crown, s)),
    ),
    glue(trunk(), tier(0.29, 0.22, 0.95), tier(0.2, 0.66, 1.45)),
  ];
  const of = make.flatMap((g, i) => Array(g.attributes.position.count).fill(i)),
    out = glue(make);
  out.setAttribute('aShape', new THREE.Float32BufferAttribute(of, 1));
  return out;
}

export class Forest {
  constructor(kit, layout, { count, days, paper }) {
    Object.assign(this, { kit, layout, paper, count: 0, blank: !count });
    const list = kit.finished.list,
      room = (this.room = Math.max(list.length, count) + SPARE),
      kinds = KINDS[layout.tall ? 'tall' : 'wide'],
      newest = days.length > 1 ? days.at(-1).from : Infinity,
      { at, size } = forest(
        room,
        layout,
        days.map((d) => d.from).filter(Boolean),
      );
    this.lamps = kit.lamps({ spare: SPARE + Math.max(0, count - list.length) });
    this.places = new Float32Array(room * 3);
    this.foot = at;
    const base = kit.own(shapes()),
      g = (this.shape = kit.own(new THREE.InstancedBufferGeometry())),
      own = (w) => new THREE.InstancedBufferAttribute(new Float32Array(room * w), w);
    for (const k of ['position', 'normal', 'uv', 'color', 'aShape']) g.setAttribute(k, base.attributes[k]);
    g.setAttribute('aAt', own(4));
    g.setAttribute('aTree', own(4));
    g.setAttribute('aTint', own(3));
    g.setAttribute('aLit', this.lamps.attribute);
    g.instanceCount = 0;
    const C = new THREE.Color(),
      last = Math.max(1, days.length - 1);
    const dayOf = [];
    days.forEach((d, i) => {
      for (let k = 0; k < d.count; k++) dayOf[d.from + k] = i / last;
    });
    for (let i = 0; i < room; i++) {
      const a = steady(`a${i}`),
        b = steady(`b${i}`),
        p = list[i]?.priority,
        gold = (i + 1) % GOLDEN === 0,
        fresh = i >= newest,
        // many low ones and here and there a high one, as in a real wood; the newest day stands a little higher
        s = 0.6 * size * (gold ? 2.1 : (0.58 + 0.24 * a + 1.05 * b ** 4) * (TALL[p] ?? 0.98) * (fresh ? 1.25 : 1));
      g.attributes.aAt.setXYZW(i, at[i * 3], at[i * 3 + 1], at[i * 3 + 2], s);
      g.attributes.aTree.setXYZW(i, (a - 0.5) * 0.9, gold ? 0 : kinds[Math.floor(steady(`k${i}`) * kinds.length)], -99, gold ? 1 : 0);
      this.places.set([at[i * 3], at[i * 3 + 1] + s * 0.6, at[i * 3 + 2]], i * 3);
      if (gold) C.setRGB(1, 1, 1); // takes the shared gold
      else C.setHSL(dayHue(dayOf[i] ?? 1) + (a - 0.5) * 0.06, 0.82, (fresh ? 0.62 : 0.52) + steady(`c${i}`) * 0.24);
      C.toArray(g.attributes.aTint.array, i * 3);
    }
    this.fold = { value: new THREE.Vector2(1, 1) };
    const mine = { uNow: kit.uniforms.uNow, uLit: this.lamps.uniforms.uLit, uFold: this.fold, uGold: { value: kit.ink.gold } },
      m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, mine);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', `#include <common>\n${HEAD} attribute vec3 aTint; uniform vec3 uGold; varying vec4 vTree; varying float vHigh;`)
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal.xz = spun(aTree.x) * objectNormal.xz;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${PLACE} vTree = vec4(mix(aTint, uGold, aTree.w), aLit); vHigh = position.y;`);
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec4 vTree; varying float vHigh; uniform float uLit; uniform vec3 uGold;')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          // darker towards the foot, so that each tree stands out against the one behind it
          vec3 tint = vTree.rgb * mix(.5, 1.12, smoothstep(.05, .95, vHigh)) * mix(1., .3, uLit * (1. - vTree.a));
          diffuseColor.rgb *= mix(tint, uGold, uLit * vTree.a * .8);`,
        )
        .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * (.1 + .32 * uLit * vTree.a);');
    };
    const shadow = kit.own(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide }));
    shadow.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, mine);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', `#include <common>\n${HEAD}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${PLACE}`);
    };
    const mesh = (this.mesh = new THREE.Mesh(g, m));
    mesh.customDepthMaterial = shadow;
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = true;
    kit.scene.add(mesh);
    this.#hills();
  }
  /** The hills: sheets of card behind each other, in two halves on either side of the fold. In a new project they are still white. */
  #hills() {
    const { layout, kit } = this,
      { W, hills } = layout,
      tones = [
        ['#66d3b4', '#3aa99c'],
        ['#78bdf0', '#5491dd'],
        ['#8aa0ff', '#6377ea'],
        ['#a58dff', '#7f68e6'],
        ['#c08bf5', '#9a66d8'],
        ['#dd95ea', '#b56cc8'],
        ['#ec9ddb', '#c874b6'],
        ['#f5abd3', '#d383ae'],
      ],
      put = [];
    for (let r = 0; r < hills.sheets; r++)
      for (const s of [-1, 1])
        for (const [k, z] of [
          [1, 0],
          [0.72, 0.07],
        ]) {
          const from = s * 0.05,
            to = s * (W - (k < 1 ? 0.75 : 0.35)),
            p = [[from, 0]];
          for (let i = 0; i <= 26; i++) {
            const x = from + ((to - from) * i) / 26;
            p.push([x, Math.max(0.05, ridge(r, x, layout) * k - (1 - k) * 0.2)]);
          }
          p.push([to, 0]);
          put.push(
            cut(poly(s < 0 ? p.reverse() : p), this.blank ? ['#fff8ec', '#eee4f2'][k < 1 ? 1 : 0] : tones[r][k < 1 ? 1 : 0], {
              z: hills.front - r * hills.step + z,
              depth: 0.06,
              edge: 0.7,
            }),
          );
        }
    if (this.hill) {
      this.hill.removeFromParent();
      this.hill.geometry.dispose();
    }
    this.hill = new THREE.Mesh(glue(put), this.paper);
    this.hill.castShadow = this.hill.receiveShadow = true;
    kit.scene.add(this.hill);
  }

  /** So many are done now. New ones grow after `wait` seconds, when their bird has arrived. */
  set(count, instant, wait = 0) {
    const n = Math.min(this.room, count),
      a = this.shape.attributes.aTree,
      from = this.count;
    this.count = this.shape.instanceCount = n;
    this.mesh.visible = n > 0;
    if (this.blank === n > 0) {
      this.blank = !n;
      this.#hills();
    }
    if (n <= from) return;
    for (let i = from; i < n; i++) a.setZ(i, instant || this.kit.still ? -99 : this.kit.now + wait + (i - from) * 0.05);
    a.clearUpdateRanges();
    a.addUpdateRange(from * 4, (n - from) * 4);
    a.needsUpdate = true;
  }
  /** The place of tree number n (from 1), or null. */
  tree(n) {
    return n && n <= this.room ? [0, 1, 2].map((i) => this.places[n * 3 - 3 + i]) : null;
  }
  frame(dt, foldLeft, foldRight) {
    this.lamps.frame(dt);
    this.fold.value.set(foldLeft, foldRight);
    const up = Math.min(foldLeft, foldRight);
    this.hill.scale.y = clamp(up, 0.002, 1.2);
    this.hill.visible = up > 0.004;
  }
}
