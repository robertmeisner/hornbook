import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setField } from '../components/backlog/lib/format.mjs';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { appendRunsLine } from '../src/verdict-recording.mjs';
import { beginTaskAttempt, takeTaskLaunchLock } from '../src/task-launch.mjs';
import { commitOnTaskBranch, fixtures, git, importCommits, ledgerTip, link, makeReady, refine, run, setup, snapshot, task, taskPath, writeJsonFile } from './backlog-helpers.mjs';
import { armRace, second } from './backlog-optimisation-helpers.mjs';
import { groomRun } from './groom-split-fixture.mjs';
import { privateRoute } from './private-route-fixture.mjs';

const coord = 'claude:coord', po = 'human:robert', target = 'release/next';
const env = { HB_FETCH_WINDOW: '0' };
const manifest = (actors = [coord], extra) => ({ integration: { allow: [{ target, actors }], ...extra } });
function destination(remote, data = manifest()) {
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  return importCommits(remote, `refs/heads/${target}`, [{ files: { 'harness.json': text } }])[0];
}
function linked({ project, root }) {
  const dir = path.join(root, 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', dir, 'HEAD');
  return dir;
}
const pair = () => snapshot('retarget pair', () => {
  const p = setup(2);
  destination(p.remote);
  return p;
});
const args = (rev, ids = ['DH-1', 'DH-2']) => ['retarget', ...ids, '--from', 'main', '--to', target, '--expect-ledger', rev];
const preview = (dir, spec) => task(dir, [...spec, '--json'], { as: coord, env });
const confirm = (spec, digest) => [...spec, '--confirm', digest, '--reason', 'Phase one', '--json'];
const apply = (dir, spec, digest, as = po) => task(dir, confirm(spec, digest), { as, env });
function refused(dir, remote, words, pattern, as = po) {
  const before = ledgerTip(remote);
  assert.match(task(dir, words, { as, env, fail: true }), pattern);
  assert.equal(ledgerTip(remote), before);
}

test('mixed preview and confirmation move only idle leaves and reopen review for the READY child', () => {
  const { project, remote, root } = fixtures.at('DONE');
  const tip = destination(remote);
  const entries = Array.from({ length: 11 }, (_, i) => ({ title: `Card ${i + 2}` }));
  entries[1].alias = 'child';
  entries.at(-1).dependencies = ['child'];
  task(project, ['new', '--batch', writeJsonFile(root, 'cards.json', entries), '--po', po, '--coordinator', coord,
    '--owner', po, '--implementer', 'pool:agents', '--json'], { as: po });
  for (const id of ['DH-2', 'DH-3', 'DH-6', 'DH-7', 'DH-8']) refine(project, id, coord);
  const child = link(project, 'DH-3', 'DH-2');
  assert.equal(child.status, 0, child.stderr);
  makeReady(project, 'DH-3');
  refine(project, 'DH-5', coord, { baseline: 'base/source', path: 'src/dh-6', dependencies: '[DH-7]' });
  refine(project, 'DH-10', coord, { integration: 'other' });
  makeReady(project, 'DH-6');
  task(project, ['claim', 'DH-6'], { as: 'codex:w1' });
  for (const [command, id] of [['groom-hold', 'DH-7'], ['start-hold', 'DH-8'], ['pause', 'DH-9']])
    task(project, [command, id, '--reason', 'Wait'], { as: coord });
  task(project, ['close', 'DH-11', '--kind', 'obsolete', '--reason', 'Old'], { as: po });
  const show = id => task(project, ['show', id, '--json']);
  const parent = show('DH-2');
  assert.equal(parent.meta.status, 'READY');
  const list = () => task(project, ['list', '--json']);
  const { ledger, settings } = list();
  const refs = () => git(remote, 'show-ref', '--heads').split('\n').filter(line => !line.endsWith('/hb/backlog'));
  const before = refs();
  const ids = ['DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7', 'DH-8', 'DH-9', 'DH-10', 'DH-1', 'DH-11'];
  const spec = args(ledger, ids);
  const result = run(project, [...spec, '--json'], { as: coord, cli: true, env });
  assert.equal(result.status, 0, result.stderr || result.stdout.slice(0, 100));
  const { tasks, digest, destinationTip } = JSON.parse(result.stdout);
  assert.equal(destinationTip, tip);
  assert.deepEqual(tasks.map(t => t.id), ids);
  assert.deepEqual(tasks.filter(t => t.move).map(t => t.nextStage), ['REFINING', 'IDEA', 'REFINING']);
  assert.deepEqual(tasks[0].proposed, { baseline: target, integration: target });
  assert.deepEqual(tasks[2].proposed, { baseline: 'base/source', integration: target });
  assert.deepEqual(tasks[2].dependencies, ['DH-7']);
  assert.equal(tasks[2].conflicts[0].task, 'DH-6');
  assert.equal(tasks[3].claim.actor, 'codex:w1');
  [/claim/, /groom-hold/, /start-hold/, /paused/, /different/, /DONE/, /CLOSED/].forEach((re, i) => assert.match(tasks[i + 3].reason, re));
  const human = task(project, spec, { as: coord, env });
  for (const row of tasks) {
    const line = human.split('\n').find(l => l.startsWith(row.id + ' '));
    for (const value of [row.version, row.stage, row.reason, row.nextStage, row.proposed?.baseline].filter(Boolean))
      assert.ok(line?.includes(value), `${value} missing in ${line}`);
  }
  for (const value of [digest, 'src/dh-6', 'DH-7', 'codex:w1']) assert.ok(human.includes(value));
  assert.match(preview(project, args(ledger, ['DH-2'])).tasks[0].reason, /parent/);
  assert.equal(ledgerTip(remote), ledger);
  assert.deepEqual(refs(), before);
  const dirty = taskPath(project, 'DH-12');
  fs.appendFileSync(dirty, 'Local note\n');
  const moved = apply(project, spec, digest);
  assert.equal(ledgerTip(remote), moved.commit);
  assert.equal(git(remote, 'rev-parse', moved.commit + '^'), ledger);
  assert.deepEqual(refs(), before);
  assert.deepEqual(list().settings, settings);
  assert.match(fs.readFileSync(dirty, 'utf8'), /Local note/);
  const changes = git(remote, 'diff', '--name-only', ledger, moved.commit).split('\n');
  assert.deepEqual(changes.filter(f => f.startsWith('tasks/')).map(f => f.split(' ')[0]), ['tasks/dh-2', 'tasks/dh-3', 'tasks/dh-4', 'tasks/dh-5']);
  const receipts = changes.filter(f => f.startsWith('receipts/')).map(f => JSON.parse(git(remote, 'show', `${moved.commit}:${f}`)));
  assert.equal(receipts.length, 5);
  for (const row of tasks.slice(0, 3)) {
    const card = show(row.id);
    assert.equal(card.derived.stage, row.nextStage);
    assert.equal(card.meta.integration, target);
    assert.equal(card.meta.baseline, row.proposed.baseline);
    const own = receipts.filter(r => r.task === row.id);
    const draft = own.find(r => r.type === 'draft');
    assert.equal(draft.taskVersion, card.version);
    assert.equal(draft.actor.id, po);
    const scope = own.find(r => r.type === 'scope-change');
    if (row.stage === 'IDEA') {
      assert.equal(draft.filed, true);
      assert.equal(draft.reason, 'Phase one');
      assert.equal(scope, undefined);
      assert.ok(!card.derived.regrill);
    } else {
      assert.equal(scope.reason, 'Phase one');
      assert.equal(scope.regrill, true);
      assert.equal(scope.actor.id, po);
    }
  }
  const after = show(parent.id);
  assert.equal(after.meta.status, 'REFINING');
  assert.equal(after.version, parent.version);
  assert.equal(after.meta.integration, 'main');
  const repeat = args(moved.commit, ids);
  const again = preview(project, repeat);
  assert.ok(again.tasks.slice(0, 3).every(t => /already/.test(t.reason)));
  apply(project, repeat, again.digest);
  assert.equal(ledgerTip(remote), moved.commit);
  assert.deepEqual(task(project, ['verify', '--json']).problems, []);
  refused(project, remote, ['ready', 'DH-3', '--channel', 'Approval'], /grill|review/i);
  task(project, ['record', 'DH-3', 'grill', '--file', writeJsonFile(root, 'review.json', { findings: [] })], { as: 'claude:independent' });
  const stage = () => task(project, ['status', 'DH-3', '--json']).stage;
  assert.equal(stage(), 'REFINING');
  task(project, ['ready', 'DH-3', '--channel', 'Approval'], { as: po });
  assert.equal(stage(), 'READY');
});

test('retarget skips declared and groom split parents before their first child exists', () => {
  const p = pair();
  const file = taskPath(p.project, 'DH-1');
  fs.writeFileSync(file, setField(fs.readFileSync(file, 'utf8'), 'expected_children', 'DH-3'));
  task(p.project, ['save', 'DH-1'], { as: coord });
  groomRun(p.project, { id: 'DH-2' });
  const dir = linked(p), ledger = ledgerTip(p.remote), spec = args(ledger);
  const plan = preview(dir, spec);
  assert.deepEqual(plan.tasks.map(t => t.move), [false, false]);
  for (const row of plan.tasks) assert.match(row.reason, /parent/);
  apply(dir, spec, plan.digest);
  assert.equal(ledgerTip(p.remote), ledger);
});

test('retarget back to a fast-lane version still requires independent review', () => {
  const { project, remote, root } = pair();
  const id = 'DH-1';
  const main = { integration: { allow: [{ target: 'main', actors: [coord] }] } };
  importCommits(remote, 'refs/heads/main', [{ files: { 'harness.json': JSON.stringify(main) } }]);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: po });
  task(project, ['fast-lane', id, '--attest', 'observable'], { as: coord });
  const status = () => task(project, ['status', id, '--json']);
  const original = status();
  assert.ok(original.fastLane);
  for (const [from, to] of [['main', target], [target, 'main']]) {
    const spec = ['retarget', id, '--from', from, '--to', to, '--expect-ledger', ledgerTip(remote)];
    apply(project, spec, preview(project, spec).digest);
  }
  assert.equal(status().version, original.version);
  const ready = ['ready', id, '--channel', 'Approval'];
  refused(project, remote, ready, /grill|review/i);
  task(project, ['record', id, 'grill', '--file', writeJsonFile(root, 'review.json', { findings: [] })], { as: 'claude:independent' });
  task(project, ready, { as: po });
  assert.equal(status().stage, 'READY');
  assert.deepEqual(task(project, ['verify', '--json']).problems, []);
});

