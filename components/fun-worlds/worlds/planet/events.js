// events.js: what just happened, each event with its light at its place. Red is a failure or a stop, amber is what went back or waits for the person;
// everything good is mint, blue, pink or violet.
import * as THREE from 'three';
import { NEEDS, PLAZAS, R, RAD, pointAt } from './places.js';

const A = new THREE.Vector3(),
  B = new THREE.Vector3();

export class Events {
  /** where(id): the point of a thing now, or null; spot(task, out): the place of a finished task, or null. */
  constructor(kit, { train, robots, rocket, stations, look, where, spot }) {
    Object.assign(this, { kit, train, robots, rocket, stations, look, where, spot, shown: -9 });
    const { ink } = kit;
    this.plays = {
      new: (m, at) => {
        this.#ring(at, 1.6, ink.cyan, 'burst');
        if (at) kit.sparks.fly(A.copy(at).setLength(A.length() + 6), at, ink.cyan, { seconds: 0.9, size: 0.3 });
      },
      move: (m) => m.nth === 1 && this.#ring(stations[m.to]?.at, (PLAZAS[m.to]?.r ?? 1.2) * 1.5, m.back ? ink.amber : look.station(m.to)),
      done: (m) => {
        const at = spot(m.task, B);
        this.#ring(at, 1.5, ink.mint, 'burst', 1.8 / Math.sqrt(kit.pace));
        this.#sparks(at, ink.mint, 12, 1.3, 0.12);
      },
      'agent-start': (m, at) => {
        this.#ring(at, 1.5, ink.pale);
        this.#sparks(at, ink.pale, 8, 0.9, 0.09);
      },
      'agent-step': (m, at) => {
        this.#ring(at, 1.4, ink.mint, 'burst');
        this.#sparks(at, ink.mint, 9, 1, 0.1);
      },
      'agent-end': (m, at) => {
        this.#ring(at, 1.6, ink.mint);
        this.#sparks(at, ink.mint, 10, 1.1, 0.1);
      },
      'agent-stop': (m, at) => {
        this.#ring(at, 2.6, ink.red, 'ring', 2);
        if (m.nth === 1) this.#ring(at, 1.9, ink.red, 'burst', 1.6);
      },
      landing: (m) => {
        if (m.nth === 1) this.#ring(train.at, 2.4, ink.magenta);
        this.#sparks(train.at, ink.mint, 12, 1.4, 0.12);
      },
      tests: (m) => {
        this.#ring(train.at, 1.1, ink.mint, 'burst', 0.8);
        this.#sparks(train.at, ink.cyan, Math.min(14, 3 + m.count), 0.9, 0.09);
      },
      landed: () => {
        train.end('landed');
        robots.cheer = 2.4;
        this.#fireworks();
      },
      // the tasks of a landing that was given up go back: only what failed is red
      dropped: () => {
        train.end('dropped');
        this.#ring(train.at, 3.4, ink.amber, 'ring', 1.6);
      },
      'test-failed': () => {
        this.#ring(train.at, 5, ink.red, 'burst', 1.8);
        this.#ring(train.at, 7, ink.red, 'ring', 2.2);
      },
      needs: () => this.#ring(pointAt(NEEDS.p, NEEDS.a, 0.8, {}), 4, ink.amber, 'ring', 2),
      release: (m) => {
        rocket.launch(m.version);
        this.#ring(stations.version.at, 3.4, ink.cyan, 'burst', 1.6);
      },
    };
    this.plays['landing-step'] = this.plays.landing;
  }
  play(m) {
    this.plays[m.kind]?.(m, m.target ? this.where(m.target) : null);
  }
  #ring(at, size, colour, kind, seconds) {
    if (at) this.kit.lights.stamp(at, size, colour, kind, seconds);
  }
  #sparks(at, colour, n, wild, size) {
    if (at) this.kit.sparks.burst(at, colour, n, wild, { size });
  }
  /** A landing is through: rockets of light go up behind the edge of the planet, where they hide nobody. */
  #fireworks() {
    const { kit } = this,
      { ink, sparks, lights } = kit;
    if (kit.now - this.shown < 1.6) return;
    this.shown = kit.now;
    [ink.magenta, ink.cyan, ink.mint, ink.pale, ink.violet].forEach((colour, i) => {
      const w = (kit.tall ? 128 - i * 19 : 162 - i * 36 + (i === 2 ? 14 : 0)) * RAD,
        far = R + 2.4 + (i % 2) * 0.9;
      A.set(Math.cos(w) * far, Math.sin(w) * far, -1.5);
      lights.stamp(A, 2.6, colour, 'burst', 1.7);
      sparks.burst(A, colour, 26, 2.4, { seconds: 1.7, size: 0.16 });
      sparks.fly(B.copy(A).setLength(R), A, colour, { seconds: 0.5, size: 0.2 });
    });
  }
}
