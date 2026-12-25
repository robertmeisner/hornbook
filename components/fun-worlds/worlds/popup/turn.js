// turn.js: a turn from one spread to another: when the leaf rises and lies, what becomes of a turn that is taken back or overtaken, and how far the
// things on the pages stand meanwhile: they lie down before the leaf comes over them and spring up when it has passed. Pure. Every turn begins with what
// stood at that moment, so nothing jumps.
import { clamp, mix, smooth, spring } from '../../stage/kit/ease.js';
import { leafShare } from './leaf.js';

export const RISES = 0.97; // seconds in which things spring up
const FOLDS = 0.37, // in which others lie down before the leaf comes over them,
  TURNS = 1.31, // in which it goes over,
  HURRIES = 0.45, // and in which it lies when another one waits
  LEFT = 0.41, // so far is the leaf when it has left the side from which it rose
  LATER = 0.018, // so much later for each unit from the fold of the book
  MARKS = 6; // places on each page at which is noted how far things stand

/** Notes on both pages how far everything stands now: `up(x)` says it for one spread. */
export function noted(up, W) {
  return Float32Array.from({ length: MARKS * 2 }, (_, i) => {
    const x = Math.max(0.01, ((i % MARKS) / (MARKS - 1)) * W);
    return up(i < MARKS ? -x : x);
  });
}
/** What was noted at x. */
function stood(marks, x, W) {
  if (!marks) return 0;
  const at = clamp(Math.abs(x) / W) * (MARKS - 1),
    i = Math.min(MARKS - 2, Math.floor(at)),
    first = x < 0 ? 0 : MARKS;
  return mix(marks[first + i], marks[first + i + 1], at - i);
}
/** When the leaf has left the first side, so that new things can rise there. */
function ripen(turn) {
  turn.half = turn.rise;
  while (turn.half < turn.flat && leafShare(turn, turn.half) < LEFT) turn.half += 0.02;
  return turn;
}
/**
 * A turn to the spread `to`. old: the turn under way, or null, and then `open` is what lies open. back: the leaf goes from the left to the right; wait:
 * so long it must wait before it rises; stands(on): the notes of a spread as it is now. Answers { turn, then }.
 * A leaf in the air that is no longer wanted turns back from where it is. When a third spread is wanted, it hurries, and `then` says where the next one
 * goes. A leaf that has not moved yet does not count: what had begun to lie down stands up again, or another leaf turns in its place.
 */
export function turnTo(to, { old, open, back, wait, stands }) {
  const share = old ? leafShare(old, old.s) : 1,
    flies = share > 0 && share < 1,
    speed = flies ? (share - leafShare(old, old.s - 0.02)) / 0.02 : 0;
  if (flies && to === old.to) return { turn: old, then: null };
  if (old && share < 1 && to === old.from) {
    const flat = flies ? TURNS * (0.5 + 0.5 * share) : 0.01;
    return begun({ from: old.to, to, back: !old.back, rise: 0, flat, begin: 1 - share, speed: -speed }, stands);
  }
  if (flies) {
    const { from, back: way } = old;
    return { ...begun({ from, to: old.to, back: way, rise: 0, flat: HURRIES, begin: share, speed }, stands), then: { to, back } };
  }
  const from = !old ? open : share > 0 ? old.to : old.from,
    rise = wait + FOLDS + 0.02;
  return begun({ from, to, back, rise, flat: rise + TURNS + (from === to ? 0.2 : 0), begin: 0, speed: 0 }, stands);
}
const begun = (turn, stands) => ({ turn: ripen({ ...turn, s: 0, was: { [turn.from]: stands(turn.from), [turn.to]: stands(turn.to) } }), then: null });

/** How far a thing at x stands on the spread `on` at the second s of this turn. was: the notes of its two spreads when it began. */
export function foldOf(turn, x, on, W) {
  const { s, from, to, rise, flat, half } = turn,
    first = x < 0 === turn.back, // the side from which the leaf rises
    later = half + Math.abs(x) * LATER * Math.min(1, (flat - rise) / TURNS), // a leaf that hurries gives less time
    down = Math.max(0, first ? rise - FOLDS + 0.02 : later),
    lies = down + (first || from === to ? FOLDS : Math.min(FOLDS, Math.max(0.05, flat - down))),
    was = stood(turn.was[on], x, W);
  if (on === from && (from !== to || s < lies)) {
    // before a new leaf rises, what had not come up yet does so if there is time for it
    const top = turn.begin ? was : was + (1 - was) * smooth(down, 0.1, 0.5) * smooth(s, 0, 0.3);
    return top * (1 - smooth(s, down, lies));
  }
  if (on !== to) return 0;
  const up = from === to ? Math.max(first ? later : flat, lies) : first ? later : flat,
    left = from === to ? 0 : was * (1 - smooth(Math.min(s, up), 0, FOLDS));
  return left + (1 - left) * spring((s - up) / RISES);
}
