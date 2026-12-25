// sights.js: what stands around the city: the airship with the version, the lighthouse for the person, the power station and the fisherman.
import { airship } from './models.js';

const A = {}, B = {};

export class Sights {
  constructor(kit, { parts, plan, solid, crew, ways }) {
    const { THREE } = kit, [x, z] = plan.rock, [px, pz] = plan.power, [fx, fz] = plan.fisher;
    Object.assign(this, { kit, plan, crew, ways, flags: new THREE.Matrix4(), born: -99, release: null, beam: 0, here: 0, lamp: { x, y: 6.45, z } });
    this.ship = new THREE.Mesh(airship(parts), solid); this.ship.frustumCulled = false; this.ship.layers.enable(1); kit.scene.add(this.ship);
    // the name stands off the hull, so that it never covers the number; it is the last station of the way, so it goes before the names of the others
    this.version = { id: 'station:version', at: this.ship.position, size: 4.4, anchor: new THREE.Vector3(), label: true, rank: 640,
      side: kit.tall ? 'below' : 'left' };
    this.waits = { id: 'needs', at: this.lamp, size: 1.6, side: 'right' };
    this.power = { id: 'extra:power', at: new THREE.Vector3(px + 1, 2.6, pz), size: 2.2, label: false, words: { head: '', text: '' } };
    this.fisher = { id: 'extra:fisherman', at: new THREE.Vector3(fx, 0.9, fz), size: 1.2, label: false,
      words: { head: 'The fisherman', text: 'He only rows out when nobody is at work' } };
    this.cat = { id: 'extra:cat', at: { x: 0, y: 0, z: 0 }, size: 0.2, label: false, words: null };
  }
  show(state, instant) {
    const { release } = state.project, c = state.computer; this.state = state;
    if (release !== this.release) { if (!instant && this.release) this.born = this.kit.now; this.release = release; }
    this.power.words = { head: 'The power station', text: c ? `The computer's load is ${Math.round(c.load)} on ${c.cores} cores: that is its smoke`
      : 'The load of that hour was not recorded' };
    this.calm = !state.agents.length && !state.landing;
  }
  frame(dt, t) { this.#airship(t); this.#ladder(dt); this.#lighthouse(dt, t); this.#smoke(dt, t); this.#fishing(dt, t); }
  /** A new version: the old airship leaves over the city and the new one rises from behind it. No airship flies while the version is not known. */
  #airship(t) {
    const { kit, ship, plan } = this, { ink, lights, letters } = kit, [x, y, z] = plan.airship, age = (kit.now - this.born) / 2.6,
      k = (this.risen = kit.still || age >= 1 ? 1 : kit.glide(age));
    ship.visible = Boolean(this.release);
    ship.position.set(x + Math.sin(t * 0.13) * 1.4 - (1 - k) * 4, y + Math.sin(t * 0.31) * 0.35 - (1 - k) * 11, z);
    ship.rotation.set(0, 0.16 + Math.sin(t * 0.09) * 0.07, 0); ship.scale.setScalar((kit.tall ? 1.25 : 1) * (0.35 + 0.65 * k)); ship.updateMatrixWorld();
    this.version.anchor.set(kit.tall ? 0 : -5, kit.tall ? -2.4 : 0, 0).applyMatrix4(ship.matrixWorld);
    if (!ship.visible) { letters.drop('version'); return; }
    this.flags.makeTranslation(0.1, -0.05, 1.56).premultiply(ship.matrixWorld);
    letters.set('version', this.release, this.flags, { size: 1.5, colour: ink.pale, width: 6.4 });
    lights.glow(ship.position, 4.6, ink.gold, 0.1 + (kit.marked('station:version') ? 0.3 : 0) + (1 - k) * 0.6);
  }
  /** The way from the finished city to the version that is in use: a faint line of light from today's tower to the gondola. Its lanterns are the traffic. */
  #ladder(dt) {
    const { kit, ship, ways } = this, way = ways['done>version'], n = 9;
    // none while a new airship is still on its way up, and none across the picture of somebody who looks at a tower
    this.rope = kit.near(this.rope ?? 0, ship.visible && this.risen === 1 && !this.amid ? 1 : 0, 3, dt); if (this.rope < 0.02) return;
    for (let i = 0; i < n; i++) {
      way.at(i / n, A); way.at((i + 1) / n, B);
      kit.lights.beam(A, B, 0.09, 0.09, kit.ink.gold, (0.34 + (kit.marked('way:done>version') ? 0.4 : 0)) * this.rope, 'line');
    }
  }
  #lighthouse(dt, t) {
    const { kit, lamp: l } = this, { ink, lights } = kit;
    this.beam = kit.near(this.beam, this.state.project.needsYou ? 1 : 0, 2, dt); if (this.beam < 0.02) return;
    for (const half of [0, Math.PI]) {
      const a = (kit.still ? 0.5 : t * 0.55) + half; B.x = l.x + Math.cos(a) * 26; B.y = l.y - 1.5; B.z = l.z + Math.sin(a) * 26;
      lights.beam(l, B, 0.25, 3.4, ink.amber, 0.75 * this.beam, 'pillar');
    }
    lights.glow(l, 3.4, ink.amber, this.beam); lights.glow(l, 7, ink.amber, 0.9 * this.beam, 'call');
    A.x = l.x; A.y = l.y + 15; A.z = l.z; lights.beam(l, A, 0.3, 0.1, ink.amber, 0.7 * this.beam, 'pillar');
  }
  #smoke(dt, t) {
    const { kit } = this, { ink, lights } = kit, c = this.state.computer, [x, z] = this.plan.power;
    this.heat = kit.near(this.heat ?? 0, c?.cores ? Math.min(3, c.load / c.cores) : 0, 1, dt);
    const n = Math.round(this.heat * 5);
    for (let i = 0; i < n; i++) {
      const k = (i / n + t * 0.07) % 1; A.x = x + (i % 2 ? 1.6 : 2.7) + k * 3 + Math.sin(k * 6 + i) * 0.3; A.y = 4.4 + k * 6; A.z = z;
      lights.glow(A, 0.5 + k * 1.5, kit.dark ? ink.violet : ink.pale, 0.42 * (1 - k) * kit.smooth(k, 0, 0.1));
    }
  }
  #fishing(dt, t) {
    const { kit } = this, { ink, lights } = kit, f = this.fisher.at;
    const goal = this.calm ? 1 : 0; this.here = kit.still ? goal : kit.near(this.here, goal, 0.8, dt);
    this.fisher.hidden = this.here < 0.4; if (this.here < 0.03) return;
    const turn = 0.5 + Math.sin(t * 0.2) * 0.12, y = 0.02 + Math.sin(t * 0.9) * 0.05;
    this.crew.boat({ x: f.x, y, z: f.z }, this.here, turn, ink.gold);
    A.x = f.x + 0.3; A.y = y + 0.7; A.z = f.z; this.crew.person(A, this.here);
    B.x = f.x + 2.5; B.y = 1.9; B.z = f.z - 1; lights.beam(A, B, 0.03, 0.02, ink.pale, 0.9 * this.here, 'line');
    A.x = B.x + 0.1; A.y = 0; A.z = B.z; lights.beam(B, A, 0.012, 0.012, ink.pale, 0.7 * this.here, 'line');
    lights.glow({ x: f.x - 1, y: 2.1, z: f.z }, 1.5, ink.gold, 0.7 * this.here);
    A.y = 0.05; if (!kit.still) lights.glow(A, 1.1, ink.pale, 0.25 * this.here, 'ring', (t * 0.35) % 1);
  }
  things(out) {
    out.push(this.version, this.power, this.fisher);
    if (this.state.project.needsYou) out.push(this.waits);
    if (this.cat.words) out.push(this.cat);
  }
}
