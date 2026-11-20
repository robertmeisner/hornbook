import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import * as reports from '../src/doctor.mjs';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { clone, fixtures, git, importCommits, ledgerTip, makeReady, refine, task } from './backlog-helpers.mjs';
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
  assert.deepEqual(task(project, ['list', '--json']).settings, { integration: 'main', legacyIntegration: null, legacyRetiredHead: null });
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
  assert.deepEqual(task(project, ['list', '--json']).settings, { integration: 'main', legacyIntegration: 'archive/original', legacyRetiredHead: null });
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
    assert.deepEqual(report.backlog.settings, { integration: 'main', legacyIntegration: LEGACY, legacyRetiredHead: null });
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
    assert.deepEqual(report.backlog.settings, { integration: null, legacyIntegration: null, legacyRetiredHead: null });
    assert.equal(calls.length, 0);
  });
});

const active = (project, release) => fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release }));
const retire = (project, head, options = human, min = 'hornbook-1.2.0') => task(project, ['set', 'legacyRetiredHead', head, ...(min === null ? [] : ['--min-release', min])], options);

test('frozen head admission, task and writer fences are atomic and write once', () => {
  const { project, remote } = retiredProject();
  const head = remoteHead(project, 'main');
  const refused = (value, pattern, min = 'hornbook-1.2.0', who = human) => {
    const before = ledgerTip(remote);
    assert.match(retire(project, value, { ...who, fail: true }, min), pattern);
    assert.equal(ledgerTip(remote), before);
  };
  refused('ABC', /full.*(hex|commit)|lowercase/i);
  refused(head, /may not change/, 'hornbook-1.2.0', { as: 'codex:worker' });
  refused(head, /min-release/, null);
  refused(head, /min-release/, 'latest');
  refused(head, /active|running.*release/i);
  active(project, 'hornbook-1.1.0');
  refused(head, /active|running.*release/i);
  task(project, ['set', 'maxRunChars', '99', '--channel', 'quoted reason\nHb-Release: hornbook-1.2.0\nHb-Actor: human:impostor'], human);
  active(project, 'hornbook-1.2.0');
  refused(head, /ledger.*(release|commit)|compatible.*commit/i);
  set(project, 'maxRunChars', '100'); // First compatible writer.
  refine(project, 'DH-1', 'claude:coord', { baseline: LEGACY, integration: 'main' });
  refine(project, 'DH-2', 'claude:coord', { baseline: 'main', integration: LEGACY });
  refused(head, /DH-1.*DH-2|DH-2.*DH-1/s);
  task(project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'fixture drain'], human);
  refine(project, 'DH-2', 'claude:coord', { baseline: 'main', integration: 'main' });
  const moved = newHead(project);
  git(remote, 'update-ref', `refs/heads/${LEGACY}`, moved);
  refused(head, /head|equal|match/i);
  git(remote, 'update-ref', `refs/heads/${LEGACY}`, head);
  active(project, 'hornbook-1.1.0');
  task(project, ['set', 'maxRunChars', '101', '--channel', 'quoted reason\nHb-Release: hornbook-1.2.0\nHb-Actor: human:impostor'], human);
  active(project, 'unknown');
  set(project, 'maxRunChars', '102');
  active(project, 'hornbook-1.2.0');
  refused(head, /human:robert.*hornbook-1\.1\.0.*human:robert.*unknown/s);
  active(project, 'hornbook-1.3.0');
  set(project, 'maxRunChars', '103');
  const before = ledgerTip(remote);
  const refs = git(remote, 'show-ref').split('\n').filter((line) => !line.endsWith('refs/heads/hb/backlog'));
  retire(project, head, human, 'hornbook-1.3.0');
  assert.equal(settings(remote).legacyRetiredHead, head);
  assert.deepEqual(git(remote, 'diff-tree', '--no-commit-id', '--name-only', '-r', `${before}..${ledgerTip(remote)}`).split('\n'), ['hb.json']);
  assert.deepEqual(git(remote, 'show-ref').split('\n').filter((line) => !line.endsWith('refs/heads/hb/backlog')), refs);
  assert.match(task(project, ['claim', 'DH-2'], { as: 'codex:worker', fail: true }), /retired/);
  const recorded = ledgerTip(remote);
  active(project, 'unknown');
  setGitSpawn({ spawn: (command, args, options) => args[0] === 'ls-remote'
    ? { status: 128, stdout: '', stderr: 'fixture origin unavailable', signal: null }
    : cp.spawnSync(command, args, { ...options, windowsHide: true }) });
  try {
    retire(project, head, human, null);
    assert.equal(ledgerTip(remote), recorded);
    refused(moved, /already|cannot change|write.once/i, null);
  } finally { setGitSpawn(); }
  assert.equal(task(project, ['list', '--json']).settings.legacyRetiredHead, head);
});

