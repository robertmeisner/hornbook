import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { statePath } from '../src/names.mjs';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { ledgerPush } from './lock-race.mjs';
import { advance, clone, fixtures, git, importCommits, ledgerTip, link, makeReady, refine, run, snapshot, task, writeJsonFile } from './backlog-helpers.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0',
  GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });
const as = 'claude:coord';
const args = ['rejoin', '--trusted-source', 'isolated', '--trusted-destination', 'origin', '--integration', 'main', '--json'];
const preview = p => task(p.project, args, { as, cli: true });
const apply = digest => [...args, '--confirm', digest];
const offered = p => task(p.project, ['next', '--parallel', '1', '--json'], { as: 'codex:w1' }).tasks;
// Writes the stage `status` into the cards of `ids`, as an older release leaves them: in a commit with hb's own message.
function setCards(repo, ids, status) {
  const files = git(repo, 'ls-tree', '-r', '--name-only', 'hb/backlog', '--', 'tasks').split('\n').filter((file) => ids.includes(/^tasks\/(dh-\d+) /.exec(file)?.[1].toUpperCase()));
  assert.equal(files.length, ids.length);
  importCommits(repo, 'refs/heads/hb/backlog', [{ message: git(repo, 'log', '-1', '--format=%B', 'hb/backlog'), files: Object.fromEntries(files.map((file) => [file, git(repo, 'show', 'hb/backlog:' + file).replace(/^status: .*$/m, 'status: ' + status) + '\n'])) }]);
}
// DH-4 and DH-5 are finished, and so is DH-6, the parent of DH-5. The cards of DH-4 and DH-6 are stale. DH-7 is the
// parent of DH-1, which only the isolated copy of pair() finishes.
const common = () => snapshot('rejoin-base', () => {
  const p = fixtures.tasks(7);
  const { project } = p;
  for (const id of ['DH-1', 'DH-2', 'DH-3']) makeReady(project, id);
  for (const id of ['DH-4', 'DH-5']) {
    makeReady(project, id);
    task(project, ['claim', id], { as: 'codex:w1' });
    advance(project, id, 'DONE');
  }
  assert.equal(link(project, 'DH-5', 'DH-6').status, 0);
  assert.equal(link(project, 'DH-1', 'DH-7').status, 0);
  task(project, ['claim', 'DH-2'], { as: 'codex:w1' });
  advance(project, 'DH-2', 'VERIFY');
  setCards(p.remote, ['DH-4', 'DH-6'], 'READY');
  return p;
});

// Cuts an isolated copy from the shared state: a bare `source`, its clone `other`, and one more commit on the shared branch.
function isolate({ project, root, remote }) {
  const source = path.join(root, 'isolated.git');
  git(root, 'clone', '-q', '--bare', remote, source);
  const other = clone(root, source, 'other');
  git(project, 'remote', 'add', 'isolated', source);
  git(project, 'checkout', '-q', 'main');
  git(project, 'commit', '-q', '--allow-empty', '-m', 'shared baseline advanced');
  git(project, 'push', '-q', 'origin', 'main');
  return { source, other };
}
// Brings the isolated code and the named task branches to the shared copy; `merge: false` leaves the code out.
function bringCode(project, ids, { merge = true } = {}) {
  git(project, 'fetch', '-q', 'isolated');
  if (merge) git(project, 'merge', '-qm', 'integrate isolated work', 'isolated/main');
  git(project, 'push', '-q', 'origin', 'main', ...ids.map((id) => `refs/remotes/isolated/hb/task/${id}:refs/heads/hb/task/${id}`));
}

