// tasks.js: the open tasks as marbles. Each lies where its task stands (in the bowl, in a tray, on the stage of its agent, in the wagon) and rolls along
// the rails when the task moves on: slowly where it is flat, fast where it falls.
import * as THREE from 'three';
import { LeftOut } from '../../stage/kit/left-out.js';
import { MARBLE, bowlful, heap, queue } from './heaps.js';
import { goesBack } from './ways.js';

const TRAYS = ['refine', 'ready', 'waiting', 'accept'],
  ON_TOP = new Set(['idea', 'refine', 'ready']),
  AT_WORK = ['build', 'review'], // a task there that no agent holds waits on the rail
  WORKED_ON = new Set(['refine', ...AT_WORK]), // where a stage is the station itself, so that even an agent that stopped holds its task there
  PLACES = new Set([...TRAYS, ...AT_WORK, 'idea', 'landing']),
  UP = new THREE.Vector3(0, 1, 0),
  V = new THREE.Vector3(),
  AXIS = new THREE.Vector3(),
  Q = new THREE.Quaternion(),
  OUT = {};

/** A way on which a share of the time is not a share of the length: a marble gains speed where it falls and is carried evenly in the lift. */
function rolling(path, lift = false) {
  const n = 60,
    times = new Float32Array(n + 1),
    a = {},
    b = {};
  let v = 1.2;
  path.at(0, a);
  for (let i = 1; i <= n; i++) {
    path.at(i / n, b);
    const drop = a.y - b.y;
    v = lift ? 1 : Math.min(5, Math.max(1.1, Math.sqrt(Math.max(0, v * v + 9 * drop - ((0.12 * path.length) / n) * v))));
    times[i] = times[i - 1] + 1 / v;
    Object.assign(a, b);
  }
  const share = (k) => {
    const goal = k * times[n];
    let i = 1;
    while (i < n && times[i] < goal) i++;
    return (i - 1 + (goal - times[i - 1]) / (times[i] - times[i - 1])) / n;
  };
  return { at: (k, out) => path.at(share(k), out), length: path.length };
}

export class Tasks {
  constructor(kit, { marbles, stages, drum, shelves }) {
    Object.assign(this, {
      kit,
      marbles,
      stages,
      drum,
      shelves,
      spots: new Map(),
      heaps: {},
      entries: new Map(),
      plain: kit.ink.pale.clone().lerp(kit.ink.violet, 0.5).multiplyScalar(0.8),
    });
    this.cast = kit.cast({
      place: (d, out, a) => this.#home(d, out, a),
      way: (a, from, to) => {
        a.back = goesBack(from, to);
        return this.ways?.[`${from}>${to}`] ?? null;
      },
      arc: 2.4,
      seconds: 2.3,
      exit: (a) => (kit.finished.get(a.data.key) ? this.ways['accept>done'] : null),
    });
  }
  setPlan(plan, paths) {
    this.plan = plan;
    const { readyBin: bin, top } = plan;
    this.crowd = new LeftOut(this.kit, { x: (bin.x0 + bin.x1) / 2, y: top.y, z: top.z1 }, 'The machine has no more marbles');
    this.ways = Object.fromEntries(Object.entries(plan.ways).map(([name, w]) => [name, rolling(paths[name], w.lift)]));
  }

  show(state, instant) {
    const { plan } = this,
      lists = {};
    this.spots.clear();
    const held = new Map(),
      at = new Map(state.tasks.map((t) => [t.key, t.station]));
    // an agent holds its task only at the station of the task: one that stopped elsewhere keeps its place, and the task lies where it stands
    for (const a of state.agents)
      if (a.task && !held.has(a.task) && a.station === at.get(a.task) && (!a.stopped || WORKED_ON.has(a.station))) held.set(a.task, a.id);
    for (const t of state.tasks) {
      const agent = held.get(t.key),
        staged = agent && t.station !== 'landing' && this.stages.get(agent);
      if (staged) this.spots.set(t.id, { agent });
      else (lists[PLACES.has(t.station) ? t.station : 'build'] ??= []).push(t);
    }
    const turn = new Map(state.landing?.tasks.map((key, i) => [key, i])); // the wagon carries them in the order of the landing
    for (const [station, list] of Object.entries(lists))
      list
        .sort((a, b) => (turn.get(a.key) ?? 1e6) - (turn.get(b.key) ?? 1e6) || (a.id < b.id ? -1 : 1))
        .forEach((t, i) => this.spots.set(t.id, { station, i }));
    const low = plan.shelves[0],
      rail = { y: low.y, z: low.z1 + 0.3 * (plan.tall ? 0.75 : 1) };
    this.heaps = {
      ...Object.fromEntries(TRAYS.map((k) => [k, heap(plan.bins[k], lists[k]?.length ?? 0)])),
      ...Object.fromEntries(AT_WORK.map((k) => [k, queue({ ...plan.parts[k], ...rail }, lists[k]?.length ?? 0)])),
    };
    this.bowl = bowlful(plan.bowl, lists.idea?.length ?? 0);
    this.cast.sync(state.tasks, instant);
  }

