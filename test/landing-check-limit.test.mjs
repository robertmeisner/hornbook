// DH-2693: a check that hangs before a landing is ended at the check limit (checkLimitSeconds), with everything it
// started, and counts as failed. Fixture evidence only: the check is a stand-in that would end by itself with exit 0
// after 20 s, so without the limit the lane passes and the integration merges the task. No case ends a process itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { ADMITTED_ENV, CUSTODY_ENV, lockDirectory } from '../components/backlog/lib/heavy-checks.mjs';
import { laneCheck, lanePrep, laneState } from '../src/lane.mjs';
import { rerunAlone } from '../src/rerun-alone.mjs';
import { fixedFile } from './backlog-helpers.mjs';
import { fixture as integrateFixture, integrate, journal, journalFiles, originMain, refusal, useArchon } from './integrate-helpers.mjs';
import { fixture } from './lane-fixture.mjs';
import { startTimeOf } from './started-pid.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { sealRelease } from './release-fixture.mjs';

const LIMIT = 3, HANG_MS = 20000;
const HELPER = pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href;
delete process.env[ADMITTED_ENV];
delete process.env[CUSTODY_ENV];
const slashes = (file) => file.replaceAll('\\', '/');

// A lane whose release runs `source(ready)` as its check, with the limit started by the ready file that source writes.
function limited(ids, source) {
  const p = fixture();
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  const script = path.join(rel, 'hang.cjs'), ready = path.join(p.root, 'ready');
  fs.writeFileSync(script, source(ready, p));
  const full = { test: `"${slashes(process.execPath)}" "${slashes(script)}"` };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ full, singleTest: [process.execPath, script, '{test}'] }));
  fs.writeFileSync(path.join(shared, 'check-limit.json'), JSON.stringify({ seconds: LIMIT }));
  sealRelease(rel);
  const proc = path.join(p.root, 'empty-proc');
  fs.mkdirSync(proc);
  Object.assign(process.env, { HB_TEST_PROC_ROOT: proc, HB_HOME: fs.mkdtempSync(path.join(TEST_TMP, 'hb-check-limit-')), HB_HEAVY_CHECKS: '1' });
  const check = () => {
    const prep = lanePrep(p.project, ids);
    assert.equal(prep.ok, true, prep.lines.join('\n'));
    process.env.HB_TEST_READY_FILE = ready;
    try { return laneCheck(p.project); } finally { delete process.env.HB_TEST_READY_FILE; }
  };
  return { ...p, shared, check };
}
// The closing line and the lane's next step both say that the time ran out, where to read on and what helps.
function saysTimeLimit(p, checked, output) {
  for (const text of [checked.lines.at(-1), laneState(p.project).next]) {
    for (const part of ['checkLimitSeconds', `${LIMIT} s`, output, 'hb apply', 'hb lane check']) assert.ok(text.includes(part), `${part}: ${text}`);
    assert.doesNotMatch(text, /first half/);
  }
}