test('a retarget names the accepted defect it takes back with the reviews', () => {
  // The reviewed commit was merged by hand, so the released task holds no unfinished work and may move (DH-3087).
  const { project, remote, root } = fixtures.claimed(), id = 'DH-1';
  destination(remote);
  const record = (type, fields, as) => task(project, ['record', id, type, '--file', writeJsonFile(root, 'record.json', fields), '--json'], { as }).receipt;
  const head = commitOnTaskBranch(project, id);
  const receipt = record('review', { head, findings: [{ id: 'B1', severity: 'blocker', text: 'B1 breaks' }] }, 'claude:reviewer');
  record('adjudication', { subject: 'code', dispositions: [{ receipt, finding: 'B1', disposition: 'accepted' }] }, coord);
  git(project, 'push', '-q', 'origin', `${head}:refs/heads/main`);
  task(project, ['release', id, '--reason', 'reassigned'], { as: coord });
  const spec = args(ledgerTip(remote), [id]);
  const moved = run(project, confirm(spec, preview(project, spec).digest), { as: po, env });
  assert.equal(moved.status, 0, moved.stderr);
  assert.ok(moved.stderr.includes(`${receipt}#B1`), moved.stderr);
  assert.equal(JSON.parse(moved.stdout).tasks[0].move, true);
});

