// DH-2215: an active run the pump cannot place, which another project in hb's list of projects records, is named with that
// project, gets no inspect command and holds none of this project's places.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { inventoryRuns, pumpCycle } from '../src/pump.mjs';
import { runsElsewhere } from '../src/run-elsewhere.mjs';
import { statePath, storePath } from '../src/names.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-16T12:00:00Z');
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const ACTOR = 'claude:coordinator';
const ROOT = path.join(TEST_TMP, 'pump-run-elsewhere');
test.after(() => removeFolder(ROOT));

// This project, another project whose run log holds `records`, and an hb home whose projects list names both
// (`list` replaces the list file's text). Returns the inventory read with the reader bound to that hb home.
function setup(name, { records = ['leftover'], list } = {}) {
  const dir = path.join(ROOT, name), project = path.join(dir, 'project'), other = path.join(dir, 'other'), home = path.join(dir, 'hb-home');
  for (const d of [project, other]) fs.mkdirSync(path.join(d, '.git'), { recursive: true });
  fs.mkdirSync(statePath(other, ''), { recursive: true });
  fs.writeFileSync(statePath(other, 'runs.jsonl'), `${records.map((run) => JSON.stringify({ run, workflow: 'hornbook-groom' })).join('\n')}\n{"partial`);
  const file = path.join(storePath(home), 'projects.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, list ?? JSON.stringify({ projects: [
    { identity: project, path: project }, { identity: other, path: other }, { identity: 'gone', path: path.join(dir, 'gone') },
  ] }));
  // Another project's paused groom whose checkout is gone: Archon's all-projects list shows it, no repository claims it.
  const leftover = { id: 'leftover', workflow_name: 'hornbook-groom', status: 'paused', user_message: 'DH-7', started_at: at(50), working_path: path.join(dir, 'gone') };
  const read = (_dir, args) => { const runs = args.includes('--all') ? [leftover] : []; return { runs, total: runs.length }; };
  return { project, other, inventory: () => inventoryRuns(project, read, (ids) => runsElsewhere(project, ids, { env: { HB_HOME: home } })) };
}

// A pump of one project whose inventory is `runs`; every action is kept in `calls`.
function fake(runs, ready = []) {
  const calls = [], lines = [];
  const io = {
    runs,
    recorded: () => new Map(),
    decision: () => ({ decision: false }),
    check(id) { calls.push(`check ${id}`); return { verdict: 'passed' }; },
    start(workflow, task) { calls.push(`start ${workflow} ${task}`); return { run: `new-${task}` }; },
    propose: (n) => ({ ids: ready.slice(0, n), free: n }),
    claim(id) { calls.push(`claim ${id}`); ready.splice(ready.indexOf(id), 1); return `receipt-${id}`; },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => [],
    status: () => ({ stage: 'READY', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    max: () => 1,
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = (opts = {}) => pumpCycle({ actor: ACTOR, builds: 1, grooms: 0, io, memo, now: NOW, say: (l) => lines.push(l), ...opts });
  return { cycle, calls, lines };
}

test('a run another listed project records is named with that project, not left unattributed', () => {
  const { inventory, other } = setup('named');
  const runs = inventory();
  assert.deepEqual(runs.unattributed, []);
  assert.deepEqual(runs.elsewhere, [{ id: 'leftover', project: other }]);
});

test('the pump names the project once and gives no inspect command', async () => {
  const { inventory, other } = setup('message');
  const p = fake(inventory);
  await p.cycle();
  await p.cycle();
  const about = p.lines.filter((l) => l.includes('leftover'));
  assert.equal(about.filter((l) => l.includes(other) && l.includes('this pump ignores it')).length, 1, p.lines.join('\n'));
  assert.ok(!p.lines.some((l) => l.includes('hb run --check leftover')), p.lines.join('\n'));
});

test("another project's run takes no place under --total", async () => {
  const { inventory } = setup('total');
  const p = fake(inventory, ['DH-2']);
  await p.cycle({ total: 1 });
  assert.deepEqual(p.calls, ['claim DH-2', 'start hornbook-task DH-2']);
});

test('a run no listed project records stays unattributed with the inspect advice', async (t) => {
  for (const [name, options] of [['not recorded', { records: ['someone-else'] }], ['unreadable list', { list: '{"projects": [' }]]) {
    await t.test(name, async () => {
      const { inventory } = setup(name.replace(' ', '-'), options);
      const runs = inventory();
      assert.deepEqual(runs.unattributed, ['leftover']);
      assert.deepEqual(runs.elsewhere, []);
      const p = fake(inventory, ['DH-2']);
      await p.cycle({ total: 1 });
      assert.deepEqual(p.calls, []);
      assert.equal(p.lines.filter((l) => l.startsWith('run leftover is active but cannot be attributed') && l.includes(`hb run --check leftover --as ${ACTOR}`)).length, 1, p.lines.join('\n'));
    });
  }
});
