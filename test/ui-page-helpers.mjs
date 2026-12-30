// Helpers shared by the hb ui page tests (ui-page.test.mjs, ui-improvements.test.mjs). Not a test file itself.
// The console is a fake child process and its health answer is injected: no network, browser or real Archon.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { stateName, statePath } from '../src/names.mjs';
import { toolPath } from '../src/tools.mjs';
import { openUi } from '../src/ui.mjs';
import { runRoute } from '../src/task-branch.mjs';
import { fetchLedger } from '../components/backlog/lib/ledger.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const PLATFORM = `${process.platform}-${process.arch}`;
const archonTool = (version) => ({ version, bin: { [PLATFORM]: 'archon' } });

export function boxFor(name) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, `ui-page-${name}-`));
  return { root };
}

// A verified installed script and an active release, so the page can run and check it. The ledger file hashes every
// installed file, as hb apply does.
export function install(project, { name = 'shop', ui, release = 'rel-1', pin = '0.14.0' } = {}) {
  const dir = project.project ?? project;
  const state = stateName(dir);
  if (ui === undefined) fs.rmSync(path.join(dir, 'harness.json'), { force: true });
  writeJson(path.join(dir, 'harness.json'), { name, version: '1.0.0', ...(ui === undefined ? {} : { ui }) });
  writeJson(statePath(dir, 'active.json'), { release, content: `${release}-content`, history: [] });
  writeJson(statePath(dir, 'releases', release, 'release.json'), { id: release, tools: { archon: archonTool(pin) } });
  writeFile(toolPath('archon', archonTool(pin)), 'fake archon');
  const files = {};
  for (const rel of walk(statePath(dir, 'bin'))) files[`${state}/bin/${rel}`] = hashFile(path.join(statePath(dir, 'bin'), rel));
  writeJson(statePath(dir, 'ledger.json'), { files, preexisting: {}, reused: {} });
  return dir;
}

export function output() { const said = [], noted = []; return { said, noted, say: (l) => said.push(l), note: (l) => noted.push(l) }; }

export function fakeConsole() {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 70000 + calls.length;
    calls.push({ cmd, args, opts, child });
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  return { calls, spawn };
}

export function fakeEnd(ended) {
  return (child) => {
    ended.push(child);
    child.emit('exit', null);
    child.emit('close', 0);
    return Promise.resolve();
  };
}

// The page's hb metrics reader for a test that injects none: it reads nothing, so no real `hb metrics` child starts.
export const noMetrics = async () => { throw new Error('no metrics reader in this test'); };

// DH-1415: the page's Setup readers for a test that injects none. The page starts Setup's reads when it starts, so
// without these every page test would run a real `hb doctor --json`, the task script's `start` and `brief` and a git read.
const unread = (what) => async () => { throw new Error(`no ${what} reader in this test`); };
export const noSetup = { doctor: unread('doctor'), task: unread('task script'), settings: unread('settings') };

// DH-1469: the page's Archon run-list reader for a test that injects none: an empty list, so no Archon child starts.
export const noRuns = async () => ({ runs: [] });

// DH-2982: the page's fetch of the newest backlog, in this process; the remote is a folder, so no child is needed for it.
export const fetchHere = async (project) => fetchLedger(project.dir, runRoute(project.dir));

// DH-3117: a console that already runs in these tests has the current guard, unless a test says otherwise.
export const guardedConsole = { guard: async () => 'current' };

export function optionsFor(box, out, { signals, ended = [], cons = fakeConsole(), extra = {}, consolePort = async () => 6600 } = {}) {
  const health = extra.health ?? (async (port) => (port === (await consolePort()) ? { version: '0.14.0' } : null));
  return {
    port: 0, cwd: box.root, health, consoleSpawn: cons.spawn, endImpl: fakeEnd(ended), signals,
    consoleEnv: {}, archonHome: path.join(box.root, 'archon-home'), consolePort,
    consoleCheck: guardedConsole, say: out.say, note: out.note, consoleWaitMs: 20, pollMs: 5, metrics: noMetrics, setup: noSetup, runList: noRuns, fetchNewest: fetchHere, out, ...extra,
  };
}

// Keeps the error of a failed start on the `out` of `options`, where pageUrl finds it.
export function startUi(t, named, options) {
  const promise = openUi(named, options);
  promise.catch((e) => { options.out.failed = e; });
  // The page ends its task-script reader before it settles, so the test waits for it (DH-1324).
  t.after(() => { options.signals.emit('SIGTERM'); return promise.catch(() => {}); });
  return promise;
}

// The limit only turns a sign that never comes into a failure, so a busy machine gets a full minute. It counts by the
// steady clock: the time of day leaps when a computer wakes from sleep (DH-2763).
export async function until(condition, what, ms = 60000) {
  const end = performance.now() + ms;
  while (!condition()) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export async function pageUrl(out) {
  const line = () => out.said.find((l) => l.startsWith('hb: ui: '));
  await until(() => {
    if (!line() && out.failed) throw out.failed;
    return line();
  }, 'the page URL');
  return line().slice('hb: ui: '.length);
}

// DH-1578: the page's URL once its start reads are done, so Tasks, which answers before the start report, shows its data.
export async function readyUrl(out, ms = 60000) {
  const url = await pageUrl(out);
  await until(() => out.said.some((l) => l.startsWith('hb: ui start reads done')), 'the start reads', ms);
  return url;
}

// Reads the page over loopback the way a browser would; redirects are followed. DH-2881: each read has a connection of its
// own: page and test share one process, and after a git call that blocks it for over 5 s, the page's limit for an idle
// connection, a reused one is reset (ECONNRESET). A browser asks again by itself; fetch does not.
export async function readPage(url) {
  const res = await fetch(url, { headers: { connection: 'close' } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  return res.text();
}

export async function readAt(url) {
  return readPage(new URL(url).toString());
}

// DH-1342: a synthetic ledger of 1,300 tasks, 1,000 of them DONE, with titles as long as this repository's.
export const bigLedger = () => Array.from({ length: 1300 }, (_, i) => ({
  id: `DH-${i + 1}`, ordinal: i + 1, stage: i < 1000 ? 'DONE' : ['IDEA', 'READY', 'IMPLEMENTING'][i % 3],
  title: `hb ui task ${i + 1}: keep each read-only page of the selected project small and fast to open for a person`,
  ...(i >= 1000 && i % 3 === 2 ? { claimant: 'codex:dh-worker-1' } : {}),
}));

// The markup outside every details element, nested ones included: what a person sees before opening a toggle.
export function outsideDetails(html) {
  let depth = 0, out = '';
  for (const piece of html.split(/(<details\b[^>]*>|<\/details>)/)) {
    if (piece.startsWith('<details')) depth += 1;
    else if (piece === '</details>') depth -= 1;
    else if (!depth) out += piece;
  }
  return out;
}

