// DH-1539: the activation gate asks each Archon home only for the runs that can hold an activation (pending, running
// and paused), by status, so a large idle home whose whole run list takes longer than the gate's time limit no longer
// refuses an activation. Its answer is otherwise the one DH-663 gives.
//
// Fake engines: this Node executable placed in the tool store per version, with a --require shim that answers
// `workflow runs` from answer-<version>.json ({ whole, status: { <status>: listing } }; a missing answer exits 1, which
// archonTry reads as it reads a call killed at its time limit) and records each call's arguments.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { activationBlockers } from '../src/activation.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const PLATFORM = `${process.platform}-${process.arch}`;
const EXE = path.basename(process.execPath);
const LEGACY = '0.14.0', SELECTED = '0.17.1';

const SHIM = `const fs = require('fs'), path = require('path');
if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const version = (/[\\\\/]tools[\\\\/]archon[\\\\/]([^\\\\/]+)[\\\\/]/.exec(process.execPath) || [])[1];
  const root = process.env.HL_ROOT;
  const args = [path.basename(process.argv[1] || ''), ...process.argv.slice(2)];
  fs.appendFileSync(path.join(root, 'calls-' + version), JSON.stringify(args) + '\\n');
  let answer = {};
  try { answer = JSON.parse(fs.readFileSync(path.join(root, 'answer-' + version + '.json'), 'utf8')); } catch {}
  if (args[0] === 'workflow' && args[1] === 'runs') {
    const at = args.indexOf('--status');
    const listing = at >= 0 ? (answer.status || {})[args[at + 1]] : answer.whole;
    if (listing) { process.stdout.write(JSON.stringify(listing)); process.exit(0); }
  }
  process.exit(1);
}
`;

const counts = (over = {}) => ({ all: 4705, pending: 0, running: 0, completed: 4705, failed: 0, cancelled: 0, paused: 0, ...over });
const finished = (n, origin) => Array.from({ length: n }, (_, i) => ({ id: `done-${i}`, workflow_name: 'hornbook-task', status: 'completed', metadata: { workflow_source: { origin } } }));

