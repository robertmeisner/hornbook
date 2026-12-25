// small.js: the small things of the book: masts, mill, letters, the worm, the star and the flag of a failed test.
import * as THREE from 'three';
import { ridge } from './hills.js';
import { flagSize, keyOf } from './names.js';
import { stand } from './paper.js';
import { lampLight } from './sheets.js';
import { mast } from './ways.js';

const LETTERS = 5,
  HERE = new THREE.Vector3(),
  M = new THREE.Matrix4(),
  MILL = new THREE.Matrix4();

export function masts(w, bits, fold, t) {
  const { kit, layout } = w;
  for (const s of w.stations) {
    const k = keyOf(s.id),
      [x, , z] = mast(k, layout),
      up = fold(x);
    if (up < 0.01) continue;
    const wind = Math.min(1, w.strings.busy(k) / 10),
      big = (kit.marked(s.id) ? 1.15 : 1) * (layout.mast.high / 1.95);
    bits.put('mast', stand(x, 0, z, { fold: up, s: big }));
    bits.put(
      'pennant',
      stand(x, 0, z, { fold: up, s: big, yaw: 0.15 + Math.sin(t * (1 + 2.5 * wind) + x) * (0.08 + 0.35 * wind) }),
      kit.ink.station(k),
    );
  }
}
export function mill(w, dt, bits, up) {
  if (up < 0.01) return;
  const { kit, layout } = w,
    { x, z, s } = layout.mill,
    y = ridge(0, x, layout) * 0.6 * up;
  w.whirl = Math.max(0, w.whirl - dt * 1.6);
  if (!kit.still) w.sails += dt * (w.busy * 0.8 + w.whirl * 5);
  bits.put('mill', stand(x, y, z, { yaw: 0.25, fold: up, s: s * (kit.marked(w.mill.id) ? 1.06 : 1) }));
  M.makeRotationY(0.25)
    .multiply(MILL.makeRotationZ(-w.sails))
    .scale(HERE.setScalar(s * Math.max(0.001, up)))
    .setPosition(x + 0.2 * s, y + 2.85 * s * up, z + 0.92 * s);
  bits.put('sails', M);
  const lit = lampLight(w.hour) * (kit.dark ? 0.7 : 0);
  if (lit > 0.05) kit.lights.glow(HERE.set(x + 0.16, y + 1.35 * s * up, z + 0.72 * s), 0.7, kit.ink.pale, lit);
}
/** What waits for the person lies in front of the book as amber letters. */
export function letters(w, dt, bits, t) {
  const n = Math.min(LETTERS, w.state.project.needsYou ?? 0),
    { kit } = w,
    { z, gap } = w.layout.letters,
    low = -w.book.thick - 0.15;
  w.needs = kit.near(w.needs, n ? 1 : 0, 3, dt);
  if (!n) return;
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * gap,
      nod = Math.max(0, Math.sin(t * 2.2 - i * 0.7)) * 0.16,
      big = kit.marked('needs') ? 1.1 : 1;
    bits.put('letter', stand(x, low + nod, z, { yaw: (i % 2 ? -1 : 1) * 0.07, s: 1.2 * w.needs * big, fold: 0.74 }));
    kit.lights.glow(HERE.set(x, low + 0.9 + nod, z), 2.4, kit.ink.amber, 0.55 * w.needs, 'call', i * 0.2);
  }
  w.waits.at.set(0, low + 0.8, z);
  if (w.tall) w.waits.anchor.set(0, low, z + 1.1);
  else w.waits.anchor.set(((n - 1) / 2) * gap + 1.25, low + 0.6, z);
  w.waits.size = 0.9 + n * 0.25;
}
export function small(w, dt, bits, t, up) {
  const { kit, layout, tall } = w,
    { W, D } = layout,
    d = new Date(w.state.time);
  w.hop = Math.max(0, w.hop - dt);
  const low = -w.book.thick - 0.1,
    peep = 0.62 + Math.sin(t * 0.7) * 0.1 + Math.abs(Math.sin(w.hop * 7)) * 0.5;
  bits.put(
    'worm',
    stand(-W + 1.5, low + w.book.thick * 0.35 + peep - 0.62, D + 0.18, { s: tall ? 0.85 : 0.8, tip: Math.sin(t * 0.9) * 0.08 }),
  );
  w.festive = d.getMonth() === 11 && d.getDate() >= 20 && d.getDate() <= 26 && w.state.done.count > 0;
  if (!w.festive || up < 0.01) return;
  const r = layout.hills.sheets - 1,
    x = tall ? 0.5 : 1.2,
    y = ridge(r, x, layout) + 1.35;
  w.star.at.set(x, y, layout.hills.front - r * layout.hills.step - 0.3);
  bits.put('star', stand(x, y * up, w.star.at.z, { yaw: t * 0.7, fold: up, s: 1.1 }));
  kit.lights.glow(HERE.set(x, y * up, w.star.at.z), 1.1, kit.ink.gold, kit.dark ? 0.6 : 0.25);
}
/** A failed test: its scale is red, and a red flag stands on it, so that it is seen beside so many colours. */
export function wound(w, bits, t) {
  const { kit, dragon } = w,
    at = dragon.wound,
    s = flagSize(dragon);
  bits.put('flag', stand(at.x, at.y - 0.1, at.z, { yaw: Math.sin(t * 2.9) * 0.12, s: 0.95 * s }));
  kit.lights.glow(at, 3.2 * s, kit.ink.red, 0.95, 'call');
  kit.lights.glow(at, 1.4 * s, kit.ink.red, 0.6);
  kit.lights.beam(at, HERE.set(at.x, at.y + 7, at.z), 0.16, 0.03, kit.ink.red, 0.85, 'pillar');
}
