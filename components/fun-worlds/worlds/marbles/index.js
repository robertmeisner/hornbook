// index.js: The great marble machine. Every task is a marble that rolls from the bowl of ideas over the stages of the agents and the music box of the
// landing into a glass column; the more work goes on, the higher the machine grows.
import * as THREE from 'three';
import { floorParts } from './cabinet.js';
import { Cat } from './cat.js';
import { countIn, countsOf, crowdOf, layoutFor, partOf, refineAt, seats, smallerFor, stageAt } from './crew.js';
import { DoneColumn } from './done.js';
import { Drum } from './drum.js';
import { viewOf } from './eye.js';
import { Beads, Marbles, forMirror } from './glassy.js';
import { lightOf, studio, stuffs } from './look.js';
import { legend } from './legend.js';
import { Mirror } from './mirror.js';
import { News } from './news.js';
import { Others } from './others.js';
import { StageThings, stationsOf } from './places.js';
import { planOf, shapeOf } from './plan.js';
import { Returns } from './returns.js';
import { Shelves } from './shelves.js';
import { Stages } from './stages.js';
import { clearGlass, stuff } from './stuff.js';
import { Sun } from './sun.js';
import { Tasks } from './tasks.js';
import { Wall } from './wall.js';
import { Works } from './works.js';

const SHRINK_AFTER = 5,
  SEEN = new THREE.Vector3();

