// DH-2690, issue 411: while hb lane check runs, hb lane status names each command that has started, with its result and
// time once it has ended or its time so far, and the check says each result on standard error at once. Each case runs
// laneCheck in a child process whose `test` command waits at a barrier file: no sleep, only waits on files, on the
// child's output and on its exit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { lanePrep, laneStatus } from '../src/lane.mjs';
import { statePath } from '../src/names.mjs';
import { fixture } from './lane-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';
const LANE = new URL('../src/lane.mjs', import.meta.url).href;
const WAIT_MS = 60000;
const ADDS = { 'DH-1': { 'test/dh-1.test.mjs': 'export {};\n' }, 'DH-2': { 'test/dh-2.test.mjs': 'export {};\n' } };

// Resolves once `ready` answers; `subscribe` calls back on each event that can make it so.
function until(what, ready, subscribe, exit) {
  return new Promise((resolve, reject) => {
    let stop = () => {};
    const end = (fn, value) => { clearTimeout(timer); stop(); fn(value); };
    const look = () => { if (ready()) end(resolve); };
    const timer = setTimeout(() => end(reject, new Error(`waited in vain for ${what}`)), WAIT_MS);
    stop = subscribe(look);
    exit.then((e) => end(reject, new Error(`the lane check ended before ${what}: ${JSON.stringify(e)}`)));
    look();
  });
}

// A lane check whose quick `lint` passes at once and whose `test` has started and is held; `fn` runs meanwhile. It gets
// `finish`, which lets the check end and answers its exit code and output.
async function held(opts, fn) {
  const p = fixture(opts);
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  const node = (name, code) => {
    fs.writeFileSync(path.join(rel, name), code);
    return `"${process.execPath}" "${path.join(rel, name)}"`.replaceAll('\\', '/');
  };
  const barrier = path.join(p.root, 'barrier'), started = path.join(barrier, 'started'), release = path.join(barrier, 'release');
  fs.mkdirSync(barrier);
  const full = { test: node('held.cjs', `const fs = require('fs');
const done = () => { if (fs.existsSync(${JSON.stringify(release)})) process.exit(0); };
fs.watch(${JSON.stringify(barrier)}, done);
setInterval(done, 250); // Watches can miss a change.
setTimeout(() => process.exit(9), 240000);
fs.writeFileSync(${JSON.stringify(started)}, '');
done();
`) };
  node('alone.cjs', "require('fs').writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: process.argv[2], status: 'passed' }]));\n");
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { lint: node('lint.cjs', '') }, full, singleTest: [process.execPath, path.join(rel, 'alone.cjs'), '{test}'] }));
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.ok(prep.ok, prep.lines.join('\n'));
  const code = `import { laneCheck } from ${JSON.stringify(LANE)};
const r = laneCheck(process.env.LANE_PROJECT);
console.log(r.lines.join('\\n'));
process.exitCode = r.ok ? 0 : 1;`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, LANE_PROJECT: p.project }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const run = { p, stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', (d) => { run.stdout += d; });
  child.stderr.setEncoding('utf8').on('data', (d) => { run.stderr += d; });
  const exit = new Promise((resolve) => child.once('close', (status) => resolve({ status, ...run, p: undefined })));
  run.says = (text) => until(`${JSON.stringify(text)} on standard error`, () => run.stderr.includes(text), (look) => { child.stderr.on('data', look); return () => child.stderr.off('data', look); }, exit);
  run.finish = () => { fs.writeFileSync(release, ''); return exit; };
  try {
    await until('the start of the held command', () => fs.existsSync(started), (look) => {
      const watcher = fs.watch(barrier, look), recheck = setInterval(look, 250); // Watches can miss a change.
      return () => { watcher.close(); clearInterval(recheck); };
    }, exit);
    await fn(run);
  } finally { await run.finish(); }
}

// The status lines of the running check's commands: those under the phase, before the lines of an earlier check.
const during = (status) => status.lines.slice(status.lines.findIndex((l) => l.startsWith('check phase: ')) + 1).filter((l) => l.startsWith('  '));

