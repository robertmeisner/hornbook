// DH-1797: a lane check waits for a heavy-check slot once and keeps it from its changed tests (afterFix) through its
// whole suite. Fixture evidence only: the afterFix and full commands are stand-ins that log their step and the holder
// of slot 1 while they run, under a limit of one slot in a home of the test's own.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { ADMITTED_ENV, CUSTODY_ENV, lockDirectory } from '../components/backlog/lib/heavy-checks.mjs';
import { fixture } from './lane-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { sealRelease } from './release-fixture.mjs';

const HEAVY = pathToFileURL(path.resolve('components/backlog/lib/heavy-checks.mjs')).href;

// The holder of slot 1 as a stand-in sees it, or null when the slot is free. Each admission writes a new slot file.
const header = `import fs from 'node:fs';
import path from 'node:path';
import { acquireHeavyCheckSync, lockDirectory } from ${JSON.stringify(HEAVY)};
const holder = () => { try { const m = JSON.parse(fs.readFileSync(path.join(lockDirectory(process.env), 'slot-1.lock'), 'utf8')); return m.pid + ':' + m.at; } catch { return null; } };
const log = (entry) => fs.appendFileSync(process.env.SLOT_LOG, JSON.stringify(entry) + '\\n');
`;

// The lane of DH-1 and DH-2, prepared, under a limit of one slot. The afterFix stand-in fails with CHANGED_FAILS; with
// CHANGED_STARTED it writes that file and waits until a contender's waiter record appears in the slot folder.
function lane(name) {
  const p = fixture();
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  fs.writeFileSync(path.join(rel, 'changed.mjs'), `${header}
log({ step: 'changed', holder: holder() });
if (process.env.CHANGED_STARTED) {
  fs.writeFileSync(process.env.CHANGED_STARTED, '');
  const dir = lockDirectory(process.env), deadline = performance.now() + 60000;
  while (!fs.readdirSync(dir).some((f) => f.startsWith('wait-')) && performance.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
}
process.exit(process.env.CHANGED_FAILS ? 1 : 0);
`);
  fs.writeFileSync(path.join(rel, 'suite.mjs'), `${header}
log({ step: 'suite', holder: holder() });
`);
  const node = `"${process.execPath.replaceAll('\\', '/')}"`, cmd = (f) => `${node} "${path.join(rel, f).replaceAll('\\', '/')}"`;
  const full = { test: cmd('suite.mjs') };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: full, full, afterFix: { test: cmd('changed.mjs') } }));
  sealRelease(rel);
  const proc = path.join(p.root, 'empty-proc');
  fs.mkdirSync(proc, { recursive: true });
  const home = fs.mkdtempSync(path.join(TEST_TMP, `hb-slot-once-${name}-`));
  Object.assign(process.env, { HB_TEST_PROC_ROOT: proc, HB_HOME: home, HB_HEAVY_CHECKS: '1', SLOT_LOG: path.join(p.root, 'slot.jsonl'), HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '60000' });
  delete process.env[ADMITTED_ENV];
  delete process.env[CUSTODY_ENV];
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  return p;
}
const entries = () => fs.readFileSync(process.env.SLOT_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
// The lane's retained host-check records that carry a slot wait.
const waits = (p) => {
  const root = path.join(p.project, '.harness/integration/host-checks');
  return fs.readdirSync(root).flatMap((run) => fs.readdirSync(path.join(root, run)).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(root, run, f), 'utf8')))).filter((r) => r?.timing?.wait);
};

test('changed tests and whole suite share one admission', () => {
  const p = lane('share');
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const list = entries();
  assert.deepEqual(list.map((e) => e.step), ['changed', 'suite'], JSON.stringify(list));
  assert.ok(list[0].holder !== null, JSON.stringify(list));
  assert.equal(list[1].holder, list[0].holder, JSON.stringify(list));
  assert.equal(waits(p).length, 1, JSON.stringify(waits(p)));
});

test('a check that queues during the changed tests waits for the whole suite', async () => {
  const p = lane('contender');
  const started = path.join(p.root, 'changed-started');
  // The contender is unmarked; it queues once the changed tests run, and logs its admission.
  const script = path.join(p.root, 'contender.mjs');
  fs.writeFileSync(script, `${header}
while (!fs.existsSync(${JSON.stringify(started)})) await new Promise((r) => setTimeout(r, 25));
const slot = acquireHeavyCheckSync({ project: process.cwd(), run: 'contender', env: process.env, log: () => {} });
log({ step: 'contender', slot: slot.slot });
slot.releaseSync();
`);
  const env = { ...process.env };
  delete env[ADMITTED_ENV];
  delete env[CUSTODY_ENV];
  const contender = spawn(process.execPath, [script], { cwd: p.root, env, stdio: 'ignore', windowsHide: true });
  const exited = new Promise((resolve) => contender.on('exit', (code) => resolve(code)));
  process.env.CHANGED_STARTED = started;
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.CHANGED_STARTED; }
  assert.equal(await exited, 0);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const steps = entries().map((e) => e.step);
  assert.deepEqual(steps, ['changed', 'suite', 'contender'], steps.join(' '));
  assert.equal(entries().at(-1).slot, 1);
});

test('a failed changed tier gives the slot back', () => {
  const p = lane('failed');
  process.env.CHANGED_FAILS = '1';
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.CHANGED_FAILS; }
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.deepEqual(entries().map((e) => e.step), ['changed']);
  assert.equal(fs.existsSync(path.join(lockDirectory(process.env), 'slot-1.lock')), false);
});