// A project whose active release pins SELECTED, with the legacy home (the Archon base) beside it. Both engines are fakes.
function fixture() {
  const previous = { HB_HOME: process.env.HB_HOME, ARCHON_HOME: process.env.ARCHON_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, HL_ROOT: process.env.HL_ROOT };
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'holding-list-'));
  const base = path.join(root, 'archon-base');
  const project = path.join(root, 'p');
  const store = path.join(root, 'hb-home', '.dev-harness');
  process.env.HB_HOME = path.join(root, 'hb-home');
  process.env.ARCHON_HOME = base;
  process.env.HL_ROOT = root;
  const shim = path.join(root, 'shim.cjs');
  writeFile(shim, SHIM);
  process.env.NODE_OPTIONS = `${previous.NODE_OPTIONS ?? ''} --require=${JSON.stringify(shim)}`.trim();
  execFileSync('git', ['init', '-q', project], { windowsHide: true });
  fs.mkdirSync(engineHome(SELECTED, { ARCHON_HOME: base }), { recursive: true });
  for (const v of [LEGACY, SELECTED]) placeStandIn(path.join(store, 'tools/archon', v, EXE));
  const release = `project-${SELECTED}`;
  const tool = { version: SELECTED, bin: { [PLATFORM]: EXE }, assets: { [PLATFORM]: { name: 'unused', sha256: 'x' } } };
  writeJson(path.join(project, '.harness/releases', release, 'release.json'), { id: release, gates: {}, tools: { archon: tool }, archon: { provider: 'claude' }, components: { archon: { enabled: true } } });
  writeJson(path.join(project, '.harness/active.json'), { release, history: [] });
  const answer = (version, value) => writeJson(path.join(root, `answer-${version}.json`), value);
  const calls = (version) => { try { return fs.readFileSync(path.join(root, `calls-${version}`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  const restore = () => {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    removeFolder(root);
  };
  return { project, answer, calls, restore };
}

const statusOf = (args) => { const at = args.indexOf('--status'); return at >= 0 ? args[at + 1] : null; };

test('a large idle home whose whole list cannot be read in time holds nothing, and its whole list is never asked for', () => {
  const f = fixture();
  try {
    const idle = { runs: [], total: 0, counts: counts(), scopeFallback: false };
    f.answer(LEGACY, { whole: null, status: { running: idle, pending: idle, paused: idle } });
    f.answer(SELECTED, { whole: null, status: { running: { ...idle, counts: counts({ all: 3, completed: 3 }) } } });
    assert.deepEqual(activationBlockers(f.project), { held: [], unreadable: null });
    for (const version of [LEGACY, SELECTED]) {
      assert.deepEqual(f.calls(version).map(statusOf), ['running'], `${version}: only the running runs are asked for, as no other holding status is counted`);
    }
  } finally { f.restore(); }
});

test('a paused run of this checkout counted by its home still holds the activation, and a home that does not answer is unreadable', () => {
  const f = fixture();
  try {
    const paused = { id: 'r-paused', workflow_name: 'hornbook-task', status: 'paused', working_path: f.project, metadata: { workflow_source: { origin: f.project } } };
    f.answer(LEGACY, {
      whole: { runs: [paused, ...finished(3, f.project)], total: 4, counts: counts({ all: 4, completed: 3, paused: 1 }), scopeFallback: false },
      status: {
        running: { runs: [], total: 0, counts: counts({ all: 4, completed: 3, paused: 1 }), scopeFallback: false },
        paused: { runs: [paused], total: 1, counts: counts({ all: 4, completed: 3, paused: 1 }), scopeFallback: false },
      },
    });
    f.answer(SELECTED, {});
    const { held, unreadable } = activationBlockers(f.project);
    assert.equal(held.length, 1);
    assert.match(held[0], /^run r-paused \(hornbook-task\) is paused and works in this checkout/);
    assert.equal(unreadable, 'Archon did not answer within 30 seconds, failed, or printed no run list');
  } finally { f.restore(); }
});

test('a status answer with fewer rows than its count is unreadable, and the gate saves no listing', () => {
  const f = fixture();
  try {
    const away = { id: 'r-away', workflow_name: 'hornbook-task', status: 'paused', working_path: path.join(f.project, '..', 'wt'), metadata: { workflow_source: { origin: f.project } } };
    const c = counts({ all: 5, completed: 3, paused: 2 });
    f.answer(LEGACY, {
      whole: { runs: [away, ...finished(3, f.project)], total: 4, counts: c, scopeFallback: false },
      status: { running: { runs: [], total: 0, counts: c, scopeFallback: false }, paused: { runs: [away], total: 2, counts: c, scopeFallback: false } },
    });
    f.answer(SELECTED, { status: { running: { runs: [], total: 0, counts: counts({ all: 0, completed: 0 }), scopeFallback: false } } });
    assert.deepEqual(activationBlockers(f.project), { held: [], unreadable: `Archon listed 1 of 2 runs in ${process.env.ARCHON_HOME}` });
    assert.deepEqual(f.calls(LEGACY).map(statusOf), ['running', 'paused']);
    // A listing of the holding runs only is never saved as the home's listing (DH-1500 answers brief, doctor and clean from it).
    assert.equal(fs.existsSync(path.join(f.project, '.harness/engine-listings.json')), false);
  } finally { f.restore(); }
});

test('an answer without counts, from an Archon that does not filter by status, reads the home whole', () => {
  const f = fixture();
  try {
    const here = { id: 'r-here', workflow_name: 'hornbook-task', status: 'running', working_path: f.project };
    f.answer(LEGACY, {});
    f.answer(SELECTED, { whole: { runs: [here], total: 1 }, status: { running: { runs: [here], total: 1 } } });
    const { held } = activationBlockers(f.project);
    assert.match(held.join('\n'), /^run r-here \(hornbook-task\) is in progress and works in this checkout/);
    assert.deepEqual(f.calls(SELECTED).map(statusOf), ['running', null]);
  } finally { f.restore(); }
});
