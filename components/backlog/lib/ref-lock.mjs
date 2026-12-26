// Retrying a git command that lost a ref-lock race with another git process in the same repository, or its connection.

// git's English text when another git process in this repository held or moved a ref this one wanted to change.
// A name conflict or a missing ref also says "cannot lock ref" but is no race.
export const isLockRace = (text) => /\.lock': File exists/.test(text)
  || /cannot lock ref '[^']+': (?:is at [0-9a-f]+ but expected [0-9a-f]+|reference already exists)/.test(text);

export const LOCK_ATTEMPTS = 5;
export const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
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
// What a person does about it; hb ui, which asks again by itself, leaves it out.
export const AGAIN = '; run the command again once it does';
export const fetchFailure = (what, err, route) =>
  `cannot fetch ${what} from ${route?.alias ?? 'origin'}${isLockRace(err) ? ` after ${LOCK_ATTEMPTS} attempts` : ''}: ${noAnswer(err) ? `the remote does not answer${AGAIN}` : route?.key ? route.detail(err) : err}`;

// The text of git, ssh or hb's own watch when nothing came from the remote until a time limit ended the wait (DH-2982). git
// words a refused connection like one the system gave up on; only the second takes 10 seconds or more.
export const noAnswer = (text) => /Operation too slow|(?:Connection|Operation)(?: to \S+ port \d+)? timed out|Failed to connect to \S+ port \d+ after \d{5,} ms|Timeout, server .* not responding|the remote does not answer/i.test(text);
// git's text when the connection to the remote was lost, timed out or its host name was not found (DH-1495).
export const connectionLost = (text) => /Connection reset by peer|Send failure|Recv failure|(?:Connection|Operation) timed out|Timeout, server .* not responding|Could not resolve host/i.test(text);
// The text of git or ssh when the remote wants a sign-in it did not get.
export const signInWanted = (text) => /could not read (?:Username|Password)|terminal prompts disabled|Authentication failed|Permission denied \(|Host key verification failed/i.test(text);
// The waits before each try again after a lost connection, a server fault (DH-1120) or a held lock: three retries.
export const NET_RETRY_MS = [1000, 2000, 4000];

// The branch and the lock file in git's English text when a push met another process's lock on a branch in the remote,
// else null (DH-2776). git takes its locks before it moves anything, so such a push wrote nothing. A push that a hook
// declined is no held lock, whatever the hook printed.
export function heldLock(text) {
  const found = /cannot lock ref '(refs\/heads\/[^']+)': Unable to create '(.+\.lock)': File exists/.exec(text);
  return found && !/hook declined\)/.test(text) ? { ref: found[1], file: found[2].replace('/./', '/') } : null;
}
// The refusal once the lock outlasted the waits. A private route is named by its alias and the ref, never by a path.
export const heldLockRefusal = ({ ref, file }, pushes, route) =>
  `push failed after ${pushes} attempts: another hb or git process holds the lock on ${ref} in ${route.alias}, so nothing was written. Run the command again in a minute. If it still fails while no hb clean, hb run --check or other ledger write is running, a stopped process left the lock behind: delete ${route.key ? `the .lock file of ${ref} in the repository of ${route.alias}` : file}`;

// Runs a read, attempt() (which returns { ok, err }), again after each wait while it fails with a lost connection. One that
// ended by a time limit has waited long enough.
export function netRetry(attempt, sleep = pause) {
  let res = attempt();
  for (const ms of NET_RETRY_MS) {
    if (res.ok || noAnswer(res.err) || !connectionLost(res.err)) break;
    sleep(ms);
    res = attempt();
  }
  return res;
}
