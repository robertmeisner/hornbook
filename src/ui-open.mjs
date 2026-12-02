// DH-1335: the page's open routes, `/p/<key>/open/<target>`. A target starts on its first GET and is never started at
// page start: the route redirects to it once it answers, and the page ends a process it started when it stops. GET only,
// and a cross-site request starts nothing, so a foreign page cannot start a process. The page keys its targets by name:
// `console` is Archon's web console (src/ui.mjs) and `board` the Backlog.md board of the project named in the path
// (src/ui-open-board.mjs, DH-1336).
import { escapeHtml } from './ui-components.mjs';

const doc = (title, body, head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8">${head}<title>${escapeHtml(title)}</title></head><body>${body}</body></html>`;

// One target's start, at most one at a time. `current()` is the address the page already uses, `ready(address)` sets it,
// `found()` is the read-only probe for one that already runs (its address or null), `spawn()` starts one and returns
// { address, child }, and `answers(address)` probes it, or throws when the start has failed. A started child goes to
// `started`, which the page ends when it stops.
export function openTarget({ name, current, ready, found, spawn, answers, started, note }) {
  let flight = null;
  const begin = async () => {
    try {
      const live = await found();
      if (live) return { address: live, ready: true };
      const { address, child } = await spawn();
      const entry = { address };
      child.on('error', (e) => { entry.error ??= e.message; });
      child.once('exit', (code, signal) => { entry.error ??= `it exited (${signal ?? `code ${code}`})`; });
      started.push(child);
      return entry;
    } catch (e) {
      note(`hb: the ${name} cannot start (${e.message})`);
      return { error: e.message };
    }
  };
  return {
    name,
    // { to } once the target answers, { error } when the start failed, else { starting: true }.
    async open() {
      if (current()) return { to: current() };
      const first = !flight;
      flight ??= begin();
      const entry = await flight;
      // The first GET answers the starting page: a process just started does not answer yet. A probe that throws names
      // why the start failed (a board that never answers).
      const up = entry.ready || (!first && !entry.error && await answers(entry.address).catch((e) => { entry.error = e.message; note(`hb: the ${name} cannot start (${e.message})`); return false; }));
      if (entry.error) { flight = null; return { error: entry.error }; }
      if (up) { flight = null; ready(entry.address); return { to: entry.address }; }
      return { starting: true };
    },
  };
}

// The response for a GET of `/p/<key>/open/<target>`: { location } or { status, body }.
export async function answerOpen(targets, { parts, method, headers }) {
  const target = parts.length === 4 && Object.hasOwn(targets, parts[3]) ? targets[parts[3]] : null;
  if (!target) return { status: 404, body: doc('Not found', '<p>Not found.</p>') };
  if (method !== 'GET') return { status: 405, body: doc('Method not allowed', '<p>Method not allowed.</p>') };
  if (String(headers['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') return { status: 403, body: doc('Refused', `<p>A cross-site request cannot start the ${escapeHtml(target.name)}.</p>`) };
  const result = await target.open(parts[1]);
  if (result.to) return { location: result.to };
  if (result.error) return { status: 500, body: doc(`The ${target.name} cannot start`, `<p>The ${escapeHtml(target.name)} cannot start: ${escapeHtml(result.error)}</p><p><a href="">Try again</a></p>`) };
  return { status: 200, body: doc(`Starting the ${target.name}`, `<p>Starting the ${escapeHtml(target.name)}. This page reloads itself until it answers.</p>`, '<meta http-equiv="refresh" content="1">') };
}
