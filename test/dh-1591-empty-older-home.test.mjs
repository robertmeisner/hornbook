// DH-1591: an older (unselected) engine home that the project's release history pins, holding no runs, answers its run
// list with a scope fallback because it has no record of the project. It is asked once more with Archon's explicit
// `workflow runs --all` query; only an empty, whole answer without its own fallback proves it empty, so it adds no
// fallback to the merged list. Every other answer keeps the refusal, and the selected home's fallback keeps refusing.
//
// Fake engines: this Node executable placed in the tool store per version, with a --require shim that answers
// `workflow runs` from runs-<version>.json and `workflow runs --all` from runs-<version>-all.json (exit 1 when that file
// is missing), and appends each argv to a per-version log.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { allRunsJson, allRunsListing, engineListings, startRunsListing } from '../src/run-listings.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { runList } from '../src/brief.mjs';
import { listRuns } from '../src/pump.mjs';
import { HARNESS_GITIGNORE, treeHash, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const PLATFORM = `${process.platform}-${process.arch}`;
const EXE = path.basename(process.execPath);
const OLD = '0.14.0', NEW = '0.17.1';

const SHIM = `const fs = require('fs'), path = require('path');
if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const version = (/[\\\\/]tools[\\\\/]archon[\\\\/]([^\\\\/]+)[\\\\/]/.exec(process.execPath) || [])[1];
  const root = process.env.EL_ROOT;
  const argv = [path.basename(process.argv[1] || '')].concat(process.argv.slice(2));
  fs.appendFileSync(path.join(root, 'argv-' + version), JSON.stringify(argv) + '\\n');
  if (argv[0] === 'workflow' && argv[1] === 'runs') {
    const file = path.join(root, 'runs-' + version + (argv.includes('--all') ? '-all' : '') + '.json');
    if (!fs.existsSync(file)) process.exit(1);
    process.stdout.write(fs.readFileSync(file, 'utf8')); process.exit(0);
  }
  process.exit(1);
}
`;

const FALLBACK = { runs: [], total: 0, scopeFallback: true };
const EMPTY = { runs: [], total: 0 };
const toolFor = (version) => ({ version, bin: { [PLATFORM]: EXE }, assets: { [PLATFORM]: { name: 'unused', sha256: 'x' } } });

// A project whose active release pins NEW and whose history names an installed release pinning OLD, so OLD's home is
// kept with no rows; `used: false` leaves the history empty. OLD's home is the legacy base; `old` and `oldAll` are its
// two answers (null: exit 1), `fresh` the selected home's answer.
function fixture({ fresh, old = FALLBACK, oldAll = EMPTY, used = true }) {
  const previous = { HB_HOME: process.env.HB_HOME, ARCHON_HOME: process.env.ARCHON_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, EL_ROOT: process.env.EL_ROOT };
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'empty-older-home-'));
  const base = path.join(root, 'archon-base');
  const project = path.join(root, 'p');
  const store = path.join(root, 'hb-home', '.dev-harness');
  process.env.HB_HOME = path.join(root, 'hb-home');
  process.env.ARCHON_HOME = base;
  process.env.EL_ROOT = root;
  const shim = path.join(root, 'shim.cjs');
  writeFile(shim, SHIM);
  process.env.NODE_OPTIONS = `${previous.NODE_OPTIONS ?? ''} --require=${JSON.stringify(shim)}`.trim();
  execFileSync('git', ['init', '-q', project], { windowsHide: true });
  fs.mkdirSync(engineHome(NEW, { ARCHON_HOME: base }), { recursive: true });
  // OLD's home: one empty workspace run folder, dated in the past, gives it a run-start mark.
  const runs = path.join(base, 'workspaces', 'owner', 'repo', 'artifacts', 'runs');
  fs.mkdirSync(runs, { recursive: true });
  const past = new Date('2026-01-01T00:00:00Z');
  fs.utimesSync(runs, past, past);
  for (const v of [OLD, NEW]) placeStandIn(path.join(store, 'tools/archon', v, EXE));
  const install = (version) => {
    const dir = path.join(project, '.harness/releases', `project-${version}`);
    fs.mkdirSync(dir, { recursive: true });
    writeJson(path.join(dir, 'release.json'), { id: `project-${version}`, content: treeHash(dir, []), gates: {}, tools: { archon: toolFor(version) }, archon: { provider: 'claude' }, components: { archon: { enabled: true } } });
  };
  install(OLD);
  install(NEW);
  writeJson(path.join(project, '.harness/active.json'), { release: `project-${NEW}`, history: used ? [{ release: `project-${OLD}` }] : [] });
  writeJson(path.join(project, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  writeFile(path.join(project, '.harness/.gitignore'), HARNESS_GITIGNORE);
  const answer = (name, value) => { if (value !== null) writeFile(path.join(root, name), JSON.stringify(value)); };
  answer(`runs-${NEW}.json`, fresh ?? { runs: [row('b-1', 'completed', project), row('b-2', 'completed', project)], total: 2 });
  answer(`runs-${OLD}.json`, old);
  answer(`runs-${OLD}-all.json`, oldAll);
  const argv = (v) => { try { return fs.readFileSync(path.join(root, `argv-${v}`), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const restore = () => {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    removeFolder(root);
  };
  return { project, base, runs, argv, restore };
}

function row(id, status, origin) {
  return { id, workflow_name: 'hornbook-task', status, user_message: 'Backlog task DH-7 (version abc): a task', metadata: { workflow_source: { origin } } };
}

test('runs recent: a proven-empty older home leaves the selected home\'s two rows', () => {
  const f = fixture({});
  try {
    const rows = runList({ runs: () => allRunsJson(f.project, ['workflow', 'runs', '--json', '--limit', '1000']) });
    assert.deepEqual(rows.map((r) => r.id).sort(), ['b-1', 'b-2']);
    assert.ok(f.argv(OLD).some((a) => a.includes('--all')), "the older home was asked the explicit all-projects query");
  } finally { f.restore(); }
});

test('task direct: a running row of the selected home reaches the fence when the older home is proven empty', () => {
  const f = fixture({});
  try {
    writeFile(path.join(path.dirname(f.base), `runs-${NEW}.json`), JSON.stringify({ runs: [row('b-1', 'running', f.project)], total: 1 }));
    const runs = listRuns(f.project);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].id, 'b-1');
    assert.equal(runs[0].status, 'running');
    assert.equal(runs[0].task, 'DH-7');
    assert.equal(runs[0].live, true);
  } finally { f.restore(); }
});

for (const [name, oldAll] of [
  ['one row', { runs: [row('a-1', 'completed', '/elsewhere')], total: 1 }],
  ['a total above its rows', { runs: [], total: 1 }],
  ['its own fallback', FALLBACK],
  ['a failing call', null],
]) {
  test(`an older home whose --all answer is ${name} keeps the refusal`, () => {
    const f = fixture({ oldAll });
    try {
      assert.throws(() => listRuns(f.project), /Archon's run list for this project is incomplete/);
      const all = allRunsListing(f.project);
      assert.ok(all === null || all.scopeFallback === true, JSON.stringify(all));
    } finally { f.restore(); }
  });
}

test("the selected home's fallback keeps refusing and is never asked --all", () => {
  const f = fixture({ fresh: FALLBACK });
  try {
    assert.equal(allRunsListing(f.project).scopeFallback, true);
    assert.ok(f.argv(NEW).length > 0);
    assert.ok(f.argv(NEW).every((a) => !a.includes('--all')), JSON.stringify(f.argv(NEW)));
  } finally { f.restore(); }
});

test("an older home's fallback listing saved by an earlier release is read live, proven and then served from the saved file", async () => {
  const f = fixture({});
  try {
    const marks = [[f.runs, fs.statSync(f.runs).mtimeMs]];
    writeJson(path.join(f.project, '.harness/engine-listings.json'), { [f.base]: { marks, limit: 1000, listing: FALLBACK } });
    const listing = startRunsListing(f.project);
    const all = listing.take();
    await listing.wait();
    assert.deepEqual(all.runs.map((r) => r.id).sort(), ['b-1', 'b-2']);
    assert.equal(all.scopeFallback, undefined);
    const calls = f.argv(OLD).length;
    assert.ok(calls > 0, 'the saved fallback answered nothing, so the older home was read live');
    assert.deepEqual(allRunsListing(f.project).runs.map((r) => r.id).sort(), ['b-1', 'b-2']);
    assert.equal(f.argv(OLD).length, calls, 'the proven-empty listing was saved and answers the next list');
  } finally { f.restore(); }
});

// Every start of a run reads engineListings. An older home that holds other projects' runs answers with a fallback, and
// asking it again brings nothing new until something in that home changes.
const OTHERS = { runs: [row('a-1', 'completed', '/elsewhere')], total: 1 };
const OTHERS_ONLY = { old: { ...OTHERS, scopeFallback: true }, oldAll: OTHERS };
const homes = (f) => engineListings(f.project).map((e) => e.version).sort();

test("an older home with only other projects' runs is read once, until something in it changes", () => {
  const f = fixture({ ...OTHERS_ONLY, used: false });
  try {
    for (let i = 0; i < 3; i++) assert.deepEqual(homes(f), [NEW], 'a home this project never used adds nothing');
    assert.equal(f.argv(OLD).length, 2, 'one read for this project and one with --all, for three lists');
    const later = new Date('2026-01-02T00:00:00Z');
    fs.utimesSync(f.runs, later, later);
    assert.deepEqual(homes(f), [NEW]);
    assert.equal(f.argv(OLD).length, 4, 'a moved mark reads the home again');
  } finally { f.restore(); }
});

test('an answer that proved nothing is asked again at the next list, and a home proven empty is not', () => {
  for (const [oldAll, reads] of [[null, 4], [FALLBACK, 4], [{ runs: [], total: 1 }, 4], [EMPTY, 2]]) {
    const f = fixture({ oldAll, used: false });
    try {
      homes(f);
      homes(f);
      assert.equal(f.argv(OLD).length, reads, JSON.stringify(oldAll));
    } finally { f.restore(); }
  }
});

test('a project that did use that older home still reads its fallback live, so a run resumed from another checkout shows', () => {
  const f = fixture(OTHERS_ONLY);
  try {
    const status = () => engineListings(f.project).find((e) => e.version === OLD).listing.runs[0].status;
    assert.equal(status(), 'completed');
    writeFile(path.join(path.dirname(f.base), `runs-${OLD}.json`), JSON.stringify({ ...OTHERS_ONLY.old, runs: [row('a-1', 'running', '/elsewhere')] }));
    assert.equal(status(), 'running');
  } finally { f.restore(); }
});

// DH-2794: with a database file, its size and time and those of its log show any change of a run, a resume included.
test('a home with a database that this project used and that no longer knows it is asked once, until its log changes', () => {
  const f = fixture(OTHERS_ONLY);
  try {
    writeFile(path.join(f.base, 'archon.db'), 'data');
    const read = (limit) => engineListings(f.project, { limit }).find((e) => e.version === OLD).listing.runs.map((r) => r.id);
    for (const limit of [1000, 100000, 1000, 100000]) assert.deepEqual(read(limit), ['a-1']);
    assert.equal(f.argv(OLD).length, 2, 'one read for this project and one with --all, for four lists');
    writeFile(path.join(f.base, 'archon.db-wal'), 'log');
    assert.deepEqual(read(1000), ['a-1']);
    assert.equal(f.argv(OLD).length, 4, 'a changed log reads the home again');
  } finally { f.restore(); }
});

test('only an intact release on the older engine proves its use, and a release on another engine is not hashed', (t) => {
  const f = fixture(OTHERS_ONLY);
  try {
    const change = (version) => writeFile(path.join(f.project, '.harness/releases', `project-${version}`, 'changed'), 'x');
    const read = fs.readFileSync, hashed = [];
    t.mock.method(fs, 'readFileSync', (file, ...args) => { if (path.basename(String(file)) === 'changed') hashed.push(file); return read(file, ...args); });
    change(NEW);
    assert.deepEqual(homes(f), [OLD, NEW]);
    assert.deepEqual(hashed, []);
    change(OLD);
    assert.deepEqual(homes(f), [NEW], 'a release whose files do not match its hash proves nothing');
  } finally { f.restore(); }
});

test('an older home read live again with the same answer does not rewrite the saved listings file', () => {
  const f = fixture({});
  try {
    const answers = (...ids) => writeFile(path.join(path.dirname(f.base), `runs-${OLD}.json`), JSON.stringify({ runs: ids.map((id) => row(id, 'completed', f.project)), total: ids.length }));
    const read = () => engineListings(f.project, { limit: 100000, fresh: true });
    const file = path.join(f.project, '.harness/engine-listings.json');
    answers('a-1');
    read();
    const content = fs.readFileSync(file, 'utf8');
    const past = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(file, past, past);
    read();
    assert.equal(f.argv(OLD).length, 2, 'the older engine is asked a second time');
    assert.equal(fs.statSync(file).mtimeMs, past.getTime(), 'the same answer is not written again');
    assert.equal(fs.readFileSync(file, 'utf8'), content);
    answers('a-2', 'a-1');
    read();
    assert.notEqual(fs.statSync(file).mtimeMs, past.getTime(), 'a changed answer is written');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8'))[f.base].listing.runs.map((r) => r.id), ['a-2', 'a-1']);
  } finally { f.restore(); }
});