  #home(task, out, actor) {
    const { shelves } = this,
      s = this.spots.get(task.id);
    if (!s) return;
    if (s.agent) {
      const t = this.stages.get(s.agent);
      if (t) {
        this.stages.marble(t, out);
        actor.goal = MARBLE * 0.92 * t.at.k;
        actor.stage = t;
        return;
      }
    }
    actor.stage = null;
    if (s.station === 'idea') {
      Object.assign(out, this.bowl.places[s.i]);
      out.y += shelves.rise;
      actor.goal = this.bowl.r;
      return;
    }
    if (s.station === 'landing') {
      this.drum.seat(s.i, OUT);
      out.x = OUT.x;
      out.y = OUT.y;
      out.z = OUT.z;
      actor.goal = OUT.r;
      return;
    }
    const h = this.heaps[s.station];
    h.at(s.i, out);
    actor.goal = h.r;
    if (ON_TOP.has(s.station)) out.y += shelves.rise;
  }

  frame(dt) {
    const { kit, marbles } = this,
      { ink, lights } = kit,
      { step } = this.shelves;
    if (step) for (const a of this.cast) if (!a.trip && (a.stage ? a.stage.high : ON_TOP.has(this.spots.get(a.id)?.station))) a.at.y += step;
    this.cast.frame(dt, kit.pace);
    this.lifting = false;
    this.left = 0;
    for (const a of this.cast) {
      const m = this.#turn(a),
        hot = kit.marked(a.id),
        way = a.trip ? 1 : 0,
        back = way && a.back && !a.leaving,
        r = (a.r = kit.near(a.r ?? a.goal, a.goal, 6, dt)) * a.show * (hot ? 1.25 : 1) * (back ? 1.2 : 1),
        colour = a.data.stopped
          ? ink.red
          : a.leaving && a.trip
            ? ink.mint
            : ink.priority(a.data.priority) === ink.pale
              ? this.plain
              : ink.priority(a.data.priority);
      if (a.leaving && a.trip) this.lifting = true;
      if (r < 0.01) continue;
      V.set(a.at.x, a.at.y + (way ? MARBLE * 0.9 * Math.sin(Math.min(1, a.trip.k) * Math.PI) : 0), a.at.z);
      if (!marbles.add(V, r, colour, a.data.stopped ? 0.5 : hot ? 0.45 : way * 0.35, m) && !a.leaving) this.left++;
      // one that goes back rolls in an amber light, so that a repair is seen on its way
      if (back) lights.glow(V, r * 5.5, ink.amber, 1);
      else if (way || a.data.stopped || hot) lights.glow(V, r * 3.2, colour, a.data.stopped ? 0.7 : 0.45);
      if (way && !kit.still && (a.trail = (a.trail ?? 0) + dt) > 0.045) {
        a.trail = 0;
        OUT.x = V.x;
        OUT.y = V.y - 0.1;
        OUT.z = V.z;
        kit.sparks.fly(V, OUT, back ? ink.amber : colour, { seconds: back ? 1.1 : 0.7, size: back ? 0.11 : 0.075 });
      }
    }
  }
  /** A marble rolls as far as it moves; on a polishing table it spins. */
  #turn(a) {
    const q = (a.turn ??= new THREE.Quaternion().setFromAxisAngle(
        AXIS.set(this.kit.hash(a.id) - 0.5, 1, this.kit.hash(`${a.id}z`) - 0.5).normalize(),
        a.seed * 6.28,
      )),
      l = (a.last ??= { ...a.at });
    V.set(a.at.x - l.x, 0, a.at.z - l.z);
    const far = V.length();
    if (far > 1e-4) q.premultiply(Q.setFromAxisAngle(AXIS.crossVectors(UP, V).normalize(), Math.min(1.2, far / MARBLE))).normalize();
    else if (a.stage?.spin) q.premultiply(Q.setFromAxisAngle(UP, a.stage.spin));
    Object.assign(l, a.at);
    return q;
  }
  where(id) {
    return this.cast.get(id)?.at ?? null;
  }
  things(out) {
    this.crowd.things(out, this.left);
    for (const a of this.cast) {
      if (a.leaving) continue;
      let e = this.entries.get(a.id);
      if (!e || e.at !== a.at) this.entries.set(a.id, (e = { id: a.id, at: a.at, size: MARBLE }));
      e.size = a.r ?? MARBLE;
      out.push(e);
    }
    if (this.entries.size > 900) this.entries.clear();
  }
}
