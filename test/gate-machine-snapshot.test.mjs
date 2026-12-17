// DH-2304: the gate's step check writes what else ran on the machine at admission into its timing.jsonl entry, and a
// snapshot that cannot be taken records null and changes nothing else. The project and the process folder are made up.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { mkRepo } from './check-reuse-fixture.mjs';
import { lockDirectory, processStart, slotName } from '../components/workflows/.shared/heavy-checks.mjs';

const timing = (r) => fs.readFileSync(path.join(r.out, 'timing.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));

// A machine with one pytest run outside a slot and another project's lane holding a slot.
function machine() {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-machine-'));
  const procs = path.join(home, 'proc', '4242');
  fs.mkdirSync(procs, { recursive: true });
  fs.writeFileSync(path.join(procs, 'cmdline'), 'pytest\0-q\0');
  fs.writeFileSync(path.join(procs, 'stat'), '4242 (pytest) S 1 4242 4242 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 100 0 0');
  fs.writeFileSync(path.join(procs, 'environ'), 'PATH=/bin\0');
  const dir = lockDirectory({ HB_HOME: home });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, slotName(1)), JSON.stringify({ version: 1, slot: 1, pid: process.pid, start: processStart(process.pid), project: '/work/other', run: 'lane-x', kind: 'lane', checkout: '/work/other' }));
  return { home, procs: path.join(home, 'proc') };
}

test('a build check records the other holders and test runs at admission; an unlistable process folder records null and nothing else changes', () => {
  const m = machine();
  const r = mkRepo();
  Object.assign(r.env, { HB_HOME: m.home, HB_TEST_PROC_ROOT: m.procs });
  const listed = r.gate();
  assert.equal(listed.status, 0, listed.stderr);
  const [seen] = timing(r);
  assert.deepEqual(seen.machine, { holders: [{ kind: 'lane', project: 'other' }], suites: { inSlots: 0, outside: 1 } });
  const verdict = r.entries().map((e) => [e.name, e.exitCode]);

  fs.rmSync(path.join(r.out, 'timing.jsonl'));
  fs.rmSync(path.join(r.out, 'checks.json'));
  r.env.HB_TEST_PROC_ROOT = path.join(m.home, 'missing');
  const unlisted = r.gate();
  assert.equal(unlisted.status, listed.status, unlisted.stderr);
  const [blind] = timing(r);
  assert.equal(blind.machine, null);
  assert.deepEqual(r.entries().map((e) => [e.name, e.exitCode]), verdict);
  assert.deepEqual([blind.exitCode, blind.kind, blind.phase], [seen.exitCode, seen.kind, seen.phase]);
});
