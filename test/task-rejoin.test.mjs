import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { statePath } from '../src/names.mjs';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { ledgerPush } from './lock-race.mjs';
import { advance, clone, fixtures, git, importCommits, ledgerTip, makeReady, refine, run, snapshot, task, writeJsonFile } from './backlog-helpers.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0',
  GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });
const as = 'claude:coord';
const args = ['rejoin', '--trusted-source', 'isolated', '--trusted-destination', 'origin', '--integration', 'main', '--json'];
const preview = p => task(p.project, args, { as, cli: true });
const apply = digest => [...args, '--confirm', digest];
const offered = p => task(p.project, ['next', '--parallel', '1', '--json'], { as: 'codex:w1' }).tasks;
const common = blankOwner => snapshot(blankOwner ? 'rejoin-default-owner' : 'rejoin-base', () => {
  const p = fixtures.tasks(4);
  const { project } = p;
  if (blankOwner) {
    task(project, ['role-default', 'owner=human:robert'], { as: 'human:robert' });
    refine(project, 'DH-1', as, { owner: '' });
  }
  for (const id of ['DH-1', 'DH-2', 'DH-3']) makeReady(project, id);
  makeReady(project, 'DH-4');
  task(project, ['claim', 'DH-4'], { as: 'codex:w1' });
  advance(project, 'DH-4', 'DONE');
  task(project, ['claim', 'DH-2'], { as: 'codex:w1' });
  advance(project, 'DH-2', 'VERIFY');
  return p;
});

const pair = (variant = 'same') => snapshot('rejoin-' + variant, () => {
  const p = common(variant === 'owner');
  const { project, root, remote } = p;
  if (variant === 'reject') advance(project, 'DH-2', 'ACCEPTANCE');
  const source = path.join(root, 'isolated.git');
  git(root, 'clone', '-q', '--bare', remote, source);
  const other = clone(root, source, 'other');
  git(project, 'remote', 'add', 'isolated', source);
  git(project, 'checkout', '-q', 'main');
  git(project, 'commit', '-q', '--allow-empty', '-m', 'shared baseline advanced');
  git(project, 'push', '-q', 'origin', 'main');
  for (const dir of [other, project]) {
    if (dir === other && ['different', 'empty', 'incomplete', 'contradictory'].includes(variant)) {
      const base = git(dir, 'rev-parse', 'main');
      const reviewedHead = git(dir, 'rev-parse', 'origin/hb/task/DH-2');
      if (variant === 'contradictory') git(dir, 'merge', '-q', '--squash', reviewedHead);
      else if (variant !== 'empty') {
        fs.writeFileSync(path.join(dir, 'changed'), 'different integration');
        git(dir, 'add', 'changed');
      }
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'independently checked outcome');
      git(dir, 'push', '-q', 'origin', 'main');
      const head = git(dir, 'rev-parse', 'HEAD');
      task(dir, ['record', 'DH-2', 'recheck', '--file', writeJsonFile(root, 'check.json',
        { subject: 'code', head, findings: [] })], { as: 'claude:reviewer' });
      task(dir, ['record', 'DH-2', 'verify', '--file', writeJsonFile(root, 'verify.json',
        { integration: 'main', integrated: head, range: { base, head }, reviewedHead, checks: variant === 'incomplete' ? []
          : [{ name: 'test', exitCode: 0, ...(variant === 'contradictory' && { timedOut: true, result: 'fail' }) }] })], { as });
    }
    if (variant === 'reject' && dir === other) {
      task(dir, ['reject', 'DH-2', '--to', 'REVIEW', '--reason', 'review again', '--channel', 'test'], { as: 'human:robert' });
    } else advance(dir, 'DH-2', 'DONE');
    task(dir, ['optimise', 'add', '--option', dir === other ? 'isolated' : 'shared', '--effect', 'e', '--evidence', 'r', '--status', 'works'], { as });
  }
  task(project, ['lesson', 'keep this note', '--task', 'DH-1'], { as });
  task(other, ['claim', 'DH-1'], { as: 'codex:w1' });
  if (variant === 'owner') {
    task(other, ['role-default', 'owner=human:other', '--channel', 'isolated handoff'], { as: 'human:robert' });
    advance(other, 'DH-1', 'ACCEPTANCE');
    task(other, ['accept', 'DH-1', '--channel', 'test'], { as: 'human:other' });
  } else advance(other, 'DH-1', 'DONE');
  task(other, ['claim', 'DH-3'], { as: 'codex:w1' });
  git(project, 'fetch', '-q', 'isolated');
  if (variant !== 'missing') git(project, 'merge', '-qm', 'integrate isolated work', 'isolated/main');
  git(project, 'push', '-q', 'origin', 'main', 'refs/remotes/isolated/hb/task/DH-1:refs/heads/hb/task/DH-1');
  return { ...p, source, other };
});

