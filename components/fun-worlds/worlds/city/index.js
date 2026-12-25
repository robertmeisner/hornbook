// index.js: City at night. Work comes over the water as rooms, is drawn, built, inspected, driven over a bridge of lamps and lifted into the city, where
// every finished task is a lit window. Where everything lies: plan.js, map.js and places.js. The towers: calendar.js and skyline.js. Tasks: works.js.
// Agents: crew.js. The places with a name: stations.js. What happens: events.js. How a picked window is made visible: aside.js.
import { LeftOut } from '../../stage/kit/left-out.js';
import { Aside, SINK } from './aside.js';
import { Bridge } from './bridge.js';
import { feast, play, trouble, troubled } from './events.js';
import { Isles } from './isles.js';
import { LAND, waysOf } from './map.js';
import { Parts, models } from './models.js';
import { planOf } from './plan.js';
import { SOLID } from './shade.js';
import { Sights } from './sights.js';
import { Sky } from './sky.js';
import { Skyline } from './skyline.js';
import { Stations, obstacles } from './stations.js';
import { Traffic } from './traffic.js';
import { viewOf } from './views.js';
import { Works } from './works.js';

const AMID = 48; // so near to the towers the eye is among them

class City {
  constructor({ THREE, renderer, scene, camera, kit, finished, tall }) {
    Object.assign(this, { scene, camera, kit, finishedWork: finished, tall, plan: planOf(tall), alarm: 0 });
    const four = (...a) => ({ value: new THREE.Vector4(...a) }), one = (value = 0) => ({ value });
    const u = (this.uniforms = kit.air = {
      uRes: { value: new THREE.Vector2(8, 8) }, uMoon: four(0.8, 0.8, 0.03, 1), uCity: four(0.8, 0.6, 0, 0), uWave: four(0, 0, 0, -99),
      uHour: one(), uDusk: one(), uLate: one(), uAlarm: one(), uClip: one(), uCount: one(), uFresh: one(), uCat: one(-9), uLit: one(),
      uSink: one(new Float32Array(96)), // how far each house has sunk, by its number; 0 belongs to all that never sinks
    });
    this.solid = kit.solid(SOLID, u, { vertexColors: true }); this.thing = kit.solid(SOLID, u, { vertexColors: true });
    this.parts = new Parts(kit); this.shapes = models(this.parts); this.sky = new Sky(kit, renderer, this.plan, u);
    this.limits = { el: [0.07, 1.4], dist: [7, 210], box: [[-60, 0, -70], [60, 20, 60]] }; this.breathe = 0.05;
  }
  /** Built with the first news, because the city is as large as what was finished. */
  #build(state) {
    const { kit, plan, uniforms, solid, thing, parts, shapes } = this;
    this.skyline = new Skyline(kit, { parts, plan, solid, uniforms, finished: this.finishedWork, state });
    this.bridge = new Bridge(kit, { parts, plan, solid, uniforms }); this.#ways(state);
    const { paths, bridge, skyline, ends } = this;
    this.traffic = new Traffic(kit, { shapes, thing, paths, plan, ends });
    this.works = new Works(kit, { plan, shapes, thing, paths, bridge, skyline });
    this.sights = new Sights(kit, { parts, plan, solid, crew: this.works, ways: paths });
    this.isles = new Isles(kit, { parts, plan, solid });
    this.stations = new Stations(kit, { plan, bridge, city: skyline.city, uniforms });
    const [x, y, z] = plan.names.ready; this.crowd = new LeftOut(kit, { x, y, z: z - 6 }, 'The yards and streets hold no more houses');
    const { isle } = skyline.city; this.sky.middle = { x: (isle[0] + isle[2]) / 2, z: (isle[1] + isle[3]) / 2 };
    this.aside = new Aside(kit, skyline, uniforms.uSink.value, obstacles(plan, bridge));
    kit.lights.root.children.forEach((c) => c.layers.enable(1));
  }
  /** The ways. Two of them end at today's tower, which grows and moves on. */
  #ways(state) {
    const tip = this.skyline.tip(state.done.count), h = this.skyline.city.current; this.tower = [tip.x, Math.max(3, tip.y), tip.z + h.deep / 2 + 0.6];
    this.ends = { tower: this.tower, ship: this.plan.airship };
    const now = Object.fromEntries(Object.entries(waysOf(this.plan, this.ends)).map(([name, points]) => [name, this.kit.path(points)]));
    this.paths ??= now; this.traffic?.renew({ 'accept>done': now['accept>done'], 'done>version': now['done>version'] }, this.ends);
  }

  // ----- what is told -----
  show(state, { flows, since, moments, past, fast, instant }) {
    const { uniforms } = this; Object.assign(this, { state, fast });
    if (!this.skyline) this.#build(state);
    else if (!this.skyline.fits(state)) { this.skyline.build(state); this.aside.renew(); this.#ways(state); }
    else if (instant) this.#ways(state);
    this.goal = state.done.count; if (instant) uniforms.uCount.value = this.goal;
    const today = this.skyline.city.current; uniforms.uFresh.value = this.finishedWork.days.length && !past && today.count ? today.from : 1e6;
    this.sky.show(state, instant); this.bridge.show(state.landing, instant); this.works.show(state, instant); this.isles.show(state.others);
    this.traffic.set(flows, this.stations.show(state, since, instant), instant); this.sights.show(state, instant);
    this.sights.cat.words = this.#catWords();
    for (const m of moments) play(this, m);
  }
  #catWords() {
    const { cat } = this.skyline; if (!cat || !this.skyline.window(cat.n, this.sights.cat.at)) return null;
    return { head: 'A cat', text: `It lives in the window of finished task number ${cat.n.toLocaleString('en-GB')}, ${cat.key}` };
  }

  // ----- each picture -----
  frame(dt, t) {
    const { kit, uniforms: u, works } = this;
    u.uCount.value = kit.near(u.uCount.value, this.goal + 0.02, 1.4 * kit.pace, dt);
    u.uStreet.value = (kit.dark ? 0.5 : 0.34) + 0.5 * Math.min(1.2, kit.work);
    u.uAlarm.value = this.alarm = kit.near(this.alarm, troubled(this.state) ? 1 : 0, 2, dt);
    this.bridge.frame(dt); this.stations.frame(dt);
    trouble(this); // before the traffic: a picture holds only so many lines of light, and a full hour of cars takes them all
    works.frame(dt, t); this.traffic.frame(dt); this.isles.frame(t);
    this.sights.amid = this.#amid(); this.sights.frame(dt, t); this.sky.frame(dt, this.camera); this.aside.frame(dt, this.camera.position);
    this.skyline.lamps.frame(dt); this.#today(t); feast(this, t); works.end();
  }
  /** The crane that builds today's tower. */
  #today(t) {
    const { kit, works } = this, tip = this.skyline.tip(this.uniforms.uCount.value), h = this.skyline.city.current,
      busy = this.state.tasks.some((x) => x.station === 'accept');
    const foot = { x: tip.x - h.wide * 0.32, y: LAND - SINK * this.aside.today, z: tip.z - h.deep * 0.5 - 0.4 };
    works.crew.crane(foot, tip.y + 1.9, 0.86, busy ? Math.sin(t * 0.3) * 0.9 - 0.5 : -0.5, kit.ink.mint, busy ? 1 : 0.5);
  }
  draw() { this.sky.draw(this.scene, this.camera); }
  size({ w, h, ratio }) { this.sky.size(w, h, ratio); }

  // ----- for the stage -----
  things() {
    const out = []; this.stations.things(out); this.crowd.things(out, this.works.left); this.works.things(out); this.sights.things(out); this.isles.things(out);
    out.push(this.sky.thing, ...this.traffic.things(), ...this.skyline.dayThings); return out;
  }
  finishedAt() { return this.skyline ? { places: this.skyline.city.places, count: this.state.done.listed, size: 0.2 } : null; }
  finished(ids) { this.skyline?.lamps.set(ids); this.aside?.pick(ids); }
  /** Windows can stand behind houses. */
  hides(place) {
    if (!this.aside || this.stations.near.has(place)) return false;
    const { city } = this.skyline;
    return place.z < city.z + 1.8 && place.x > city.isle[0] && place.y < 14 && this.aside.hides(place, this.camera.position);
  }
  /** Does somebody look at picked finished work from near? */
  #amid() {
    const eye = this.camera.position, { at } = this.stations.done; return this.aside.on && Math.hypot(eye.x - at.x, eye.y, eye.z - at.z) < AMID;
  }
  touched(id) {
    const h = id?.startsWith('day:') && this.skyline.byDay.get(id); if (h) this.uniforms.uWave.value.set(...h.foot.slice(0, 3), this.kit.now);
  }
  setLook() { this.skyline.paint(); }
  view(id) { return this.skyline ? viewOf(this, id) : null; }
}

