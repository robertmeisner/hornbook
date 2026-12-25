// A small world to copy: every kind of thing once, as a plain shape. Change one shape, load the page again, go on. WORLD.md explains each call used here
// and STATE.md each fact.
const KEYS = ['idea', 'refine', 'ready', 'build', 'review', 'waiting', 'landing', 'accept', 'done', 'version'];
const WAYS = ['idea>refine', 'refine>ready', 'idea>ready', 'ready>build', 'build>review', 'review>waiting', 'build>waiting', 'waiting>landing',
  'landing>accept', 'accept>done', 'done>version'], BACK = ['review>build', 'landing>waiting', 'build>ready'];
const GOLDEN = 2.39996;                                             // the angle of the sunflower: any number of things lie close and none covers another
class MyWorld {
  constructor({ THREE, scene, kit, finished, tall }) {
    Object.assign(this, { THREE, kit, book: finished });
    const place = (i) => (tall ? [(i % 2 ? 4 : -4), 0, i * -3.6 + 8] : [i * 5 - 22.5, 0, Math.sin(i * 0.9) * 5]);   // tall: a phone held upright
    this.spots = Object.fromEntries(KEYS.map((key, i) => [key, new THREE.Vector3(...place(i))]));
    this.stations = KEYS.map((key) => ({ id: `station:${key}`, at: this.spots[key], size: 1.8, side: 'below' }));
    // Light for the solid shapes, and a picture behind everything (GLSL; uBg and uVio are colours of the kit, which change with the look)
    const sun = new THREE.DirectionalLight('#ffffff', 3.4); sun.position.set(4, 9, 6); scene.add(sun, new THREE.HemisphereLight('#ffffff', '#5b4a9a', 1.2));
    kit.screen('void main() { gl_FragColor = vec4(mix(uBg, uVio, .10 - .10 * vAt.y), 1.); }');
    const crowd = (shape, most) => kit.crowd(shape, new THREE.MeshStandardMaterial({ roughness: 0.5 }), most, { colour: true });   // equal shapes, one call
    this.plates = crowd(new THREE.CylinderGeometry(1, 1, 0.12, 40), 40);
    this.boxes = crowd(new THREE.BoxGeometry(1, 1, 1), 1200);
    this.cones = crowd(new THREE.ConeGeometry(0.5, 1.1, 5), 100);
    const most = finished.list.length + 300;                        // room for those that are finished while somebody looks
    this.lamps = kit.lamps(); this.stones = crowd(new THREE.OctahedronGeometry(0.1), most); this.places = new Float32Array(most * 3); this.#plan();
    // What comes, travels and leaves: say where a thing belongs, the cast says where it is
    const paths = Object.fromEntries([...WAYS, ...BACK].map((way) => [way, this.#path(...way.split('>'))]));
    this.streams = kit.streams(paths, { colour: (way) => (BACK.includes(way) ? kit.ink.amber : kit.ink.station(way.split('>')[1])) });
    this.tasks = kit.cast({ place: (task, out) => this.#seat(task, out), way: (actor, from, to) => paths[`${from}>${to}`] ?? null });
    this.agents = kit.cast({ stop: (agent) => agent.task ?? agent.id, place: (agent, out) => {
      const under = this.#under(agent), turn = (this.turns.get(agent.id) ?? 0) + (agent.stopped ? 0 : kit.t);
      out.x = under.x + Math.cos(turn) * 0.7; out.y = under.y + 1.5; out.z = under.z + Math.sin(turn) * 0.7;
    } });
  }
  /** What an agent circles over: the box of its task, or the last station for a run without a task. */
  #under(agent) { return this.tasks.get(`task:${agent.task}`)?.at ?? this.spots.version; }
  /** A way between two stations: a low arch, and a higher one on the other side for work that goes back. */
  #path(from, to) {
    const a = this.spots[from], b = this.spots[to], [y, z] = KEYS.indexOf(to) < KEYS.indexOf(from) ? [3, 2] : [1.4, -1];
    return this.kit.path([[a.x, 0.1, a.z], [(a.x + b.x) / 2, y, (a.z + b.z) / 2 + z], [b.x, 0.1, b.z]]);
  }
  /** The finished tasks lie in the order in which they were done, the first in the middle, so that a day lies together. */
  #plan() {
    const { x, z } = this.spots.done;
    for (let i = 0; i < this.places.length / 3; i++) {
      const r = 0.085 * Math.sqrt(i); this.places.set([x + Math.cos(i * GOLDEN) * r, 0.2 + 2.6 * Math.exp(-r * r / 3), z + Math.sin(i * GOLDEN) * r], i * 3);
    }
  }
  /** The tasks of a station lie around its middle, smaller when there are many. */
  #seat(task, out) {
    const { slot, size } = this.seats.get(task.id) ?? { slot: 0, size: 0.7 }, at = this.spots[task.station], r = 1.05 * size * Math.sqrt(slot);
    out.x = at.x + Math.cos(slot * GOLDEN) * r; out.y = 0.06 + size / 2; out.z = at.z + Math.sin(slot * GOLDEN) * r;
  }
  // ----- new facts: change goals here, move towards them in frame() -----
  show(state, { flows, moments, instant }) {
    this.state = state; this.seats = new Map();
    for (const { tasks } of state.stations) {
      const size = Math.min(0.7, 2.6 / Math.sqrt(tasks.length)); tasks.forEach((key, slot) => this.seats.set(`task:${key}`, { slot, size }));
    }
    this.turns = new Map(state.agents.map((a) => {                  // agents on one task stand around it, none in front of another
      const same = state.agents.filter((b) => b.task === a.task); return [a.id, same.indexOf(a) / same.length * 2 * Math.PI];
    }));
    this.tasks.sync(state.tasks, instant); this.agents.sync(state.agents, instant); this.streams.set(flows, instant);
    this.more = []; if (state.landing) this.more.push({ id: 'landing', at: this.spots.landing, size: 2.2, side: 'above' });
    if (state.project.needsYou) this.more.push({ id: 'needs', at: { x: 0, y: 1, z: this.spots.build.z + 9 }, size: 0.8 });
    state.others.forEach((p, i) => this.more.push({ id: `project:${p.key}`, at: { x: i * 7 - 7, y: 6, z: -24 }, size: 1.4, data: p }));
    const [first] = this.book.list; if (first && state.done.listed) this.more.push({ id: 'extra:stone', size: 0.3, label: false,
      at: { x: this.spots.done.x, y: 3.2, z: this.spots.done.z }, words: { head: 'The first stone', text: first.title } });       // a small surprise, and true
    for (const m of moments) this.#play(m);
  }
  /** One small show for each event, at its place. nth: of many equal ones in one breath only the first is large. */
  #play(m) {
    const { ink, lights } = this.kit, at = this.#where(m.target) ?? this.#where(m.place); if (!at) return;
    const colour = { good: ink.mint, warn: ink.amber, bad: ink.red }[m.tone] ?? ink.pale; lights.stamp(at, m.nth === 1 ? 3 : 1.2, colour);
    if (m.kind === 'landed' || m.kind === 'release') this.kit.sparks.burst(at, ink.gold, 30, 4);
  }
  #where(id) { return (this.tasks.get(id) ?? this.agents.get(id) ?? [...this.more, ...this.stations].find((t) => t.id === id))?.at; }
  // ----- one picture -----
  frame(dt) {
    const { kit, state, plates, boxes, cones, stones, places } = this, { ink, lights } = kit, { landing } = state;
    for (const c of [plates, boxes, cones, stones]) c.begin();
    this.tasks.frame(dt, kit.pace); this.agents.frame(dt, kit.pace); this.streams.frame(dt); this.lamps.frame(dt);
    for (const key of KEYS) plates.add(this.spots[key], kit.marked(`station:${key}`) ? 2 : 1.8, null, ink.station(key));
    const big = (a) => a.show * (kit.marked(a.id) ? 1.3 : 1); this.left = 0;   // left: so many tasks found no box; things() says it
    for (const a of this.tasks) { const size = (this.seats.get(a.id)?.size ?? 0.5) * big(a);
      if (boxes.add(a.at, size, [0, a.seed, 0], ink.priority(a.data.priority)) < 0 && !a.leaving) this.left++; }
    for (const a of this.agents) {                                  // life: 1 a moment ago, 0.1 silent for long, null not known
      const colour = ink.agent(a.data); cones.add(a.at, big(a), [Math.PI, 0, 0], colour); lights.glow(a.at, 1.6, colour, 0.6 * (a.data.life ?? 0.5));
      if (a.data.stopped) this.#call(a.at, ink.red);
    }
    if (landing) {                                                  // the test files as a tower that grows; red when one has failed, dim when nobody knows
      const at = this.spots.landing, colour = landing.failed.length ? ink.red : ink.mint, high = 0.2 + 4 * (landing.share ?? 0.5);
      boxes.add({ x: at.x, y: high / 2, z: at.z - 1 }, [0.8, high, 0.3], null, colour); if (landing.failed.length) this.#call(at, ink.red);
    }
    for (const { id, at, data: p } of this.more) {
      if (id === 'needs') { boxes.add(at, 0.8, [0, kit.t, 0], ink.amber); this.#call(at, ink.amber); }
      if (p) { plates.add(at, 1.4, null, p.failed + p.stopped ? ink.red : p.needsYou ? ink.amber : ink.violet); lights.glow(at, 2, ink.pale, p.agents / 5); }
    }
    const lit = this.lamps.uniforms.uLit.value, on = this.lamps.attribute.array;            // while some are lit the others step back
    for (let i = 0; i < state.done.listed; i++) {
      const [x, y, z] = places.subarray(i * 3); stones.add({ x, y, z }, 1 + lit * (on[i] ? 2 : -0.5), null, on[i] && lit > 0.1 ? ink.gold : ink.mint);
    }
    for (const c of [plates, boxes, cones, stones]) c.end();
  }
  /** Impossible to miss: something failed or waits for a person. */
  #call(at, colour) {
    this.kit.lights.glow(at, 2.4, colour, 1, 'call'); this.kit.lights.beam(at, { ...at, y: at.y + 7 }, 0.2, 0.05, colour, 0.8, 'pillar');
  }
  // ----- what the stage asks -----
  things() {
    const own = (cast, size) => [...cast].filter((a) => !a.leaving).map((a) => (a.thing ??= { id: a.id, at: a.at, size }));
    const agents = own(this.agents, 0.6); for (const a of this.agents) if (a.thing) a.thing.anchor = this.#under(a.data);   // a name that circles would blink
    const stations = this.stations.filter((s) => !this.state.landing || s.id !== 'station:landing');      // a landing speaks for its station
    const head = `${this.left} open ${this.left === 1 ? 'task' : 'tasks'} not drawn`, text = this.kit.tall ? '' : 'There are more tasks than boxes';
    const left = this.left ? [{ id: 'extra:left-out', at: this.spots.ready, size: 1, label: true, rank: 540, words: { head, text } }] : [];
    return [...stations, ...this.more, ...left, ...agents, ...own(this.tasks, 0.5), ...this.streams.things()];
  }
  view(id) { return id === null ? { az: this.kit.tall ? 0.25 : -0.3, el: 0.5, holds: Object.values(this.spots).map((p) => [p.x, p.y, p.z, 2.4]) } : null; }
  finishedAt() { return { places: this.places, count: this.state.done.listed, size: 0.12 }; }
  finished(ids) { this.lamps.set(ids); }
  setLook() {}                                                      // all colours come from kit.ink, which has changed already
}
export default {
  lens: { fov: [32, 46], near: 0.5, far: 300 },
  legend: [
    { sign: '●', means: 'A plate is a station, a box on it an open task; magenta is urgent, violet medium, blue can wait.' },
    { sign: '▼', means: 'A cone is an agent over its task. It glows while it gives signs of life, and is red when it stopped.' },
    { sign: '▮', means: 'The tower is the landing: it grows with the test files that have passed.' },
    { sign: '◆', means: 'Each small stone is a finished task, the first one on top.' },
    { sign: '➳', means: 'A light on a way is one task that went there in the last hour; amber goes back.' },
  ],
  create: (given) => new MyWorld(given),
};
