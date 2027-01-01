// DH-2558: with two or more own test files hb lane check runs them side by side, at most four at once, and confirms a
// failed one alone before it stops the landing. test/lane-own-tests.test.mjs keeps the single-file behaviour. The lane is
// the fixture's DH-1 and DH-2; the quick, afterFix, full and singleTest commands are fakes. The fake singleTest logs its
// start and end to one file, so the log's order shows what ran beside what, and its MODES entry says how a file behaves.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { ownTestShare } from '../src/own-tests.mjs';
import { ADMITTED_ENV, CUSTODY_ENV, heavyWorkers, WORKERS_ENV } from '../components/backlog/lib/heavy-checks.mjs';
import { checksRun, fixture } from './lane-fixture.mjs';
import { listenOn, socketAddress } from './socket-address.mjs';
import { stillRuns } from './started-pid.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { sealRelease } from './release-fixture.mjs';

// Without a slot no worker budget applies, so the peak does not depend on this computer's cores.
process.env.HB_HEAVY_CHECKS = '0';
// The tasks add only the files below, so the fixture's full check passes on its knob.
process.env.FAKE_CHECK_PASS = '1';
const adds = (...lists) => ({ adds: Object.fromEntries(lists.map((names, i) => [`DH-${i + 1}`, Object.fromEntries(names.map((n) => [`test/${n}.test.mjs`, 'export {};\n']))])) });
const file = (name) => `test/${name}.test.mjs`;
const SIX = adds(['a', 'b', 'c'], ['d', 'e', 'f']), FOUR = adds(['a', 'b'], ['c', 'd']);

const FAKE = (p, modes, socket) => `const fs = require('fs'), path = require('path');
const log = ${JSON.stringify(path.join(p.root, 'own.jsonl'))}, id = process.argv[2];
const entries = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\\n').slice(0, -1).map((l) => JSON.parse(l)) : [];
// moment() of started-pid.mjs, for a file that runs without imports.
const now = () => process.platform === 'linux' ? require('os').uptime() * 1000 : Date.now();
const say = (at, more) => fs.appendFileSync(log, JSON.stringify({ id, at, ms: now(), ...more }) + '\\n');
const earlier = entries().some((e) => e.id === id);
const mode = (${JSON.stringify(modes)})[path.basename(id, '.test.mjs')] ?? 'pass';
// whole: the checkout holds every task's files, so this run is not one of the bisect's.
say('start', { pid: process.pid, whole: fs.existsSync('test/d.test.mjs'), workers: process.env.${WORKERS_ENV} ?? null, admitted: process.env.${ADMITTED_ENV} ?? null });
function end(status) {
  fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status }]));
  if (status === 'failed') console.log('not ok 1 - ' + id);
  say('end');
  process.exit(status === 'failed' ? 1 : 0);
}
// Runs then() once the log holds what is waited for; ends with no result, naming the wait, when it never comes.
function when(what, ready, then) {
  const deadline = setTimeout(() => { console.log('never came: ' + what); say('end'); process.exit(2); }, 60000);
  const recheck = setInterval(look, 250);
  let done = false;
  function look() {
    if (done || !ready()) return;
    done = true;
    clearTimeout(deadline);
    clearInterval(recheck);
    then();
  }
  look();
}
// A held file and a process left behind outlast the three waits of 60 s the stopped landing makes, so neither ends by itself first.
const hold = () => setTimeout(() => process.exit(3), 240000);
if (mode === 'pass') end('passed');
else if (mode === 'four') when('four files started', () => entries().filter((e) => e.at === 'start').length >= 4, () => end('passed'));
else if (mode === 'broken') end('failed');
else if (mode === 'flaky') end(earlier ? 'passed' : 'failed');
else if (mode === 'socket') { require('net').connect(${JSON.stringify(socket)}).on('error', () => {}); hold(); }
// Its time limit starts once the other three have ended. By the time the ready file goes, that limit runs, and the later
// checks do not find the file, so the short limit reaches this file alone.
else if (mode === 'late') {
  hold();
  when('the other files ended', () => entries().filter((e) => e.at === 'end').length >= 3, () => {
    const ready = process.env.HB_TEST_READY_FILE;
    fs.writeFileSync(ready, '');
    setTimeout(() => fs.rmSync(ready), 1000);
  });
}
else if (mode === 'leaves') {
  const left = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 240000)'], { stdio: 'ignore', windowsHide: true });
  left.unref();
  say('left', { pid: left.pid });
  end('passed');
}
else if (mode === 'unended') { fs.writeFileSync(process.env.HB_TEST_RESULTS + '.running', 'a process it started is not known to have ended'); end('passed'); }
`;