export default {
  picture: { managed: false },
  lens: { fov: [32, 46], near: 1, far: 900 },
  legend: [
    { sign: '▣', means: 'A room with lit windows is an open task on its way; magenta is urgent, violet medium, blue can wait.' },
    { sign: '▤', means: 'A house on a plot is a task at work, with one storey for each step: lit is done, bright is now, only drawn is still to come.' },
    { sign: '▥', means: 'A house wrapped in cloth: nobody works on it, or the steps of that time were not recorded.' },
    { sign: '┲', means: 'Agents: a crane builds or repairs, a helicopter inspects, a drawing lamp writes or questions. Dim: long silent. Red: stopped.' },
    { sign: '⩚', means: 'One searchlight behind the works for each agent that is at work now, in the colour of what it does.' },
    { sign: '▩', means: 'A dark house in a red frame: here a run stopped. Its task waits in the yard again.' },
    { sign: '╍', means: 'Each car is a task that went this way in the last hour; amber ones went back. Dashed roads: not all of that hour is on record.' },
    { sign: '∩', means: 'The bridge is a landing, with one lamp for each test file: lit when it passed, red when it failed. Golden: not counted.' },
    { sign: '▦', means: 'Every lit window is a finished task. A tower is a day and a street is a week; older work stands in the low houses behind.' },
    { sign: '⬭', means: 'The airship carries the version that is in use.' },
    { sign: '☼', means: 'The lighthouse shines only when something waits for you.' },
  ],
  create: (given) => new City(given),
};
