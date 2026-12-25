// index.js: Planet. A tiny winter planet: tasks are trees that robots grow, a train carries them once around it, and what is done is the forest.
import * as THREE from 'three';
import { Forest } from './forest.js';
import { Globe } from './globe.js';
import { Marks } from './marks.js';
import { Look } from './material.js';
import { Others } from './others.js';
import { DECK, GATE, HOUSE, NEEDS, PLAZAS, R, RAD, SNOWMAN, TRACK, dirOf, placeOf, pointAt, trainAngle } from './places.js';
import { Roads, hop } from './roads.js';
import { Robots } from './robots.js';
import { Rocket } from './rocket.js';
import { at, into, stand, standAt, upright } from './shape.js';
import { Sky } from './sky.js';
import { Train } from './train.js';
import { Trees } from './trees.js';
import { BOARD, HOUSES, LAMPS, STANDS, gate, lampPost, railway, snowman, snowmanHat, village } from './village-shapes.js';

const A = new THREE.Vector3(),
  B = new THREE.Vector3(),
  M = new THREE.Matrix4(),
  N = new THREE.Matrix4(),
  K = new THREE.Matrix4(),
  Q = {},
  CHALK = new THREE.Color('#fff1cf');
const DULL = new THREE.Color('#5a5080'),
  WARM = new THREE.Color('#ffd38a'),
  GLASS = new THREE.Color();
const PAD = PLAZAS.version,
  RIM = (R + DECK) * Math.sin(TRACK * RAD),
  LABEL_DAY = { p: 104, h: 0.7 };
const deg = (x) => x * RAD,
  clamp = THREE.MathUtils.clamp;
/** The names of the stations stand over their roofs: [height over the ground, the side a label likes]. */
const NAMES = {
  idea: [1.4, 'left'],
  refine: [2.4, 'above'],
  ready: [1.5, 'left'],
  review: [2, 'right'],
  waiting: [0.6, 'above'],
  accept: [1.4, 'right'],
};

