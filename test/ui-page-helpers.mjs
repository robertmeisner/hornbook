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

export function optionsFor(box, out, { signals, ended = [], cons = fakeConsole(), extra = {}, consolePort = async () => 6600 } = {}) {
  const health = extra.health ?? (async (port) => (port === (await consolePort()) ? { version: '0.14.0' } : null));
  return {
    port: 0, cwd: box.root, health, consoleSpawn: cons.spawn, endImpl: fakeEnd(ended), signals,
    consoleEnv: {}, archonHome: path.join(box.root, 'archon-home'), consolePort,
    say: out.say, note: out.note, consoleWaitMs: 20, pollMs: 5, metrics: noMetrics, ...extra,
  };
}

export function startUi(t, named, options) {
  const promise = openUi(named, options);
  promise.catch(() => {});
  t.after(() => options.signals.emit('SIGTERM'));
  return promise;
}

export async function until(condition, what, ms = 5000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export async function pageUrl(out) {
  await until(() => out.said.some((l) => l.startsWith('hb: ui: ')), 'the page URL');
  return out.said.find((l) => l.startsWith('hb: ui: ')).slice('hb: ui: '.length);
}

// Reads the page over loopback the way a browser would; redirects are followed.
export async function readPage(url) {
  const res = await fetch(url);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  return res.text();
}

export async function readAt(url) {
  return readPage(new URL(url).toString());
}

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


// DH-1342: a synthetic ledger of 1,300 tasks, 1,000 of them DONE, with titles as long as this repository's.
export const bigLedger = () => Array.from({ length: 1300 }, (_, i) => ({
  id: `DH-${i + 1}`, ordinal: i + 1, stage: i < 1000 ? 'DONE' : ['IDEA', 'READY', 'IMPLEMENTING'][i % 3],
  title: `hb ui task ${i + 1}: keep each read-only page of the selected project small and fast to open for a person`,
  ...(i >= 1000 && i % 3 === 2 ? { claimant: 'codex:dh-worker-1' } : {}),
}));

// Words of Help markup, counted as the reader sees them: tags dropped, the three escaped characters decoded.
const words = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').split(/\s+/).filter(Boolean).length;

// DH-1297: the Help pane's budget is a fixed base for its own text plus a cap per view sentence, so a new view with
// a normal sentence passes; returns one problem per sentence over the cap and one when the rest exceeds the base.
export function helpWordProblems(pane, helps, { base = 400, cap = 40 } = {}) {
  const problems = [];
  let viewWords = 0;
  for (const help of helps) {
    const n = words(help);
    viewWords += n;
    if (n > cap) problems.push(`view sentence has ${n} words, over ${cap}: ${help}`);
  }
  const rest = words(pane) - viewWords;
  if (rest > base) problems.push(`the pane has ${rest} words outside the view sentences, over ${base}`);
  return problems;
}
