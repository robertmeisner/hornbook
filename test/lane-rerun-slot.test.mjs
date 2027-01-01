// DH-1666: a lane check's reruns alone and its bisect run under the heavy-check slot its suite held, so the lane check
// queues for a slot once. Fixture evidence only: the suite and singleTest are stand-ins that log the marker they were
// given and the holder of slot 1 while they run; singleTest takes a slot of its own when it runs unmarked, as
// test/run-suite.mjs does.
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
const FILE = 'app.mjs';

// The holder of slot 1 as a stand-in sees it, or null when the slot is free. Each admission writes a new slot file.
const holderJs = `const holder = () => { try { const m = JSON.parse(fs.readFileSync(path.join(lockDirectory(process.env), 'slot-1.lock'), 'utf8')); return m.pid + ':' + m.at; } catch { return null; } };`;
const header = `import fs from 'node:fs';
import path from 'node:path';
import { acquireHeavyCheckSync, lockDirectory } from ${JSON.stringify(HEAVY)};
${holderJs}
const log = (entry) => fs.appendFileSync(process.env.SLOT_LOG, JSON.stringify(entry) + '\\n');
const marked = !!(process.env.${ADMITTED_ENV} || process.env.${CUSTODY_ENV});
`;

// The lane of DH-1 and DH-2, prepared, under a limit of one slot in a home of its own. The suite fails FILE; singleTest
// passes it alone unless ALONE_FAILS is set, and with SETTLING it writes that file once it runs and waits for another
// contender to queue before it ends.
function lane(name) {
  const p = fixture();
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  fs.writeFileSync(path.join(rel, 'suite.mjs'), `${header}
log({ step: 'suite', marked, admitted: process.env.${ADMITTED_ENV} ?? null, holder: holder() });
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: ${JSON.stringify(FILE)}, status: 'failed' }]));
process.exit(1);
`);
  fs.writeFileSync(path.join(rel, 'alone.mjs'), `${header}
const slot = marked ? null : acquireHeavyCheckSync({ project: process.cwd(), run: 'alone', env: process.env, log: () => {} });
log({ step: 'alone', marked, admitted: process.env.${ADMITTED_ENV} ?? null, holder: holder() });
if (process.env.SETTLING) {
  fs.writeFileSync(process.env.SETTLING, '');
  const dir = lockDirectory(process.env), deadline = performance.now() + 60000;
  while (!fs.readdirSync(dir).some((f) => f.startsWith('wait-')) && performance.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  log({ step: 'alone-end' });
}
slot?.releaseSync();
const id = process.argv[2], fail = !!process.env.ALONE_FAILS;
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status: fail ? 'failed' : 'passed' }]));
process.exit(fail ? 1 : 0);
`);
  const full = { test: `"${process.execPath.replaceAll('\\', '/')}" "${path.join(rel, 'suite.mjs').replaceAll('\\', '/')}"` };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: full, full, singleTest: [process.execPath, path.join(rel, 'alone.mjs'), '{test}'] }));
  sealRelease(rel);
  const proc = path.join(p.root, 'empty-proc');
  fs.mkdirSync(proc, { recursive: true });
  const home = fs.mkdtempSync(path.join(TEST_TMP, `hb-slot-home-${name}-`));
  Object.assign(process.env, { HB_TEST_PROC_ROOT: proc, HB_HOME: home, HB_HEAVY_CHECKS: '1', SLOT_LOG: path.join(p.root, 'slot.jsonl'), HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '60000' });
  delete process.env[ADMITTED_ENV];
  delete process.env[CUSTODY_ENV];
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  return p;
}
const entries = () => fs.readFileSync(process.env.SLOT_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const admissions = (list) => new Set(list.filter((e) => e.holder !== undefined).map((e) => e.holder)).size;

test('the rerun alone runs under the slot the suite held: one admission, and the rerun carries the admitted marker', () => {
  const p = lane('rerun');
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const list = entries();
  assert.deepEqual(list.map((e) => e.step), ['suite', 'alone'], JSON.stringify(list));
  assert.ok(list.every((e) => e.holder !== null), JSON.stringify(list));
  assert.equal(admissions(list), 1, JSON.stringify(list));
  assert.equal(list[1].admitted, '1', JSON.stringify(list));
});

test('the bisect runs under the slot the suite held', () => {
  const p = lane('bisect');
  process.env.ALONE_FAILS = '1';
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.ALONE_FAILS; }
  assert.equal(checked.ok, false, checked.lines.join('\n'));
  assert.ok(checked.lines.some((l) => l.startsWith('bisected:') && l.includes('predates the lane')), checked.lines.join('\n'));
  const list = entries();
  // The rerun at the lane head, then the run at the lane's base.
  assert.deepEqual(list.map((e) => e.step), ['suite', 'alone', 'alone'], JSON.stringify(list));
  assert.equal(admissions(list), 1, JSON.stringify(list));
  assert.ok(list.slice(1).every((e) => e.admitted === '1'), JSON.stringify(list));
});

test('while the host check settles, a second check under the same limit waits for it', async () => {
  const p = lane('contender');
  const settling = path.join(p.root, 'settling');
  // The contender is unmarked; it queues once the rerun runs, and logs its admission.
  const script = path.join(p.root, 'contender.mjs');
  fs.writeFileSync(script, `${header}
while (!fs.existsSync(${JSON.stringify(settling)})) await new Promise((r) => setTimeout(r, 25));
const slot = acquireHeavyCheckSync({ project: process.cwd(), run: 'contender', env: process.env, log: () => {} });
log({ step: 'contender', slot: slot.slot });
slot.releaseSync();
`);
  const env = { ...process.env };
  delete env[ADMITTED_ENV];
  delete env[CUSTODY_ENV];
  const contender = spawn(process.execPath, [script], { cwd: p.root, env, stdio: 'ignore', windowsHide: true });
  const exited = new Promise((resolve) => contender.on('exit', (code) => resolve(code)));
  process.env.SETTLING = settling;
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.SETTLING; }
  assert.equal(await exited, 0);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const steps = entries().map((e) => e.step);
  // The contender is admitted only after the rerun has ended, and into the one slot there is.
  assert.deepEqual(steps, ['suite', 'alone', 'alone-end', 'contender'], steps.join(' '));
  assert.equal(entries().at(-1).slot, 1);
});