test('linked worktree reads primary paused groom and leaves an unnamed launch intact', () => {
  const p = pair(), dir = linked(p), spec = args(ledgerTip(p.remote));
  const journal = path.join(p.project, '.harness/runs.jsonl');
  fs.writeFileSync(journal, JSON.stringify({ task: 'DH-1', run: 'waiting', workflow: 'hornbook-groom', verdict: 'paused' }));
  const plan = preview(dir, spec);
  assert.match(plan.tasks[0].reason, /waiting.*paused/);
  assert.ok(plan.tasks[1].move);
  const release = takeTaskLaunchLock(p.project, 'DH-2', coord, 'launch');
  try {
    refused(dir, p.remote, confirm(spec, plan.digest), /stale.*DH-2.*launch/i);
    assert.match(preview(dir, spec).tasks[1].reason, /launch/);
  } finally { release(); }
  const attempt = beginTaskAttempt(p.project, 'DH-2', 'hornbook-groom', 'Groom', [], path.join(p.root, 'launch.log'));
  const before = fs.readFileSync(attempt.file, 'utf8');
  refused(dir, p.remote, confirm(spec, plan.digest), /stale.*DH-2.*launch/i);
  assert.equal(fs.readFileSync(attempt.file, 'utf8'), before);
  fs.writeFileSync(attempt.file, 'null');
  assert.match(preview(dir, spec).tasks[1].reason, /unknown/i);
  fs.writeFileSync(journal, JSON.stringify({ task: 'DH-1', run: 42 }));
  assert.match(preview(dir, spec).tasks[0].reason, /unknown/);
  fs.writeFileSync(journal, '{');
  refused(dir, p.remote, confirm(spec, plan.digest), /damaged|unknown/i);
});

