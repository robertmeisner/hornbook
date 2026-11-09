// A recheck of an integration candidate is recorded before any verify receipt exists; its material findings must be
// open (adjudicable) then, or `hb integrate` refuses them forever (DH-297, 2026-11-09). Once a verify receipt exists,
// ACCEPTANCE weighs only the covering recheck, so a recheck of an abandoned attempt never blocks a finished task.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

describe('candidate rechecks before verify', () => {
  test('material findings of a candidate recheck are open code findings until a verify receipt exists', () => {
    const { project } = fixtures.at('VERIFY');
    const t = tmp();
    git(project, 'checkout', '-q', 'main');
    git(project, 'pull', '-q', 'origin', 'main');
    git(project, 'merge', '-q', '--no-ff', '-m', 'candidate DH-1', 'origin/hb/task/DH-1');
    const candidate = git(project, 'rev-parse', 'HEAD');
    git(project, 'reset', '-q', '--hard', 'origin/main');
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: candidate, findings: [{ id: 'F1', severity: 'should', text: 'the merge drops a guard' }] })], { as: 'claude:reviewer' });
    const open = task(project, ['findings', 'DH-1', '--subject', 'code', '--json']).findings;
    assert.deepEqual(open.map((f) => f.finding), ['F1']);
    const s = task(project, ['status', 'DH-1', '--json']);
    assert.equal(s.stage, 'VERIFY');
    assert.match(s.gates.find((g) => g.into === 'ACCEPTANCE').reasons.join(' '), /unadjudicated material findings in integration rechecks: .*#F1/);
  });
});
