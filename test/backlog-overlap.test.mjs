import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, commitOnTaskBranch, makeReady, refine, setup, task } from './backlog-helpers.mjs';

const FUTURE = '2100-01-01T00:00:00.000Z';
// One READY task per entry, created in order, so ordinals follow the entries.
function readyTasks(paths) {
  const { project } = setup(0);
  for (const [id, p] of Object.entries(paths)) {
    task(project, ['new', id], { as: 'claude:coord' });
    refine(project, id, 'claude:coord', { path: p });
    makeReady(project, id);
  }
  return project;
}
const overlaps = (project) => task(project, ['groom', '--json', '--no-fetch']).findings.filter((f) => f.rule === 'overlap').map((f) => `${f.task}: ${f.message}`).sort();

describe('backlog overlap by stage', () => {
  test('a refused claim names every holder it overlaps, not only the first', () => {
    const project = readyTasks({ 'DH-1': 'lib/a', 'DH-2': 'lib/b', 'DH-3': 'lib' });
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    task(project, ['claim', 'DH-2'], { as: 'codex:w2' });
    const refusal = task(project, ['claim', 'DH-3'], { as: 'codex:w3', fail: true });
    assert.match(refusal, /DH-3 paths overlap DH-1, claimed by codex:w1: lib \(DH-3\) and lib\/a \(DH-1\); also DH-2, claimed by codex:w2: lib \(DH-3\) and lib\/b \(DH-2\)/);
  });

  test('claims on tasks in VERIFY, ACCEPTANCE or DONE stop reserving paths; DONE is not active', () => {
    // next considers DH-4 before DH-5 before DH-6.
    const project = readyTasks({ 'DH-1': 'lib/v', 'DH-2': 'lib/a', 'DH-3': 'lib/d', 'DH-4': 'lib', 'DH-5': 'lib', 'DH-6': 'other/u' });
    for (const [id, to] of [['DH-1', 'VERIFY'], ['DH-2', 'ACCEPTANCE'], ['DH-3', 'DONE']]) {
      task(project, ['claim', id], { as: `codex:h${id.at(-1)}` });
      advance(project, id, to);
    }
    // VERIFY does not reserve paths or a parallel place, including against another VERIFY repair.
    const proposed = task(project, ['next', '--parallel', '3', '--json']);
    assert.deepEqual(proposed.inFlight, []);
    assert.ok(proposed.tasks.some((t) => t.id === 'DH-4'));
    // AC1: next hands out a task whose only overlapping claims are on exempt stages.
    assert.equal(task(project, ['next', '--json'], { as: 'codex:w1' }).id, 'DH-4');
    // AC2: one IMPLEMENTING holder among three exempt ones refuses the claim, and next skips that candidate.
    assert.match(task(project, ['claim', 'DH-5'], { as: 'codex:w2', fail: true }), /DH-5 paths overlap DH-4, claimed by codex:w1/);
    assert.equal(task(project, ['next', '--json'], { as: 'codex:w3' }).id, 'DH-6');
    advance(project, 'DH-4', 'VERIFY');
    // AC1: claim succeeds with overlapping holders at VERIFY, ACCEPTANCE and DONE.
    task(project, ['claim', 'DH-5'], { as: 'codex:w2' });
    // AC2: a task's own retained claim keeps it exclusive at every stage.
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w9', fail: true }), /DH-1 is claimed by codex:h1/);
    // AC3: no pair is reported while one side is exempt.
    assert.deepEqual(overlaps(project), []);
    // Retained non-DONE claims stay listed even when expired; DONE evidence remains intact.
    const who = task(project, ['who', '--json', '--now', FUTURE, '--no-fetch']).claims;
    assert.deepEqual(who.map((c) => [c.task, c.actor.id, c.paths, c.expired]), [
      ['DH-1', 'codex:h1', ['lib/v'], true], ['DH-2', 'codex:h2', ['lib/a'], true],
      ['DH-4', 'codex:w1', ['lib'], true], ['DH-5', 'codex:w2', ['lib'], true], ['DH-6', 'codex:w3', ['other/u'], true],
    ]);
    assert.doesNotMatch(task(project, ['who']), /DH-3\s/);
    const report = task(project, ['report', '--json']).claims.map((c) => c.id);
    assert.deepEqual(report, ['DH-1', 'DH-2', 'DH-4', 'DH-5', 'DH-6']);
    assert.doesNotMatch(task(project, ['report']), /claim DH-3 /);
    const claim = task(project, ['status', 'DH-3', '--json']).claim;
    assert.equal(claim.actor.id, 'codex:h3');
    assert.ok(task(project, ['history', '--task', 'DH-3', '--json']).history.some((r) => r.type === 'claim' && r.actor.id === 'codex:h3'));
    commitOnTaskBranch(project, 'DH-3', 'lib/d/new.txt');
    assert.equal(task(project, ['status', 'DH-3', '--json']).stage, 'REVIEW');
    assert.deepEqual(task(project, ['status', 'DH-3', '--json']).claim, claim);
    assert.ok(task(project, ['who', '--json']).claims.some((c) => c.task === 'DH-3'));
    assert.ok(task(project, ['report', '--json']).claims.some((c) => c.id === 'DH-3'));
    task(project, ['new', 'DH-7'], { as: 'claude:coord' });
    refine(project, 'DH-7', 'claude:coord', { path: 'lib/d' });
    makeReady(project, 'DH-7');
    assert.match(task(project, ['claim', 'DH-7'], { as: 'codex:w7', fail: true }), /overlap DH-3/);
  });
});
