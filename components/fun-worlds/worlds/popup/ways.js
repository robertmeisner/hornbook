// ways.js: the ways between the stations: strings from mast to mast, and the stretch of the river that a boat sails. Pure.
import { mix } from '../../stage/kit/ease.js';
import { HARBOURS } from './layout.js';

export const WAYS = [
  'idea>refine',
  'idea>ready',
  'refine>ready',
  'ready>build',
  'ready>landing',
  'build>review',
  'review>build',
  'build>waiting',
  'review>waiting',
  'waiting>landing',
  'landing>accept',
  'accept>done',
  'done>version',
  'landing>waiting',
  'build>ready',
  'landing>ready',
  'waiting>ready',
  'accept>ready',
  'waiting>accept',
  'waiting>done',
];
const ORDER = [...HARBOURS, 'done', 'version'];
/** Ways that belong to the usual life of a task: their strings are always there. The others are tied only when somebody took them. */
export const USUAL = new Set([
  'idea>refine',
  'idea>ready',
  'refine>ready',
  'ready>build',
  'build>review',
  'build>waiting',
  'review>waiting',
  'waiting>landing',
  'landing>accept',
  'accept>done',
  'done>version',
]);
export const isBack = (way) => {
  const [a, b] = way.split('>');
  return ORDER.indexOf(b) < ORDER.indexOf(a);
};
/** The top of the mast of a station. The landing has none: strings are tied to the neck and to the tail of the dragon. */
export function mast(key, layout, arriving = true) {
  const s = layout.at[key],
    b = layout.balloon;
  if (key === 'landing') return arriving ? (layout.tall ? layout.tail : layout.neck) : layout.tall ? layout.neck : layout.tail;
  if (key === 'done') return layout.wood;
  if (key === 'version') return [b.x, b.y - 1.9, b.z];
  return [s.x, layout.mast.high, s.z - layout.mast.back];
}
/** Points of a string. One to the next station sags a little, one that leaps goes over the others, one that leads back runs lower and in front. */
export function wayPoints(way, layout) {
  const [from, to] = way.split('>'),
    back = isBack(way),
    a = [...mast(from, layout, false)],
    b = [...mast(to, layout, true)];
  const far = Math.hypot(b[0] - a[0], b[2] - a[2]),
    leap = Math.abs(ORDER.indexOf(to) - ORDER.indexOf(from)) > 1;
  if (back) {
    a[1] -= 0.55;
    b[1] -= 0.55;
    a[2] += 0.1;
    b[2] += 0.1;
  }
  const lift = way === 'done>version' ? 1.5 : back ? 0.25 + far * 0.03 : leap ? 0.5 + far * 0.1 : -0.2 - far * 0.03,
    front = back ? 0.5 + far * 0.05 : 0;
  return [0, 0.25, 0.5, 0.75, 1].map((k) => {
    const h = Math.sin(k * Math.PI);
    return [mix(a[0], b[0], k), mix(a[1], b[1], k) + h * lift, mix(a[2], b[2], k) + h * front];
  });
}

/** The stretch of the river from one harbour to another, as points for a boat, or null when it does not lie down the river. */
export function sail(from, to, layout) {
  const a = layout.at[from],
    b = layout.at[to];
  if (!a || !b || to === 'landing' || from === 'landing') return null;
  const near = (s) => {
    let best = 0,
      far = Infinity;
    layout.river.forEach(([x, z], i) => {
      const d = Math.hypot(x - s.x, z - s.z);
      if (d < far) {
        far = d;
        best = i;
      }
    });
    return best;
  };
  const i = near(a),
    j = near(b);
  if (j < i) return null;
  return [[a.x, 0.1, a.z], ...layout.river.slice(i + 1, j).map(([x, z]) => [x, 0.1, z]), [b.x, 0.1, b.z]];
}