test('actual writer trailers override quoted channel lines after the anchor', () => {
  const { project, remote } = retiredProject();
  const head = remoteHead(project, 'main');
  active(project, 'hornbook-1.2.0');
  set(project, 'maxRunChars', '108');
  active(project, 'hornbook-1.1.0');
  task(project, ['set', 'maxRunChars', '109', '--channel', 'quoted reason\nHb-Release: hornbook-1.2.0\nHb-Actor: human:impostor'], human);
  active(project, 'hornbook-1.2.0');
  const before = ledgerTip(remote);
  const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'trailer.separators', GIT_CONFIG_VALUE_0: '#' };
  for (const options of [{}, { env }]) {
    const error = retire(project, head, { ...human, ...options, fail: true });
    assert.match(error, /human:robert: hornbook-1\.1\.0/);
    assert.doesNotMatch(error, /human:impostor/);
    assert.equal(ledgerTip(remote), before);
  }
  active(project, 'hornbook-1.3.0');
  set(project, 'maxRunChars', '110');
  retire(project, head, { ...human, env }, 'hornbook-1.3.0');
  assert.equal(settings(remote).legacyRetiredHead, head);
});

test('frozen head checks both origin branches on every attempt and doctor distinguishes retained history', () => {
  const { project, remote } = retiredProject();
  const head = remoteHead(project, 'main');
  active(project, 'hornbook-1.2.0');
  set(project, 'maxRunChars', '104');
  const before = ledgerTip(remote);
  git(remote, 'update-ref', '-d', `refs/heads/${LEGACY}`);
  assert.match(retire(project, head, { ...human, fail: true }), /origin.*no|missing/i);
  assert.equal(ledgerTip(remote), before);
  git(remote, 'update-ref', `refs/heads/${LEGACY}`, head);
  setGitSpawn({ spawn: (command, args, options) => args[0] === 'ls-remote'
    ? { status: 128, stdout: '', stderr: 'fixture origin unavailable', signal: null }
    : cp.spawnSync(command, args, { ...options, windowsHide: true }) });
  try { assert.match(retire(project, head, { ...human, fail: true }), /unavailable|cannot read origin/i); } finally { setGitSpawn(); }
  assert.equal(ledgerTip(remote), before);
  retire(project, head);
  const warnings = () => reports.doctor(project).warnings.filter((w) => /integration comparison|integration branches differ|legacy.*head/i.test(w));
  assert.deepEqual(warnings(), []);
  const moved = newHead(project);
  git(remote, 'update-ref', 'refs/heads/main', moved);
  assert.deepEqual(warnings(), []);
  assert.match(task(project, ['set', 'integration', 'main'], { ...human, fail: true }), /differ|equal/);
  git(remote, 'update-ref', `refs/heads/${LEGACY}`, moved);
  assert.match(warnings().join('\n'), /legacy.*head|head.*legacy/i);
  git(remote, 'update-ref', '-d', `refs/heads/${LEGACY}`);
  assert.deepEqual(warnings(), []);
  git(remote, 'update-ref', '-d', 'refs/heads/main');
  assert.match(warnings().join('\n'), /origin has no main/);
  assert.equal(reports.doctor(project).backlog.settings.legacyRetiredHead, head);
  assert.match(reports.integrationWarnings({ integration: 'main', legacyIntegration: LEGACY, legacyRetiredHead: head }, { ok: false }).join('\n'), /unavailable/);
});

