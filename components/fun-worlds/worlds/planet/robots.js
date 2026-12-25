// robots.js: the agents. A robot stands beside the tree of its task on the place of its station; the cap has the colour of the kind of work,
// the studs round its feet are the steps of its run.
import * as THREE from 'three';
import { BENCH, NEEDS, PLAZAS, beside, ground, placeOf, pointAt } from './places.js';
import { POSES } from './poses.js';
import { benchParts, robotParts, toolParts } from './robot-shapes.js';
import { Shape, at, ball, into, skyward, stand, standAt } from './shape.js';
import { hop } from './roads.js';

const MOST = 72,
  STUDS = 420,
  WAVE = 2.4;
const G = new THREE.Matrix4(),
  T = new THREE.Matrix4(),
  H = new THREE.Matrix4(),
  M = new THREE.Matrix4(),
  N = new THREE.Matrix4(),
  V = new THREE.Vector3(),
  UP = {},
  Q = {};
const GREY = new THREE.Color('#9a90ba'),
  DIM = new THREE.Color('#4c4380'),
  LIVE = new THREE.Color('#e9fbff'),
  C1 = new THREE.Color(),
  C2 = new THREE.Color();
/** Several robots on one task stand around its tree: [x, z, turn]. Alone, a robot stands left of it. */
const ALONE = [-0.36, 0.05, 16],
  AROUND = [
    [-0.74, 0.1, 22],
    [0.74, 0.1, -22],
    [0.02, 0.8, 0],
    [-0.5, -0.66, 10],
    [0.5, -0.66, -10],
  ];
/** Where trees wait, robots stand beside the pile and never on the railway, and beside the rocket, not behind the workshop: how far, in radii of the place. */
const ASIDE = { idea: [0, 0.95], ready: [1.2, 0], waiting: [-1.15, 0.15], accept: [-1.2, 0], version: [0.2, 1.4] };
const ZONES = { ...PLAZAS, stopped: BENCH };
/** A robot that stopped stays where it worked; once its task lies in a pile again it sits on the bench, or nobody would find it there. */
const zoneOf = (a) => (a.stopped && (ASIDE[a.station] || !PLAZAS[a.station]) ? 'stopped' : PLAZAS[a.station] ? a.station : 'version');
/** People look at the one who watches from the front, wherever they stand. */
export const facing = (a) => (Math.abs(a) > 150 ? 0 : -a * 0.62);

export class Robots {
  constructor(kit, look, marks) {
    this.kit = kit;
    this.marks = marks;
    this.slots = new Map();
    this.homes = new Map();
    this.trees = new Map();
    this.cheer = 0;
    this.things = [];
    this.waving = new Map();
    const crowd = (shape, n, options) => kit.crowd(shape.build(), look.solid, n, options),
      dyed = { colour: true, cast: true },
      p = robotParts(),
      b = benchParts();
    this.part = {
      body: crowd(p.body, MOST, dyed),
      plate: crowd(p.plate, MOST),
      head: crowd(p.head, MOST, { cast: true }),
      cap: crowd(p.cap, MOST, dyed),
      arm: crowd(p.arm, MOST * 2, dyed),
      leg: crowd(p.leg, MOST * 2, dyed),
      eye: crowd(p.eye, MOST * 2, { colour: true }),
    };
    this.tool = Object.fromEntries(Object.entries(toolParts()).map(([k, s]) => [k, crowd(s, MOST, { cast: k !== 'list' })]));
    this.bench = { easel: crowd(b.easel, MOST, { cast: true }), plaster: crowd(b.plaster, MOST), horse: crowd(b.horse, MOST, { cast: true }) };
    this.stud = crowd(new Shape().add(ball(0.055, 1), '#ffffff', at(0, 0.02, 0, 0, 0, 0, 1, 0.6, 1), { glow: 1, smooth: true }), STUDS, {
      colour: true,
    });
    this.all = [...Object.values(this.part), ...Object.values(this.tool), ...Object.values(this.bench), this.stud];
    this.cast = kit.cast({
      place: (a, out) => {
        const h = this.homes.get(a.id);
        if (h) Object.assign(out, h.point);
      },
      stop: (a) => `${zoneOf(a)}|${a.task ?? a.run}`,
      way: (actor) => hop(kit, actor.at, this.homes.get(actor.id).point, 1.1),
      seconds: 1.5,
    });
    this.waiter = { id: 'needs', at: new THREE.Vector3(), size: 1.2, side: 'above' };
  }