test('preview, preservation and completion on diverged private ledgers', () => {
  const p = pair();
  const authorization = writeJsonFile(p.root, 'handover.json', {
    owner: 'human:robert', delegate: 'codex:new', roles: ['coordinator'], tasks: ['DH-4'],
    words: 'Appoint codex:new as coordinator for DH-4.', source: 'fixture chat',
  });
  task(p.other, ['handover', 'DH-4', '--authorization', authorization], { as: 'codex:new' });
  const before = ledgerTip(p.remote), source = ledgerTip(p.source);
  assert.match(JSON.stringify(offered(p)), /DH-1/);
  const plan = preview(p);
  console.log(JSON.stringify(plan));
  assert.equal(plan.source, source);
  assert.equal(plan.destination, before);
  assert.notEqual(git(p.remote, 'rev-parse', 'main^1'), git(p.source, 'rev-parse', 'main^'));
  assert.equal(ledgerTip(p.source), source);
  assert.equal(plan.integration, git(p.remote, 'rev-parse', 'main'));
  assert.deepEqual(plan.transfer, ['DH-1']);
  assert.deepEqual(plan.retained, ['DH-2']);
  assert.match(plan.omitted.join(), /DH-3.*claim/);
  assert.match(plan.omitted.join(), /optimisation/);
  assert.match(plan.omitted.join(), /DH-4: .*grant/);
  assert.equal(ledgerTip(p.remote), before);
  task(p.project, apply(plan.digest), { as, cli: true });
  const after = ledgerTip(p.remote);
  assert.equal(git(p.remote, 'show', '-s', '--format=%P', after), before);
  assert.equal(git(p.remote, 'diff', '--name-only', before, after, '--', 'optimisation.jsonl', 'receipts/DH-2', 'receipts/DH-4', 'versions'), '');
  assert.equal(git(p.remote, 'diff', '--diff-filter=MD', '--name-only', before, after, '--', 'receipts'), '');
  assert.equal(git(p.project, 'diff', '--name-only', source, after, '--', 'receipts/DH-1'), '');
  assert.equal(task(p.project, ['verify', '--json'], { cli: true }).ok, true);
  const card = task(p.project, ['show', 'DH-1', '--json']);
  assert.equal(card.derived.stage, 'DONE');
  assert.equal(card.sections.notes.match(/keep this note/g).length, 1);
  assert.match(card.sections.summary, /human:robert/);
  assert.doesNotMatch(JSON.stringify(offered(p)), /DH-1/);
  const again = preview(p);
  assert.deepEqual(again.transfer, []);
  task(p.project, apply(again.digest), { as });
  assert.equal(ledgerTip(p.remote), after);
  assert.equal(ledgerTip(p.source), source);
});

test('refuse conflicting rechecked outcomes despite a common review, with a transferable neighbour', () => {
  const p = pair('different'), before = ledgerTip(p.remote);
  const result = run(p.project, args, { as, cli: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DH-2: conflicting accepted changes/);
  assert.deepEqual(JSON.parse(result.stdout).transfer, ['DH-1']);
  assert.match(task(p.project, apply('invalid'), { as, fail: true }), /conflicting accepted changes/);
  assert.equal(ledgerTip(p.remote), before);
});

for (const [variant, reason] of [['empty', /unprovable empty/], ['incomplete', /incomplete counted verification/], ['contradictory', /incomplete counted verification/]]) {
  test('refuse ' + variant + ' acceptance beside a valid completion', () => {
    const p = pair(variant), before = ledgerTip(p.remote);
    const result = run(p.project, args, { as });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.deepEqual(JSON.parse(result.stdout).transfer, ['DH-1']);
    assert.equal(ledgerTip(p.remote), before);
  });
}

test('refuse an owner authorized only by the isolated default', () => {
  const p = pair('owner'), before = ledgerTip(p.remote);
  assert.match(task(p.project, args, { as, fail: true }), /DH-1: .*shared owner/);
  assert.equal(ledgerTip(p.remote), before);
});

test('refuse a rejection of the verification accepted on the shared queue', () => {
  const p = pair('reject'), before = ledgerTip(p.remote);
  const result = run(p.project, args, { as });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DH-2: .*rejection/);
  assert.deepEqual(JSON.parse(result.stdout).transfer, ['DH-1']);
  assert.equal(ledgerTip(p.remote), before);
});

