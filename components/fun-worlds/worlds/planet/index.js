// index.js: Planet. A tiny winter planet: tasks are trees that robots grow, a train carries them once around it, and what is done is the forest.
// This file puts the parts together and answers what the stage asks; what stands where is worked out in places.js, stands.js, seats.js and views.js.
import * as THREE from 'three';
import { LeftOut } from '../../stage/kit/left-out.js';
import { Clouds } from './clouds.js';
import { Events } from './events.js';
import { Forest } from './forest.js';
import { Globe } from './globe.js';
import { Marks } from './marks.js';
import { Look } from './material.js';
import { Others } from './others.js';
import { DECK, GATE, PLAZAS, R, TRACK, pointAt, trainAngle } from './places.js';
import { Roads, hop } from './roads.js';
import { Robots } from './robots.js';
import { Rocket } from './rocket.js';
import { upright } from './shape.js';
import { Sky } from './sky.js';
import { Train } from './train.js';
import { Trees } from './trees.js';
import { hidden, overGround, viewOf } from './views.js';
import { Village } from './village.js';

const A = new THREE.Vector3(),
  B = new THREE.Vector3(),
  LABEL_DAY = { p: 104, h: 0.7 };

class Planet {
  constructor({ kit, camera, finished, renderer }) {
    Object.assign(this, { kit, camera, renderer, book: finished, pictures: 0, names: [] });
    const look = (this.look = new Look(kit));
    renderer.shadowMap.autoUpdate = false;
    this.globe = new Globe(kit, look);
    this.sky = new Sky(kit, look, camera);
    this.clouds = new Clouds(kit, look, camera);
    this.roads = new Roads(kit, look);
    this.marks = new Marks(kit, look);
    this.train = new Train(kit, look, this.marks);
    this.robots = new Robots(kit, look, this.marks);
    this.trees = new Trees(kit, look, { robots: this.robots, train: this.train, roads: this.roads, exit: (actor) => this.#planting(actor) });
    this.rocket = new Rocket(kit, look, this.clouds);
    this.others = new Others(kit, look);
    this.village = new Village(kit, look, this);
    this.stations = this.village.stations;
    this.events = new Events(kit, { ...this, where: (id) => this.#where(id), spot: (key, out) => this.forest.spot(key, out) });
    this.first = {
      id: 'extra:first',
      at: pointAt(GATE.p + 7, GATE.a - 3, 0.05),
      size: 0.7,
      label: false,
      words: { head: 'Kept for the first tree', text: 'the first finished task will grow here' },
    };
    this.crowd = new LeftOut(kit, pointAt(PLAZAS.ready.p + 10, PLAZAS.ready.a, 0.3), 'The planet has no pots left for more trees');
    this.day = { id: '', at: new THREE.Vector3(), size: 0.25, side: 'right', label: true };
    this.guard = overGround;
    this.limits = {
      el: [-1.35, 1.4],
      dist: [8, 110],
      box: [
        [-R, -R, -R],
        [R, R + 3, R],
      ],
    };
    this.setLook();
  }
  /** The last journey of a finished task: to its own place in the forest. */
  #planting(actor) {
    const spot = this.forest.spot(actor.data.key, {});
    return spot && hop(this.kit, actor.at, spot, 1.8);
  }
  /** Where a thing is now, or null. */
  #where(id) {
    return id === 'landing' ? this.train.at : (this.robots.where(id) ?? this.trees.where(id) ?? this.stations[id.replace('station:', '')]?.at ?? null);
  }

  // ----- what is told -----
  show(state, { flows, moments, instant }) {
    const { count, listed } = state.done,
      went = (key) => flows.some((f) => f.from === key || f.to === key);
    this.state = state;
    this.forest ??= new Forest(this.kit, this.look, { book: this.book, count, time: state.time });
    if (instant) this.rocket.clear();
    this.train.set(state.landing, instant);
    this.robots.sync(state, instant);
    this.trees.sync(state, instant);
    this.roads.set(flows, instant);
    this.sky.set(state.time);
    this.clouds.set(state.computer);
    this.others.sync(state.others);
    this.forest.show(count, instant);
    this.globe.planted(this.forest.plan, count);
    this.village.set(state, went, this.book.list[listed - 1]?.time ?? null);
    this.globe.set(this.village.heat);
    for (const m of moments) this.events.play(m);
  }

  // ----- each picture -----
  frame(dt) {
    const { state, marks, camera } = this,
      near = 1 - this.kit.smooth(camera.position.length(), 17, 34);
    this.renderer.shadowMap.needsUpdate = this.pictures++ % 2 === 0;
    upright(1 - near);
    marks.begin(near);
    if (!state.done.count) marks.ring(this.first.at, 0.8, this.kit.ink.mint);
    this.train.frame(dt);
    this.robots.frame(dt);
    marks.end();
    this.trees.frame(dt);
    this.roads.frame(dt);
    this.globe.frame(dt);
    this.forest.frame(dt);
    this.rocket.frame(dt, Boolean(state.project.release));
    this.others.frame();
    this.sky.frame();
    this.clouds.frame(dt, this.names);
    this.village.frame(dt);
  }

  // ----- for the stage -----
  things() {
    const { state, robots } = this,
      { landing, ...stations } = this.stations;
    const named = [
      ...Object.values(stations),
      state.landing ? this.train.tell(this.camera.position) : landing,
      ...robots.things,
      ...(state.project.needsYou ? [robots.waiter] : []),
      ...this.others.things,
    ];
    this.names = named.map((t) => t.anchor ?? t.at).filter((p) => !this.hides(p)); // the clouds of the next picture keep off them
    const out = [...named, ...this.trees.things, ...this.roads.things(), ...this.rocket.things(), this.village.snowman, this.clouds.weather, robots.heads];
    if (!state.done.count) out.push(this.first);
    if (this.day.id) out.push(this.day);
    this.crowd.things(out, this.trees.left);
    return out;
  }
  finishedAt() {
    return { places: this.forest.places, count: this.state.done.listed, size: 0.2 };
  }
  finished(ids) {
    this.forest?.light(ids);
    this.clouds.open = Boolean(ids);
    this.#nameDay(ids ?? []);
  }
  /** A day that is lit gets its name beside its stripe. */
  #nameDay(ids) {
    const dayOf = (id) => this.book.get(id.slice(5))?.day,
      day = ids.length > 1 && dayOf(ids[0]),
      stripe = day && ids.every((id) => dayOf(id) === day) && this.forest?.day(`day:${day}`);
    this.day.id = stripe ? `day:${day}` : '';
    if (stripe) pointAt(LABEL_DAY.p, stripe.a + stripe.wide / 2 + 2, LABEL_DAY.h, this.day.at);
  }
  hides(point) {
    return hidden(this.camera.position, point);
  }
  view(id) {
    return viewOf(id, {
      tall: this.kit.tall,
      where: (key) => this.#where(key) ?? (key.startsWith('task:') ? this.forest.spot(key.slice(5), A) : null),
      day: (key) => this.forest.day(key),
    });
  }
  /** Small surprises: a robot waves, the snowman throws its hat, the cloud lets it snow, the pad blows steam. */
  touched(id) {
    const { kit, robots, village, clouds } = this;
    if (!id) return;
    if (id.startsWith('agent:')) robots.wave(id);
    if (id === village.snowman.id) village.throwHat();
    if (id === 'station:version') village.hiss();
    if (id === clouds.weather.id)
      for (let i = 0; i < 26; i++) {
        A.copy(clouds.weather.at);
        A.x += (kit.random() - 0.5) * 1.6;
        A.z += (kit.random() - 0.5) * 1.6;
        kit.sparks.fly(A, B.copy(A).setLength(R), kit.ink.pale, { seconds: 1 + kit.random(), size: 0.09 });
      }
    if (id === 'station:done')
      for (let i = 0; i < 10; i++) kit.sparks.burst(pointAt(TRACK, trainAngle(1) - i * 9, DECK, A), kit.ink.mint, 5, 0.9, { size: 0.1 });
  }
  setLook() {
    this.sky.dress();
    this.clouds.dress();
    this.globe.dress(this.kit.dark);
    this.forest?.dress(this.kit.look);
  }
  size({ w, h }) {
    this.sky.size(w / h);
  }
}

export default {
  lens: { fov: [30, 40], near: 1, far: 220 },
  picture: { shadows: true },
  legend: [
    {
      sign: '●',
      means:
        'A robot is an agent. Its cap: pink builds, blue reviews or asks, violet plans, amber repairs, mint checks. ' +
        'The studs round its feet are the steps of its run.',
    },
    { sign: '◖', means: 'Half closed amber eyes: no sign of life for a while. Grey and sitting in a red light: it stopped.' },
    { sign: '♣', means: 'A tree in a pot is an open task: a seed, a sapling, a tree. Its pot: pink is urgent, violet medium, blue can wait.' },
    {
      sign: '⇢',
      means:
        'Sledges on a road are the tasks that went this way in the last hour, one each. Amber ones went back. ' +
        'Lanterns in the air bring finished work to the rocket.',
    },
    { sign: '▣', means: 'The train is a landing: its wagons carry the tasks. Each lamp along the railway is a test file, lit when it has passed.' },
    {
      sign: '▲',
      means: 'Every tree of the forest is a finished task. A stripe of one green is a day, the newest stand at the gate, every 500th tree is golden.',
    },
    { sign: '◆', means: 'The rocket is the next version. Small satellites are versions that went up while you watched.' },
    { sign: '!', means: 'The amber robot with a sign means that something waits for you.' },
    { sign: '≋', means: 'Northern lights show how much goes on, clouds and snow how busy this computer is.' },
  ],
  create: (given) => new Planet(given),
};
