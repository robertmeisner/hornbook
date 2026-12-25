// events.js: what happens, at the place where it happens: a flash, a ring or sparks for each moment, rockets for a version, the red pillar over a
// landing that failed, and the candles of the tree at Christmas. Red is only what failed or stopped, amber what went back or waits for the person.
import { RED } from './bridge.js';
import { treeAt } from './ground.js';
import { LAND } from './map.js';

const FIREWORK = 2.6; // seconds between two shows of rockets

/** One moment of STATE.md. */
export function play(city, m) {
  const { kit, works, bridge, uniforms, state } = city, { ink, lights, sparks } = kit, loud = m.nth === 1;
  const at = works.where(m.target) ?? city.stations.at(m.place), stamp = (...a) => at && lights.stamp(at, ...a);
  if (m.kind === 'new') { stamp(4, ink.cyan); stamp(3, ink.pale, 'burst'); }
  else if (m.kind === 'move') stamp(2.4, m.back ? ink.amber : ink.station(m.to));
  else if (m.kind === 'done') {
    const w = city.skyline.window(city.finishedWork.get(m.task)?.n ?? state.done.count, {}); if (w) lights.stamp(w, loud ? 3.4 : 1.4, ink.mint, 'burst', 1.8);
  } else if (m.kind === 'agent-start') stamp(loud ? 2.6 : 1.3, ink.pale, 'burst');
  else if (m.kind === 'agent-step') { stamp(3, ink.pale); if (at) sparks.burst(at, ink.pale, 12, 2); }
  else if (m.kind === 'agent-end') stamp(3, ink.mint);
  else if (m.kind === 'agent-stop') { if (loud) stamp(5, ink.red, 'burst', 1.6); stamp(loud ? 7 : 3, ink.red, 'ring', 2); }
  else if (m.kind === 'landing' || m.kind === 'landing-step') lights.stamp(bridge.at(0.03, 0, 1), 6, ink.pale, 'ring', 1.6);
  else if (m.kind === 'tests') lights.stamp(bridge.at(bridge.front, 0, 1.6), 2.4, ink.pale, 'burst', 0.9);
  else if (m.kind === 'landed') {
    bridge.land(); const p = bridge.at(1, 0, 3); lights.stamp(p, 9, ink.mint, 'ring', 1.8);
    sparks.burst(p, ink.mint, city.fast ? 14 : 34, 5, { seconds: 1.7, up: 2 });
  } else if (m.kind === 'dropped') lights.stamp(bridge.at(0.5, 0, 1), 11, ink.red, 'ring', 1.8);
  else if (m.kind === 'test-failed') {
    const p = bridge.at(bridge.front, 0, 2); lights.stamp(p, 10, ink.red, 'burst', 1.8); lights.stamp(p, 12, ink.red, 'ring', 2.2);
  } else if (m.kind === 'needs') lights.stamp(city.sights.lamp, 10, ink.amber, 'ring', 2);
  else if (m.kind === 'release') { uniforms.uWave.value.set(...city.tower, kit.now); fireworks(city); }
}

/** Has something failed or stopped? */
export const troubled = (state) => state.alarms.some((a) => a.kind !== 'needs');

/** Three rockets over the city for a version; none while the last ones still burn, and none beside an alarm. */
function fireworks(city) {
  const { kit, plan, fast } = city, { ink, sparks, lights, random } = kit, [x, y, z] = plan.airship;
  if (kit.now - (city.rockets ?? -99) < FIREWORK || troubled(city.state)) return;
  city.rockets = kit.now;
  [ink.gold, ink.magenta, ink.cyan].slice(0, fast ? 2 : 3).forEach((c, i) => {
    const at = { x: x + 5 + i * 8 + random() * 3, y: y - 2 + random() * 4, z: z - 4 - random() * 6 };
    sparks.burst(at, c, fast ? 40 : 70, 6.5, { seconds: 1.9, size: 0.34, up: -1 }); lights.stamp(at, 7, c, 'burst', 1.1);
  });
}

/** The red pillar stands where the check has come to, over the lamps of the tests that failed. */
export function trouble({ kit, bridge, state }) {
  if (!state.landing?.failed.length) return;
  const { ink, lights } = kit, p = bridge.at(bridge.front, 0, RED);
  lights.beam(p, { x: p.x, y: p.y + 22, z: p.z }, 1, 0.4, ink.red, 1, 'pillar'); lights.glow(p, 7.5, ink.red, 1, 'call'); lights.glow(p, 4, ink.red, 0.75);
}

/** The candles of the tree on the quay, on three days of the year. */
export function feast({ kit, plan, state, aside }, t) {
  const d = new Date(state.time); if (d.getMonth() !== 11 || d.getDate() < 24 || d.getDate() > 26) return;
  const { ink, lights } = kit, [x, z] = treeAt(plan), up = 1 - aside.treeDown;
  for (let i = 0; i < 12; i++) {
    const k = i / 12, a = i * 2.4, at = { x: x + Math.cos(a) * 1.15 * (1 - k), y: LAND + (1 + k * 3) * up, z: z + Math.sin(a) * 1.15 * (1 - k) + 0.1 };
    lights.glow(at, 0.42, i % 3 ? ink.gold : ink.magenta, (0.7 + 0.25 * Math.sin(t * 2 + i)) * up);
  }
  lights.glow({ x, y: LAND + 4.3 * up, z }, 0.9, ink.gold, up);
}
