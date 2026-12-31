// DH-1335: the page's open routes, `/p/<key>/open/<target>`. A target starts on its first GET and is never started at
// page start: the route redirects to it once it answers, and the page ends a process it started when it stops. GET only,
// and a cross-site request starts nothing, so a foreign page cannot start a process. The page keys its targets by name:
// `console` is Archon's web console (src/ui.mjs) and `board` the Backlog.md board of the project named in the path
// (src/ui-open-board.mjs, DH-1336).
import { escapeHtml } from './ui-components.mjs';

const doc = (title, body, head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${head}<title>${escapeHtml(title)}</title></head><body>${body}</body></html>`;

// One target's start, at most one at a time. `current()` is the address the page already uses, `ready(address)` sets it,
// `found()` is the read-only probe for one that already runs (its address or null), `spawn()` starts one and returns
// { address, child, cause }, and `answers(address)` gives the address it answers at, or null, or throws when the start has failed.
// `cause()`, where given, adds to the end of the child what the person can do about it, or null.
// `answers` throws an error with `silent` for a target that runs on without an answer: the page says so, and a further try asks
// the same one again while it lives (DH-3137). A started child goes to `started`, which the page ends when it stops.
// `download()` is asked for each starting page: null when the program is on the computer, else { size, sure }, with `sure`
// false where hb cannot tell whether it is being downloaded (DH-3109).
export function openTarget({ name, current, ready, found, spawn, answers, download, started, note }) {
  let flight = null;
  // The target last reported as silent, until the next try.
  let silent = null;
  const begin = async () => {
    try {
      const live = await found();
      if (live) return { address: live, ready: true };
      const { address, child, cause } = await spawn();
      const entry = { address, cause };
      entry.gone = new Promise((resolve) => {
        child.on('error', (e) => { entry.error ??= e.message; resolve(); });
        child.once('exit', (code, signal) => { entry.error ??= `it exited (${signal ?? `code ${code}`})`; resolve(); });
      });
      started.push(child);
      return entry;
    } catch (e) {
      note(`hb: the ${name} cannot start (${e.message})`);
      return { error: e.message };
    }
  };
  return {
    name,
    // { to } once the target answers, { error } when the start failed, { silent } when it runs but does not answer, else
    // { starting: true, download }.
    async open() {
      if (current()) return { to: current() };
      if (silent?.error) flight = null;
      silent = null;
      const first = !flight;
      const mine = flight ??= begin();
      // Another caller may have begun a new start since: only the one this caller waited for is done.
      const done = () => { if (flight === mine) flight = null; };
      const entry = await mine;
      // The first GET answers the starting page: a process just started does not answer yet. A probe that throws names
      // why the start failed (a board that never answers).
      let up = entry.ready ? entry.address : null;
      if (!up && !first && !entry.error) {
        try { up = await answers(entry.address); } catch (e) {
          // One that ended during that last question is not silent.
          const quiet = e.silent && !entry.error;
          if (!e.silent) entry.error = e.message;
          note(`hb: the ${name} ${quiet ? e.message : `cannot start (${entry.error})`}`);
          if (quiet) { silent = entry; return { silent: e.message }; }
        }
      }
      // A process that ends while its download is looked up is reported now, not after the look.
      const loading = up || entry.error ? null : await Promise.race([entry.gone, download()]);
      if (entry.error) {
        done();
        const cause = await entry.cause?.();
        return { error: cause ? `${entry.error}. ${cause}` : entry.error };
      }
      if (up) { done(); ready(up); return { to: up }; }
      return { starting: true, download: loading };
    },
  };
}

// What the starting page adds while its program is, or may be, downloading; nothing once it is on the computer.
const downloadText = ({ size, sure }) => `<p>${sure ? 'It is being downloaded now' : 'A first start may be downloading it'}, once for this version: about ${escapeHtml(size)}. This can take several minutes.</p>`;

// The response for a GET of `/p/<key>/open/<target>`: { location } or { status, body }.
export async function answerOpen(targets, { parts, method, headers }) {
  const target = parts.length === 4 && Object.hasOwn(targets, parts[3]) ? targets[parts[3]] : null;
  if (!target) return { status: 404, body: doc('Not found', '<p>Not found.</p>') };
  if (method !== 'GET') return { status: 405, body: doc('Method not allowed', '<p>Method not allowed.</p>') };
  if (String(headers['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') return { status: 403, body: doc('Refused', `<p>A cross-site request cannot start the ${escapeHtml(target.name)}.</p>`) };
  const result = await target.open(parts[1]);
  if (result.to) return { location: result.to };
  const failed = (title, why) => ({ status: 500, body: doc(`The ${target.name} ${title}`, `<p>The ${escapeHtml(target.name)} ${escapeHtml(why)}</p><p><a href="">Try again</a></p>`) });
  if (result.silent) return failed('does not answer', result.silent);
  if (result.error) return failed('cannot start', `cannot start: ${result.error}`);
  return { status: 200, body: doc(`Starting the ${target.name}`, `<p>Starting the ${escapeHtml(target.name)}. This page reloads itself until it answers.</p>${result.download ? downloadText(result.download) : ''}`, '<meta http-equiv="refresh" content="1">') };
}