  // ----- who stands where -----
  sync(state, instant) {
    this.state = state;
    this.trees.clear();
    const groups = new Map(),
      alive = new Set();
    for (const a of state.agents) {
      const zone = zoneOf(a),
        key = `${zone}|${a.task ?? a.run}`;
      if (!groups.has(key)) groups.set(key, { zone, list: [] });
      groups.get(key).list.push(a);
    }
    this.row = null;
    for (const zone of Object.keys(ZONES)) {
      const here = [...groups].filter(([, g]) => g.zone === zone);
      if (!here.length) continue;
      // everyone keeps the place it has, as long as the ground is divided for as many
      const taken = new Set(here.map(([k]) => this.slots.get(k)).filter((n) => n !== undefined)),
        next = () => {
          let n = 0;
          while (taken.has(n)) n++;
          taken.add(n);
          return n;
        };
      for (const [key] of here) {
        if (!this.slots.has(key)) this.slots.set(key, next());
        alive.add(key);
      }
      const spots = ground(
        ZONES[zone],
        Math.max(here.length, ...here.map(([k]) => this.slots.get(k) + 1)),
        here.some(([, g]) => g.list.length > 1),
      );
      for (const [key, g] of here) this.#settle(g, spots[Math.min(this.slots.get(key), spots.length - 1)], ZONES[zone]);
      if (zone === 'stopped' && here.length > 1) this.#around(here);
    }
    for (const k of this.slots.keys()) if (!alive.has(k)) this.slots.delete(k);
    this.cast.sync(state.agents, instant);
  }
  /** One tree and the robots around it, on their piece of the ground. */
  #settle({ zone, list }, spot, plaza) {
    const [dx, dz] = ASIDE[zone] ?? [0, 0],
      middle = beside(plaza, spot.x + dx * plaza.r, spot.z + dz * plaza.r, 0, {}),
      size = spot.size * (this.kit.tall ? 1.12 : 1),
      yaw = facing(placeOf(middle, Q).a),
      alone = list.length === 1;
    standAt(middle, yaw, size, G);
    const task = list[0].task;
    if (task)
      this.trees.set(task, {
        point: { ...V.set(alone ? 0.46 : 0, 0, alone ? -0.06 : -0.08).applyMatrix4(G) },
        size: size * 0.86,
        lead: list[0],
        crowd: list.length,
      });
    list.forEach((a, i) => {
      const [x, z, turn] = alone ? ALONE : AROUND[i % AROUND.length];
      V.set(x, 0, z).applyMatrix4(G);
      this.homes.set(a.id, { point: { x: V.x, y: V.y, z: V.z }, yaw: yaw + turn, size, alone, right: x < 0, zone });
    });
  }
  /** Several that stopped share one ring. */
  #around(groups) {
    const all = groups.flatMap(([, g]) => g.list.map((a) => this.homes.get(a.id))),
      middle = new THREE.Vector3();
    for (const h of all) middle.add(h.point);
    middle.divideScalar(all.length);
    this.row = { at: middle, size: 0.55 * all[0].size + Math.max(...all.map((h) => middle.distanceTo(h.point))) };
  }
  /** The tree of a task somebody works at: { point, size, lead }, or undefined. */
  treeOf(task) {
    return this.trees.get(task);
  }
  where(id) {
    return id === 'needs' ? this.waiter.at : (this.cast.get(id)?.at ?? null);
  }
  wave(id) {
    this.waving.set(id, this.kit.now);
  }

  // ----- each picture -----
  frame(dt) {
    const { kit, state } = this;
    this.cast.frame(dt, kit.pace);
    for (const c of this.all) c.begin();
    this.things.length = 0;
    this.cheer = Math.max(0, this.cheer - dt);
    for (const id of this.homes.keys())
      if (!this.cast.get(id)) {
        this.homes.delete(id);
        this.waving.delete(id);
      }
    this.stops = state.agents.filter((a) => a.stopped).length;
    if (this.row) this.marks.ring(this.row.at, this.row.size, kit.ink.red);
    for (const actor of this.cast) this.#robot(actor, dt);
    if (state.project.needsYou) this.#waiting();
    for (const c of this.all) c.end();
  }
  #robot(actor, dt) {
    const { kit } = this,
      { ink } = kit,
      a = actor.data,
      home = this.homes.get(actor.id),
      me = (actor.me ??= { tint: new THREE.Color().copy(ink.kind(a.kind)), clock: actor.seed * 20, yaw: home.yaw });
    const energy = a.stopped ? 0 : (a.life ?? 0.85),
      travels = Boolean(actor.trip),
      marked = kit.marked(a.id),
      size = home.size * kit.spring(actor.show) * (marked ? 1.12 : 1);
    if (!kit.still) me.clock += dt * (travels ? 1.4 : 0.25 + 0.75 * energy);
    me.yaw = kit.near(me.yaw, home.yaw, 4, dt);
    // whoever stopped is grey at once, so that nobody takes it for one at work
    me.tint.lerp(a.stopped ? GREY : ink.kind(a.kind), 1 - Math.exp(-dt * (a.stopped ? 14 : 3) * kit.pace));
    const waves = kit.now - (this.waving.get(a.id) ?? -99) < WAVE || (this.cheer > 0 && !a.stopped && !kit.still);
    const base = standAt(
      actor.at,
      me.yaw,
      size,
      (actor.base ??= new THREE.Matrix4()),
      waves && !kit.still ? Math.abs(Math.sin(kit.now * 7 + actor.seed * 6)) * 0.22 * size : 0,
    );
    const pose = waves ? 'wave' : travels ? 'walk' : a.stopped ? 'stopped' : a.kind;
    this.#draw(base, POSES[pose] ?? POSES.check, {
      clock: waves ? kit.now + actor.seed : me.clock,
      tint: me.tint,
      eyes: a.stopped ? ink.red : energy < 0.4 ? ink.amber : LIVE,
      energy,
      stopped: a.stopped,
      seed: actor.seed,
    });
    if (!travels && !actor.leaving) {
      this.#bench(a, base, home);
      this.#steps(a, actor.at, me.yaw, size, ink);
    }
    if (a.stopped) this.#alarm(actor.at, size, ink.red, !travels && !(this.row && home.zone === 'stopped'));
    else if (a.kind === 'repair' && energy > 0.3 && !travels && !kit.still && kit.random() < dt * 3) this.#spark(base, 0.42, 0.62, ink.gold);
    else if (a.kind === 'build' && energy > 0.3 && !travels && !kit.still && kit.random() < dt * 4) this.#spark(base, 0.14, 0.45, ink.amber);
    const t = (actor.thing ??= { id: a.id, at: new THREE.Vector3(), size: 0.5 });
    standAt(actor.at, 0, size, M);
    t.at.set(0, 0.62, 0).applyMatrix4(M);
    t.size = 0.52 * size;
    t.side = a.stopped ? 'above' : undefined;
    this.things.push(t);
  }
  #spark(base, x, y, colour) {
    const { kit } = this;
    V.set(x, y, 0.42).applyMatrix4(base);
    const n = V.clone().normalize(),
      d = () => (kit.random() - 0.5) * 0.7;
    kit.sparks.fly(V, { x: V.x + d() + n.x * 0.2, y: V.y + d() + n.y * 0.2, z: V.z + d() + n.z * 0.2 }, colour, {
      seconds: 0.6,
      size: 0.05,
      arc: 0.12,
    });
  }
  /** A thing that must be seen: a light that stands over it and rings that keep going out. */
  #alarm(point, size, colour, ring = true) {
    // many stops at once share the light, or the snow turns white
    const { lights } = this.kit,
      share = 1 / Math.max(1, this.stops / 2);
    if (ring) this.marks.ring(point, size * 1.05, colour);
    skyward(point, 7, UP);
    lights.beam(point, UP, 0.42 * size, 0.16, colour, 0.8 * share, 'pillar');
    lights.glow(point, 1.8 * size, colour, 0.6 * share, 'call');
  }
  /** The amber robot with a sign, in the middle in front, only when something waits for the person. */
  #waiting() {
    const { kit, waiter } = this,
      { ink } = kit,
      size = kit.marked('needs') ? 1.95 : 1.75;
    pointAt(NEEDS.p, NEEDS.a, 0, waiter.at);
    const base = standAt(waiter.at, -4, size, G);
    this.#draw(base, POSES.sign, { clock: kit.t, tint: ink.amber, eyes: LIVE, energy: 1, seed: 0.4 });
    this.#alarm(waiter.at, 1.25, ink.amber);
    waiter.at.set(0, 0.75, 0).applyMatrix4(base);
  }
  /** What belongs to the work: a board at the school, a saw horse, a plaster on a tree that is repaired. */
  #bench(a, base, home) {
    const side = home.right ? 1 : -1;
    if (a.station === 'refine') {
      if (home.alone || home.right) this.bench.easel.put(M.copy(base).multiply(into(N, side * 0.74, 0, -0.1, 0, -side * 0.5, 0, 0.98)));
    } else if (a.kind === 'build' && !a.stopped) this.bench.horse.put(M.copy(base).multiply(into(N, 0.12, 0, 0.46, 0, 0.1, 0, 0.8)));
    else if (a.kind === 'repair') this.bench.plaster.put(M.copy(base).multiply(into(N, side * 0.72, 0.62, 0.3, -0.35, 0, 0, 1)));
  }
  #steps(a, point, yaw, size, ink) {
    const base = stand(placeOf(point, Q).p, Q.a, 0, yaw, size, G),
      n = Math.min(14, a.steps.length),
      pulse = 1.35 + 0.35 * Math.sin(this.kit.t * 3);
    for (let i = 0; i < n; i++) {
      const w = (i / n - 0.5) * Math.PI * 1.7,
        now = i === a.step,
        colour = now ? (a.stopped ? ink.red : ink.kind(a.kind)) : i < a.step ? ink.mint : DIM;
      this.stud.put(M.copy(base).multiply(into(N, Math.sin(w) * 0.44, 0.02, Math.cos(w) * 0.44, 0, 0, 0, now ? pulse : 0.85)), colour);
    }
  }
  /** One robot with everything it holds. */
  #draw(base, pose, { clock, tint, eyes, energy, stopped = null, seed }) {
    const b = pose(clock),
      { part, tool } = this,
      put = (crowd, from, place, colour) => crowd.put(M.copy(from).multiply(place), colour);
    T.copy(base).multiply(into(N, b.x ?? 0, 0.26 + (b.y ?? 0), b.z ?? 0, b.lean ?? 0, b.turn ?? 0, b.roll ?? 0, 1));
    part.body.put(T, tint);
    part.plate.put(T);
    H.copy(T).multiply(into(N, 0, 0.43, 0, (b.nod ?? 0) - (b.sit ? 0 : 0.24), b.look ?? 0, b.tilt ?? 0, 1));
    part.head.put(H);
    part.cap.put(H, tint);
    const open = stopped ? 0.18 : energy < 0.4 ? 0.38 : (clock + seed * 9) % 4.3 < 0.13 ? 0.1 : 1;
    C1.copy(tint);
    for (const s of [-1, 1]) {
      put(part.eye, H, into(N, s * 0.11, 0.22, 0.236, 0, 0, stopped ? s * 0.25 : 0, 1.1, 1.1 * open, 0.5), C2.copy(eyes));
      const [f, turn = 0, wide = 0.18] = (s < 0 ? b.left : b.right) ?? [0],
        hand = into(N, s * 0.26, 0.33, 0, f, turn, s * wide, 1);
      put(part.arm, T, hand, C1);
      if (s > 0 && b.tool) tool[b.tool].put(M.multiply(into(N, 0, -0.28, 0.02, ...(b.grip ?? [0, 0, 0]), 1)));
      const step = (s < 0 ? b.legL : b.legR) ?? 0;
      put(
        part.leg,
        base,
        into(
          N,
          s * 0.12 + (b.x ?? 0),
          0.24 - (b.sit ? 0.06 : 0) + Math.max(0, b.y ?? 0) * 0.9,
          (b.z ?? 0) + (b.sit ? 0.08 : 0),
          b.sit ? -1.35 : step,
          0,
          b.sit ? s * 0.2 : 0,
          1,
        ),
        C1,
      );
    }
  }
}
