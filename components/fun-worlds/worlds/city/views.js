// views.js: where the eye stands for each thing of the city.
import { LAND } from './map.js';

export function viewOf(city, id) {
  if (id === null) return first(city);
  const { plan, tall, skyline, aside } = city,
    { az, el } = plan.eye;
  if (id === 'landing' || id === 'station:landing') return overTheBridge(city);
  if (id === 'done' || id === 'station:done') return wholeCity(skyline.city.isle);
  if (id.startsWith('day:')) {
    const d = city.finishedWork.days.find((x) => x.id === id);
    return d ? aside.day(d.from, d.count) : null;
  }
  if (id === 'needs') return { at: [city.sights.lamp.x, 4.5, city.sights.lamp.z], az, el: 0.16, dist: 26 };
  if (id === 'station:version') return { at: plan.airship, az: 0.2, el: 0.02, dist: tall ? 34 : 26 };
  if (id.startsWith('station:')) return field(plan.areas[id.slice(8)], plan.eye);
  const w = city.works.where(id);
  if (w) return { at: [w.x, Math.max(1.8, w.y - (id.startsWith('agent:') ? 2 : 0)), w.z], az: az + 0.1, el: 0.26, dist: tall ? 25 : 18 };
  const f = id.startsWith('task:') ? city.finishedWork.get(id.slice(5)) : null;
  if (f && f.n <= city.state.done.listed) return aside.window(f.n, tall ? 11 : 12);
  const o = city.isles.get(id.slice(id.indexOf(':') + 1));
  return o ? { at: [o.at.x, 4, o.at.z], az: 0.2, el: 0.24, dist: 42 } : null;
}

/** The first sight holds the whole way: the boats, the yards, the bridge, the city and what waits for the person. */
function first({ plan, tall, skyline }) {
  const { idea } = plan.areas,
    [x0, z0, x1, z1] = plan.shore,
    c = skyline.city,
    air = plan.airship,
    holds = tall
      ? // upright: as large as the two banks allow; the far streets of the city may run out behind the headline
        [
          [idea[0], 0, idea[3] - 2],
          [idea[2], 0, idea[3] - 2],
          [x0, LAND, z0],
          [x1, LAND, z1],
          [x0, LAND, z1],
          [c.isle[2], LAND, c.isle[3]],
          [c.isle[2] - 2, 7, c.z - 12],
          [plan.power[0] - 1, 0, plan.power[1], 3],
          [plan.rock[0], 0, plan.rock[1], 2.5],
        ]
      : [
          [idea[0] + 0.4, 1, idea[1] - 1],
          [idea[0] + 1, 0, idea[3]],
          [x0, LAND, z0],
          [x1, LAND, z1],
          [x0 + 8, LAND, z1],
          [c.isle[2], LAND, c.isle[3]],
          [c.isle[2], 7, c.z - 20],
          [c.isle[0], 7, c.z - 20],
          [air[0], air[1] + 1.6, air[2]],
          [plan.rock[0], 0, plan.rock[1], 2.5],
        ];
  return { ...plan.eye, holds, room: 1.02 };
}
function overTheBridge({ bridge, plan }) {
  const holds = [0, 0.5, 1].flatMap((u) => {
    const p = bridge.at(u, 0, 0),
      q = bridge.at(u, 0, 8.6);
    return [
      [p.x, p.y, p.z, 1],
      [q.x, q.y, q.z],
    ];
  });
  return { az: plan.eye.az + 0.12, el: 0.2, holds, room: 1.05 };
}
function wholeCity([x0, z0, x1, z1]) {
  const holds = [
    [x0, 0, z1],
    [x1, 0, z1],
    [x0, 4, z0],
    [x1, 4, z0],
  ];
  return { az: 0.42, el: 0.62, holds, room: 1.02 };
}
function field(a, { az, el }) {
  const holds = [
    [a[0], LAND, a[1]],
    [a[2], LAND, a[3]],
    [a[0], LAND, a[3]],
    [a[2], LAND + 4.5, a[1]],
  ];
  return { az: az - 0.05, el: el + 0.06, holds, room: 1.1 };
}
