// puppet.js: one agent as a paper puppet: its parts around their pins, its desk with the tabs of the steps, the breath of a sleeper and the flag
// of one that stopped.
import * as THREE from 'three';
import { smooth } from '../../stage/kit/ease.js';
import { PINS } from './animals.js';
import { MINT, RED } from './paper.js';

const M = new THREE.Matrix4(),
  N = new THREE.Matrix4(),
  O = new THREE.Vector3(),
  Q = new THREE.Quaternion(),
  E = new THREE.Euler(),
  S = new THREE.Vector3(),
  C = new THREE.Color();
const DROWSY = 10, // minutes without a sign of life until the lids sink
  SLEEP = 25; // and until the head lies on the desk
const DULL = new THREE.Color(0.5, 0.46, 0.56),
  FRESH = new THREE.Color(1, 1, 1),
  ASLEEP = new THREE.Color(0.8, 0.8, 0.92),
  DONE = new THREE.Color(MINT),
  STOP = new THREE.Color(RED),
  NEXT = new THREE.Color('#ddd3ea');
const coatOf = (animal, seed) => (animal === 'fox' ? ['fox', 'fox1', 'fox2'][Math.floor(seed * 3)] : animal);
/** 0 awake, 0.5 with sinking lids, 1 asleep: by the minutes since the last sign of life. */
function tiredness(crew, a, dt) {
  const { quietMinutes: quiet, stopped } = a.data,
    goal = stopped || quiet === null || quiet < DROWSY ? 0 : quiet < SLEEP ? 0.5 : 1;
  return (a.tired = a.tired === undefined || crew.kit.still ? goal : crew.kit.near(a.tired, goal, 2.5, dt));
}

