// Retrying a git command that lost a ref-lock race with another git process in the same repository.

// git's English text when another git process in this repository held or moved a ref this one wanted to change.
// A name conflict or a missing ref also says "cannot lock ref" but is no race.
export const isLockRace = (text) => /\.lock': File exists/.test(text)
  || /cannot lock ref '[^']+': (?:is at [0-9a-f]+ but expected [0-9a-f]+|reference already exists)/.test(text);

export const LOCK_ATTEMPTS = 5;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Runs attempt() (which returns git()'s { ok, err }) until it succeeds, fails another way, or has lost five lock races.
export function lockRetry(attempt) {
  let res;
  for (let i = 0; i < LOCK_ATTEMPTS; i++) {
    if (i) pause(100 + Math.random() * 400);
    res = attempt();
    if (res.ok || !isLockRace(res.err)) return res;
  }
  return res;
}
export const fetchFailure = (what, err, route) =>
  `cannot fetch ${what} from ${route?.alias ?? 'origin'}${isLockRace(err) ? ` after ${LOCK_ATTEMPTS} attempts` : ''}: ${route?.key ? route.detail(err) : err}`;
