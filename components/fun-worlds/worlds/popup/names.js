// names.js: what can be pointed at, and where its name hangs.
import { LeftOut } from '../../stage/kit/left-out.js';
import { mast } from './ways.js';

export const keyOf = (id) => id.slice(id.indexOf(':') + 1);
export const DRAGON = new Set(['landing', 'station:landing']);
export const flagSize = (dragon) => 0.35 + 0.65 * dragon.size; // on the page of a day the dragon is smaller, but the flag must be seen
const FLAG = 2; // so high over its scale ends the flag of a failed test

/** Everything of the book that can be pointed at, each with the place and the side of its name. */
export function things(w) {
  const { state, fleet, tall } = w,
    out = (w.out ??= []);
  out.length = 0;
  w.shelf.things(out);
  if (state.project.needsYou) out.push(w.waits);
  const dragon = lies(w);
  if (w.days.day) {
    if (!w.dragon.egg) out.push(dragon);
    return out;
  }
  // the name stands beside the mast on the bank, under its flag; a high pile hides the bank, so there it lies on the boats
  const { mast: m, at } = w.layout;
  for (const s of w.stations) {
    const k = keyOf(s.id),
      over = fleet.height(k) + (tall ? 0 : 0.3) > m.high,
      [x, , z] = mast(k, w.layout);
    if (over) s.anchor.set(at[k].x, 0.4, at[k].z);
    else s.anchor.set(x, m.high * (tall ? 0.8 : 0.42), z);
    s.side = over ? 'below' : (w.layout.names?.[k] ?? 'right');
    out.push(s);
  }
  out.push(dragon, w.wood, w.balloon.thing, w.mill, w.worm);
  if (w.festive) out.push(w.star);
  w.crew.things(out);
  fleet.things(out);
  out.push(...w.strings.things());
  w.crowd ??= new LeftOut(w.kit, { x: at.ready.x, y: 0.4, z: at.ready.z }, 'There is no paper left to fold more boats');
  w.crowd.things(out, fleet.left);
  return out;
}
/** The dragon as a thing: the landing, or who sleeps. In the air it is not named. */
function lies(w) {
  const { dragon, landing, state, tall } = w,
    bad = state.landing?.failed.length > 0;
  if (dragon.egg) return w.nest;
  w.flag.copy(dragon.wound).y += FLAG * flagSize(dragon);
  landing.along = bad ? w.flagged : w.body;
  const small = tall && w.days.day; // on a phone the trees are near below: the name stands left of the tail, over the heading
  if (small && state.landing) dragon.at(0.98, landing.anchor).y += 0.4;
  else if (bad) landing.anchor.copy(tall ? w.flag : dragon.wound);
  else if (state.landing) dragon.at(tall ? 0.5 : 0.62, landing.anchor).y += (tall ? 1.4 : 0.5) * dragon.size;
  else if (w.days.day) dragon.at(0.6, landing.anchor).y += 0.6;
  else landing.anchor.set(0.8, 2, tall ? -5.2 : -4); // over the back of the sleeper, not over its face
  landing.side = small || (bad && !tall && !w.days.day) ? 'left' : tall && state.landing ? 'above' : 'below'; // on a day the heading stands to the left
  landing.size = w.sleeper.size = 0.8 * dragon.size;
  landing.label = w.sleeper.label = w.quiet || dragon.aloft ? false : undefined;
  return state.landing ? landing : w.sleeper;
}