test('a groom named in a linked worktree still blocks a move from the primary checkout', () => {
  const p = pair(), dir = linked(p), spec = args(ledgerTip(p.remote));
  const plan = preview(p.project, spec);
  const attempt = beginTaskAttempt(dir, 'DH-1', 'hornbook-groom', 'Groom', [], path.join(p.root, 'launch.log'));
  appendRunsLine(dir, { task: 'DH-1', run: 'linked', workflow: 'hornbook-groom' });
  fs.unlinkSync(attempt.file);
  appendRunsLine(dir, { run: 'linked', verdict: 'paused' });
  refused(p.project, p.remote, confirm(spec, plan.digest), /stale.*DH-1.*linked.*paused/i);
  assert.match(preview(p.project, spec).tasks[0].reason, /linked.*paused/);
  appendRunsLine(dir, { run: 'linked', verdict: 'passed' });
  assert.equal(preview(p.project, spec).digest, plan.digest);
});

test('authority comes from each task PO or their recorded delegate', () => {
  const { project, remote } = pair();
  refine(project, 'DH-1', coord, { po: coord });
  const spec = args(ledgerTip(remote));
  refused(project, remote, confirm(spec, preview(project, spec).digest), /DH-2.*PO/, coord);
  task(project, ['delegate', 'DH-2', '--role', 'po', '--delegate', coord, '--channel', 'Approved'], { as: po });
  const fresh = args(ledgerTip(remote));
  assert.equal(apply(project, fresh, preview(project, fresh).digest, coord).commit, ledgerTip(remote));
});

