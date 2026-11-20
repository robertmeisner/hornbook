// A run launch, a preflight or a check says it is still working (DH-995). A step runs synchronously and cannot print while
// it runs, so the line comes before the next network step or task-script call, once the threshold has passed since the
// entry started or since the last line. It is off until an entry switches it on and off again when the entry ends, so a
// command that is none of those entries stays quiet and a long-lived process never prints a stale count.
const STILL_WORKING_MS = 10000;

// HB_STILL_WORKING_MS sets the threshold in whole milliseconds, for tests; any other value is refused.
export function thresholdMs(env = process.env) {
  const raw = env.HB_STILL_WORKING_MS;
  if (raw === undefined || raw === '') return STILL_WORKING_MS;
  if (!/^\d+$/.test(raw)) throw new Error(`HB_STILL_WORKING_MS must be a whole number of milliseconds, not "${raw}"`);
  return Number(raw);
}

let current = null;

// Runs fn, which may return a promise, with the line on. An entry inside another keeps the outer one's clock.
export function withProgress(fn, { now = Date.now, say = (line) => console.error(line), env = process.env } = {}) {
  if (current) return fn();
  const start = now();
  current = { start, last: start, ms: thresholdMs(env), now, say };
  const off = () => { current = null; };
  let out;
  try { out = fn(); } catch (e) { off(); throw e; }
  if (out instanceof Promise) return out.finally(off);
  off();
  return out;
}

// Called before a network step or a task-script call; `step` names the one about to start.
export function stillWorking(step) {
  if (!current) return;
  const at = current.now();
  if (at - current.last < current.ms) return;
  current.say(`hb: still working: ${step} (${Math.floor((at - current.start) / 1000)} s so far)`);
  current.last = at;
}