test('a lane check that hangs is ended at the check limit, with everything it started', async () => {
  const pids = fs.mkdtempSync(path.join(TEST_TMP, 'pids-'));
  const roles = ['check', 'child'], [checkFile, childFile] = roles.map((role) => path.join(pids, `${role}.json`));
  // Each process records its own number and start time, so a number that another program gets later is not taken for it.
  const recordSelf = (file) => `import(${JSON.stringify(HELPER)}).then(({ startTimeOf }) => require('fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) })))`;
  // The child outlives the limit and the wait below together, so it is gone in time only when hb ended it.
  const markers = ['LANE_CHECK_COUNTER', ADMITTED_ENV, 'HB_HEAVY_WORKERS', CUSTODY_ENV, 'HB_TEST_RESULTS'];
  const child = `require('fs').writeFileSync(${JSON.stringify(childFile + '.flags')}, JSON.stringify(${JSON.stringify(markers)}.map(k => Object.hasOwn(process.env, k))));
${recordSelf(childFile)}; setTimeout(() => {}, ${HANG_MS * 3});`;
  // Called with a file it is the solo run of that file, which passes. The ready file starts the limit once both records
  // exist, and the check's own end counts from there.
  const p = limited(['DH-1', 'DH-2'], (ready) => `const fs = require('fs'), id = 'app.mjs';
const report = (status) => fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status }]));
if (process.argv[2]) { report('passed'); process.exit(0); }
require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore', windowsHide: true });
console.log('the check printed this before it hung');
report('failed');
${recordSelf(checkFile)};
const recorded = setInterval(() => {
  if (!${JSON.stringify([checkFile, childFile])}.every((file) => fs.existsSync(file))) return;
  clearInterval(recorded);
  fs.writeFileSync(${JSON.stringify(ready)}, '');
  setTimeout(() => process.exit(0), ${HANG_MS});
}, 20);
`);
  fs.writeFileSync(path.join(p.shared, 'host-check-omit-env.json'), JSON.stringify({ test: ['LANE_CHECK_COUNTER'] }));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  const checked = p.check();
  const text = checked.lines.join('\n'), [record] = checked.checks;
  assert.equal(checked.ok, false, text);
  assert.ok(checked.lines.some((l) => l.startsWith(`test: timed out after ${LIMIT} s; output `)), text);
  assert.equal(record.timedOut, true, JSON.stringify(record));
  assert.ok(Number.isInteger(record.exitCode) && record.exitCode !== 0, JSON.stringify(record));
  const started = [checkFile, childFile].map((file, i) => ({ role: roles[i], ...JSON.parse(fs.readFileSync(file, 'utf8')) }));
  for (const own of started) assert.equal(typeof own.startTime, 'string', `the ${own.role} recorded its start time: ${JSON.stringify(own)}`);
  // The last answer of the wait is the one asserted: on Windows each look starts a PowerShell, which may get a freed number.
  const running = () => started.filter((own) => startTimeOf(own.pid) === own.startTime);
  let left = running();
  for (const end = performance.now() + 10000; left.length && performance.now() < end; left = running()) await delay(50);
  assert.deepEqual(left, [], 'hb ended every process of the check');
  assert.equal(fs.existsSync(path.join(lockDirectory(process.env), 'slot-1.lock')), false);
  // The log keeps the check's own output and names the setting, and no path: a lane looks for its suspects in the paths of a failing log.
  const log = fs.readFileSync(path.join(p.project, record.output), 'utf8');
  assert.match(log, /the check printed this before it hung/);
  assert.match(log, /checkLimitSeconds/);
  assert.doesNotMatch(log, /hang\.cjs/);
  saysTimeLimit(p, checked, record.output);
  assert.deepEqual(JSON.parse(fs.readFileSync(childFile + '.flags')), [false, true, true, process.platform === 'linux', true]);
  const results = path.join(p.project, path.dirname(record.output), record.timing.results);
  assert.deepEqual(JSON.parse(fs.readFileSync(results)), [{ id: 'app.mjs', status: 'failed' }]);
});

// DH-3142: a file that failed in the check and again alone stays named when the check hangs later. Linux only: elsewhere
// no file runs alone while the check runs.
test('a check that hangs after a confirmed failure says both the time limit and the file', { skip: process.platform !== 'linux' && 'live lane monitoring requires Linux' }, () => {
  const p = limited(['DH-1', 'DH-2'], (ready, { root }) => `const fs = require('fs'), path = require('path');
const list = process.env.HB_TEST_RESULTS, retried = ${JSON.stringify(path.join(root, 'retried'))}, report = (file) => fs.writeFileSync(file, JSON.stringify([{ id: 'app.mjs', status: 'failed' }]));
if (process.argv[2]) { report(list); fs.writeFileSync(retried, ''); process.exit(1); }
report(list + '.live');
setInterval(() => {
  if (fs.existsSync(retried) && !fs.readdirSync(path.dirname(list)).some((name) => name.endsWith('.json.log'))) fs.writeFileSync(${JSON.stringify(ready)}, '');
}, 20);
setTimeout(() => process.exit(0), ${HANG_MS});
`);
  const checked = p.check(), text = checked.lines.join('\n'), [record] = checked.checks;
  assert.equal(checked.ok, false, text);
  assert.ok(checked.lines.some((l) => l.startsWith(`test: timed out after ${LIMIT} s; output `)), text);
  assert.deepEqual(record.broken?.files.map((x) => x.file), ['app.mjs'], text);
  assert.ok(checked.lines.some((l) => l.startsWith(`failed test file: app.mjs (output ${record.broken.files[0].output}`)), text);
  // The guilty task is not searched for after a time limit, and the next step says that running again alone does not help.
  assert.deepEqual([checked.suspects, checked.bisect], [[], undefined], text);
  saysTimeLimit(p, checked, record.output);
  assert.match(laneState(p.project).next, /app\.mjs fails alone too/);
  const skipped = checked.lines.filter((l) => l.startsWith('bisect not run:'));
  assert.equal(skipped.length, 1, text);
  assert.match(skipped[0], /app\.mjs: the check was ended at its time limit/);
});