class Planet {
  constructor({ kit, camera, finished, renderer }) {
    Object.assign(this, { kit, camera, renderer, book: finished, state: null, count: 0, hat: -9, smoke: 0, puffed: new THREE.Vector3() });
    const look = (this.look = new Look(kit));
    renderer.shadowMap.autoUpdate = false;
    this.globe = new Globe(kit, look);
    this.sky = new Sky(kit, look, camera);
    this.roads = new Roads(kit, look);
    this.marks = new Marks(kit, look);
    this.train = new Train(kit, look, this.marks);
    this.robots = new Robots(kit, look, this.marks);
    this.trees = new Trees(kit, look, { robots: this.robots, train: this.train, roads: this.roads, exit: (actor) => this.#planting(actor) });
    this.rocket = new Rocket(kit, look, this.sky);
    this.others = new Others(kit, look);
    for (const shape of [village(), railway()]) {
      const m = new THREE.Mesh(shape, look.solid);
      m.castShadow = m.receiveShadow = true;
      kit.scene.add(m);
    }
    const one = (shape) => {
      const m = new THREE.Mesh(shape.build(), look.solid);
      m.castShadow = true;
      m.matrixAutoUpdate = false;
      m.frustumCulled = false;
      kit.scene.add(m);
      return m;
    };
    this.gate = one(gate());
    this.man = one(snowman());
    this.cap = one(snowmanHat());
    this.posts = kit.crowd(lampPost().build(), look.solid, LAMPS.length, { colour: true, cast: true });
    this.#standing();
    this.setLook();
    this.chimneys = { build: this.#inHouse('build', 0.62, 1.8, -0.28), refine: this.#inHouse('refine', 0, 2.4, 0) };
    this.limits = {
      el: [-1.35, 1.4],
      dist: [8, 110],
      box: [
        [-R, -R, -R],
        [R, R + 3, R],
      ],
    };
  }
  #inHouse(key, x, y, z) {
    const [p, a, yaw, size] = STANDS[key];
    return new THREE.Vector3(x, y, z).applyMatrix4(stand(p, a, 0, yaw, size, M));
  }
  /** What never moves and can be pointed at. */
  #standing() {
    const point = (p, a, h) => new THREE.Vector3().copy(pointAt(p, a, h, Q));
    this.stations = {};
    for (const [key, [h, side]] of Object.entries(NAMES)) {
      const z = PLAZAS[key],
        [p, a] = STANDS[key] ?? [z.p - (key === 'waiting' ? 9 : 5), z.a + (key === 'waiting' ? 4 : 0)];
      this.stations[key] = { id: `station:${key}`, at: point(z.p, z.a, 0.1), size: z.r, anchor: point(p, a, h), side };
    }
    // the workshop stands far behind its yard, so the name lies at the edge of the yard, where the building is
    const yard = PLAZAS.build;
    this.stations.build = { id: 'station:build', at: point(yard.p, yard.a, 0.1), size: yard.r, anchor: point(yard.p + 15, yard.a - 13, 0.1), side: 'below' };
    this.stations.landing = { id: 'station:landing', at: point(HOUSE.p, HOUSE.a, 1.2), size: 1.2, side: 'right' };
    this.stations.done = { id: 'station:done', at: point(GATE.p, GATE.a, 1.2), size: 1.3, label: false };
    this.stations.version = { id: 'station:version', at: point(PAD.p, PAD.a, 1.7), size: 1.15, side: 'right', anchor: point(PAD.p, PAD.a, 3) };
    this.snowman = { id: 'extra:snowman', at: point(SNOWMAN.p, SNOWMAN.a, 0.6), size: 0.55, label: false, words: { head: 'The snowman', text: '' } };
    this.first = {
      id: 'extra:first',
      at: point(GATE.p + 7, GATE.a - 3, 0.05),
      size: 0.7,
      label: false,
      words: { head: 'Kept for the first tree', text: 'the first finished task will grow here' },
    };
    this.day = { id: '', at: new THREE.Vector3(), size: 0.25, side: 'right', label: true };
    this.lamps = LAMPS.map(([p, a, key]) => ({ at: new THREE.Vector3(), floor: point(p, a, 0.05), key }));
  }
  /** The last journey of a finished task: to its own place in the forest. */
  #planting(actor) {
    const spot = this.forest.spot(actor.data.key, {});
    return spot && hop(this.kit, actor.at, spot, 1.8);
  }