test('private route checks protection and each landing permission, including before send', () => {
  const p = pair();
  refine(p.project, 'DH-2', coord, { coordinator: 'claude:other' });
  const both = manifest([coord, 'claude:other']);
  destination(p.remote, both);
  writeJsonFile(p.project, 'harness.json', both);
  git(p.project, 'add', 'harness.json');
  git(p.project, 'commit', '-qm', 'Public permissions');
  git(p.project, 'push', '-q', 'origin', 'main');
  const { privateRepo } = privateRoute(p), dir = linked(p), spec = args(ledgerTip(privateRepo));
  for (const [data, error] of [
    [manifest([coord, 'claude:other'], { protected: ['refs/heads/' + target] }), /protected/],
    [manifest([coord, 'claude:other'], { protected: ['*'] }), /malformed/],
    [manifest(), /DH-2.*lander/],
    [null, /unknown/],
    ['\uFEFF' + JSON.stringify(both), /unknown/],
    [manifest([coord, 'claude:other'], { mergeMessageSuffix: 3 }), /integration\.mergeMessageSuffix/],
  ]) {
    destination(privateRepo, data);
    const plan = preview(dir, spec);
    refused(dir, privateRepo, confirm(spec, plan.digest), error);
  }
  destination(privateRepo, both);
  const plan = preview(dir, spec);
  destination(privateRepo, both);
  refused(dir, privateRepo, confirm(spec, plan.digest), /stale/);
  const fresh = preview(dir, spec);
  // Lose the destination after the local ledger commit is built, before its push.
  let built = false;
  setGitSpawn({ spawn(command, words, options, start) {
    const result = spawnSync(start.command, start.args, { ...options, windowsHide: true });
    if (words[0] === 'fast-import' && result.status === 0) {
      git(privateRepo, 'update-ref', '-d', 'refs/heads/' + target);
      built = true;
    }
    return result;
  } });
  try { refused(dir, privateRepo, confirm(spec, fresh.digest), /unknown|stale/); }
  finally { setGitSpawn(); }
  assert.ok(built);
  destination(privateRepo, both);
  assert.equal(apply(dir, spec, preview(dir, spec).digest).commit, ledgerTip(privateRepo));
});

test('contention or a different selection invalidates the plan with no partial move', () => {
  const p = pair(), { project, remote } = p;
  const rev = ledgerTip(remote), spec = args(rev);
  const { digest } = preview(project, spec);
  for (const ids of [[], ['*'], ['DH-99']]) refused(project, remote, args(rev, ids), /select distinct task IDs|no task DH-99/);
  refused(project, remote, spec.slice(0, -2), /expect-ledger/);
  refused(project, remote, [...spec, '--to', 'main'], /different/);
  refused(project, remote, [...spec, '--to', 'bad branch'], /branch/);
  refused(project, remote, [...spec, '--confirm', digest], /reason/);
  refused(project, remote, [...spec, '--confirm', digest, '--reason', '--dry-run'], /reason/);
  refused(project, remote, confirm(args(rev, ['DH-1']), digest), /stale/);
  const dry = task(project, [...confirm(spec, digest), '--dry-run'], { as: po });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.receipts.length, 4);
  assert.equal(ledgerTip(remote), rev);
  armRace(second(p, 'winner'), p, ['lesson', 'Winner edit', '--task', 'DH-1', '--as', coord]);
  assert.match(task(project, confirm(spec, digest), { as: po, fail: true, env }), /stale.*preview/);
  const winner = ledgerTip(remote);
  assert.equal(git(remote, 'rev-parse', winner + '^'), rev);
  assert.match(task(project, ['show', 'DH-1', '--json'], { env }).raw, /Winner edit/);
  const idle = preview(project, args(winner));
  assert.ok(idle.tasks.every(t => t.move));
  git(remote, 'update-ref', 'refs/heads/hb/task/DH-1', 'refs/heads/main');
  importCommits(remote, 'refs/heads/hb/task/DH-1', [{ files: { 'draft.md': 'Work in progress' } }]);
  refused(project, remote, confirm(args(winner), idle.digest), /stale.*DH-1.*unfinished/);
  const settings = { integration: 'new-default', legacyIntegration: 'main', legacyRetiredHead: git(remote, 'rev-parse', 'main') };
  const [retired] = importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': JSON.stringify(settings) } }]);
  const row = preview(project, args(retired)).tasks[0];
  assert.equal(row.effective, settings.integration);
  assert.match(row.reason, /retired/);
  assert.equal(row.move, false);
});

test('retarget distinguishes absent ledger settings from unreadable retirement settings', () => {
  const { project, remote } = pair();
  const settings = text => args(importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': text } }])[0]);
  assert.ok(preview(project, settings(null)).tasks.every(t => t.move));
  refused(project, remote, settings('{'), /hb\.json/);
});