// DH-2852: a runner that prints every file it starts names each task's files, which says nothing about why it hung.
test('a hanging check that printed every file name accuses no task', () => {
  const p = limited(['DH-1', 'DH-2'], (ready) => `console.log(require('child_process').execFileSync('git', ['ls-files'], { encoding: 'utf8', windowsHide: true }));
require('fs').writeFileSync(${JSON.stringify(ready)}, '');
setTimeout(() => process.exit(0), ${HANG_MS});
`);
  const checked = p.check(), text = checked.lines.join('\n');
  assert.match(fs.readFileSync(path.join(p.project, checked.checks[0].output), 'utf8'), /DH-1\.txt[^]*DH-2\.txt/);
  assert.deepEqual(checked.suspects, [], text);
  assert.deepEqual(checked.lines.filter((l) => l.startsWith('repair:')), []);
  saysTimeLimit(p, checked, checked.checks[0].output);
});

test('a check setup that hangs says so too, and a one-task lane names no split', () => {
  const p = limited(['DH-1'], () => '');
  fs.writeFileSync(path.join(p.shared, 'check-setup.json'), JSON.stringify([process.execPath, '-e', `setTimeout(() => {}, ${HANG_MS})`]));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  const checked = p.check();
  assert.deepEqual([checked.ok, checked.checks, checked.suspects], [false, [], []], checked.lines.join('\n'));
  saysTimeLimit(p, checked, checked.lines.find((l) => l.startsWith('setup: ')).match(/output (\S+)/)[1]);
  assert.match(checked.lines.at(-1), /check setup/);
  assert.doesNotMatch(checked.lines.at(-1), /hb lane split/);
});

test('a timed-out check is not recovered by a rerun alone', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'timed-out-alone-'));
  const results = path.join(dir, 'results.json'), ran = path.join(dir, 'ran'), single = path.join(dir, 'single.cjs');
  fs.writeFileSync(results, JSON.stringify([{ id: 'test/a.test.mjs', status: 'failed' }]));
  fs.writeFileSync(single, `const fs = require('fs');
fs.writeFileSync(${JSON.stringify(ran)}, '');
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: process.argv[2], status: 'passed' }]));
`);
  const keepOutput = () => ({ output: 'kept.log' });
  const rerun = (more) => rerunAlone(dir, 'run', { exitCode: 1, timedOut: true }, { results, singleTest: [process.execPath, single, '{test}'], cwd: dir, execution: { limitSeconds: 60 }, notes: [], log: '', keepOutput, ...more });
  const out = rerun();
  assert.deepEqual([out.exitCode, out.timedOut, out.loadSensitive, fs.existsSync(ran)], [1, true, undefined, false]);
  // What a watched lane check ran alone before the limit stays on the record and in the notes, and names no broken file.
  const notes = [];
  const watched = rerun({ notes, progress: { retries: [['test/a.test.mjs', { passed: true, durationMs: 10, output: 'early.log' }]], cleanupConfirmed: true } });
  assert.deepEqual([watched.exitCode, watched.failedAlone, watched.reruns.map((r) => r.outcome), notes.length, fs.existsSync(ran)], [1, undefined, ['passed'], 1, false]);
});

test('a single landing is refused at the check limit', async () => {
  const hang = fixedFile('hang-check.cjs', `setTimeout(() => process.exit(0), ${HANG_MS});\n`);
  const p = integrateFixture({ hostCheck: `node "${slashes(hang)}"`, checkLimit: LIMIT });
  useArchon(p);
  process.env.HB_HEAVY_CHECKS = '0';
  const before = originMain(p);
  assert.equal(await refusal(integrate(p)).catch(() => 'no refusal: the task was merged'), 'check-failed');
  const j = journal(p, journalFiles(p)[0].replace('.json', ''));
  assert.match(j.refusal.message, new RegExp(`^check test timed out after ${LIMIT} s( at load [\\d.]+)?$`));
  assert.equal(j.hostChecks[0].timedOut, true);
  assert.equal(originMain(p), before);
});