/** One animal with its tool, its desk and what tells its state. */
export function puppet(crew, bits, a, dt, { pop, fold, jump = 0 }) {
  const { kit } = crew,
    d = a.data,
    stopped = Boolean(d.stopped),
    up = pop * fold;
  if (up < 0.01) return;
  const { animal, tool } = a.trade,
    coat = coatOf(animal, a.seed),
    pins = PINS[animal],
    tired = tiredness(crew, a, dt),
    nap = smooth(tired, 0.5, 1);
  const life = stopped ? 0 : (d.life ?? 0) * (1 - nap),
    amp = kit.still ? 0 : life,
    s = a.size * (kit.marked(a.id) ? 1.07 : 1),
    { x, z } = a.at,
    colour = stopped ? DULL : C.copy(FRESH).lerp(ASLEEP, nap);
  a.T = (a.T ?? a.seed * 9) + dt * (0.35 + life * 0.65);
  const T = a.T;
  let hi = crew.wave.get(a.id) ?? 0;
  if (hi > 0) {
    hi -= dt;
    crew.wave.set(a.id, hi);
    hi = Math.sin(hi * 14) * 0.5;
  } else hi = 0;
  const high = jump + Math.max(0, hi) * 0.35;
  E.set(-(1 - up) * 1.5, 0, 0);
  N.compose(O.set(x, 0, z), Q.setFromEuler(E), S.set(s, s, s * kit.clamp(up, 0.04, 1)));
  const part = (kind, px, py, turn, lift = 0, wide = 1) => {
    M.makeRotationZ(turn).setPosition(px, py + lift + high, 0);
    if (wide !== 1) M.scale(S.set(wide, 1, 1));
    bits.put(kind, M.premultiply(N), colour);
  };
  // how far the head hangs: a little with sinking lids, down to the desk asleep or stopped
  const doze = stopped ? 0.2 : Math.min(tired, 0.5) * 0.12 + nap * (animal === 'heron' ? 0.1 : 0.2),
    breath = nap ? Math.sin(kit.t * 1.1 + a.seed * 9) * 0.02 : Math.sin(T * 2) * 0.018 * amp,
    writes = tool === 'nib' ? (Math.sin(T * 9) * 0.05 + Math.sin(T * 1.3) * 0.09) * amp : 0;
  const looks = tool === 'lens' ? Math.sin(T * 0.9) * 0.16 * amp : Math.sin(T * 0.7) * 0.06 * amp,
    beat = tool === 'stamp' ? Math.max(0, Math.sin(T * 2.2)) ** 3 * 0.32 : 0;
  const reach = {
      scissors: Math.sin(T * 2.3) * 0.14,
      lens: Math.sin(T * 0.9) * 0.3,
      needle: Math.sin(T * 3.1) * 0.32,
      stamp: beat,
      nib: 0,
    }[tool],
    arm = reach * amp + hi * 1.4 - doze * 1.5;
  part(`${coat}.tail`, pins.tail[0], pins.tail[1] + 0.1, Math.sin(T * 1.6) * 0.16 * pins.sway * amp);
  part(`${coat}.body`, 0, 0.1, 0, breath);
  const head = [pins.head[0], pins.head[1] + 0.1 - doze * 1.1, looks + writes - doze * (animal === 'heron' ? 0.5 : 0.9), breath * 1.6];
  part(`${coat}.head`, ...head);
  if (tired > 0.25) part(`${coat}.${tired > 0.75 ? 'shut' : 'half'}`, ...head);
  part(`${coat}.arm`, pins.arm[0], pins.arm[1] + 0.1, arm);
  const hx = pins.arm[0] + Math.cos(arm - 0.35) * 0.5,
    hy = pins.arm[1] + 0.1 + Math.sin(arm - 0.35) * 0.5;
  if (tool === 'scissors') part(tool, hx, hy + 0.08, -0.5 + arm * 0.6, 0, 0.55 + (0.6 * Math.abs(Math.sin(T * 4.2)) - 0.4) * amp + 0.4);
  else if (tool === 'lens') part(tool, hx, hy + 0.25, -0.35 + arm * 0.5);
  else if (tool === 'needle') part(tool, hx, hy + 0.1, -0.45 + arm);
  else if (tool === 'stamp') part(tool, hx, hy + 0.12 + beat * 0.5, 0.05);
  if (nap > 0.05) snore(crew, bits, x, z, s * nap * up);
  desk(crew, bits, a, x, z, s, up);
  if (stopped) raiseFlag(crew, bits, a, x, z, s, up);
}
/** Three paper Z over a sleeper. They rise and sway a little and stand still in reduced motion. */
function snore(crew, bits, x, z, s) {
  for (let i = 0; i < 3; i++) {
    const sway = Math.sin(crew.kit.t * 0.9 - i * 0.8) * 0.06,
      k = s * (0.75 + i * 0.32);
    M.makeRotationZ(-0.16 + sway * 1.5)
      .scale(S.set(k, k, k))
      .setPosition(x + (0.62 + i * 0.34 + sway) * s, (2.05 + i * 0.42) * s, z + 0.1);
    bits.put('zed', M);
  }
}
/** The desk and on its front one tab for each step: mint is done, the tall one is now, pale is still to come. In the past the steps are not known. */
function desk(crew, bits, a, x, z, s, up) {
  const { kit } = crew,
    d = a.data,
    n = d.steps.length,
    at = (px, py, pz, w, h) => {
      E.set(-0.36, 0, 0);
      return M.compose(O.set(x + px * s, py * s * up, z + pz * s), Q.setFromEuler(E), S.set(w * s, h * s * up, s));
    };
  M.makeScale(s, s * up, s).setPosition(x, 0, z);
  bits.put('bench', M);
  C.copy(d.stopped ? kit.ink.red : kit.ink.kind(d.kind)).lerp(FRESH, 0.12);
  if (!n || d.step === null) {
    bits.put('tab', at(0, 0.24, 1.32, 2.4, 0.13), C);
    return;
  }
  const w = 2.5 / n;
  for (let i = 0; i < n; i++)
    bits.put(
      'tab',
      at((i - (n - 1) / 2) * w, 0.14, 1.36, w - 0.07, i === d.step ? 0.46 : 0.24),
      i === d.step ? C : i < d.step ? DONE : NEXT,
    );
}
function raiseFlag(crew, bits, a, x, z, s, up) {
  const { kit } = crew;
  a.flag = kit.still ? 1 : Math.min(1, (a.flag ?? 0) + kit.dt * 1.8 * kit.pace);
  const k = s * kit.spring(a.flag) * up * 1.06;
  M.makeRotationY(Math.sin(kit.t * 3.1) * 0.1)
    .scale(S.set(k, k, k))
    .setPosition(x - 1.3 * s, 0.05, z + 0.15);
  bits.put('flag', M);
  O.set(x - 0.9 * s, 2.2 * s, z);
  const top = (crew.top ??= new THREE.Vector3());
  top.set(O.x - 0.36 * s, O.y + 4.5, O.z);
  kit.lights.glow(O, 2.6 * s, STOP, 0.85 * up, 'call');
  kit.lights.beam(O, top, 0.14, 0.03, STOP, 0.75 * up, 'pillar');
}
