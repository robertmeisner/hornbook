import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { advance, clone, commitOnTaskBranch, fixtures, gate, git, importCommits, makeReady, receiptFile, refine, run, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { activeClaim } from '../components/backlog/lib/state.mjs';

// An accepted code finding outlives an unfinished release (DH-3060). Each returns or takes the names hb prints.
const record = (project, type, fields, as) => task(project, ['record', 'DH-1', type, '--file', writeJsonFile(tmp(), 'record.json', fields), '--json'], { as }).receipt;
const accept = (project, receipt, ...ids) => record(project, 'adjudication', { subject: 'code', dispositions: ids.map((finding) => ({ receipt, finding, disposition: 'accepted' })) }, 'claude:coord');
function defects(project, { ids = ['B1'], as = 'claude:reviewer' } = {}) {
  const head = commitOnTaskBranch(project, 'DH-1');
  const receipt = record(project, 'review', { head, findings: ids.map((id) => ({ id, severity: 'blocker', text: `${id} breaks` })) }, as);
  accept(project, receipt, ...ids);
  return { head, receipt, refs: ids.map((id) => `${receipt}#${id}`) };
}
const release = (project) => task(project, ['release', 'DH-1', '--reason', 'reassigned'], { as: 'claude:coord' });
function claimAgain(project, as = 'codex:w2') {
  task(project, ['ready', 'DH-1', '--channel', 'readmit'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as });
}
const status = (project) => task(project, ['status', 'DH-1', '--json']);
const owed = (project) => status(project).open.owed.map((e) => `${e.receipt}#${e.finding}`);
const approval = (project, receipt, result, { ids = ['B1'], as = 'claude:second' } = {}) => {
  git(project, 'fetch', '-q', 'origin');
  return record(project, 'review', { head: git(project, 'rev-parse', 'origin/hb/task/DH-1'), verdict: 'approve', findings: [], ...(result && { coverage: ids.map((finding) => ({ receipt, finding, result })) }) }, as);
};
// DH-1 built twice and released as finished work: only the confirmation of the defect kept from the first change of hands
// is missing (DH-3087). `refs` names that defect.
const released = () => snapshot('kept-defect-released', () => {
  const p = fixtures.claimed(), { refs } = defects(p.project);
  release(p.project);
  claimAgain(p.project);
  commitOnTaskBranch(p.project, 'DH-1');
  approval(p.project);
  release(p.project);
  return { ...p, refs };
});
// Everything a command prints, notes included.
const answer = (project, args, as) => {
  const r = run(project, args, { as });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout + r.stderr;
};

describe('backlog claims', () => {
  test('overlapping paths refuse the second claim', () => {
    const { project } = fixtures.tasks(2);
    refine(project, 'DH-2', 'claude:coord', { path: 'src/dh-1/sub' });
    for (const id of ['DH-1', 'DH-2']) makeReady(project, id);
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    assert.match(task(project, ['claim', 'DH-2'], { as: 'codex:w2', fail: true }), /overlap DH-1/);
  });

  test('release allows a takeover that continues on the same task branch and baseline', () => {
    const { root, remote, project } = fixtures.claimed();
    const baseline = task(project, ['status', 'DH-1', '--json']).batchBaseline;
    const { head, receipt, refs } = defects(project);
    assert.match(task(project, ['release', 'DH-1', '--reason', 'x'], { as: 'codex:w9', fail: true }), /may not release/);
    release(project);
    assert.deepEqual(owed(project), refs, 'owed after the release');
    // The plain text names it once, also while an earlier gate is the one that waits.
    const said = () => task(project, ['status', 'DH-1']).split(refs[0]).length - 1;
    assert.equal(said(), 1);
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w2', fail: true }), /not READY/);
    claimAgain(project);
    const s = status(project);
    assert.equal(s.claim.actor.id, 'codex:w2');
    assert.equal(s.claim.baseline, baseline);
    assert.equal(s.stage, 'REVIEW');
    assert.deepEqual(owed(project), refs, 'owed after the new claim');
    assert.equal(said(), 1);
    assert.deepEqual(s.repairs.map((r) => [r.finding, r.head, r.repair]), [['B1', head, null]], 'the build run reads it from here');
    // The next step is the build and its review, as for any claimed batch nobody reviewed: there is nothing to weigh again.
    const action = task(project, ['brief', '--json', '--no-fetch']).next.find((n) => n.id === 'DH-1').action;
    assert.match(action, /^review: no review covering the batch/);
    const target = () => task(project, ['recheck-target', 'DH-1', '--subject', 'code', '--json']).findings.map((f) => `${f.receipt}#${f.finding}`);
    assert.deepEqual(target(), refs);
    // An approval that says nothing about the defect settles nothing.
    approval(project);
    assert.deepEqual([status(project).stage, said()], ['REVIEW', 1]);
    assert.match(gate(project, 'DH-1', 'VERIFY').reasons.join('\n'), new RegExp(`accepted findings need independent repair evidence: ${refs[0]}`));
    // Whoever built before the release confirms nothing about it; somebody else does.
    commitOnTaskBranch(project, 'DH-1');
    assert.throws(() => approval(project, receipt, 'resolved', { as: 'codex:w1' }), /repair evidence must be independent of the implementer/);
    assert.deepEqual(owed(project), refs);
    // A clone with cut-off history does not hold the reviewed commit, cannot tell where it went, and keeps the defect.
    const cut = clone(root, remote, 'cut', ['--depth=1', '--no-single-branch']);
    assert.throws(() => git(cut, 'cat-file', '-e', head));
    assert.deepEqual([status(cut).stage, owed(cut)], ['REVIEW', refs]);
    approval(project, receipt, 'resolved');
    assert.deepEqual([status(project).stage, owed(project), target()], ['VERIFY', [], []]);
    // The latest independent word counts, so a recheck that still sees the defect opens it again.
    const again = commitOnTaskBranch(project, 'DH-1');
    record(project, 'recheck', { subject: 'code', head: again, findings: [], coverage: [{ receipt, finding: 'B1', result: 'unresolved' }] }, 'claude:third');
    assert.deepEqual([status(project).stage, owed(project)], ['REVIEW', refs]);
    // Only the defect is in the way, so this release keeps the later work as finished work, and the defect with it.
    release(project);
    task(project, ['claim', 'DH-1'], { as: 'codex:w3' });
    assert.deepEqual([status(project).stage, owed(project)], ['REVIEW', refs]);
    assert.throws(() => approval(project, receipt, 'resolved', { as: 'codex:w2' }), /independent of the implementer/);
  });

  test('a released task that lacks only the confirmation of a kept defect is offered to whoever may claim it', () => {
    const { project, refs } = released();
    assert.deepEqual([status(project).stage, owed(project)], ['REVIEW', refs]);
    // A proposal for several builds, which the pump and hb deliver read, stays at READY tasks.
    assert.deepEqual(task(project, ['next', '--parallel', '1', '--json'], { as: 'codex:w3' }).tasks, []);
    // Whoever takes it is sent to the independent check, by hb task next and by the command of the start screen.
    const check = new RegExp(`next: DH-1 needs an independent review .*${refs[0]}`);
    assert.match(task(project, ['next'], { as: 'codex:w3' }), check);
    assert.deepEqual([status(project).claim.actor.id, status(project).stage, owed(project)], ['codex:w3', 'REVIEW', refs]);
    const { project: other } = released();
    const start = task(other, ['start'], { as: 'codex:w3' });
    const [, command] = /^ *hb task (claim DH-1 --as codex:w3)$/m.exec(start) ?? assert.fail(start);
    assert.equal(task(other, ['start', '--json'], { as: 'codex:w3' }).roles.takeOver, 1);
    assert.match(task(other, command.split(' ')), check);
  });

  test('a released task with other work left, a paused one and one the actor may not build are not offered', () => {
    const rows = [
      ['a new commit after the review', (p) => commitOnTaskBranch(p, 'DH-1', 'src/later.txt'), 'codex:w3'],
      ['a pause', (p) => task(p, ['pause', 'DH-1', '--reason', 'wait'], { as: 'claude:coord' }), 'codex:w3'],
      ['a person, for a task agents build', () => {}, 'human:sam'],
    ];
    for (const [name, change, as] of rows) {
      const { project } = released();
      change(project);
      assert.match(task(project, ['next'], { as, fail: true }), /no task is available for this actor/, name);
      assert.doesNotMatch(answer(project, ['start'], as), /hb task claim DH-1/, name);
      assert.equal(status(project).claim, null, name);
    }
  });

  test('a scope change and a rejection name each accepted defect they take back, and say nothing without one', () => {
    const file = writeJsonFile(tmp(), 'scope.json', { reason: 'other scope' });
    const rows = [
      ['scope-change', ['scope-change', 'DH-1', '--reason', 'other scope']],
      ['record scope-change', ['record', 'DH-1', 'scope-change', '--file', file]],
      ['reject', ['reject', 'DH-1', '--to', 'READY', '--reason', 'not this', '--channel', 'chat: no']],
    ];
    for (const [name, args] of rows) {
      const { project, refs } = released();
      const said = answer(project, args, 'human:robert');
      assert.equal(said.split(refs[0]).length - 1, 1, `${name}: ${said}`);
      assert.match(said, /B1 breaks/, name);
      assert.deepEqual(owed(project), [], name);
      assert.doesNotMatch(answer(fixtures.claimed().project, args, 'human:robert'), /defect/, `${name} without a defect`);
    }
  });

  test('an accepted defect stays owed whoever reviewed it, whenever the work began and wherever the reviewed commit went', () => {
    // Its reviewer takes the task over.
    const reviewer = fixtures.claimed().project;
    const seen = defects(reviewer, { as: 'codex:w2' });
    release(reviewer);
    claimAgain(reviewer);
    assert.deepEqual(owed(reviewer), seen.refs);
    // A first claim ended without a commit, and the integration branch moved before the second one.
    const { project: late } = fixtures.claimed();
    release(late);
    git(late, 'checkout', '-q', '-B', 'move-main', 'origin/main');
    git(late, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
    git(late, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    claimAgain(late, 'codex:w3');
    const second = defects(late);
    release(late);
    claimAgain(late);
    assert.deepEqual(owed(late), second.refs);
    approval(late);
    assert.equal(status(late).stage, 'REVIEW');
    // Somebody merged the reviewed commit by hand, so the new claim starts at the integration branch, which holds it.
    const { project: merged } = fixtures.claimed();
    const third = defects(merged);
    git(merged, 'push', '-q', 'origin', `${third.head}:refs/heads/main`);
    release(merged);
    assert.deepEqual(owed(merged), third.refs);
    claimAgain(merged);
    assert.deepEqual(owed(merged), third.refs);
    // A second change of hands keeps it, and keeps both earlier builders out of its confirmation.
    commitOnTaskBranch(merged, 'DH-1');
    release(merged);
    claimAgain(merged, 'codex:w3');
    for (const as of ['codex:w1', 'codex:w2', 'codex:w3']) assert.throws(() => approval(merged, third.receipt, 'resolved', { as }), /independent of the implementer/);
    // Later decisions on the finding count: a rejection ends the debt.
    assert.deepEqual(owed(merged), third.refs);
    record(merged, 'adjudication', { subject: 'code', dispositions: [{ receipt: third.receipt, finding: 'B1', disposition: 'rejected' }] }, 'claude:coord');
    assert.deepEqual(owed(merged), []);
  });

  test('a defect is not owed when it was confirmed before the release, under an older release, or once its commit left the branch', () => {
    // Of two defects the confirmed one stays confirmed, until a later recheck sees it again.
    const { project } = fixtures.claimed();
    const two = defects(project, { ids: ['B1', 'B2'] });
    commitOnTaskBranch(project, 'DH-1');
    approval(project, two.receipt, 'resolved', { ids: ['B1'] });
    assert.deepEqual(owed(project), [two.refs[1]]);
    release(project);
    claimAgain(project);
    assert.deepEqual(owed(project), [two.refs[1]]);
    record(project, 'recheck', { subject: 'code', head: commitOnTaskBranch(project, 'DH-1'), findings: [], coverage: [{ receipt: two.receipt, finding: 'B1', result: 'unresolved' }] }, 'claude:third');
    assert.deepEqual(owed(project), two.refs);
    // A release an older hb recorded has no rule for it, so it counts as it always did.
    const old = fixtures.claimed();
    defects(old.project);
    importCommits(old.remote, 'refs/heads/hb/backlog', [{ files: Object.fromEntries([receiptFile('DH-1', 'release', 'claude:coord', 1, { reason: 'older', released: 'codex:w1' })]) }]);
    git(old.project, 'fetch', '-q', 'origin');
    assert.deepEqual([status(old.project).claim, owed(old.project)], [null, []]);
    claimAgain(old.project);
    approval(old.project);
    assert.equal(status(old.project).stage, 'VERIFY');
    // The branch starts over without the reviewed commit, on an integration branch that stood still or moved, or only once
    // the next worker holds the claim, which then names no missing commit.
    for (const when of ['before the claim', 'before the claim, main moved', 'after the claim']) {
      const { project: p } = fixtures.claimed();
      defects(p);
      const startOver = () => git(p, 'push', '-q', '--force', 'origin', 'origin/main:refs/heads/hb/task/DH-1');
      if (when !== 'after the claim') startOver();
      if (when.endsWith('main moved')) {
        git(p, 'checkout', '-q', '-B', 'move-main', 'origin/main');
        git(p, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
        git(p, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
      }
      release(p);
      claimAgain(p);
      if (when === 'after the claim') startOver();
      assert.deepEqual(owed(p), [], when);
      advance(p, 'DH-1', 'DONE');
      release(p);
      assert.equal(status(p).stage, 'DONE', `its finished work stays finished: ${when}`);
    }
  });

  test('the holder claims again after a new task version is approved, and the claim counts for that version', () => {
    const { project } = fixtures.claimed();
    const before = task(project, ['status', 'DH-1', '--json']);
    commitOnTaskBranch(project, 'DH-1');
    // The integration branch moves on between the two claims; the renewal must not take its new head as baseline.
    git(project, 'checkout', '-q', '-B', 'move-main', 'origin/main');
    git(project, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
    git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    assert.notEqual(git(project, 'rev-parse', 'HEAD'), before.claim.baseline);
    refine(project, 'DH-1', 'claude:coord', { description: 'Do DH-1, said more exactly.' });
    const dir = tmp();
    task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
    task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY again"'], { as: 'human:robert' });
    assert.notEqual(task(project, ['status', 'DH-1', '--json']).version, before.version);
    assert.deepEqual(gate(project, 'DH-1', 'IMPLEMENTING').reasons, ['the claim is for another version']);
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    const s = task(project, ['status', 'DH-1', '--json']);
    assert.equal(gate(project, 'DH-1', 'IMPLEMENTING').ok, true);
    assert.equal(s.claim.actor.id, 'codex:w1');
    assert.notEqual(s.claim.receipt, before.claim.receipt);
    assert.equal(s.claim.baseline, before.claim.baseline);
    assert.equal(s.batchBaseline, before.batchBaseline);
    assert.deepEqual(s.superseded, []);
    // Another actor's claim is still superseded, and the holder stays the holder.
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w2', fail: true }), /is claimed by codex:w1/);
  });

  test('the claim walk: the holder renews, the holder stays as first recorded, another actor stays superseded', () => {
    const c = (id, file, more = {}) => ({ type: 'claim', actor: { id, session: 's1' }, file, ...more });
    const walk = activeClaim([c('a', '1', { taskVersion: 'v1' }), c('b', '2'), { ...c('a', '3', { taskVersion: 'v2' }), actor: { id: 'a', session: 'unknown' } }]);
    assert.equal(walk.claim.file, '3');
    assert.equal(walk.claim.taskVersion, 'v2');
    assert.deepEqual(walk.claim.actor, { id: 'a', session: 's1' });
    assert.deepEqual(walk.superseded, ['2']);
    // A release ends it; the next claim starts again from that claim.
    const after = activeClaim([c('a', '1'), c('a', '2'), { type: 'release', finished: false }, c('b', '3')]);
    assert.equal(after.claim.file, '3');
    assert.equal(after.claim.actor.id, 'b');
  });

  test('two clones racing for one task: exactly one wins', async () => {
    const p = fixtures.ready();
    const others = ['b', 'c', 'd'].map((n) => clone(p.root, p.remote, n));
    // Processes: a claim race needs separate programs pushing at the same time.
    const run = (dir, as) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(dir, '.harness/bin/task.mjs'), 'claim', 'DH-1', '--as', as], { cwd: dir, windowsHide: true });
      let err = '';
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ as, code, err }));
    });
    const results = await Promise.all([run(p.project, 'codex:a'), ...others.map((d, i) => run(d, `codex:${'bcd'[i]}`))]);
    const winners = results.filter((r) => r.code === 0);
    assert.equal(winners.length, 1, JSON.stringify(results));
    for (const r of results.filter((x) => x.code !== 0)) assert.match(r.err, new RegExp(`claimed by ${winners[0].as}`));
  });
});
