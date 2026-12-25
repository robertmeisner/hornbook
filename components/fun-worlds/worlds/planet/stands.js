// stands.js: where the houses, the lamps and the names of the village stand. Pure: no three.js, no page.
import { DECK, GATE, HOUSE, PLAZAS, TRACK, placeOf, pointAt } from './places.js';

/** Whose work lights which window: the number is written into the corners of a house (see houses.js); house 0 always shines. */
export const HOUSES = { idea: 1, refine: 2, ready: 3, build: 4, review: 5, waiting: 6, landing: 7, accept: 8, version: 9 };

/** Where the houses stand: [p, a, yaw, size, how far it leans back, and to the side]. */
export const STANDS = {
  idea: [44, -104, 50, 1.15],
  refine: [25, -80, 44, 1.12],
  build: [16.5, -40, 26, 1.12],
  review: [27, 88, -72, 1.05, 0.2, 0.42],
};

/** Lamp posts beside the ways: [p, a, the station whose work lights them]. */
export const LAMPS = [
  [55, -78, 'idea'],
  [36, -84, 'refine'],
  [49, -58, 'refine'],
  [62, -44, 'ready'],
  [45, -16, 'ready'],
  [19, 45, 'build'],
  [41, 34, 'build'],
  [33, 87, 'review'],
  [52, 70, 'review'],
  [50, 57, 'waiting'],
  [59, 79, 'landing'],
  [76, 53, 'accept'],
  [83, 14, 'accept'],
  [74, 12, 'accept'],
];

const yard = (key) => [PLAZAS[key].p, PLAZAS[key].a, 0.1];
/**
 * The stations as things: where each is, how large, and where its name hangs ([p, a, height over the ground]) on which side. A name hangs over the roof of
 * its house, or at an edge of its yard where nothing waits and nobody works.
 */
export const STATIONS = {
  idea: { at: yard('idea'), size: PLAZAS.idea.r, name: [44, -104, 1.4], side: 'left' },
  refine: { at: yard('refine'), size: PLAZAS.refine.r, name: [25, -80, 2.4], side: 'above' },
  ready: { at: yard('ready'), size: PLAZAS.ready.r, name: [50, -30, 1.5], side: 'left' },
  build: { at: yard('build'), size: PLAZAS.build.r, name: [44.5, -13, 0.1], side: 'below' },
  review: { at: yard('review'), size: PLAZAS.review.r, name: [27, 88, 2], side: 'right' },
  waiting: { at: yard('waiting'), size: PLAZAS.waiting.r, name: [62.5, 21, 0.1], side: 'below' },
  landing: { at: [HOUSE.p, HOUSE.a, 1.2], size: 1.2, name: [HOUSE.p, HOUSE.a + 9, 1.5], side: 'right' },
  accept: { at: yard('accept'), size: PLAZAS.accept.r, name: [74, 34, 1.4], side: 'right' },
  done: { at: [GATE.p, GATE.a, 1.2], size: 1.3, label: false },
  version: { at: [PLAZAS.version.p, PLAZAS.version.a, 1.7], size: 1.15, name: [PLAZAS.version.p, PLAZAS.version.a, 3], side: 'right' },
};

const CLEAR = 38, // degrees around the railway that the sign at the gate keeps for itself
  BEHIND = 11.5, // the name hangs this many degrees behind the engine, below the first wagons
  Q = {};
/** The middle of the engine when it stands at an angle of the railway. */
export const engineAt = (angle, out = {}) => pointAt(TRACK, angle, DECK + 0.62, out);
/** The station house, which speaks for the train while the train is behind the planet or the village. */
export const houseAt = (out = {}) => pointAt(HOUSE.p, HOUSE.a, 1.3, out);
/**
 * Where the name of the landing hangs. at: the engine; away: it is out of sight; hidden(point): is that behind the planet for the eye? over: somebody
 * looks at the train itself.
 * Written into `anchor`; answers { house: does the station house speak for the train, side }.
 */
export function landingName(at, { away, hidden, over }, anchor) {
  const up = (point, h) => {
    const k = 1 + h / Math.hypot(point.x, point.y, point.z);
    anchor.x = point.x * k;
    anchor.y = point.y * k;
    anchor.z = point.z * k;
  };
  if (away) {
    pointAt(TRACK + 8, HOUSE.a + 8, 0.3, anchor); // under the railway beside the house: nothing else has its name there
    return { house: true, side: 'right' };
  }
  if (!over) {
    // under the railway, and never on the sign with the number of finished tasks
    const { a } = placeOf(at, Q),
      behind = a - BEHIND;
    pointAt(TRACK + 7, Math.abs(behind - GATE.a) < CLEAR ? GATE.a + (a < GATE.a ? -CLEAR : CLEAR) : behind, 0.3, anchor);
    if (!hidden(anchor)) return { house: false, side: 'below' };
  }
  // over the smoke: whatever stands higher over a place in sight is in sight too, also where the ground beside the railway already bends away
  up(at, 1.9);
  return { house: false, side: 'above' };
}

const WIDE = [
    [17.5, -1, -7],
    [-17, -4.6, -7],
    [21, 6.4, -14],
    [-25, 1.5, -16],
    [24, -9, -14],
  ],
  TALL = [
    [-6.4, 9.6, -12],
    [6.6, 10.6, -14],
    [-6.4, -9.8, -10],
    [6.6, -9.6, -10],
    [0, 15, -20],
  ];
/** Where project i of this computer floats. The first five have chosen places; more of them follow farther away, left and right in turn. */
export function farPlace(i, tall) {
  const near = (tall ? TALL : WIDE)[i];
  if (near) return near;
  const j = i - 5,
    side = j % 2 ? -1 : 1,
    row = Math.floor(j / 2);
  return tall ? [side * (3 + (row % 2) * 5), 18 + row * 2.6, -26 - row * 3] : [side * (27 + (row % 2) * 6), 12 - (row % 5) * 6, -24 - row * 3];
}
