// veil.js: one short darkness that leaves only what waits for the person bright: when the world opens on it, and when something new waits.
import * as THREE from 'three';
import { smooth } from '../../stage/kit/ease.js';
import { MOST } from './waits.js';

const ROOM = 6.5, DEEP = 0.8;                                        // how far round each gem it leaves the picture open, and how dark it is elsewhere
const FALLS = 0.7, HOLD = 2.6, RISES = 1;                            // seconds until it is dark, until it goes, and that it takes to go
const AGAIN = 60000;                                                 // at most one in a minute, by the clock of the facts: a world's own starts anew with it
/** The page makes a world anew for another shape of the window or another look, so these outlive one world: when the last began, and the veil on show. */
let last = -Infinity, shown = null;
/** For tests: nothing was played yet. */
export const forget = () => { last = -Infinity; shown = null; };

const VEIL = {
  v: /* glsl */`uniform vec4 uGem[${MOST}]; varying vec2 vQ; varying vec3 vGem[${MOST}];
    void main() { vQ = position.xy * vec2(projectionMatrix[1][1] / projectionMatrix[0][0], 1.); gl_Position = vec4(position.xy, 0., 1.);
      for (int i = 0; i < ${MOST}; i++) { vec4 e = projectionMatrix * viewMatrix * vec4(uGem[i].xyz, 1.); float w = max(e.w, .1);
        vGem[i] = vec3(e.xy / w * vec2(projectionMatrix[1][1] / projectionMatrix[0][0], 1.), e.w > .1 ? uGem[i].w * projectionMatrix[1][1] / w : 0.); } }`,
  f: /* glsl */`uniform float uDark; varying vec2 vQ; varying vec3 vGem[${MOST}];
    void main() { float open = 0.;
      for (int i = 0; i < ${MOST}; i++) if (vGem[i].z > 0.) open = max(open, 1. - smoothstep(.35, 1., distance(vQ, vGem[i].xy) / vGem[i].z));
      gl_FragColor = vec4(0., 0., 0., uDark * ${DEEP} * (1. - open)); }`,
};

/** What waits for the person now: each task with what is asked, and the station the task stands at. The same asked twice of one task is two things. */
function waiting({ alarms, tasks }) {
  const at = new Map(tasks.map((t) => [t.key, t.station])), now = new Map();
  for (const { kind, task, action } of alarms) {
    if (kind !== 'needs' || !task) continue;
    let id = `${task} ${action}`; while (now.has(id)) id += ' again';
    now.set(id, { task, station: at.get(task) });
  }
  return now;
}
/** What was seen stays known while it is away, for a project can be unreadable for a while. Once its task stands at another station it is done with, and
 * waits anew when it comes back. */
function kept(seen, { tasks }) {
  const at = new Map(tasks.map((t) => [t.key, t.station]));
  return [...seen].filter(([, { task, station }]) => !station || !at.has(task) || at.get(task) === station);
}

export class Veil {
  /** A world made anew takes over what the one on show knows, so that a darkness under way goes on and none begins twice. */
  constructor(kit) {
    const { project = null, seen = new Map(), asks = false, age = Infinity, amount = 0 } = shown ?? {};
    Object.assign(this, { kit, project, seen, asks, age, amount, dark: 0, calm: false, time: 0 });
    this.uniforms = { uDark: { value: 0 }, uGem: { value: Array.from({ length: MOST }, () => new THREE.Vector4()) } };
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), kit.light(VEIL, this.uniforms, { depthTest: false }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 9; this.mesh.visible = false; kit.scene.add(this.mesh);
  }
  /** gems: the places of what waits, as [x, y, z]. */
  show(state, { moments, gems }) {
    const { key, needsYou: n } = state.project, bad = state.trouble || moments.some((m) => m.tone === 'bad');
    this.time = state.time; this.calm = Boolean(n) && !bad && !state.past;
    if (gems.length) this.uniforms.uGem.value.forEach((g, i) => { const at = gems[i]; if (at) g.set(at[0], at[1], at[2], ROOM); else g.w = 0; });
    if (state.past || n === null) return;                            // the past is no news, and neither is a number nobody knows
    // The first number of a project asks for one. After that a number can grow because a project is read again, so what is new is a thing it never saw:
    // after a long gap, the past or a new list of finished work the page tells no moments. The moment tells it where a thing has no name.
    const first = key !== this.project, seen = first ? new Map() : this.seen, now = waiting(state);
    this.asks ||= first || moments.some((m) => m.kind === 'needs') || [...now.keys()].some((id) => !seen.has(id));
    this.project = key; this.seen = new Map([...kept(seen, state), ...now]);
  }
  /** busy: the person looks at one thing or at finished work. It counts as played from the first picture, for nobody saw a world that never drew one. */
  frame(dt, busy) {
    const { kit } = this, free = this.calm && !busy && kit.dark && !kit.still && !(kit.pace > 1); shown = this;
    if (this.asks && free && Math.abs(this.time - last) >= AGAIN) { last = this.time; this.age = 0; }
    this.asks = false; this.age += dt; if (!free) this.age = Math.max(this.age, HOLD);
    this.amount = !kit.dark ? 0 : this.age < HOLD ? Math.min(1, this.amount + dt / FALLS) : Math.max(0, this.amount - dt / RISES);
    this.dark = this.uniforms.uDark.value = smooth(this.amount); this.mesh.visible = this.dark > 0;
  }
  dispose() { if (shown === this) shown = null; }
}
