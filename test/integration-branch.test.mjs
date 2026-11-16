import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import * as reports from '../src/doctor.mjs';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { clone, fixtures, git, ledgerTip, makeReady, refine, task } from './backlog-helpers.mjs';
import { ledgerPush, lostLock } from './lock-race.mjs';

const LEGACY = 'hb/task/DH-2';
const human = { as: 'human:robert' };
const settings = (remote) => JSON.parse(git(remote, 'show', 'refs/heads/hb/backlog:hb.json'));
const set = (project, key, value, options = human) => task(project, ['set', key, value], options);
function retiredProject() {
  const p = fixtures.tasks(2);
  git(p.project, 'push', '-q', 'origin', `HEAD:refs/heads/${LEGACY}`);
  set(p.project, 'legacyIntegration', LEGACY);
  return p;
}
const remoteHead = (project, branch) => git(project, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`).split(/\s/)[0];
const newHead = (project) => git(git(project, 'remote', 'get-url', 'origin'), '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', 'commit-tree', 'refs/heads/main^{tree}', '-p', 'refs/heads/main', '-m', 'remote advance');

test('list exposes optional integration settings and no retirement keeps existing setting behavior', () => {
  const { project, remote } = fixtures.tasks(2);
  assert.deepEqual(task(project, ['list', '--json']).settings, { integration: 'main', legacyIntegration: null });
  // With no retirement, integration can still name a not-yet-published branch.
  set(project, 'integration', 'other/landing');
  assert.equal(settings(remote).integration, 'other/landing');
  assert.match(task(project, ['claim', 'DH-2'], { as: 'codex:worker', fail: true }), /not READY/);
});

test('legacyIntegration validates branch names and uses existing owner authority', () => {
  const { project, remote } = fixtures.tasks(2);
  for (const value of ['""', '-option', 'bad..branch', 'refs with spaces', '@{-1}']) {
    assert.match(task(project, ['set', 'legacyIntegration', value], { ...human, fail: true }), /valid nonempty Git branch name/, value);
  }
  task(project, ['role-default', 'owner=codex:owner'], human);
  const before = ledgerTip(remote);
  assert.match(task(project, ['set', 'legacyIntegration', 'archive/original'], { as: 'codex:worker', fail: true }), /may not change legacyIntegration/);
  assert.match(task(project, ['set', 'legacyIntegration', 'archive/original'], { as: 'codex:owner', fail: true }), /add --channel/);
  assert.equal(ledgerTip(remote), before);
  task(project, ['set', 'legacyIntegration', 'archive/original', '--channel', 'chat: retire original'], { as: 'codex:owner' });
  assert.equal(settings(remote).legacyIntegration, 'archive/original');
});

test('a ledger-wide owner delegate can retire a generic branch, permanently, with its channel recorded', () => {
  const { project, remote } = fixtures.tasks(2);
  task(project, ['delegate', '*', '--role', 'owner', '--delegate', 'codex:deputy', '--channel', 'chat: owner deputy'], human);
  task(project, ['set', 'legacyIntegration', 'archive/original', '--channel', 'chat: retire original'], { as: 'codex:deputy' });
  assert.equal(settings(remote).legacyIntegration, 'archive/original');
  assert.match(git(remote, 'log', '-1', '--format=%B', 'refs/heads/hb/backlog'), /by delegation.*channel: chat: retire original/);
  const before = ledgerTip(remote);
  assert.match(task(project, ['set', 'legacyIntegration', 'archive/other'], { ...human, fail: true }), /already retired|cannot change/);
  assert.equal(ledgerTip(remote), before);
  assert.deepEqual(task(project, ['list', '--json']).settings, { integration: 'main', legacyIntegration: 'archive/original' });
});

test('retirement refuses an unreleased own-branch claim and succeeds after its supported release', () => {
  const { project, remote } = fixtures.claimed();
  const before = ledgerTip(remote);
  assert.match(task(project, ['set', 'legacyIntegration', 'hb/task/DH-1'], { ...human, fail: true }), /DH-1.*(active claim|claimed)|active claim.*DH-1/);
  assert.equal(ledgerTip(remote), before);
  task(project, ['release', 'DH-1', '--reason', 'fixture retirement'], { as: 'codex:w1' });
  set(project, 'legacyIntegration', 'hb/task/DH-1');
  assert.equal(settings(remote).legacyIntegration, 'hb/task/DH-1');
});

test('the retired own task refuses before READY while another task may still target that legacy branch', () => {
  const { project } = retiredProject();
  assert.match(task(project, ['claim', 'DH-2'], { as: 'codex:worker', fail: true }), /branch.*retired.*owner|retired.*branch.*owner/);
  refine(project, 'DH-1', 'claude:coord', { baseline: LEGACY, integration: LEGACY });
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:worker' });
  assert.equal(task(project, ['show', 'DH-1', '--json']).derived.claim.actor.id, 'codex:worker');
  assert.match(task(project, ['claim', 'DH-2', '--dry-run'], { as: 'codex:worker', fail: true }), /retired/);
});

test('integration compares actual remote heads even for the same value and does not trust cached refs', () => {
  const { project, remote } = retiredProject();
  const original = remoteHead(project, 'main');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/landing');
  set(project, 'integration', 'landing');
  assert.equal(settings(remote).integration, 'landing');
  assert.match(task(project, ['set', 'integration', LEGACY], { ...human, fail: true }), /retired|legacyIntegration/);
  assert.match(task(project, ['set', 'integration', 'absent'], { ...human, fail: true }), /origin has no absent/);
  const moved = newHead(project);
  git(remote, 'update-ref', `refs/heads/${LEGACY}`, moved);
  assert.equal(git(project, 'rev-parse', `refs/remotes/origin/${LEGACY}`), original);
  const before = ledgerTip(remote);
  const refused = task(project, ['set', 'integration', 'landing'], { ...human, fail: true });
  assert.match(refused, /differ|equal|match/);
  assert.ok(refused.includes(original.slice(0, 12)) && refused.includes(moved.slice(0, 12)));
  assert.equal(ledgerTip(remote), before);
  git(remote, 'update-ref', '-d', `refs/heads/${LEGACY}`);
  assert.match(task(project, ['set', 'integration', 'main'], { ...human, fail: true }), /origin has no hb\/task\/DH-2/);
});

test('an unreadable origin comparison refuses without writing the integration setting', () => {
  const { project, remote } = retiredProject();
  const before = ledgerTip(remote);
  setGitSpawn({ spawn: (command, args, options) => args[0] === 'ls-remote'
    ? { status: 128, stdout: '', stderr: 'fixture origin unavailable', signal: null }
    : cp.spawnSync(command, args, { ...options, windowsHide: true }) });
  try {
    assert.match(task(project, ['set', 'integration', 'main'], { ...human, fail: true }), /comparison.*unavailable|cannot.*origin|unreadable.*origin/);
  } finally { setGitSpawn(); }
  assert.equal(ledgerTip(remote), before);
});

test('a genuine moved-ledger retry reads remote branch heads again and rejects newly diverged heads', () => {
  const { project, remote, root } = retiredProject();
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/landing');
  const other = clone(root, remote, 'rival');
  const movedBranch = newHead(project);
  let first = true, reads = 0, rival;
  setGitSpawn({ spawn: (command, args, options) => {
    if (args[0] === 'ls-remote') reads++;
    const spec = ledgerPush(command, args);
    if (spec && first && options.cwd === project) {
      first = false;
      git(remote, 'update-ref', `refs/heads/${LEGACY}`, movedBranch);
      const result = lostLock(other, spec);
      rival = result.moved;
      return result;
    }
    return cp.spawnSync(command, args, { ...options, windowsHide: true });
  } });
  try {
    assert.match(task(project, ['set', 'integration', 'landing'], { ...human, fail: true }), /differ|equal|match/);
  } finally { setGitSpawn(); }
  assert.equal(first, false, 'the initial setting reached its real CAS push');
  assert.equal(reads, 2, 'both write attempts compared origin');
  assert.equal(ledgerTip(remote), rival, 'only the rival wrote the ledger');
  assert.equal(settings(remote).integration, 'main');
});

test('pure integration diagnostics distinguish divergence, unfinished settings, absent refs and unavailable comparison', () => {
  assert.equal(typeof reports.integrationWarnings, 'function');
  const a = 'a'.repeat(40), b = 'b'.repeat(40);
  const compare = (main = a, legacy = b) => ({ ok: true, stdout: `${main ? `${main}\trefs/heads/main\n` : ''}${legacy ? `${legacy}\trefs/heads/${LEGACY}\n` : ''}` });
  const configured = { integration: 'main', legacyIntegration: LEGACY };
  assert.deepEqual(reports.integrationWarnings({}, { ok: false }), []);
  assert.deepEqual(reports.integrationWarnings(configured, compare(a, a)), []);
  const diverged = reports.integrationWarnings(configured, compare()).join('\n');
  assert.ok(diverged.includes('main') && diverged.includes(LEGACY) && diverged.includes(a.slice(0, 12)) && diverged.includes(b.slice(0, 12)));
  for (const integration of [null, LEGACY]) assert.match(reports.integrationWarnings({ integration, legacyIntegration: LEGACY }, compare()).join('\n'), /unfinished/);
  assert.match(reports.integrationWarnings(configured, compare(null)).join('\n'), /origin has no main/);
  assert.match(reports.integrationWarnings(configured, compare(a, null)).join('\n'), /origin has no hb\/task\/DH-2/);
  assert.match(reports.integrationWarnings(configured, { ok: false, stderr: 'unavailable' }).join('\n'), /comparison.*unavailable/);
});

function withRemoteReads(fn) {
  const originalSpawn = cp.spawnSync;
  const calls = [];
  cp.spawnSync = function spawnSync(command, args, options) {
    if (command === 'git' && args[0] === 'ls-remote') calls.push(args);
    return originalSpawn.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  try { return fn(calls); } finally { cp.spawnSync = originalSpawn; syncBuiltinESMExports(); }
}

test('doctor reads configured origin afresh before its no-release return and leaves refs unchanged', () => {
  const { project, remote } = retiredProject();
  const before = git(project, 'show-ref');
  const moved = newHead(project);
  git(remote, 'update-ref', `refs/heads/${LEGACY}`, moved);
  withRemoteReads((calls) => {
    const report = reports.doctor(project);
    assert.equal(report.active, null);
    assert.deepEqual(report.backlog.settings, { integration: 'main', legacyIntegration: LEGACY });
    assert.ok(report.warnings.some((w) => w.includes(moved.slice(0, 12)) && w.includes(LEGACY)));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], ['ls-remote', '--heads', 'origin']);
  });
  assert.equal(git(project, 'show-ref'), before);
  git(remote, 'update-ref', `refs/heads/${LEGACY}`, remoteHead(project, 'main'));
  assert.ok(!reports.doctor(project).warnings.some((w) => /legacy|diverg/i.test(w)));
});

test('doctor skips ls-remote when retirement is unset or an older list omits settings', () => {
  const { project } = fixtures.tasks(2);
  withRemoteReads((calls) => {
    reports.doctor(project);
    assert.equal(calls.length, 0);
    const responses = { list: { ledger: 'old', tasks: [] }, who: { ledger: 'old', claims: [] }, verify: { ledger: 'old', ok: true, problems: [], warnings: [] } };
    fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `console.log(JSON.stringify((${JSON.stringify(responses)})[process.argv[2]]));`);
    const report = reports.doctor(project);
    assert.deepEqual(report.backlog.settings, { integration: null, legacyIntegration: null });
    assert.equal(calls.length, 0);
  });
});