  // ----- what is told -----
  show(state, { flows, moments, instant }) {
    this.state = state;
    const { kit, forest } = this,
      flown = (key) => flows.some((f) => f.from === key || f.to === key),
      n = state.done.count;
    if (!forest) this.#plant(state, n);
    if (instant) this.rocket.clear();
    this.train.set(state.landing, instant);
    this.robots.sync(state, instant);
    this.trees.sync(state, instant);
    this.roads.set(flows, instant);
    this.sky.set(state);
    this.others.sync(state.others);
    this.forest.show(n, instant);
    this.globe.planted(this.forest.plan, n);
    // a house has light while somebody works there, and a little when something went through it in the last hour
    this.heat = (key) =>
      key === 'landing' ? (state.landing ? 1 : flown(key) ? 0.4 : 0) : state.agents.some((a) => a.station === key) ? 1 : flown(key) ? 0.5 : 0;
    this.globe.set(this.heat);
    this.sign = `${n.toLocaleString('en-GB')} done`;
    if (state.project.release)
      kit.letters.set('version', state.project.release, stand(PAD.p, PAD.a, 0, 26 - PAD.a, 1, M).multiply(at(0, 0.09, 1.085, -0.12)), {
        size: 0.17,
        colour: CHALK,
        width: 1.1,
      });
    else kit.letters.drop('version');
    this.#snowmanSays(state);
    for (const m of moments) this.#play(m);
  }
  #plant(state, n) {
    this.forest = new Forest(this.kit, this.look, { book: this.book, count: n, time: state.time });
  }
  #snowmanSays(state) {
    const last = this.book.list[state.done.listed - 1]?.time,
      minutes = last ? Math.max(0, Math.round((state.time - last) / 6e4)) : null;
    this.snowman.words.text =
      minutes === null
        ? 'waits for the first finished task'
        : `saw the last tree being planted ${minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`} ago`;
  }
  /** Each event at its place. */
  #play(m) {
    const { kit, robots } = this,
      { ink, lights, sparks } = kit,
      at0 = this.#at(m.target),
      ring = (point, size, colour, kind, seconds) => point && lights.stamp(point, size, colour, kind, seconds);
    if (m.kind === 'new' && at0) {
      ring(at0, 1.6, ink.gold, 'burst');
      if (!kit.still) sparks.fly(A.copy(at0).setLength(A.length() + 6), at0, ink.gold, { seconds: 0.9, size: 0.3 });
    } else if (m.kind === 'move' && m.nth === 1) ring(this.stations[m.to]?.at, (PLAZAS[m.to]?.r ?? 1.2) * 1.5, m.back ? ink.amber : ink.station(m.to));
    else if (m.kind === 'done') {
      const p = this.forest.spot(m.task, B);
      if (p) {
        ring(p, 1.5, ink.mint, 'burst', 1.8 / Math.sqrt(kit.pace));
        sparks.burst(p, ink.mint, 12, 1.3, { size: 0.12 });
      }
    } else if (m.kind === 'agent-start' && at0) {
      ring(at0, 1.5, ink.pale);
      sparks.burst(at0, ink.pale, 8, 0.9, { size: 0.09 });
    } else if (m.kind === 'agent-step' && at0) {
      ring(at0, 1.4, ink.mint, 'burst');
      sparks.burst(at0, ink.gold, 9, 1, { size: 0.1 });
    } else if (m.kind === 'agent-end' && at0) {
      ring(at0, 1.6, ink.mint);
      sparks.burst(at0, ink.mint, 10, 1.1, { size: 0.1 });
    } else if (m.kind === 'agent-stop' && at0) {
      ring(at0, 2.6, ink.red, 'ring', 2);
      if (m.nth === 1) ring(at0, 1.9, ink.red, 'burst', 1.6);
    } else if (m.kind === 'landing' || m.kind === 'landing-step') {
      if (m.nth === 1) ring(this.train.at, 2.4, ink.magenta);
      sparks.burst(this.train.at, ink.gold, 12, 1.4, { size: 0.12 });
    } else if (m.kind === 'tests') {
      ring(this.train.at, 1.1, ink.gold, 'burst', 0.8);
      sparks.burst(this.train.at, ink.cyan, Math.min(14, 3 + m.count), 0.9, { size: 0.09 });
    } else if (m.kind === 'landed') {
      this.train.end('landed');
      robots.cheer = 2.4;
      this.#fireworks();
    } else if (m.kind === 'dropped') {
      this.train.end('dropped');
      ring(this.train.at, 3.4, ink.red, 'ring', 1.6);
    } else if (m.kind === 'test-failed') {
      ring(this.train.at, 5, ink.red, 'burst', 1.8);
      ring(this.train.at, 7, ink.red, 'ring', 2.2);
    } else if (m.kind === 'needs') ring(pointAt(NEEDS.p, NEEDS.a, 0.8, {}), 4, ink.amber, 'ring', 2);
    else if (m.kind === 'release') {
      this.rocket.launch(m.version);
      ring(this.stations.version.at, 3.4, ink.gold, 'burst', 1.6);
    }
  }
  /** A landing is through: rockets of light go up behind the edge of the planet, where they hide nobody. */
  #fireworks() {
    const { kit } = this,
      { ink, sparks, lights } = kit;
    if (kit.now - (this.lastShow ?? -9) < 1.6) return;
    this.lastShow = kit.now;
    [ink.magenta, ink.cyan, ink.mint, ink.gold, ink.violet].forEach((colour, i) => {
      const w = deg(kit.tall ? 128 - i * 19 : 162 - i * 36 + (i === 2 ? 14 : 0)),
        far = R + 2.4 + (i % 2) * 0.9;
      A.set(Math.cos(w) * far, Math.sin(w) * far, -1.5);
      lights.stamp(A, 2.6, colour, 'burst', 1.7);
      sparks.burst(A, colour, 26, 2.4, { seconds: 1.7, size: 0.16 });
      if (!kit.still) sparks.fly(B.copy(A).setLength(R), A, colour, { seconds: 0.5, size: 0.2 });
    });
  }
  #at(id) {
    return !id ? null : id === 'landing' ? this.train.at : (this.robots.where(id) ?? this.trees.where(id) ?? this.stations[id.slice(8)]?.at ?? null);
  }

  // ----- each picture -----
  frame(dt) {
    const { kit, sky, robots, train, state } = this,
      { ink, lights } = kit;
    this.count++;
    this.renderer.shadowMap.needsUpdate = this.count % 2 === 1;
    upright(kit.smooth(this.camera.position.length(), 17, 34));
    this.marks.begin(1 - kit.smooth(this.camera.position.length(), 17, 34));
    if (!state.done.count) this.marks.ring(this.first.at, 0.8, ink.mint);
    train.frame(dt);
    robots.frame(dt);
    this.marks.end();
    this.trees.frame(dt);
    this.roads.frame(dt);
    this.globe.frame(dt);
    this.forest.frame(dt);
    this.rocket.frame(dt, Boolean(state.project.release));
    this.others.frame();
    sky.frame(dt);
    const heat = this.look.uniforms.uHeat.value;
    for (const [key, i] of Object.entries(HOUSES))
      heat[i] = kit.near(heat[i], key === 'version' ? 0.5 + 0.5 * Math.min(1, kit.work) : Math.max(0.1, this.heat(key)), 2, dt);
    this.#lamplight(heat);
    this.#steam(dt);
    this.#doorstep();
  }
  /** The lamps beside a way shine when somebody works at its station or something went along it. */
  #lamplight(heat) {
    const { kit, posts, sky } = this,
      { ink, lights } = kit,
      night = 1 - 0.55 * sky.day;
    posts.begin();
    for (const l of this.lamps) {
      const on = heat[HOUSES[l.key]];
      posts.put(standAt(l.floor, 0, 1, M), GLASS.copy(DULL).lerp(WARM, on));
      if (on < 0.2) continue;
      l.at.set(0, 0.86, 0).applyMatrix4(M);
      lights.glow(l.at, 0.5, ink.gold, 0.7 * on * night);
      if (kit.dark) lights.glow(l.floor, 1.3 + 0.9 * (1 - sky.day), ink.gold, (0.12 + 0.12 * (1 - sky.day)) * on);
    }
    posts.end();
  }
  /** Chimneys smoke while somebody works in the house, the engine while it drives. */
  #steam(dt) {
    const { kit, sky, train, state } = this;
    this.smoke += dt * (kit.pace > 1 ? 1.6 : 1);
    // so many puffs that they make one plume, however fast it drives
    if (train.driving && train.chimney(A).distanceTo(this.puffed) > 0.12) {
      this.puffed.copy(A);
      sky.steam(A, { size: 0.15, seconds: 0.9, up: 0.7 });
    }
    if (this.smoke < 0.2) return;
    this.smoke = 0;
    const busy = (key) => state.agents.filter((a) => a.station === key && !a.stopped).length;
    if (train.driving) sky.steam(train.chimney(A), { size: 0.15, seconds: 1.7, up: 0.6 });
    for (const [key, at0] of Object.entries(this.chimneys))
      if (kit.random() < busy(key) * 0.14) sky.steam(at0, { size: 0.13 + 0.012 * Math.min(8, busy(key)), seconds: 2.6, up: 0.65 });
    if (train.landing && state.project.release && kit.random() < 0.25)
      sky.steam(pointAt(PAD.p + 3, 40, 0.35, A), { size: 0.11, seconds: 1.5, up: 0.25, wild: 0.3 });
  }
  /** The gate with the number of what is done, and the snowman. */
  #doorstep() {
    const { kit, gate: g, man, cap } = this,
      k = kit.clamp((kit.now - this.hat) / 1.1),
      up = kit.still ? 0 : Math.sin(k * Math.PI) * 0.9;
    standAt(pointAt(GATE.p, GATE.a, 0, Q), 0, 1.15, g.matrix);
    kit.letters.set('gate', this.sign, M.copy(g.matrix).multiply(into(N, ...BOARD).multiply(into(K, 0, 0, 0.07))), {
      size: 0.34,
      colour: CHALK,
      width: 1.8,
    });
    standAt(pointAt(SNOWMAN.p, SNOWMAN.a, 0, Q), -20, 1.25, man.matrix);
    cap.matrix.copy(man.matrix).multiply(into(N, 0.02, 0.87 + up, 0, 0, k * 6.28, 0.12 + (k < 1 ? up * 0.3 : 0)));
    for (const m of [g, man, cap]) m.matrixWorldNeedsUpdate = true;
  }

  // ----- for the stage -----
  things() {
    const { state, stations } = this,
      out = [];
    for (const [key, s] of Object.entries(stations)) if (key !== 'landing') out.push(s);
    out.push(
      state.landing ? this.train.tell((p) => this.hides(p)) : stations.landing,
      ...this.robots.things,
      ...this.trees.things,
      ...this.roads.things(),
      ...this.rocket.things(),
      ...this.others.things,
    );
    if (state.project.needsYou) out.push(this.robots.waiter);
    if (!state.done.count) out.push(this.first);
    out.push(this.snowman, this.sky.weather);
    if (this.lit && this.day.id) out.push(this.day);
    return out;
  }
  finishedAt() {
    return { places: this.forest.places, count: this.state.done.listed, size: 0.2 };
  }
  finished(ids) {
    this.lit = ids;
    this.forest?.light(ids);
    this.sky.open = Boolean(ids);
    this.#nameDay(ids);
  }
  /** A day that is lit gets its name beside its stripe. */
  #nameDay(ids) {
    const day = ids && this.book.get(ids[0].slice(5))?.day,
      stripe = day && ids.every((id) => this.book.get(id.slice(5))?.day === day) && this.forest?.day(`day:${day}`);
    this.day.id = stripe && ids.length > 1 ? `day:${day}` : '';
    if (this.day.id) pointAt(LABEL_DAY.p, stripe.a + stripe.wide / 2 + 2, LABEL_DAY.h, this.day.at);
  }
  /** Behind the planet, or so far round its edge that from below one sees nothing of it but its height? */
  hides(point) {
    const c = this.camera.position;
    B.copy(point).sub(c);
    const far = B.length(),
      edge = -B.dot(point) / far / Math.hypot(point.x, point.y, point.z);
    if (c.y < 0 && c.lengthSq() > 324 && edge < 0.2) return true;
    const along = -B.dot(c) / far,
      near = c.lengthSq() - along * along;
    if (along <= 0 || near >= SIGHT) return false;
    return far > along - Math.sqrt(SIGHT - near) + 0.1;
  }
  /** The eye stands over the ground. */
  guard = (pose) => {
    for (let i = 0; i < 24; i++) {
      const c = Math.cos(pose.el) * pose.dist,
        x = pose.at[0] + c * Math.sin(pose.az),
        y = pose.at[1] + Math.sin(pose.el) * pose.dist,
        z = pose.at[2] + c * Math.cos(pose.az);
      if (Math.hypot(x, y, z) > R + 1.6) return;
      pose.dist += 0.5;
    }
  };
  /** The eye stands downhill from a place and looks up at it, so whoever is there stands upright,
    with the sky behind. below: degrees off the plumb line. */
  #before(p, a, h, dist, below = 62) {
    const at0 = pointAt(p, a, h, Q),
      turn = p < 50 && a > 40 ? 0.4 : 0.9; // the station house stands before the right side of the village: there one looks past it from the middle
    return { at: [at0.x, at0.y, at0.z], az: deg(a * turn), el: deg(clamp(90 - p - below, -75, 60)), dist: this.kit.tall ? dist * 1.25 : dist };
  }
  view(id) {
    const { kit } = this;
    if (id === null)
      return kit.tall
        ? {
            // the whole width of the railway and all of the front down to the gate; more from above than on a wide page, so that the yards are deep
            az: 0,
            el: 0.72,
            holds: [
              [-RIM, 3.4, 0, 0.5],
              [RIM, 3.4, 0, 0.5],
              [0, 10.8, 0, 0.3],
              [0, -3, 5, 0.3],
            ],
            room: 1.02,
          }
        : {
            az: 0,
            el: 0.53,
            holds: [
              [0, -0.2, 0, 8.4],
              [0, 11.6, 0, 0.3],
            ],
            room: 1,
          };
    if (id === 'station:version') {
      const { x, y, z } = pointAt(PAD.p, PAD.a, 1, Q);
      return { at: [x, y, z], az: 0, el: 0.42, dist: 17 };
    }
    if (id === 'landing' || id === 'station:landing') {
      const q = placeOf(id === 'landing' ? this.train.at : this.stations.landing.at, Q);
      return this.#before(q.p, q.a - 6, 0.8, 12, 56);
    }
    if (id === 'station:done') return this.#before(GATE.p, GATE.a, 0.6, 12);
    if (id === 'done') return { az: -0.45, el: -0.3, holds: [[0, 0, 0, 8.4]] };
    if (id === 'needs') return this.#before(NEEDS.p, NEEDS.a, 1, 11);
    if (id.startsWith('day:')) {
      const d = this.forest.day(id);
      return d && { at: this.#inside(d.a), az: deg(d.a), el: -0.62, dist: (kit.tall ? 30 : 22) + Math.min(9, d.wide * 0.25) };
    }
    if (id.startsWith('station:')) {
      const z = PLAZAS[id.slice(8)];
      return z ? this.#before(z.p, z.a, 0.5, 9 + z.r * 2.2) : null;
    }
    const place = this.robots.where(id) ?? this.trees.where(id);
    if (place) {
      const q = placeOf(place, {});
      return this.#before(q.p, q.a, 0.55, id.startsWith('agent:') ? 8 : 9);
    }
    const tree = id.startsWith('task:') && this.forest.spot(id.slice(5), A);
    if (tree) {
      const q = placeOf(tree, {});
      return this.#before(q.p, q.a, 0.3, 8);
    }
    return null;
  }
  #inside(a) {
    const d = dirOf(100, a, {});
    return [d.x * 5, d.y * 5, d.z * 5];
  }
  /** Small surprises: a robot waves, the snowman throws its hat, the cloud lets it snow, the pad blows steam. */
  touched(id) {
    const { kit, robots } = this;
    if (!id) return;
    if (id.startsWith('agent:')) robots.wave(id);
    if (id === this.snowman.id) this.hat = kit.now;
    if (id === 'station:version')
      for (let i = 0; i < 14; i++) this.sky.steam(pointAt(PAD.p + 5 * Math.sin(i), PAD.a + 35 * Math.cos(i), 0.3, A), { size: 0.26, wild: 0.9 });
    if (id === this.sky.weather.id)
      for (let i = 0; i < 26; i++) {
        A.copy(this.sky.weather.at);
        A.x += (kit.random() - 0.5) * 1.6;
        A.z += (kit.random() - 0.5) * 1.6;
        kit.sparks.fly(A, B.copy(A).setLength(R), kit.ink.pale, { seconds: 1 + kit.random(), size: 0.09 });
      }
    if (id === 'station:done') {
      const d = trainAngle(1);
      for (let i = 0; i < 10; i++) kit.sparks.burst(pointAt(TRACK, d - i * 9, DECK, A), kit.ink.mint, 5, 0.9, { size: 0.1 });
    }
  }
  setLook() {
    this.sky.dress();
    this.globe.dress(this.kit.dark);
    this.forest?.dress(this.kit.look);
  }
  size({ w, h }) {
    this.sky.size(w / h);
  }
}
const SIGHT = (R - 0.12) ** 2;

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
        'Golden lanterns bring finished work to the rocket.',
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
