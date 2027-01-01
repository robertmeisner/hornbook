// DH-1895: hb lane check first runs each test file the lane's own tasks added or changed, alone through the release's
// singleTest, before the quick tier, the changed tier and the whole suite; a file its own results list marks failed stops
// the check there. Fixture evidence only: DH-2 adds test/dh-2.test.mjs, DH-1 adds a helper and a snapshot that are not
// test files; the quick, afterFix, full and singleTest commands are fakes that count their runs. The fake singleTest
// passes (OWN_MODE unset), fails where the file exists (OWN_MODE=fail) or exits 2 without a results list (OWN_MODE=none).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';
import { ADMITTED_ENV, CUSTODY_ENV } from '../components/backlog/lib/heavy-checks.mjs';
import { COORD, fixture, checksRun } from './lane-fixture.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { sealRelease } from './release-fixture.mjs';

// Every case but the slot case runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';
// The tasks add only the files below, so the fixture's full check passes on its knob.
process.env.FAKE_CHECK_PASS = '1';
const FILE = 'test/dh-2.test.mjs';
const ADDS = { 'DH-1': { 'test/dh-1-helper.mjs': 'export {};\n', 'test/dh-1.test.mjs.snap': 'x\n' }, 'DH-2': { [FILE]: 'export {};\n' } };

const node = (file) => `"${process.execPath.replaceAll('\\', '/')}" "${file.replaceAll('\\', '/')}"`;

