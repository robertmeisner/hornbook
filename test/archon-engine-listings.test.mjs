// DH-1500: a run list answers an idle engine home that is not the selected one from its saved listing, so an old
// engine's home (and the background server its binary starts) is read once, not on every listing. The selected home,
// a home whose run-start marks moved, and a saved listing with an unfinished run are read live.
//
// Fake engines: this Node executable (under Bun the node on PATH) placed in the tool store per version, with a --require
// shim that answers `workflow runs` from a file (`--all` from one of its own where a case writes it) and counts each call per version.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { otherEngineTaskRows } from '../src/run-prepare.mjs';
import { allRunsListing, engineListings, forgetSavedListing, runMarks, startRunsListing } from '../src/run-listings.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { HARNESS_GITIGNORE, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { nodeProgram } from './runtime-fakes.cjs';

const PLATFORM = `${process.platform}-${process.arch}`;
const EXE = path.basename(process.execPath);
const A = '0.14.0', B = '0.17.1', C = '0.16.0';

const SHIM = `const fs = require('fs'), path = require('path');
if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const version = (/[\\\\/]tools[\\\\/]archon[\\\\/]([^\\\\/]+)[\\\\/]/.exec(process.execPath) || [])[1];
  const root = process.env.EL_ROOT;
  fs.appendFileSync(path.join(root, 'calls-' + version), 'x');
  if (path.basename(process.argv[1] || '') === 'workflow' && process.argv[2] === 'runs') {
    const all = path.join(root, 'runs-' + version + '-all.json');
    process.stdout.write(fs.readFileSync(process.argv.includes('--all') && fs.existsSync(all) ? all : path.join(root, 'runs-' + version + '.json'), 'utf8')); process.exit(0);
  }
  if (path.basename(process.argv[1] || '') === 'project' && process.argv[2] === 'list') {
    process.stdout.write(JSON.stringify({ projects: [{ id: 'cb-p', default_cwd: path.join(root, 'p') }] })); process.exit(0);
  }
  process.exit(1);
}
`;

const toolFor = (version) => ({ version, bin: { [PLATFORM]: EXE }, assets: { [PLATFORM]: { name: 'unused', sha256: 'x' } } });
const rows = (prefix, status, origin) => [{ id: `${prefix}-1`, codebase_id: 'cb-p', workflow_name: 'hornbook-task', status, metadata: { workflow_source: { origin } } }];

