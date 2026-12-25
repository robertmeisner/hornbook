// views.js: from where the eye looks at each thing of the book.
import * as THREE from 'three';
import { clamp } from '../../stage/kit/ease.js';
import { DRAGON, keyOf } from './names.js';

const EL = 0.34, // how steeply the eye looks at an animal that nobody sits in front of
  HERE = new THREE.Vector3();

/** Where the eye goes for a thing: null leaves it where it is. */
export function view(w, id) {
  const { tall, layout, days } = w,
    { at, hills, W } = layout;
  if (id?.startsWith('day:')) {
    if (!days.day && w.picked?.length === 1) single(w, id);
    return days.view();
  }
  if (days?.day && DRAGON.has(id)) return days.nestView();
  if (days?.day && (id === null || !shown(w, id))) return id === null ? days.view() : null;
  if (id === null) return first(w);
  if (days?.day) return null;
  if (DRAGON.has(id))
    return tall
      ? {
          az: 0.1,
          el: 0.62,
          holds: [
            [-6.6, 3, -4.5, 0.8],
            [6.4, 4, -4.3, 0.8],
            [0, 0, -2, 0.4],
          ],
        }
      : {
          az: 0.2,
          el: 0.32,
          holds: [
            [-7.4, 2.4, -3, 0.7],
            [11, 4, -2.7, 1],
            [2, 0, 0.4, 0.4],
          ],
        };
  if (id === 'done' || id === 'station:done') {
    // the trees that somebody looks for are in the picture, wherever they stand
    const wide = Math.max(W * 0.66, w.reach + 0.6);
    return {
      // over the back of the dragon, near enough that the front rows are trees and not a pattern
      az: -0.12,
      el: tall ? 0.72 : 0.6,
      holds: [
        [-wide, 2.8, hills.front],
        [wide, 2.8, hills.front],
        [0, hills.base.at(-1) + 1, hills.front - hills.step * hills.sheets],
      ],
    };
  }
  if (id === 'station:version') {
    const b = w.balloon.at;
    return { at: [b.x, b.y - 0.3, b.z], az: -0.25, el: 0.14, dist: tall ? 15 : 13 };
  }
  if (id === 'needs') return { at: [0, 0.3, layout.letters.z], az: 0.16, el: 0.42, dist: tall ? 22 : 16 };
  if (id.startsWith('station:')) {
    const s = at[keyOf(id)];
    return { at: [s.x, 0.7, s.z], az: clamp(s.x * -0.03, -0.3, 0.3), el: 0.5, dist: (tall ? 17 : 13) + w.fleet.height(keyOf(id)) * 2 };
  }
  if (id.startsWith('way:')) {
    const way = w.strings.places.find((x) => x.id === id);
    if (!way) return null;
    const ends = [way.along[0], way.along[7], way.along[14]].map((p) => [p.x, p.y, p.z, 1.2]);
    return { az: 0.12, el: 0.4, holds: ends };
  }
  const a = w.crew.get(id),
    task = a ? null : w.fleet.where(id);
  if (a) {
    const s = a.size ?? 1;
    return {
      at: [a.at.x, 1.15 * s, a.at.z + 0.5],
      az: clamp(a.at.x * -0.03, -0.3, 0.3) + 0.14,
      el: Math.max(EL, w.crew.above(a)),
      dist: (tall ? 18 : 15) * Math.max(0.75, s),
    };
  }
  if (task) {
    const desk = w.crew.get(w.crew.agentOf(id));
    return { at: [task.x, task.y + 0.3, task.z], az: 0.2, el: Math.max(0.45, desk ? w.crew.above(desk) : 0), dist: tall ? 12 : 9 };
  }
  return treeView(w, id);
}
/** A finished task: from the side and the height from which the dragon does not stand before it. */
function treeView(w, id) {
  const tree = w.forest?.tree(w.kit.finished.get(keyOf(id))?.n);
  if (!tree) return null;
  if (w.sight?.id !== id) {
    const dist = w.tall ? 12 : 9,
      place = HERE.set(...tree),
      from = new THREE.Vector3(),
      views = [0.5, 0.7, 0.9, 1.1, 1.3].flatMap((el) => [0, -0.35, 0.35].map((az) => ({ at: tree, az, el, dist })));
    const free = views.find(({ az, el }) => {
      from.set(tree[0] + dist * Math.cos(el) * Math.sin(az), tree[1] + dist * Math.sin(el), tree[2] + dist * Math.cos(el) * Math.cos(az));
      return !w.dragon.covers(place, from);
    });
    w.sight = { id, pose: free ?? views.at(-1) };
  }
  return w.sight.pose;
}
function shown(w, id) {
  return w.kit.finished.get(keyOf(id))?.day === w.days.day.day;
}
/** A day on which only one task was finished: only the wish to go to the day tells it from the search for that task. */
function single(w, id) {
  const day = w.kit.finished.days.find((d) => d.id === id);
  if (day?.count === 1) w.days.open(day, w.state.project.name, false);
}
/** The first sight holds the whole book, the balloon, the letters for the person and the books of the other projects. */
function first(w) {
  const { W, D, balloon: b, wheel, letters } = w.layout,
    n = w.state?.project.needsYou ?? 0,
    low = -(w.book.goal ?? 1),
    holds = [
      [-W, low, D + 0.3],
      [W, low, D + 0.3],
      [-W - 0.2, 0, -D],
      [W + 0.2, 0, -D],
      [0, wheel.r, wheel.z],
      [b.x, b.y + 1.6, b.z],
    ];
  if (n) holds.push([0, low, letters.z + 0.7]);
  w.shelf
    .spots(w.tall ? 6 : 13)
    .forEach(([x, z]) => holds.push([x + Math.sign(x) * 3.3, low, z], [x, low, z + 2.4]));
  return { az: 0, el: w.tall ? 0.98 : 0.7, holds, room: 1.02 };
}