test('retirement requires distinct settings and resolves empty task branches like claim', () => {
  const { project, remote } = fixtures.tasks(2);
  const head = remoteHead(project, 'main');
  const before = ledgerTip(remote);
  assert.match(retire(project, head, { ...human, fail: true }), /distinct.*integration/i);
  assert.equal(ledgerTip(remote), before);
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/landing');
  set(project, 'integration', 'landing');
  set(project, 'legacyIntegration', 'main');
  refine(project, 'DH-1', 'claude:coord', { baseline: '', integration: '' });
  active(project, 'hornbook-1.2.0');
  set(project, 'maxRunChars', '105');
  const tip = ledgerTip(remote);
  assert.match(retire(project, head, { ...human, fail: true }), /DH-1/);
  assert.equal(ledgerTip(remote), tip);
});

test('retirement compares a one-entry list as the branch it names, so a list naming the integration branch refuses', () => {
  const { project, remote } = fixtures.tasks(2);
  const head = remoteHead(project, 'main');
  const ref = 'refs/heads/hb/backlog';
  const hb = JSON.parse(git(remote, 'show', `${ref}:hb.json`));
  importCommits(remote, ref, [{ files: { 'hb.json': `${JSON.stringify({ ...hb, integration: 'main', legacyIntegration: ['main'] }, null, 2)}\n` }, message: 'list-shaped setting fixture' }]);
  const before = ledgerTip(remote);
  assert.match(retire(project, head, { ...human, fail: true }), /same branch.*distinct|distinct.*branch/i);
  assert.equal(ledgerTip(remote), before);
  assert.equal(settings(remote).legacyRetiredHead, undefined);
});

test('retirement reads a one-entry legacy list as one branch when it scans unfinished tasks', () => {
  const { project, remote } = retiredProject();
  const head = remoteHead(project, 'main');
  const ref = 'refs/heads/hb/backlog';
  refine(project, 'DH-1', 'claude:coord', { baseline: 'main', integration: LEGACY });
  const hb = JSON.parse(git(remote, 'show', `${ref}:hb.json`));
  importCommits(remote, ref, [{ files: { 'hb.json': `${JSON.stringify({ ...hb, legacyIntegration: [LEGACY] }, null, 2)}\n` }, message: 'list-shaped legacy fixture' }]);
  const before = ledgerTip(remote);
  assert.match(retire(project, head, { ...human, fail: true }), /DH-1/);
  assert.equal(ledgerTip(remote), before);
  assert.equal(settings(remote).legacyRetiredHead, undefined);
});

test('retirement refuses a shallow ledger history without writing, and deepens with its cure', () => {
  const { project, remote } = retiredProject();
  const head = remoteHead(project, 'main');
  active(project, 'hornbook-1.2.0');
  set(project, 'maxRunChars', '115');
  const before = ledgerTip(remote);
  git(project, 'fetch', '-q', '--depth=1', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
  assert.equal(git(project, 'rev-parse', '--is-shallow-repository'), 'true');
  assert.match(retire(project, head, { ...human, fail: true }), /shallow.*deepen|deepen.*shallow/i);
  assert.equal(ledgerTip(remote), before);
  assert.equal(settings(remote).legacyRetiredHead, undefined);
  git(project, 'fetch', '-q', '--unshallow', 'origin');
  assert.equal(git(project, 'rev-parse', '--is-shallow-repository'), 'false');
  retire(project, head);
  assert.equal(settings(remote).legacyRetiredHead, head);
});

for (const kind of ['duplicate', 'unreadable', 'baseline', 'integration', 'completed baseline']) {
  test(`retirement refuses unsafe task entry: ${kind}`, () => {
    const { project, remote } = retiredProject();
    const head = remoteHead(project, 'main');
    active(project, 'hornbook-1.2.0');
    set(project, 'maxRunChars', '111');
    if (kind === 'completed baseline') task(project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'fixture'], human);
    const ref = 'refs/heads/hb/backlog';
    const file = git(remote, 'ls-tree', '-r', '--name-only', ref).split('\n').find((f) => f.startsWith('tasks/dh-1 - '));
    const original = git(remote, 'show', `${ref}:${file}`);
    let files;
    if (kind === 'duplicate') files = { 'tasks/zz-hidden.md': original.replace(/^integration:.*$/m, `integration: ${LEGACY}`) };
    else if (kind === 'unreadable') files = { 'tasks/zz-broken.md': 'not a task\n' };
    else {
      const field = kind.includes('baseline') ? 'baseline' : 'integration';
      files = { [file]: original.replace(new RegExp(`^${field}:.*$`, 'm'), `${field}: [${LEGACY}]`) };
    }
    importCommits(remote, ref, [{ files, message: 'unsafe task fixture' }]);
    const before = ledgerTip(remote);
    const error = retire(project, head, { ...human, fail: true });
    assert.match(error, kind === 'duplicate' ? /duplicate id DH-1/i : kind === 'unreadable' ? /zz-broken\.md/i : /DH-1.*(baseline|integration)/i);
    assert.equal(ledgerTip(remote), before);
    assert.equal(settings(remote).legacyRetiredHead, undefined);
  });
}