// A project whose active release pins B and whose history used A: A's home holds one finished run, its run folder dated
// in the past so a new run folder always moves the mark. `third` adds a second unselected home C whose run is this
// project's. `aTotal` sets the total A's list reports (above its one row: a short list).
function fixture({ aStatus = 'completed', third = false, aTotal = 1 } = {}) {
  const previous = { HB_HOME: process.env.HB_HOME, ARCHON_HOME: process.env.ARCHON_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, EL_ROOT: process.env.EL_ROOT };
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'engine-listings-'));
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
  fs.mkdirSync(engineHome(B, { ARCHON_HOME: base }), { recursive: true });
  const runs = path.join(base, 'workspaces', 'owner', 'repo', 'artifacts', 'runs');
  fs.mkdirSync(path.join(runs, 'a-1'), { recursive: true });
  const past = new Date('2026-01-01T00:00:00Z');
  fs.utimesSync(runs, past, past);
  for (const v of [A, B]) placeStandIn(path.join(store, 'tools/archon', v, EXE), { source: nodeProgram() });
  if (third) {
    fs.mkdirSync(engineHome(C, { ARCHON_HOME: base }), { recursive: true });
    placeStandIn(path.join(store, 'tools/archon', C, EXE), { source: nodeProgram() });
  }
  const pin = (version) => {
    const release = `project-${version}`;
    writeJson(path.join(project, '.harness/releases', release, 'release.json'), { id: release, gates: {}, tools: { archon: toolFor(version) }, archon: { provider: 'claude' }, components: { archon: { enabled: true } } });
    writeJson(path.join(project, '.harness/active.json'), { release, history: [] });
  };
  pin(B);
  writeJson(path.join(project, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  writeFile(path.join(project, '.harness/.gitignore'), HARNESS_GITIGNORE);
  const aRows = rows('a', aStatus, project);
  writeFile(path.join(root, `runs-${A}.json`), JSON.stringify({ runs: aRows, total: aTotal }));
  if (third) writeFile(path.join(root, `runs-${C}.json`), JSON.stringify({ runs: rows('c', 'completed', project), total: 1 }));
  writeFile(path.join(root, `runs-${B}.json`), JSON.stringify({ runs: rows('b', 'completed', project), total: 1 }));
  const calls = (v) => { try { return fs.readFileSync(path.join(root, `calls-${v}`), 'utf8').length; } catch { return 0; } };
  const restore = () => {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    removeFolder(root);
  };
  return { project, base, runs, calls, pin, restore };
}

const idsOf = (listings) => listings.flatMap((l) => l.listing?.runs?.map((r) => r.id) ?? []).sort();

test('an idle unselected home is read once over two listings, the selected home every time', () => {
  const f = fixture();
  try {
    assert.deepEqual(idsOf(engineListings(f.project)), ['a-1', 'b-1']);
    const second = engineListings(f.project);
    assert.deepEqual(idsOf(second), ['a-1', 'b-1'], "the second result still holds A's rows");
    assert.equal(second.find((l) => l.version === A).home, f.base);
    assert.equal(f.calls(A), 1, "A's home is read once");
    assert.equal(f.calls(B), 2, "the selected home is read on every listing");
    // The saved listing holds local paths and is ignored like the other state records, so the checkout stays clean.
    assert.ok(fs.existsSync(path.join(f.project, '.harness/engine-listings.json')));
    execFileSync('git', ['check-ignore', '-q', '.harness/engine-listings.json'], { cwd: f.project, windowsHide: true });
    // The activation guard asks for a fresh read: every home live.
    engineListings(f.project, { fresh: true });
    assert.equal(f.calls(A), 2, 'a fresh listing reads the unselected home live');
  } finally { f.restore(); }
});

test('a new run folder under the unselected home makes the next listing read it again', () => {
  const f = fixture();
  try {
    engineListings(f.project);
    engineListings(f.project);
    assert.equal(f.calls(A), 1);
    fs.mkdirSync(path.join(f.runs, 'a-2'));
    assert.deepEqual(idsOf(engineListings(f.project)), ['a-1', 'b-1']);
    assert.equal(f.calls(A), 2, 'a moved mark reads the home live');
  } finally { f.restore(); }
});

test('a saved listing with a running run, and a home that becomes the selected one, are read live', () => {
  const running = fixture({ aStatus: 'running' });
  try {
    engineListings(running.project);
    engineListings(running.project);
    assert.equal(running.calls(A), 2, 'an unfinished saved run is never answered from the saved listing');
  } finally { running.restore(); }
  const switched = fixture();
  try {
    engineListings(switched.project);
    switched.pin(A);
    const listings = engineListings(switched.project);
    assert.equal(listings.find((l) => l.selected).version, A);
    assert.deepEqual(idsOf(listings), ['a-1', 'b-1']);
    assert.equal(switched.calls(A), 2, 'the newly selected home is read live');
  } finally { switched.restore(); }
});

test('startRunsListing starts no child for a home answered from its saved listing', async () => {
  const f = fixture();
  try {
    for (let i = 0; i < 2; i += 1) {
      const listing = startRunsListing(f.project);
      const all = listing.take();
      await listing.wait();
      assert.deepEqual(all.runs.map((r) => r.id).sort(), ['a-1', 'b-1']);
      assert.equal(all.runs.find((r) => r.id === 'a-1')._home, f.base);
      assert.equal(f.calls(A), 3, "A answers its own list, its whole list and its projects once, then its saved listing answers");
    }
    assert.equal(f.calls(B), 2, "B's binary runs on every listing");
  } finally { f.restore(); }
});

const savedFile = (f) => path.join(f.project, '.harness/engine-listings.json');
const savedKeys = (f) => Object.keys(JSON.parse(fs.readFileSync(savedFile(f), 'utf8')));

// DH-1522: one saved listing per home, read with the largest limit, answers every smaller or equal limit.
test('a home read with limit 100000 and then 1000 keeps one saved entry and is read live once', () => {
  const f = fixture();
  try {
    engineListings(f.project, { limit: 100000 });
    const second = engineListings(f.project, { limit: 1000 });
    assert.deepEqual(idsOf(second), ['a-1', 'b-1']);
    assert.equal(f.calls(A), 1, 'the smaller limit is answered from the larger saved listing');
    assert.deepEqual(savedKeys(f), [f.base], 'one entry for the home');
  } finally { f.restore(); }
});

test('a short saved listing does not answer a larger limit, which reads live and replaces it', () => {
  const f = fixture({ aTotal: 5 });
  try {
    engineListings(f.project, { limit: 1000 });
    engineListings(f.project, { limit: 100000 });
    assert.equal(f.calls(A), 2, 'a short listing lacks runs a larger limit returns');
    const saved = JSON.parse(fs.readFileSync(savedFile(f), 'utf8'));
    assert.deepEqual(Object.keys(saved), [f.base]);
    assert.equal(saved[f.base].limit, 100000);
  } finally { f.restore(); }
});

test('a call over two unselected homes parses the saved file once', () => {
  const f = fixture({ third: true });
  try {
    engineListings(f.project);
    let parses = 0;
    const readSaved = (file) => { parses += 1; return JSON.parse(fs.readFileSync(file, 'utf8')); };
    const listings = engineListings(f.project, { readSaved });
    assert.deepEqual(idsOf(listings), ['a-1', 'b-1', 'c-1']);
    assert.equal(f.calls(A), 1);
    assert.equal(f.calls(C), 1, 'both unselected homes are answered from the saved file');
    assert.equal(parses, 1);
  } finally { f.restore(); }
});

test('a saved file in the old per-limit format answers nothing and is replaced by per-home entries', () => {
  const f = fixture();
  try {
    // The old format, with the marks a read would take now, so only its format keeps it from answering.
    const marks = [[f.runs, fs.statSync(f.runs).mtimeMs]];
    const old = { marks, listing: { runs: rows('old', 'completed', f.project), total: 1 } };
    writeJson(savedFile(f), { [`1000 ${f.base}`]: old, [`100000 ${f.base}`]: old });
    assert.deepEqual(idsOf(engineListings(f.project)), ['a-1', 'b-1']);
    assert.equal(f.calls(A), 1, 'the old entry answers nothing');
    assert.deepEqual(savedKeys(f), [f.base], 'only the new per-home entry stays');
  } finally { f.restore(); }
});

test("the saved file's temporary write files are git-ignored", () => {
  const f = fixture();
  try {
    const tmp = '.harness/engine-listings.json.1.ab.tmp';
    const out = spawnSync('git', ['check-ignore', tmp], { cwd: f.project, encoding: 'utf8', windowsHide: true });
    assert.equal(out.stdout.trim(), tmp);
  } finally { f.restore(); }
});

// DH-1524: a resumed run appends to existing files, so its home's marks may stay; a resume forgets the saved listing of
// the home it works in (the selected one), and the next listing reads that home live once it is unselected again.
test("forgetSavedListing drops the selected home's saved entry, so a resumed run reads running once its home is unselected", () => {
  const f = fixture({ aStatus: 'failed' });
  try {
    engineListings(f.project);
    assert.equal(engineListings(f.project).find((l) => l.version === A).listing.runs[0].status, 'failed');
    assert.equal(f.calls(A), 1, "A's failed run is answered from the saved listing");
    // A's release is activated and its run resumed: the run reads running, and A's run-start marks stay as they were.
    f.pin(A);
    writeFile(path.join(path.dirname(f.base), `runs-${A}.json`), JSON.stringify({ runs: rows('a', 'running', f.project), total: 1 }));
    forgetSavedListing(f.project);
    assert.deepEqual(savedKeys(f), [], "only A's entry was saved, and it is gone");
    f.pin(B);
    assert.equal(engineListings(f.project).find((l) => l.version === A).listing.runs[0].status, 'running');
    assert.equal(f.calls(A), 2, 'A is read live');
  } finally { f.restore(); }
});

test('forgetSavedListing changes nothing and throws nothing for a missing or unreadable saved file', () => {
  const f = fixture();
  try {
    forgetSavedListing(f.project);
    assert.equal(fs.existsSync(savedFile(f)), false);
    writeFile(savedFile(f), '{ not json');
    forgetSavedListing(f.project);
    assert.equal(fs.readFileSync(savedFile(f), 'utf8'), '{ not json');
  } finally { f.restore(); }
});

// DH-1579: an older release's ignore file may lack the saved listing; the save is then skipped, so the checkout stays clean.
test('a project whose ignore file does not cover the saved listing gets no saved file and a clean status', () => {
  const f = fixture();
  try {
    writeFile(path.join(f.project, '.harness/.gitignore'), HARNESS_GITIGNORE.split('\n').filter((l) => !l.includes('engine-listings.json')).join('\n'));
    assert.deepEqual(idsOf(engineListings(f.project)), ['a-1', 'b-1']);
    const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all', '--', '.harness/engine-listings.json'], { cwd: f.project, encoding: 'utf8', windowsHide: true });
    assert.equal(status, '');
  } finally { f.restore(); }
});

// DH-2794: the engine writes every change of a run into archon.db or the log beside it, so while neither changed, a saved
// list of that home also answers a start's question about the task's other runs, and any change there reads the home live.
const put = (file, text, at = '2026-01-01T00:00:00Z') => { fs.writeFileSync(file, text); fs.utimesSync(file, new Date(at), new Date(at)); };
const answerA = (f, list, all = '') => writeFile(path.join(path.dirname(f.base), `runs-${A}${all}.json`), JSON.stringify(list));
const asked = (f, read) => { const before = f.calls(A); const rows = read(); return { rows, calls: f.calls(A) - before }; };
const start = (f) => otherEngineTaskRows(f.project, null);
const statusOf = (list) => list.find((r) => r.id === 'a-1')?.status;

for (const known of [true, false]) {
  test(`a start takes an unchanged older home that ${known ? 'knows' : 'no longer knows'} the project from the list hb brief saved`, () => {
    const f = fixture();
    try {
      put(path.join(f.base, 'archon.db'), 'data');
      const own = [...rows('a', 'completed', f.project), { ...rows('a', 'failed', f.project)[0], id: 'a-2' }];
      const unplaced = { ...rows('x', 'completed', path.join(f.base, 'gone'))[0], codebase_id: 'cb-x' };
      answerA(f, known ? { runs: own, total: 2 } : { runs: [], total: 0, scopeFallback: true });
      answerA(f, { runs: [...own, unplaced], total: 3 }, '-all');
      const live = asked(f, () => start(f));
      assert.equal(live.calls, 2);
      assert.deepEqual(live.rows.map((r) => [r.id, r.status, r.attributionUnknown]), [['a-1', 'completed', undefined], ['a-2', 'failed', undefined], ['x-1', 'completed', true]]);
      allRunsListing(f.project);
      assert.deepEqual(asked(f, () => start(f)), { rows: live.rows, calls: 0 });
    } finally { f.restore(); }
  });
}

test('a start asks an older home without a database file live, also after hb brief saved its list', () => {
  const f = fixture();
  try {
    assert.equal(asked(f, () => start(f)).calls, 2);
    allRunsListing(f.project);
    assert.equal(asked(f, () => start(f)).calls, 2);
  } finally { f.restore(); }
});

test('an empty log beside the database asks nothing, and a log that holds something asks only on Windows', () => {
  const f = fixture();
  try {
    const both = () => asked(f, () => [allRunsListing(f.project), start(f)]).calls;
    put(path.join(f.base, 'archon.db'), 'data');
    allRunsListing(f.project);
    put(path.join(f.base, 'archon.db-wal'), '');
    assert.equal(both(), 0);
    put(path.join(f.base, 'archon.db-wal'), 'log');
    allRunsListing(f.project);
    assert.equal(both(), process.platform === 'win32' ? 5 : 0);
  } finally { f.restore(); }
});

test('on Windows a log that holds something leaves a home without marks, so no saved list answers for it', () => {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'run-marks-'));
  try {
    const names = (platform) => runMarks(home, platform)?.map(([name]) => name);
    assert.deepEqual(names('win32'), []);
    put(path.join(home, 'archon.db'), 'data');
    put(path.join(home, 'archon.db-wal'), '');
    assert.deepEqual(names('win32'), ['archon.db']);
    put(path.join(home, 'archon.db-wal'), 'log');
    assert.equal(runMarks(home, 'win32'), null);
    assert.deepEqual(names('linux'), ['archon.db', 'archon.db-wal']);
  } finally { removeFolder(home); }
});