test('the status names the finished and the running command', () => held({}, async ({ p, finish }) => {
  const status = laneStatus(p.project), lines = during(status), text = status.lines.join('\n');
  assert.equal(lines.length, 2, text);
  assert.match(lines[0], /^ {2}quick tier lint: exit 0 in \d+ s\b/);
  assert.match(lines[1], /^ {2}test: running for \d+ s$/, 'nothing has landed, so no earlier time stands there');
  const [lint, held] = status.commands;
  assert.deepEqual([lint.name, lint.tier, lint.exitCode, typeof lint.durationMs], ['lint', 'quick', 0, 'number']);
  assert.deepEqual([held.name, held.tier, typeof held.elapsedMs, 'exitCode' in held, 'lastMs' in held], ['test', 'full', 'number', false, false]);
  const ended = await finish();
  assert.equal(ended.status, 0, ended.stdout + ended.stderr);
  const after = laneStatus(p.project);
  assert.equal(after.checks, 'passed');
  assert.equal('commands' in after, false);
  assert.doesNotMatch(after.lines.join('\n'), /running/);
  assert.deepEqual(during(after), after.checkLines.map((l) => `  ${l}`), 'the lines of the last check stand alone');
}));

test('the running command shows its time in the last landing', () => held({}, ({ p }) => {
  const record = (name, tier, durationMs, extra = {}) => ({ name, durationMs, exitCode: 0, timing: { tier }, ...extra });
  const closed = (id, day, outcome, records) => {
    const file = statePath(p.project, 'integration/lane', id, 'lane.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ id, outcome, closed: `2026-12-0${day}T00:00:00.000Z`, steps: [], result: { records } }));
  };
  closed('lane-older', 2, 'landed', [record('test', 'full', 26000)]);
  closed('lane-newest', 3, 'landed', [record('lint', 'full', 1000)]);
  // Neither a lane that did not land, nor another kind of check, nor a build's own run is a time of the last landing.
  closed('lane-dropped', 4, 'dropped', [record('test', 'full', 99000)]);
  closed('lane-changed', 5, 'landed', [record('test', 'afterFix', 98000)]);
  closed('lane-build', 6, 'landed', [record('test', 'full', 97000, { sourceRun: 'a-build' })]);
  const status = laneStatus(p.project), lines = during(status);
  assert.match(lines[1], /^ {2}test: running for \d+ s; 26 s in the last landing$/, status.lines.join('\n'));
  assert.doesNotMatch(lines[0], /last landing/);
  assert.equal(status.commands[1].lastMs, 26000);
}));

test('a foreground check says each result at once', () => held({}, async (run) => {
  await run.says('lint: exit 0 in ');
  assert.equal(run.stdout, '', 'standard output still waits for the end');
  assert.doesNotMatch(run.stderr, /\btest: exit/);
  const ended = await run.finish();
  assert.equal(ended.stderr.split('\n').filter((l) => /\blint: exit 0 in /.test(l)).length, 1, ended.stderr);
  assert.match(ended.stderr, /\btest: exit 0 in /);
  assert.match(ended.stdout, /^quick tier lint: exit 0 in /m);
}));

test('the test files the batch changed are one entry', () => held({ adds: ADDS }, ({ p }) => {
  const status = laneStatus(p.project), lines = during(status);
  assert.equal(lines.length, 3, status.lines.join('\n'));
  assert.match(lines[0], /^ {2}own test files: exit 0 in \d+ s$/);
  assert.deepEqual([status.commands[0].tier, status.commands[0].exitCode], ['own', 0]);
}));

test('a record of an older release shows the status without command lines', () => {
  const p = fixture();
  assert.ok(lanePrep(p.project, ['DH-1', 'DH-2']).ok);
  const file = statePath(p.project, 'integration/lane/current.json'), lane = JSON.parse(fs.readFileSync(file, 'utf8'));
  const at = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify({ ...lane, checking: { head: lane.steps.at(-1).merge, pid: process.ppid, identity: null, at, timing: { setupAt: at, queuedAt: at, runningAt: at } } }));
  const status = laneStatus(p.project);
  assert.equal(status.checks, 'checking', status.lines.join('\n'));
  assert.deepEqual(during(status), []);
  assert.equal('commands' in status, false);
});
