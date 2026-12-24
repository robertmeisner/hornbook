// ink.js: the colours that mean something, in the dark and in the light look. The same meaning has the same colour in all worlds.
import * as THREE from 'three';

const INKS = {
  dark: {
    magenta: '#ff4fa3', violet: '#8b5cff', cyan: '#36c9ff', pale: '#f3eeff', mint: '#7cf0c4', amber: '#ffb547', red: '#ff3b4e', ground: '#07060e',
      text: '#f6f2ff', gold: '#ffd27a',
  },
  light: {
    magenta: '#d81f7c', violet: '#6a35e0', cyan: '#0c86cf', pale: '#ffffff', mint: '#0a8a5f', amber: '#c76a00', red: '#d3142c', ground: '#e2ddf1',
      text: '#1b1236', gold: '#b87900',
  },
};
const STATIONS = { idea: 'cyan', refine: 'violet', ready: 'violet', build: 'magenta', review: 'cyan', waiting: 'violet', landing: 'mint', accept: 'mint',
  done: 'mint', version: 'gold' };
const KINDS = { draft: 'violet', question: 'cyan', settle: 'violet', build: 'magenta', repair: 'amber', review: 'cyan', check: 'mint', merge: 'violet' };
const PRIORITIES = { high: 'magenta', medium: 'violet', low: 'cyan' };

/**
 * ink.mint, ink.red, …: colours for materials; they change in place with the look, so keep them and never copy them into a constant.
 * ink.seen.mint: the same as it is seen on the screen, for own shaders that write straight to it.
 */
export class Ink {
  static stageOnly = ['set'];
  constructor() { this.seen = {}; for (const k in INKS.dark) { this[k] = new THREE.Color(); this.seen[k] = new THREE.Color(); } this.set('dark'); }
  set(look) {
    this.look = look; this.light = look === 'light';
    for (const [k, c] of Object.entries(INKS[look] ?? INKS.dark)) {
      this[k].set(c); const n = Number.parseInt(c.slice(1), 16);
      Object.assign(this.seen[k], { r: (n >> 16) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 });
    }
  }
  /** The colour of a station, of a kind of work, of an urgency, of an agent (red when it stopped). */
  station(key) { return this[STATIONS[key] ?? 'violet']; }
  kind(key) { return this[KINDS[key] ?? 'violet']; }
  priority(key) { return this[PRIORITIES[key] ?? 'pale']; }
  agent(a) { return a.stopped ? this.red : this.kind(a.kind); }
}