test('a run that goes on in an older home shows as running at once, whichever way its database or log changed', () => {
  const f = fixture();
  let open;
  try {
    const db = path.join(f.base, 'archon.db'), log = `${db}-wal`;
    const list = (status) => answerA(f, { runs: rows('a', status, f.project), total: 1 });
    const changes = [db, log].flatMap((file) => [
      [file, 'by size alone', () => put(file, 'longer')],
      [file, 'by a later time alone', () => put(file, 'data', '2026-01-02T00:00:00Z')],
      [file, 'by an earlier time alone', () => put(file, 'data', '2025-12-31T00:00:00Z')],
    ]);
    changes.push([log, 'by as many bytes written into the open log', () => fs.writeSync(open, 'more', 0)]);
    for (const [file, how, change] of changes) {
      const name = `${path.basename(file)} ${how}`;
      put(db, 'data');
      if (file === log) put(log, 'data');
      open ??= file === log ? fs.openSync(log, 'r+') : undefined;
      list('completed');
      assert.equal(statusOf(allRunsListing(f.project).runs), 'completed', name);
      list('running');
      change();
      assert.equal(statusOf(start(f)), 'running', `a start: ${name}`);
      assert.equal(statusOf(allRunsListing(f.project).runs), 'running', `hb brief: ${name}`);
    }
  } finally {
    if (open !== undefined) fs.closeSync(open);
    f.restore();
  }
});
