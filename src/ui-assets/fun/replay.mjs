// The time machine of Fun mode without a page (DH-2889): where the replay of the last day stands, and where a key moves
// the handle. A time is a number; null is now, where the page shows what happens.
import { DAY } from './past.mjs';

// A day takes 75 seconds, in small steps, or hour by hour for somebody who wants no motion.
const LENGTH = 75000, TICK = 200, MINUTE = 60000;

// The replay asks `now` for the time and `wait(fn, ms)` for its next step, and hands each time to `show`.
export function player({ now, wait = setTimeout, show, calm }) {
  let turn = 0, playing = false;
  const stop = () => { turn += 1; playing = false; };
  return {
    stop,
    get playing() { return playing; },
    start(from = now() - DAY) {
      stop();
      const mine = turn, begun = now();
      playing = true;
      const step = () => {
        if (mine !== turn) return;
        const every = calm() ? LENGTH / 24 : TICK, at = from + (now() - begun) * (DAY / LENGTH);
        if (at >= now()) { playing = false; show(null); return; }
        show(at);
        wait(step, every);
      };
      step();
    },
  };
}

const KEYS = { ArrowLeft: -10, ArrowDown: -10, ArrowRight: 10, ArrowUp: 10, PageDown: -60, PageUp: 60, Home: -Infinity, End: Infinity };
// The time a key moves the handle to from `at`; undefined for a key that is none of the handle's.
export function keyed(key, at, now) {
  if (!Object.hasOwn(KEYS, key)) return undefined;
  const to = Math.max(now - DAY, (at ?? now) + KEYS[key] * MINUTE);
  return to >= now ? null : to;
}