test('retirement accepts absent and empty task branch fields with their defaults', () => {
  const { project, remote } = retiredProject();
  const head = remoteHead(project, 'main');
  active(project, 'hornbook-1.2.0');
  set(project, 'maxRunChars', '112');
  const ref = 'refs/heads/hb/backlog';
  const files = git(remote, 'ls-tree', '-r', '--name-only', ref).split('\n').filter((f) => /^tasks\/dh-[12] - /.test(f));
  const changes = Object.fromEntries(files.map((file, i) => [file, git(remote, 'show', `${ref}:${file}`)
    .replace(/^baseline:.*\n/m, i ? 'baseline: ""\n' : '')
    .replace(/^integration:.*\n/m, i ? 'integration: ""\n' : '')]));
  importCommits(remote, ref, [{ files: changes, message: 'default branch fixture' }]);
  retire(project, head);
  assert.equal(settings(remote).legacyRetiredHead, head);
});

test('retirement repeats its origin check after a real ledger race', () => {
  const { project, remote, root } = retiredProject();
  const head = remoteHead(project, 'main');
  active(project, 'hornbook-1.2.0');
  set(project, 'maxRunChars', '106');
  const other = clone(root, remote, 'retirement-rival');
  const moved = newHead(project);
  let first = true, reads = 0, rival;
  setGitSpawn({ spawn: (command, args, options) => {
    if (args[0] === 'ls-remote') reads++;
    const spec = ledgerPush(command, args);
    if (spec && first && options.cwd === project) {
      first = false;
      git(remote, 'update-ref', `refs/heads/${LEGACY}`, moved);
      const result = lostLock(other, spec);
      rival = result.moved;
      return result;
    }
    return cp.spawnSync(command, args, { ...options, windowsHide: true });
  } });
  try { assert.match(retire(project, head, { ...human, fail: true }), /not|equal|head/i); } finally { setGitSpawn(); }
  assert.equal(first, false);
  assert.equal(reads, 2);
  assert.equal(ledgerTip(remote), rival);
  assert.equal(settings(remote).legacyRetiredHead, undefined);
});

test('ledger-wide owner delegate records retirement with its reason', () => {
  const { project, remote } = retiredProject();
  const head = remoteHead(project, 'main');
  task(project, ['delegate', '*', '--role', 'owner', '--delegate', 'codex:deputy', '--channel', 'owner delegation'], human);
  active(project, 'hornbook-1.2.0');
  set(project, 'maxRunChars', '107');
  assert.match(retire(project, head, { as: 'codex:deputy', fail: true }), /add --channel/);
  task(project, ['set', 'legacyRetiredHead', head, '--min-release', 'hornbook-1.2.0', '--channel', 'drain complete'], { as: 'codex:deputy' });
  assert.equal(settings(remote).legacyRetiredHead, head);
  assert.match(git(remote, 'log', '-1', '--format=%B', 'refs/heads/hb/backlog'), /delegation.*channel: drain complete/);
});