class MarbleMachine {
  constructor({ renderer, scene, camera, kit, look, tall }) {
    Object.assign(this, {
      renderer,
      scene,
      camera,
      kit,
      tall,
      state: null,
      layout: null,
      seated: new Map(),
      paths: {},
      flowing: new Map(),
      list: [],
      tooMany: null,
    });
    const S = (this.S = stuffs(look)),
      light = (this.light = lightOf(look)),
      plan = (this.plan = planOf(tall, layoutFor(crowdOf([]), shapeOf(tall))));
    this.limits = {
      el: [0.02, 1.25],
      dist: [3, 60],
      box: [
        [-16, -2, -4],
        [13, 20, 6],
      ],
    };
    const room = kit.own(studio(renderer, kit.dark));
    scene.environment = room.texture;
    this.sun = new Sun({ scene, renderer, kit, light, tall });
    this.metal = kit.own(stuff());
    this.glass = clearGlass(kit, light);
    this.wall = new Wall(kit, S, this.metal, { tall });
    this.mirror = new Mirror({ scene, kit, plan, S });
    this.marbles = new Marbles(kit, 1200);
    this.beads = new Beads(kit, 2000);
    const given = { metal: this.metal, glass: this.glass, beads: this.beads, marbles: this.marbles };
    this.#pathsOf(plan);
    this.#floor(plan, S);
    this.drum = new Drum(kit, S, plan, { material: this.metal, linear: forMirror });
    this.stages = new Stages(kit, S, this.beads);
    this.shelves = new Shelves(kit, S, given);
    this.tasks = new Tasks(kit, { marbles: this.marbles, stages: this.stages, drum: this.drum, shelves: this.shelves });
    this.works = new Works(kit, S, plan, given);
    this.returns = new Returns(kit, this.beads);
    this.cat = new Cat(kit, S, { cat: plan.cat, tall });
    this.others = new Others(kit, S, plan, given);
    this.news = new News(this);
    this.stageThings = new StageThings(this.stages);
    this.guard = (pose) => {
      pose.el = Math.max(0.015, pose.el);
    };
    this.breathe = 0.09;
    this.#stations();
  }
  #pathsOf(plan) {
    this.paths = Object.fromEntries(Object.entries(plan.ways).map(([name, w]) => [name, this.kit.path(w.points, { per: 4 })]));
  }
  #floor(plan, S) {
    const { solid, glass } = floorParts(S, plan, this.paths),
      body = new THREE.Mesh(this.kit.melt(solid), this.metal),
      panes = new THREE.Mesh(this.kit.melt(glass), this.glass);
    body.castShadow = body.receiveShadow = true;
    panes.renderOrder = 6;
    this.scene.add(body, panes);
  }

  // ----- what is told -----
  show(state, { flows, since, moments, instant }) {
    const { kit } = this,
      count = countIn(state);
    this.state = state;
    this.flows = flows;
    this.moved = flows.reduce((n, w) => n + (w.back ? 0 : w.count), 0);
    this.counts = countsOf(state);
    this.busy = state.agents.filter((a) => !a.stopped).map((a) => a.kind);
    this.failed = state.alarms.some((a) => a.kind !== 'needs');
    const left = this.news.before(moments);
    if (!this.done) this.done = new DoneColumn(kit, this.plan, state);
    this.#grow(instant);
    this.#seat(instant);
    this.drum.set(state.landing, { instant, load: state.tasks.filter((t) => t.station === 'landing').length });
    this.tasks.show(state, instant);
    this.done.show(state, instant);
    this.works.show(state, { count, flows, since, instant });
    this.cat.show(this.busy.length);
    this.others.show(state.others);
    this.streams.set(this.#forward(), instant);
    this.returns.set(flows, instant);
    this.stages.night = this.sun.night(state.time);
    this.sun.day(state.time);
    for (const m of moments) this.news.play(m, left.get(m));
    this.dirty = true;
  }
  /** Ways back have rails and lights of their own (returns.js). */
  #forward() {
    return this.flows.filter((w) => !w.back);
  }
  /** Another shelf comes at once; it goes when it was not needed for some seconds, so that the machine does not jump up and down. */
  #grow(instant) {
    const { kit, tall } = this,
      n = crowdOf(this.state.agents),
      shape = shapeOf(tall);
    let next = layoutFor(n, shape, instant ? null : this.layout);
    if (next === this.layout) {
      const less = smallerFor(n, shape, next);
      if (!less) this.tooMany = null;
      else this.tooMany ??= kit.now;
      if (!less || (kit.now - this.tooMany) * kit.pace < SHRINK_AFTER) return;
      next = less;
    }
    this.tooMany = null;
    const key = JSON.stringify(next);
    if (key === JSON.stringify(this.layout)) return;
    this.layout = next;
    const plan = (this.plan = planOf(tall, next));
    this.#pathsOf(plan);
    this.shelves.build(plan, this.paths, instant || kit.still);
    this.tasks.setPlan(plan, this.paths);
    for (const s of this.flowing.values()) s.root.visible = false;
    if (!this.flowing.has(key))
      this.flowing.set(
        key,
        kit.streams(this.paths, {
          width: tall ? 0.03 : 0.045,
          base: 0.1,
          colour: (way) => (plan.ways[way].back ? kit.ink.amber : kit.ink.station(way.split('>')[1])),
        }),
      );
    this.streams = this.flowing.get(key);
    this.streams.root.visible = true;
    this.streams.set(this.#forward(), true);
    this.#stations();
    this.returns.setPlan(plan, this.paths, (key) => (key === 'version' ? plan.crown : this.fixed[`station:${key}`]?.at));
  }
  #seat(instant) {
    const { agents } = this.state,
      refining = agents.filter((a) => a.station === 'refine'),
      working = agents.filter((a) => a.station !== 'refine');
    this.seated = seats(
      working.map((a) => ({ id: a.id, part: partOf(a), task: a.task })),
      instant ? new Map() : this.seated,
      this.layout,
    );
    const list = refining.map((agent, i) => ({
      agent,
      part: 'refine',
      high: true,
      place: (out) => {
        refineAt(this.plan, i, refining.length, out);
        out.y += this.shelves.rise;
      },
    }));
    for (const agent of working) {
      const seat = this.seated.get(agent.id);
      if (seat)
        list.push({
          agent,
          part: seat.part,
          high: seat.row > 0,
          place: (out) => {
            stageAt(this.plan, seat, out);
            out.y += this.shelves.offset(seat.row);
          },
        });
    }
    this.stages.sync(list, instant);
  }
  /** Where something with a name is, or null. */
  at(id) {
    if (!id) return null;
    if (id === 'landing') return this.drum.spot;
    if (id === 'needs') return this.works.tray.thing.at;
    if (id.startsWith('agent:')) {
      const t = this.stages.get(id);
      if (t?.fresh) t.place(t.at);
      return t ? this.stageThings.of(t).at : null;
    }
    return this.tasks.where(id) ?? this.fixed[id]?.at ?? null;
  }

  // ----- each picture -----
  frame(dt, t) {
    const { kit, state } = this,
      work = Math.min(1, kit.work);
    if (this.tooMany !== null && (kit.now - this.tooMany) * kit.pace > SHRINK_AFTER) {
      this.#grow(false);
      this.#seat(false);
      this.tasks.show(state, false);
      this.dirty = true;
    }
    this.marbles.begin();
    this.beads.begin();
    this.shelves.frame(dt, t, { moved: this.moved, counts: this.counts });
    this.stages.frame(dt, t, this.shelves.step);
    this.drum.frame(dt, t);
    this.tasks.frame(dt);
    this.works.frame(dt, t, this.tasks.lifting);
    this.works.tray.waiting(this.marbles);
    this.done.frame(dt, this.camera.position);
    this.cat.frame(dt, t);
    this.others.frame(t);
    this.streams.frame(dt);
    this.returns.frame(dt, this.shelves.growing);
    this.streams.root.visible = !this.shelves.growing; // the lights know only the rails at rest
    this.marbles.end();
    this.beads.end();
    this.wall.frame(dt, this.camera, { kinds: this.busy, alarm: this.failed ? 1 : 0, dusk: this.sun.dusk });
    this.sun.frame(work);
    if (this.dirty || this.shelves.changed || this.stages.moving) {
      this.renderer.shadowMap.needsUpdate = true;
      this.dirty = this.shelves.changed = false;
    }
  }
  size(size) {
    this.mirror.size(size);
  }
  draw(renderer) {
    const { wall, kit, stages, streams } = this;
    this.mirror.draw(renderer, this.camera, [wall.back, kit.letters.root, stages.maker.mesh, stages.judge.mesh, streams.root]);
  }

  // ----- for the stage -----
  #stations() {
    const { fixed, landing } = stationsOf(this.plan);
    Object.assign(this, { fixed, landingThing: landing });
  }
  things() {
    const out = this.list,
      { state, fixed } = this;
    out.length = 0;
    // the stages first: labels keep off the first things of this list
    for (const t of this.stages) if (!t.leaving && !t.fresh) out.push(this.stageThings.of(t));
    fixed['station:build'].body = this.stageThings.kept();
    if (!this.tall) fixed['station:landing'].anchor.x = this.plan.drum.x0 + (this.drum.unknown ? 5.2 : 3.95); // beside the words on the wood
    if (state.landing) out.push(this.landingThing);
    for (const s of Object.values(fixed)) if (s.id !== 'station:landing' || !state.landing) out.push(s);
    this.works.things(out);
    this.others.things(out);
    this.tasks.things(out);
    out.push(this.cat.thing);
    this.done.things(out);
    this.returns.things(out);
    out.push(...this.streams.things());
    return out;
  }
  finishedAt() {
    return this.done.finishedAt();
  }
  finished(ids) {
    this.done.pick(ids);
  }
  /** The far side of the column; and the words of the landing while the drum is out of the picture. */
  hides(place) {
    if (place === this.landingThing.anchor) {
      const { x, y, z } = SEEN.copy(place).project(this.camera);
      return Math.abs(x) > 1 || Math.abs(y) > 1 || z > 1;
    }
    return this.done.hides(place, this.camera.position);
  }
  view(id) {
    return viewOf(this, id);
  }
  /** Small secrets: a figure lifts its hat, the bell rings, the cat purrs, the bird comes out. */
  touched(id) {
    if (!id) return;
    if (id.startsWith('agent:')) this.stages.greet(id);
    if (id === 'station:version') this.works.ring();
    if (id === 'extra:cat') this.cat.touch();
    if (id === 'extra:clock') this.works.clock.call();
  }
}

export default {
  lens: { fov: [30, 34], near: 1, far: 140 },
  picture: { managed: true, shadows: true, exposure: 1.05, tone: THREE.NeutralToneMapping },
  legend,
  create: (given) => new MarbleMachine(given),
};