// A lane whose own test files behave as modes says ({ a: 'broken' }); a file it does not name passes.
function lane(opts, modes = {}, socket = '') {
  const p = fixture(opts);
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  const node = (f) => `"${process.execPath.replaceAll('\\', '/')}" "${f.replaceAll('\\', '/')}"`;
  const counter = (name) => {
    fs.writeFileSync(path.join(rel, `${name}.cjs`), `require('fs').appendFileSync(${JSON.stringify(path.join(p.root, `${name}.count`))}, 'x');\n`);
    return node(path.join(rel, `${name}.cjs`));
  };
  fs.writeFileSync(path.join(rel, 'alone.cjs'), FAKE(p, modes, socket));
  const full = JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'), 'utf8'));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({
    quick: { test: counter('quick') }, full, afterFix: { test: counter('afterfix') }, singleTest: [process.execPath, path.join(rel, 'alone.cjs'), '{test}'],
  }));
  sealRelease(rel);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  return p;
}
const log = (p) => fs.readFileSync(path.join(p.root, 'own.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const starts = (p) => log(p).filter((e) => e.at === 'start');
const later = (p) => ['quick', 'afterfix'].map((n) => (fs.existsSync(path.join(p.root, `${n}.count`)) ? 1 : 0)).concat(checksRun(p));
const verdicts = (checked) => checked.lines.map((l) => l.match(/^own test file (\S+) \((\S+)\): (\w+), /)).filter(Boolean).map((m) => m.slice(1).join(' '));
// Whether the process of a log entry still runs; it ran when the entry was written.
const runs = ({ pid, ms }) => stillRuns(pid, ms);
// Runs the check with these environment variables set (undefined: removed), then restores them.
function checkWith(p, env) {
  const keep = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const set = (values) => { for (const [k, v] of Object.entries(values)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
  set(env);
  try { return laneCheck(p.project); } finally { set(keep); }
}

test('own test files run side by side, at most four at once', () => {
  const p = lane(SIX, { a: 'four', b: 'four', c: 'four', d: 'four' });
  const checked = checkWith(p, { [WORKERS_ENV]: '7' });
  const text = checked.lines.join('\n');
  let now = 0, peak = 0;
  for (const e of log(p)) { now += e.at === 'start' ? 1 : -1; peak = Math.max(peak, now); }
  assert.equal(peak, 4, text);
  assert.deepEqual(verdicts(checked), ['a DH-1', 'b DH-1', 'c DH-1', 'd DH-2', 'e DH-2', 'f DH-2'].map((x) => `${file(x[0])} ${x.slice(2)} passed`), text);
  assert.equal(checked.ok, true, text);
  assert.equal(checked.lines.filter((l) => /^own test files: 6 in \d+ s, up to 4 at once$/.test(l)).length, 1, text);
  // No slot, so no budget: each file finds the variable as the landing was given it.
  assert.deepEqual(starts(p).map((e) => e.workers), Array(6).fill('7'));
});

test('one broken file among four is confirmed alone and named', () => {
  const p = lane(FOUR, { a: 'broken' });
  const checked = laneCheck(p.project);
  const text = checked.lines.join('\n'), events = log(p);
  // Each file once, then the broken one twice more with nothing beside it: the confirmation, then the bisect at DH-1's merge.
  assert.deepEqual(starts(p).slice(0, 4).map((e) => e.id).sort(), ['a', 'b', 'c', 'd'].map(file), text);
  assert.deepEqual(events.slice(8).map((e) => [e.id, e.at]), [[file('a'), 'start'], [file('a'), 'end'], [file('a'), 'start'], [file('a'), 'end']], text);
  assert.deepEqual(starts(p).slice(4).map((e) => e.whole), [true, false], text);
  assert.equal(checked.ok, false, text);
  assert.deepEqual(checked.suspects, ['DH-1'], text);
  assert.deepEqual(later(p), [0, 0, 0], text);
  assert.deepEqual(checked.checks.map((r) => [r.name, r.timing.tier, r.exitCode, r.command.at(-1)]), [['own tests', 'own', 1, file('a')]]);
  assert.ok(checked.lines.some((l) => l.startsWith(`own test file ${file('a')} (DH-1) again alone: failed, exit 1 `)), text);
  assert.ok(checked.lines.includes(`the own test file ${file('a')} failed, so the quick tier, the changed tier and the whole suite did not run`), text);
});

test('a file that fails beside others and passes alone lets the landing go on', () => {
  const p = lane(FOUR, { b: 'flaky' });
  const checked = laneCheck(p.project);
  const text = checked.lines.join('\n');
  assert.equal(checked.ok, true, text);
  assert.equal(starts(p).filter((e) => e.id === file('b')).length, 2, text);
  assert.ok(checked.lines.some((l) => l.startsWith(`own test file ${file('b')} (DH-1): failed, exit 1 `)), text);
  assert.ok(checked.lines.some((l) => l.startsWith(`own test file ${file('b')} (DH-1) again alone: passed, exit 0 `)), text);
  assert.deepEqual(later(p), [1, 1, 1], text);
});

test('a stopped landing ends its own test files', async (t) => {
  // Each held file keeps one connection open, and its close is the end of that process, however it ended.
  const address = socketAddress(TEST_TMP, 'own');
  const server = await listenOn(net.createServer(), address);
  t.after(() => server.close());
  const p = lane(FOUR, { a: 'socket', b: 'socket' }, address);
  t.after(() => { for (const e of starts(p)) if (runs(e)) { try { process.kill(e.pid, 'SIGKILL'); } catch { /* it ended since the question */ } } });
  const within = (what, promise) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`never came: ${what}`)), 60000); })]).finally(() => clearTimeout(timer));
  };
  const ended = [];
  const two = new Promise((resolve) => server.on('connection', (c) => {
    c.on('error', () => {});
    ended.push(new Promise((done) => c.once('close', done)));
    c.resume();
    if (ended.length === 2) resolve();
  }));
  const script = `import { laneCheck } from ${JSON.stringify(pathToFileURL(path.resolve('src/lane.mjs')).href)}; laneCheck(process.argv[1]);`;
  const check = spawn(process.execPath, ['--input-type=module', '-e', script, p.project], { stdio: 'ignore', windowsHide: true });
  t.after(() => check.kill('SIGKILL'));
  const exited = new Promise((resolve) => check.once('exit', resolve));
  await within('two own test files running at once', two);
  check.kill('SIGTERM');
  await within('the end of the stopped check', exited);
  await within('the end of both test files', Promise.all(ended));
});

