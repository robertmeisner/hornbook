// DH-1909: a groomed task whose split waits is a `split` decision of the ledger brief, which hb report --flow lists as a
// wait on a person in place of the READY approval hb task ready would refuse; a split or paused task is not listed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { setup, task, taskPath } from './backlog-helpers.mjs';
import { groomRun } from './groom-split-fixture.mjs';

const COORD = 'claude:coord';
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/hb.mjs');
const decisions = (project) => task(project, ['brief', '--json', '--no-fetch']).decisions;
const reasons = (project) => task(project, ['status', 'DH-1', '--json']).gates.find((g) => g.into === 'READY').reasons;

test('a groom that left split drafts on a task with empty paths is one split decision', () => {
  const { project } = setup(1);
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^paths:\n {2}- .*$/m, 'paths: []'));
  task(project, ['save', 'DH-1', '--json'], { as: COORD });
  const { run } = groomRun(project);
  assert.ok(reasons(project).includes('no PO approval for the current version'), reasons(project).join('; '));
  assert.ok(reasons(project).length > 1, 'the gate misses more than the approval, as DH-1663\'s did');
  assert.deepEqual(decisions(project), [{ task: 'DH-1', kind: 'split', run, count: 2,
    text: `split into its 2 children with hb task split DH-1 --run ${run} --as <coordinator>` }]);
});

test('hb report --flow waits on the split, not on a READY approval; once split, nothing waits', () => {
  const { project } = setup(1);
  const { run } = groomRun(project);
  assert.deepEqual(reasons(project), ['no PO approval for the current version']);
  const res = spawnSync(process.execPath, [CLI, 'report', '--flow'], { cwd: project, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_FETCH_WINDOW: '0' } });
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.split('\n').includes('waiting on a person: DH-1 split'), res.stdout);

  task(project, ['split', 'DH-1', '--run', run], { as: COORD });
  assert.deepEqual(decisions(project).filter((d) => d.kind === 'split'), []);
});

test('a paused task is not listed for its split', () => {
  const { project } = setup(1);
  groomRun(project);
  task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: COORD });
  assert.deepEqual(decisions(project).filter((d) => d.kind === 'split'), []);
});

test('a groom that failed is no split decision, though its last round left drafts (DH-1948)', () => {
  const { project } = setup(1);
  groomRun(project, { status: 'failed', verdict: 'blocked' });
  assert.deepEqual(decisions(project).filter((d) => d.task === 'DH-1' && d.kind === 'split'), []);
});
