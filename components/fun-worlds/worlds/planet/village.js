// village.js: the houses, the railway, the lamps, the gate with the number of what is finished, the snowman, and the smoke over all of it.
// A house has light while somebody works at its station, and a little when something went through it in the last hour.
import * as THREE from 'three';
import { GATE, PLAZAS, SNOWMAN, pointAt } from './places.js';
import { railway } from './rail-shapes.js';
import { at, into, stand, standAt } from './shape.js';
import { HOUSES, LAMPS, STANDS, STATIONS } from './stands.js';
import { BOARD, gate, lampPost, snowman, snowmanHat, village } from './village-shapes.js';

const A = new THREE.Vector3(),
  M = new THREE.Matrix4(),
  N = new THREE.Matrix4(),
  K = new THREE.Matrix4(),
  Q = {},
  PAD = PLAZAS.version,
  CHALK = new THREE.Color('#f7f2ff'),
  DULL = new THREE.Color('#a9a2cf'),
  GLASS = new THREE.Color();
const point = ([p, a, h]) => new THREE.Vector3().copy(pointAt(p, a, h, Q));

export class Village {
  constructor(kit, look, { clouds, train, sky }) {
    Object.assign(this, { kit, look, clouds, train, sky, thrown: -9, smoke: 0, puffed: new THREE.Vector3() });
    for (const shape of [village(), railway()]) {
      const m = new THREE.Mesh(shape, look.solid);
      m.castShadow = m.receiveShadow = true;
      kit.scene.add(m);
    }
    [this.gate, this.man, this.cap] = [gate, snowman, snowmanHat].map((shape) => {
      const m = new THREE.Mesh(shape().build(), look.solid);
      m.castShadow = true;
      m.matrixAutoUpdate = false;
      m.frustumCulled = false;
      kit.scene.add(m);
      return m;
    });
    this.posts = kit.crowd(lampPost().build(), look.solid, LAMPS.length, { colour: true, cast: true });
    this.lamps = LAMPS.map(([p, a, key]) => ({ at: new THREE.Vector3(), floor: point([p, a, 0.05]), key }));
    const roof = (key, x, y, z) => {
      const [p, a, yaw, size] = STANDS[key];
      return new THREE.Vector3(x, y, z).applyMatrix4(stand(p, a, 0, yaw, size, M));
    };
    this.chimneys = { build: roof('build', 0.62, 1.8, -0.28), refine: roof('refine', 0, 2.4, 0) };
    this.stations = Object.fromEntries(
      Object.entries(STATIONS).map(([key, { name, at: place, ...s }]) => [
        key,
        { id: `station:${key}`, at: point(place), ...(name && { anchor: point(name) }), ...s },
      ]),
    );
    this.snowman = { id: 'extra:snowman', at: point([SNOWMAN.p, SNOWMAN.a, 0.6]), size: 0.55, label: false, words: { head: 'The snowman', text: '' } };
  }
  /** went(key): did something go through a station in the last hour? planted: when the last finished task of the list was finished, or null. */
  set(state, went, planted) {
    const { done, project, time } = state;
    this.state = state;
    this.heat = (key) => {
      const here = key === 'landing' ? state.landing : state.agents.some((a) => a.station === key);
      return here ? 1 : went(key) ? (key === 'landing' ? 0.4 : 0.5) : 0;
    };
    this.sign = `${done.count.toLocaleString('en-GB')} done`;
    if (project.release)
      this.kit.letters.set('version', project.release, stand(PAD.p, PAD.a, 0, 26 - PAD.a, 1, M).multiply(at(0, 0.09, 1.085, -0.12)), {
        size: 0.17,
        colour: CHALK,
        width: 1.1,
      });
    else this.kit.letters.drop('version');
    const minutes = planted && Math.max(0, Math.round((time - planted) / 6e4));
    this.snowman.words.text = !done.count
      ? 'waits for the first finished task'
      : planted
        ? `saw the last tree being planted ${minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`} ago`
        : 'was not told when the last tree was planted';
  }
  /** The snowman throws its hat. */
  throwHat() {
    this.thrown = this.kit.now;
  }
  frame(dt) {
    const { kit } = this,
      heat = this.look.uniforms.uHeat.value;
    for (const [key, i] of Object.entries(HOUSES))
      heat[i] = kit.near(heat[i], key === 'version' ? 0.5 + 0.5 * Math.min(1, kit.work) : Math.max(0.1, this.heat(key)), 2, dt);
    this.#lamplight(heat);
    this.#steam(dt);
    this.#doorstep();
  }
  /** The lamps beside a way shine when somebody works at its station or something went along it. */
  #lamplight(heat) {
    const { kit, posts, look } = this,
      { lights } = kit,
      dusk = 1 - this.sky.day;
    posts.begin();
    for (const l of this.lamps) {
      const on = heat[HOUSES[l.key]];
      posts.put(standAt(l.floor, 0, 1, M), GLASS.copy(DULL).lerp(look.candle, on));
      if (on < 0.2) continue;
      l.at.set(0, 0.86, 0).applyMatrix4(M);
      lights.glow(l.at, 0.5, look.candle, 0.7 * on * (0.45 + 0.55 * dusk));
      if (kit.dark) lights.glow(l.floor, 1.3 + 0.9 * dusk, look.candle, (0.12 + 0.12 * dusk) * on);
    }
    posts.end();
  }
  /** Chimneys smoke while somebody works in the house, the engine while it drives. */
  #steam(dt) {
    const { kit, clouds, train, state } = this;
    if (kit.still) return;
    this.smoke += dt * (kit.pace > 1 ? 1.6 : 1);
    // so many puffs that they make one plume, however fast it drives
    if (train.driving && train.chimney(A).distanceTo(this.puffed) > 0.12) {
      this.puffed.copy(A);
      clouds.steam(A, { size: 0.15, seconds: 0.9, up: 0.7 });
    }
    if (this.smoke < 0.2) return;
    this.smoke = 0;
    if (train.driving) clouds.steam(train.chimney(A), { size: 0.15, seconds: 1.7, up: 0.6 });
    for (const [key, chimney] of Object.entries(this.chimneys)) {
      const busy = state.agents.filter((a) => a.station === key && !a.stopped).length;
      if (kit.random() < busy * 0.14) clouds.steam(chimney, { size: 0.13 + 0.012 * Math.min(8, busy), seconds: 2.6, up: 0.65 });
    }
    if (train.landing && state.project.release && kit.random() < 0.25)
      clouds.steam(pointAt(PAD.p + 3, 40, 0.35, A), { size: 0.11, seconds: 1.5, up: 0.25, wild: 0.3 });
  }
  /** The gate with the number of what is done, and the snowman. */
  #doorstep() {
    const { kit, gate: g, man, cap } = this,
      k = kit.still ? 1 : kit.clamp((kit.now - this.thrown) / 1.1),
      up = Math.sin(k * Math.PI) * 0.9;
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
  /** Steam over the launch pad. */
  hiss() {
    for (let i = 0; i < 14; i++) this.clouds.steam(pointAt(PAD.p + 5 * Math.sin(i), PAD.a + 35 * Math.cos(i), 0.3, A), { size: 0.26, wild: 0.9 });
  }
}