test('a file at its time limit is unknown, nothing it or another file started is left, and the landing goes on', () => {
  const p = lane(FOUR, { a: 'late', b: 'leaves' });
  // The limit holds for the lane's later checks too (DH-2693), but without the ready file it starts only after a minute.
  fs.writeFileSync(path.join(p.project, '.harness/releases/test/archon/hornbook/.shared/check-limit.json'), JSON.stringify({ seconds: 10 }));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  const checked = checkWith(p, { HB_TEST_READY_FILE: path.join(p.root, 'ready') });
  const text = checked.lines.join('\n');
  assert.ok(checked.lines.some((l) => l.startsWith(`own test file ${file('a')} (DH-1): unknown, exit none `)), text);
  assert.equal(starts(p).length, 4, text);
  assert.deepEqual([starts(p).find((e) => e.id === file('a')), log(p).find((e) => e.at === 'left')].map(runs), [false, false], text);
  assert.equal(checked.ok, true, text);
  assert.deepEqual(later(p), [1, 1, 1], text);
});

test('a file whose processes are not known to have ended stops the landing and keeps the worktree', () => {
  const p = lane(FOUR, { c: 'unended' });
  const checked = laneCheck(p.project);
  const text = checked.lines.join('\n');
  assert.equal(checked.ok, false, text);
  assert.deepEqual(later(p), [0, 0, 0], text);
  assert.ok(checked.lines.some((l) => l.startsWith(`own test files: the end of the processes ${file('c')} started is unconfirmed`)), text);
  assert.ok(fs.existsSync(text.match(/cleanup unconfirmed; worktree retained at (.+)/)?.[1] ?? ''), text);
});

test('the worker budget is shared out over the files that run at once', () => {
  assert.deepEqual([ownTestShare(12, 6), ownTestShare(2, 6), ownTestShare(1, 6), ownTestShare(12, 2), ownTestShare(null, 6)], [
    { together: 4, workers: 3 }, { together: 2, workers: 1 }, { together: 1, workers: 1 }, { together: 2, workers: 6 }, { together: 4, workers: null },
  ]);
});

test('each file is told its share of the held slot\'s workers', () => {
  const p = lane(FOUR);
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-own-share-')), proc = path.join(p.root, 'empty-proc');
  fs.mkdirSync(proc);
  const checked = checkWith(p, { HB_TEST_PROC_ROOT: proc, HB_HOME: home, HB_HEAVY_CHECKS: '1', [ADMITTED_ENV]: undefined, [CUSTODY_ENV]: undefined });
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const budget = heavyWorkers({ cores: os.availableParallelism(), limit: 1, taken: 1 });
  const share = String(ownTestShare(budget, 4).workers);
  assert.deepEqual(starts(p).map((e) => [e.admitted, e.workers]), Array(4).fill(['1', share]));
});
