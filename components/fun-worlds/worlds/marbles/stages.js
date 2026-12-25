// stages.js: the agents. Each one is a little theatre on a shelf: the fresher its last sign of life, the brisker its figure works; the lamps on the
// box are the steps of the run; one that stopped lets its arms hang under a red flag.
import * as THREE from 'three';
import { judgeParts, makerParts } from './figures.js';
import { HANGS, poseOf, struck } from './pose.js';
import { Puppets } from './puppets.js';
import { Signs } from './signs.js';
import { stuff } from './stuff.js';
import { BONES, BONE_COUNT, TINTS } from './theatre.js';

const MOST = 96,
  UNKNOWN = 0.5, // how briskly one works of whom no sign of life is on record
  PI = Math.PI;
const JUDGES = new Set(['question', 'review', 'check']);
const ACTS = {
  build: 'hammer',
  repair: 'hammer',
  merge: 'hammer',
  settle: 'polish',
  draft: 'write',
  question: 'weigh',
  review: 'weigh',
  check: 'stamp',
};
/** Which hand and which bench belong to an act. */
const HANDS = {
  hammer: ['handA', 'benchA'],
  polish: ['handB', 'benchB'],
  write: ['handC', 'benchB'],
  weigh: ['handA', 'benchA'],
  stamp: ['handB', 'benchB'],
};
const M1 = new THREE.Matrix4(),
  M2 = new THREE.Matrix4(),
  BASE = new THREE.Matrix4(),
  SIDE = new THREE.Matrix4(),
  BODY = new THREE.Matrix4(),
  HEAD = new THREE.Matrix4(),
  E = new THREE.Euler(),
  Q = new THREE.Quaternion(),
  P = new THREE.Vector3(),
  S = new THREE.Vector3(),
  C = new THREE.Color(),
  PLAIN = new THREE.Color(1, 1, 1),
  RED_WOOD = new THREE.Color(3.4, 0.35, 0.5);
const local = (x, y, z, rx = 0, ry = 0, rz = 0) => M1.compose(P.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz)), S.set(1, 1, 1));

/** Who looks at the work is a judge, who does it a maker. */
const rigOf = (agent) => (JUDGES.has(agent.kind) ? 'judge' : 'maker');

export class Stages {
  constructor(kit, S, beads) {
    Object.assign(this, { kit, beads, items: new Map(), keys: new Map(), night: false, moving: true });
    const common = { bones: BONE_COUNT, tints: Object.keys(TINTS).length, most: MOST, material: stuff };
    this.maker = new Puppets(kit, { ...common, parts: makerParts(S) });
    this.judge = new Puppets(kit, { ...common, parts: judgeParts(S) });
    this.signs = new Signs(kit, beads, S.c.ink);
  }
  get(id) {
    return this.items.get(this.keys.get(id));
  }
  [Symbol.iterator]() {
    return this.items.values();
  }