test('refuse new verification on a destination declaring checks none', () => {
  const p = pair(), before = ledgerTip(p.remote);
  const plan = preview(p);
  const release = statePath(p.project, 'releases', 'r1');
  const shared = path.join(release, 'archon/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true });
  writeJsonFile(statePath(p.project), 'active.json', { release: 'r1' });
  writeJsonFile(release, 'release.json', { checks: 'none' });
  writeJsonFile(shared, 'checks-declaration.json', { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
  for (const command of [args, apply(plan.digest)])
    assert.match(task(p.project, command, { as, fail: true }), /active release declares checks: none/);
  assert.equal(ledgerTip(p.remote), before);
});

test('respect Git file transport denials during preview and confirmation', () => {
  const p = pair(), before = ledgerTip(p.remote), source = ledgerTip(p.source);
  const plan = preview(p);
  for (const [key, value, env] of [
    ['protocol.allow', 'never', {}],
    ['protocol.file.allow', 'user', { GIT_PROTOCOL_FROM_USER: '0' }],
    ['protocol.file.allow', 'never', {}],
  ]) {
    git(p.project, 'config', key, value);
    for (const command of [args, apply(plan.digest)]) {
      const result = run(p.project, command, { as, env });
      assert.equal(result.status, 1, key);
      assert.match(result.stderr, /local Git transport is disabled/);
      assert.equal(ledgerTip(p.remote), before);
      assert.equal(ledgerTip(p.source), source);
    }
    git(p.project, 'config', '--unset', key);
  }
});

test('bind local reads even when Git rewrites the resolved symlink path', () => {
  const p = pair(), alias = path.join(p.root, 'link.git');
  fs.symlinkSync(p.source, alias, 'junction');
  git(p.project, 'remote', 'set-url', 'isolated', alias);
  git(p.project, 'config', 'url.' + p.remote + '.insteadOf', fs.realpathSync(p.source));
  const plan = preview(p);
  assert.equal(plan.source, ledgerTip(p.source));
  assert.deepEqual(plan.transfer, ['DH-1']);
});

test('refuse missing integrated code, invalid evidence and unrelated ledgers', () => {
  const missing = pair('missing'), tip = ledgerTip(missing.remote);
  assert.match(task(missing.project, args, { as, fail: true }), /missing integrated code/);
  assert.equal(ledgerTip(missing.remote), tip);
  const p = pair(), before = ledgerTip(p.remote);
  importCommits(p.source, 'refs/heads/hb/backlog', [{ files: { 'receipts/DH-3/bad.json': '{}' } }]);
  assert.match(task(p.project, args, { as, fail: true }), /invalid ledger evidence/);
  const unrelated = path.join(p.root, 'unrelated.git');
  git(p.root, 'init', '-q', '--bare', unrelated);
  importCommits(unrelated, 'refs/heads/hb/backlog', [{}]);
  importCommits(unrelated, 'refs/heads/main', [{}]);
  git(p.project, 'remote', 'set-url', 'isolated', unrelated);
  assert.match(task(p.project, args, { as, fail: true }), /unrelated ledger/);
  assert.equal(ledgerTip(p.remote), before);
});

test('refuse an unauthorized actor, invalid confirmation and a stale plan', () => {
  const p = pair(), before = ledgerTip(p.remote);
  const plan = preview(p);
  assert.match(task(p.project, apply(plan.digest), { as: 'codex:stranger', fail: true }), /coordinator required/);
  assert.match(task(p.project, apply('wrong'), { as, fail: true }), /invalid confirmation/);
  task(p.other, ['lesson', 'source moved', '--task', 'DH-3'], { as });
  assert.match(task(p.project, apply(plan.digest), { as, fail: true }), /changed plan/);
  assert.equal(ledgerTip(p.remote), before);
});

for (const mode of ['source drift', 'integration drift', 'lost reply']) test('connection retry with ' + mode, () => {
  const p = pair(), before = ledgerTip(p.remote);
  const plan = preview(p);
  let pushes = 0;
  setGitSpawn({
    sleep() {},
    spawn(command, argv, options) {
      const real = () => spawnSync(command, argv, { ...options, windowsHide: true });
      if (['ls-remote', 'fetch', 'push'].includes(argv[0])) assert.equal(options.env.GIT_ALLOW_PROTOCOL, 'file');
      if (!ledgerPush(command, argv)) return real();
      pushes++;
      if (mode === 'lost reply') assert.equal(real().status, 0);
      if (mode === 'integration drift') importCommits(p.remote, 'refs/heads/main', [{}]);
      else importCommits(p.source, 'refs/heads/hb/backlog', [{}]);
      return { status: 1, signal: null, stdout: '', stderr: 'Connection reset by peer' };
    },
  });
  let result;
  try { result = run(p.project, apply(plan.digest), { as }); } finally { setGitSpawn(); }
  assert.equal(pushes, 1, result.stderr);
  if (mode === 'lost reply') {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(p.remote, 'rev-parse', 'hb/backlog^'), before);
  } else {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /heads changed/);
    assert.equal(ledgerTip(p.remote), before);
  }
});