const pair = (variant = 'same') => snapshot('rejoin-' + variant, () => {
  const p = common();
  const { project } = p;
  const { source, other } = isolate(p);
  for (const dir of [other, project]) {
    advance(dir, 'DH-2', 'DONE');
    task(dir, ['optimise', 'add', '--option', dir === other ? 'isolated' : 'shared', '--effect', 'e', '--evidence', 'r', '--status', 'works'], { as });
  }
  task(project, ['lesson', 'keep this note', '--task', 'DH-1'], { as });
  task(other, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(other, 'DH-1', 'DONE');
  task(other, ['claim', 'DH-3'], { as: 'codex:w1' });
  bringCode(project, ['DH-1'], { merge: variant !== 'missing' });
  return { ...p, source, other };
});

// What the isolated copy of faultyPair() recorded for each task, and the reason it must be refused for. DH-1 is sound.
const FAULTS = {
  'DH-2': 'conflicting accepted changes', // another outcome than the shared one
  'DH-3': 'unprovable empty accepted change',
  'DH-4': 'invalid or incomplete counted verification and acceptance', // no check recorded
  'DH-5': 'invalid or incomplete counted verification and acceptance', // a check that timed out and failed with exit code 0
  'DH-6': 'decision requires shared owner authority', // its owner stands only in the isolated copy's role default
  'DH-7': 'isolated rejection conflicts with shared acceptance',
  'DH-8': 'completed card without acceptance evidence', // set to DONE by hand
  'DH-9': 'completed card without acceptance evidence', // the parent of DH-8, set to DONE by hand like it
};
function faultyPair() {
  const p = fixtures.tasks(9);
  const { project, root } = p;
  const start = (dir, id, stage) => { task(dir, ['claim', id], { as: 'codex:w1' }); advance(dir, id, stage); };
  task(project, ['role-default', 'owner=human:robert'], { as: 'human:robert' });
  refine(project, 'DH-6', as, { owner: '' });
  for (const id of ['DH-1', ...Object.keys(FAULTS)].filter((id) => id !== 'DH-9')) makeReady(project, id);
  assert.equal(link(project, 'DH-8', 'DH-9').status, 0);
  for (const id of ['DH-2', 'DH-3', 'DH-4', 'DH-5']) start(project, id, 'VERIFY');
  start(project, 'DH-7', 'ACCEPTANCE');
  const { source, other } = isolate(p);

  // An isolated landing of `id`: `change` leaves its result in the index, and `checks` are the ones it recorded.
  const land = (id, change, checks) => {
    const base = git(other, 'rev-parse', 'main'), reviewedHead = git(other, 'rev-parse', `origin/hb/task/${id}`);
    change(reviewedHead);
    git(other, 'commit', '-q', '--allow-empty', '-m', 'independently checked outcome');
    git(other, 'push', '-q', 'origin', 'main');
    const head = git(other, 'rev-parse', 'HEAD');
    task(other, ['record', id, 'recheck', '--file', writeJsonFile(root, 'check.json', { subject: 'code', head, findings: [] })], { as: 'claude:reviewer' });
    task(other, ['record', id, 'verify', '--file', writeJsonFile(root, 'verify.json',
      { integration: 'main', integrated: head, range: { base, head }, reviewedHead, checks })], { as });
    advance(other, id, 'DONE');
  };
  const writes = (file) => () => {
    fs.writeFileSync(path.join(other, file), 'different integration');
    git(other, 'add', file);
  };
  const passed = { name: 'test', exitCode: 0 };
  git(other, 'checkout', '-q', 'main');
  land('DH-2', writes('changed'), [passed]);
  land('DH-3', () => {}, [passed]);
  land('DH-4', writes('unchecked'), []);
  land('DH-5', (reviewed) => git(other, 'merge', '-q', '--squash', reviewed), [{ ...passed, timedOut: true, result: 'fail' }]);
  task(other, ['reject', 'DH-7', '--to', 'REVIEW', '--reason', 'review again', '--channel', 'test'], { as: 'human:robert' });
  start(other, 'DH-1', 'DONE');
  task(other, ['role-default', 'owner=human:other', '--channel', 'isolated handoff'], { as: 'human:robert' });
  start(other, 'DH-6', 'ACCEPTANCE');
  task(other, ['accept', 'DH-6', '--channel', 'test'], { as: 'human:other' });

  setCards(source, ['DH-8', 'DH-9'], 'DONE');

  for (const id of ['DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-7']) advance(project, id, 'DONE');
  bringCode(project, ['DH-1', 'DH-6']);
  return { ...p, source, other };
}

test('preview, preservation and completion on diverged private ledgers', () => {
  const p = pair();
  // The isolated copy's own writes set the stale cards of finished tasks right again; an older release leaves the parent's.
  const right = (repo) => ['dh-4', 'dh-6'].map((id) => /^status: (\w+)$/m.exec(git(repo, 'grep', '-h', '^status:', 'hb/backlog', '--', 'tasks/' + id + ' *'))[1]);
  setCards(p.source, ['DH-6'], 'DONE');
  assert.deepEqual(right(p.source), ['DONE', 'DONE']);
  const { blocked, omitted } = preview(p);
  assert.deepEqual(blocked, []);
  assert.match(omitted.join(), /DH-7: .*parent/);
  for (const id of ['DH-4', 'DH-6', 'DH-7']) {
    const authorization = writeJsonFile(p.root, 'handover.json', {
      owner: 'human:robert', delegate: 'codex:new', roles: ['coordinator'], tasks: [id],
      words: 'Appoint codex:new as coordinator for ' + id + '.', source: 'fixture chat',
    });
    task(p.other, ['handover', id, '--authorization', authorization], { as: 'codex:new' });
  }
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
  assert.match(plan.omitted.join(), /DH-6: .*grant/);
  assert.match(plan.omitted.join(), /DH-7: .*grant/);
  assert.equal(ledgerTip(p.remote), before);
  task(p.project, apply(plan.digest), { as, cli: true });
  const after = ledgerTip(p.remote);
  assert.equal(git(p.remote, 'show', '-s', '--format=%P', after), before);
  assert.equal(git(p.remote, 'diff', '--name-only', before, after, '--', 'optimisation.jsonl', 'receipts/DH-2', 'receipts/DH-4', 'receipts/DH-7', 'versions'), '');
  assert.equal(git(p.remote, 'diff', '--diff-filter=MD', '--name-only', before, after, '--', 'receipts'), '');
  assert.equal(git(p.project, 'diff', '--name-only', source, after, '--', 'receipts/DH-1'), '');
  assert.equal(task(p.project, ['verify', '--json'], { cli: true }).ok, true);
  const card = task(p.project, ['show', 'DH-1', '--json']);
  assert.equal(card.derived.stage, 'DONE');
  assert.equal(task(p.project, ['show', 'DH-7', '--json']).derived.stage, 'DONE');
  assert.equal(card.sections.notes.match(/keep this note/g).length, 1);
  assert.match(card.sections.summary, /human:robert/);
  assert.doesNotMatch(JSON.stringify(offered(p)), /DH-1/);
  const again = preview(p);
  assert.deepEqual(again.transfer, []);
  task(p.project, apply(again.digest), { as });
  assert.equal(ledgerTip(p.remote), after);
  assert.equal(ledgerTip(p.source), source);
});

test('refuse each unproven completion for its own reason, and move nothing, not even the sound task beside them', () => {
  const p = faultyPair(), before = ledgerTip(p.remote);
  // The reasons printed for a person, by task, and what the report would still transfer.
  const ask = (command, options) => {
    const { status, stdout, stderr } = run(p.project, command, { as, ...options });
    return { status, transfer: stdout && JSON.parse(stdout).transfer, refused: Object.fromEntries([...stderr.matchAll(/(DH-\d+): ([^;\n]+)/g)].map(([, id, reason]) => [id, reason])) };
  };
  const refusal = { status: 1, transfer: ['DH-1'], refused: FAULTS };
  assert.deepEqual({ preview: ask(args, { cli: true }), confirmation: ask(apply('invalid')) }, { preview: refusal, confirmation: refusal });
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