// The lane of DH-1 and DH-2 on a release whose check-tiers.json names counting quick and afterFix commands and singleTest.
function lane(opts = { adds: ADDS }) {
  const p = fixture(opts);
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  const counter = (name) => {
    fs.writeFileSync(path.join(rel, `${name}.cjs`), `require('fs').appendFileSync(${JSON.stringify(path.join(p.root, `${name}.count`))}, 'x');\n`);
    return node(path.join(rel, `${name}.cjs`));
  };
  fs.writeFileSync(path.join(rel, 'alone.cjs'), `const fs = require('fs');
const id = process.argv[2], mode = process.env.OWN_MODE || 'pass';
fs.appendFileSync(${JSON.stringify(path.join(p.root, 'own.jsonl'))}, JSON.stringify({ id, admitted: process.env.${ADMITTED_ENV} ?? null }) + '\\n');
if (mode === 'none') process.exit(2);
const fail = mode === 'fail' && fs.existsSync(id);
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status: fail ? 'failed' : 'passed' }]));
if (fail) console.log('not ok 1 - ' + id);
process.exit(fail ? 1 : 0);
`);
  const full = JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'), 'utf8'));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({
    quick: { test: counter('quick') }, full, afterFix: { test: counter('afterfix') }, singleTest: [process.execPath, path.join(rel, 'alone.cjs'), '{test}'],
  }));
  sealRelease(rel);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  return p;
}
const runs = (p, name) => (fs.existsSync(path.join(p.root, `${name}.count`)) ? fs.readFileSync(path.join(p.root, `${name}.count`), 'utf8').length : 0);
const own = (p) => (fs.existsSync(path.join(p.root, 'own.jsonl')) ? fs.readFileSync(path.join(p.root, 'own.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const records = (p) => JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8')).result.records;
const checkWith = (p, mode) => {
  process.env.OWN_MODE = mode;
  try { return laneCheck(p.project); } finally { delete process.env.OWN_MODE; }
};

test('a failing own test file stops the lane check first', () => {
  const p = lane();
  const checked = checkWith(p, 'fail');
  const text = checked.lines.join('\n');
  assert.equal(checked.ok, false, text);
  assert.deepEqual([runs(p, 'quick'), runs(p, 'afterfix'), checksRun(p)], [0, 0, 0]);
  assert.ok(checked.lines.some((l) => l.startsWith(`own test file ${FILE} (DH-2): failed, exit 1 `)), text);
  assert.ok(checked.lines.includes(`the own test file ${FILE} failed, so the quick tier, the changed tier and the whole suite did not run`), text);
  // The bisect runs the file only where it exists: at DH-2's merge, which it names.
  assert.deepEqual(checked.suspects, ['DH-2'], text);
  assert.deepEqual(records(p).map((r) => [r.name, r.timing.tier, r.exitCode, r.command.at(-1)]), [['own tests', 'own', 1, FILE]]);
});

test('a failed own test file blocks land', () => {
  const p = lane();
  checkWith(p, 'fail');
  assert.throws(() => laneLand(p.project, { actor: COORD }), /the checks did not pass/);
});

test('passing own test files run once each and the check goes on', () => {
  const p = lane();
  const checked = laneCheck(p.project);
  const text = checked.lines.join('\n');
  assert.equal(checked.ok, true, text);
  // The helper and the snapshot DH-1 added are not test files, so only DH-2's file runs.
  assert.deepEqual(own(p).map((e) => e.id), [FILE]);
  assert.deepEqual([own(p).length, runs(p, 'quick'), runs(p, 'afterfix'), checksRun(p)], [1, 1, 1, 1]);
  assert.ok(checked.lines.some((l) => l.startsWith(`own test file ${FILE} (DH-2): passed, exit 0 `)), text);
  assert.deepEqual(records(p).map((r) => [r.name, r.timing.tier, r.exitCode]), [['test', 'full', 0]]);
});

test('an own test file with no results entry is unknown and the check goes on', () => {
  const p = lane();
  const checked = checkWith(p, 'none');
  const text = checked.lines.join('\n');
  assert.equal(checked.ok, true, text);
  assert.ok(checked.lines.some((l) => l.startsWith(`own test file ${FILE} (DH-2): unknown, exit 2 `)), text);
  assert.deepEqual([runs(p, 'quick'), runs(p, 'afterfix'), checksRun(p)], [1, 1, 1]);
});

test('the own test file runs under the lane\'s slot', () => {
  const p = lane();
  const proc = path.join(p.root, 'empty-proc'), home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-own-slot-'));
  fs.mkdirSync(proc, { recursive: true });
  const keep = Object.fromEntries(['HB_TEST_PROC_ROOT', 'HB_HOME', 'HB_HEAVY_CHECKS', ADMITTED_ENV, CUSTODY_ENV].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { HB_TEST_PROC_ROOT: proc, HB_HOME: home, HB_HEAVY_CHECKS: '1' });
  delete process.env[ADMITTED_ENV];
  delete process.env[CUSTODY_ENV];
  let checked;
  try { checked = laneCheck(p.project); } finally {
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    removeFolder(home);
  }
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.deepEqual(own(p).map((e) => [e.id, e.admitted]), [[FILE, '1']]);
});

// DH-2184: with no checkSetup the own test file may run with nothing set up, so its unknown and failed lines say so.
const HINT = 'hb guide checks#check-setup';
const withSetup = (p) => {
  fs.writeFileSync(path.join(p.project, '.harness/releases/test/archon/hornbook/.shared/check-setup.json'), JSON.stringify([process.execPath, '-e', '0']));
  sealRelease(path.join(p.project, '.harness/releases/test'));
};
// DH-2912: a project that only lists the Git LFS files its checks read has no check setup of its own.
const NEEDS_SCRIPT = '.archon/workflows/hornbook/.shared/lfs-needs.mjs';
const withListOnly = (p) => {
  fs.writeFileSync(path.join(p.project, '.harness/releases/test/archon/hornbook/.shared/check-setup.json'), JSON.stringify(['node', NEEDS_SCRIPT, 'setup']));
  sealRelease(path.join(p.project, '.harness/releases/test'));
};

test('an unknown own test file names the check setup only when the release sets none', () => {
  const p = lane();
  const line = (checked) => checked.lines.find((l) => l.startsWith(`own test file ${FILE} (DH-2): unknown, exit 2 `));
  const bare = line(checkWith(p, 'none'));
  assert.ok(bare.endsWith(`; it listed no results, so it may not have started for want of a check setup (${HINT})`), bare);
  withSetup(p);
  const set = line(checkWith(p, 'none'));
  assert.match(set, /; output \S+$/);
  assert.ok(!set.includes('Check setup'), set);
  const listed = lane({ base: { [NEEDS_SCRIPT]: '' }, adds: ADDS });
  withListOnly(listed);
  const list = line(checkWith(listed, 'none'));
  assert.ok(list.endsWith(`for want of a check setup (${HINT})`), list);
});

test('an own test file that already fails at the lane\'s base names the missing check setup', () => {
  const OLD = 'test/old.test.mjs';
  const bisectLine = `bisected: ${OLD} already fails alone at the lane's base`;
  for (const setup of [false, true, 'list only']) {
    const p = lane({ base: { [OLD]: 'export {};\n', [NEEDS_SCRIPT]: '' }, adds: { 'DH-2': { [OLD]: 'export const x = 1;\n' } } });
    if (setup) (setup === true ? withSetup : withListOnly)(p);
    const checked = checkWith(p, 'fail');
    const text = checked.lines.join('\n');
    assert.equal(checked.ok, false, text);
    assert.deepEqual(checked.suspects, [], text);
    const stop = checked.lines.indexOf(`the own test file ${OLD} failed, so the quick tier, the changed tier and the whole suite did not run`);
    assert.ok(stop >= 0, text);
    const bisected = checked.lines.find((l) => l.startsWith(bisectLine));
    const missing = `the lane ran ${OLD} with no check setup, so the failure can be a missing setup rather than the code (${HINT})`;
    if (setup === true) {
      assert.ok(bisected.endsWith('; the failure predates the lane, so no task of the lane is named'), text);
      assert.ok(!text.includes('Check setup'), text);
    } else {
      assert.equal(checked.lines[stop + 1], missing, text);
      assert.ok(bisected.endsWith(`; the failure predates the lane, so no task of the lane is named; ${missing}`), text);
    }
  }
});