  /**
   * list: [{ agent, part, high, place(out) }]; part: of the shelves; high: it stands on a shelf that moves.
   * Who changes his work or the part leaves one stage and opens another.
   */
  sync(list, instant) {
    const keyOf = (agent, part) => `${agent.id} ${part} ${rigOf(agent)}`;
    this.keys = new Map(list.map(({ agent, part }) => [agent.id, keyOf(agent, part)]));
    for (const [key, t] of this.items)
      if (this.keys.get(t.id) !== key) {
        if (instant) this.#remove(t);
        else t.leaving = true;
      }
    for (const { agent, part, high, place } of list) {
      const key = keyOf(agent, part);
      let t = this.items.get(key);
      if (!t) {
        t = {
          key,
          id: agent.id,
          rig: rigOf(agent),
          at: { x: 0, y: 0, z: 0, k: 1 },
          goal: {},
          fresh: true,
          pop: instant ? 1 : 0,
          speed: 0,
          wait: instant ? 0 : 0.35,
          phase: this.kit.hash(key),
          life: agent.life ?? UNKNOWN,
          greet: 0,
          beam: 0,
          kick: 0,
          lift: 0,
          spin: 0,
          size: 1,
        };
        this.items.set(key, t);
      }
      Object.assign(t, { agent, high, place, leaving: false, act: ACTS[agent.kind] ?? 'hammer' });
      if (instant) t.fresh = true;
    }
    this.moving = true;
  }
  #remove(t) {
    this.items.delete(t.key);
    this.signs.drop(t.key);
    this.moving = true;
  }
  /** A figure that is touched lifts its hat. */
  greet(id) {
    const t = this.get(id);
    if (t) t.greet = 1;
  }

  /** From where the label of an agent that stopped is hung: under the lowest shelf, where the picture is empty; on a higher shelf from its red flag. */
  flag(t, out) {
    const { x, y, z, k } = t.at;
    if (!t.high) return out.set(x, y - (this.kit.tall ? 0.75 : 0.95), z + 0.56 * k);
    return out.set(x + 0.86 * k, y + 2.08 * k, z + 0.42 * k);
  }
  /** Where the marble of an agent lies, and how it moves there: it hops under the hammer, and goes up and down with the scales. */
  marble(t, out) {
    const { x, y, z, k } = t.at;
    out.x = x + 0.27 * k;
    out.y = y + (1.145 + t.lift) * k - (1 - Math.min(1, t.pop)) * 0.6;
    out.z = z + 0.34 * k;
    return out;
  }

  /** step: how far the upper shelves have moved since the last picture. */
  frame(dt, time, step) {
    if (step) for (const t of this.items.values()) if (t.high) t.at.y += step;
    this.maker.begin();
    this.judge.begin();
    this.moving = false;
    for (const t of [...this.items.values()]) this.#stage(t, dt, time);
    this.maker.end();
    this.judge.end();
  }
  #stage(t, dt, time) {
    const { kit } = this,
      a = t.agent,
      stopped = Boolean(a.stopped);
    this.#stand(t, dt);
    if (t.leaving && t.pop <= 0) {
      this.#remove(t);
      return;
    }
    const rig = this[t.rig],
      i = t.pop > 0.03 ? rig.add() : -1;
    if (i < 0) return;
    const work = !stopped && !t.leaving;
    t.size = t.at.k * (0.35 + 0.65 * t.pop) * (kit.marked(t.id) ? 1.05 : 1);
    BASE.compose(P.set(t.at.x, t.at.y - (1 - Math.min(1, t.pop)) * 0.5, t.at.z), Q.identity(), S.setScalar(t.size));
    rig.bone(i, BONES.stage, BASE);
    t.life = kit.near(t.life, stopped ? 0 : (a.life ?? UNKNOWN), 2, dt);
    if (work && !kit.still) t.phase += dt * (0.12 + 0.8 * t.life) * (t.act === 'hammer' ? 1 : 0.62);
    this.#paint(rig, i, a, stopped);
    this.#figure(rig, i, t, { dt, time, work, stopped });
    this.signs.lamps(t, time);
    this.signs.words(t, this.items.size);
  }
  /** It pops up like a toy, moves over when the shelf fills, and folds away. */
  #stand(t, dt) {
    const { kit } = this,
      pace = kit.pace;
    if (t.leaving) Object.assign(t.goal, t.at); // it folds away where it is: its place may be gone with a shelf
    else t.place(t.goal);
    if (t.fresh) {
      Object.assign(t.at, t.goal);
      t.fresh = false;
    }
    for (const c of ['x', 'y', 'z', 'k']) t.at[c] = kit.near(t.at[c], t.goal[c], 7 * pace, dt);
    if (t.leaving) t.pop -= dt * 4.5 * pace;
    else if (kit.still) t.pop = 1;
    else if ((t.wait -= dt * pace) < 0) {
      const h = Math.min(dt * pace, 0.04);
      t.speed += ((1 - t.pop) * 190 - t.speed * 17) * h;
      t.pop = kit.clamp(t.pop + t.speed * h, 0, 1.3);
    }
    if (Math.abs(t.pop - 1) > 0.02 || Math.abs(t.at.x - t.goal.x) + Math.abs(t.at.y - t.goal.y) > 0.01) this.moving = true;
  }
  #paint(rig, i, a, stopped) {
    // one that stopped is dark red from the floor to the arch, so that one finds it without a word
    C.copy(stopped ? this.kit.ink.red : this.kit.ink.kind(a.kind));
    rig.tint(i, TINTS.wall, C, stopped ? 0.42 : 0.72, stopped ? 0.12 : 0.06);
    rig.tint(i, TINTS.coat, C, stopped ? 0.6 : 0.95);
    rig.tint(i, TINTS.hat, C, stopped ? 0.6 : 0.95);
    rig.tint(i, TINTS.sleeve, C, stopped ? 0.55 : 0.85);
    rig.tint(i, TINTS.box, stopped ? RED_WOOD : PLAIN);
  }

  /** The joints of one figure at this moment. */
  #figure(rig, i, t, { dt, time, work, stopped }) {
    const { kit } = this,
      act = t.act,
      put = (name, m) => rig.bone(i, BONES[name], m),
      moves = work && !kit.still;
    t.greet = Math.max(0, t.greet - dt * 0.55);
    const wave = t.greet > 0 ? Math.sin(kit.clamp((1 - t.greet) * 1.15) * PI) : 0;
    const pose = stopped ? HANGS : poseOf(t, act, work),
      far = act === 'hammer' ? -1 : 1; // the hammer swings behind, the face stays in view
    if (act === 'hammer' && struck(t) && moves) this.#strike(t);
    const right = pose.right * (1 - wave) + 1.35 * wave,
      yaw = pose.yaw * (1 - wave) - 1.05 * wave,
      nod = work ? Math.sin(time * 1.7 + t.phase * 3) * 0.03 : 0;
    SIDE.multiplyMatrices(BASE, local(0, 0.67, -0.06));
    BODY.multiplyMatrices(SIDE, local(-0.2, 0, 0.24, 0, -0.32, pose.lean * (1 - wave)));
    put('body', BODY);
    put('key', M2.multiplyMatrices(BODY, local(-0.21, 0.2, 0, moves ? time * (0.4 + 3 * t.life) : 0.4)));
    HEAD.multiplyMatrices(BODY, local(0.01, 0.53, 0, 0, yaw, pose.pitch * (1 - wave) + nod));
    put('head', HEAD);
    const blink = moves && (time * 0.31 + kit.hash(t.key)) % 1 > 0.97 ? 0.12 : 1;
    put('eyes', M2.copy(HEAD).scale(S.set(1, stopped ? 0.35 : blink, 1)));
    if (this.night) put('cap', M2.multiplyMatrices(HEAD, local(-0.015, 0.065 + wave * 0.1, 0, 0, 0, 0.12 + wave * 0.4)));
    else put('hat', M2.multiplyMatrices(HEAD, local(-0.01, 0.08 + wave * 0.13, 0, 0, 0, 0.1 + wave * 0.5)));
    put('left', M2.multiplyMatrices(BODY, local(0.03, 0.31, -0.125 * far, 0, 0.35 * far, pose.left)));
    const [hand, bench] = HANDS[act];
    put(hand, M2.multiplyMatrices(BODY, local(0.03, 0.31, 0.125 * far, 0, act === 'hammer' ? -0.12 : 0.02 + yaw, right)));
    put(bench, M2.multiplyMatrices(SIDE, local(0.27, 0, 0.4)));
    if (act === 'weigh') put('handC', M2.multiplyMatrices(SIDE, local(0.46, 0.63, 0.31, 0, 0, t.beam)));
    if (stopped) put('flag', M2.multiplyMatrices(BASE, local(0.66, 0.62, 0.42)));
    t.kick = Math.max(0, t.kick - dt * 5);
    t.spin = moves && act === 'polish' ? dt * 3 * t.life : 0;
    t.lift = act === 'weigh' ? -t.beam * 0.19 : t.kick > 0 ? Math.sin((1 - t.kick) * PI) * 0.05 : 0;
  }
  #strike(t) {
    t.kick = 1;
    const { kit } = this,
      { x, y, z } = t.at,
      k = t.size;
    if (kit.pace > 1 || t.life < 0.3) return;
    P.set(x + 0.27 * k, y + 1.06 * k, z + 0.36 * k);
    kit.sparks.burst(P, kit.ink.kind(t.agent.kind), 4, 0.45 * k, { seconds: 0.4, size: 0.035, up: 0.12 });
  }
}
