// DH-2564: a handover that leaves no coordinator or PO able to land on an integration branch still records, but warns at
// once, and the brief repeats it until the branch's manifest, as last fetched on the workflow route, names one of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { permission } from '../src/integrate.mjs';
import { clone, fixtures, git, ledgerTip, refine, run, sharedSnapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { PRIVATE, privateRoute } from './private-route-fixture.mjs';
// Cases read the remotes right after a write made by the task script, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

const OWNER = 'human:robert', OLD = 'codex:old', NEW = 'claude:new', DEPUTY = 'codex:deputy';
const ROLES = ['po', 'owner', 'coordinator', 'implementer'];
const allow = (...actors) => JSON.stringify({ name: 'shop', integration: { allow: [{ target: 'main', actors }] } });

// Two open tasks whose four roles OLD holds.
const project = () => sharedSnapshot('landing-gap project', () => {
  const p = fixtures.tasks(2);
  for (const id of ['DH-1', 'DH-2']) refine(p.project, id, OWNER, Object.fromEntries(ROLES.map((role) => [role, OLD])));
  return p;
});

// Commits the manifest on main and pushes it to `remote`, which also moves origin's tracking ref here.
function manifest(p, text, { remote = 'origin', name = 'hornbook.json' } = {}) {
  fs.writeFileSync(path.join(p.project, name), text);
  git(p.project, 'add', name);
  git(p.project, 'commit', '-qm', 'manifest');
  git(p.project, 'push', '-q', remote, 'main');
}

// OWNER's words hand every role of both tasks to NEW, recorded by NEW. Returns { warnings, notes, json }.
function handover(p) {
  const file = writeJsonFile(tmp(), 'authorization.json', { owner: OWNER, delegate: NEW, roles: ROLES, tasks: ['*'],
    words: `Appoint ${NEW} to every role of every task.`, source: 'owner chat 2026-12-22' });
  const r = run(p.project, ['handover', '*', '--authorization', file, '--json'], { as: NEW });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stderr.split('\n');
  return { warnings: lines.filter((l) => l.startsWith('warning: ')), notes: lines.filter((l) => l.startsWith('note: ')), json: JSON.parse(r.stdout) };
}
const has = (line, ...parts) => { for (const part of parts) assert.ok(line?.includes(part), `${part} in: ${line}`); };
const brief = (p) => task(p.project, ['brief', '--json']);

const defaults = (p) => task(p.project, ['role-default', `coordinator=${NEW}`, `po=${DEPUTY}`], { as: 'human:owner' });
// Every branch and commit but the ledger's, here and on the remote, with the manifest in the checkout.
const state = (p) => [...[p.project, p.remote].map((dir) => git(dir, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((l) => !/hb\/backlog |refs\/hb\//.test(l))),
  fs.readFileSync(path.join(p.project, 'hornbook.json'), 'utf8')];

// Only the integration field may change, even when the list is empty or unavailable.
function select(p, branch, json = false) {
  const remote = p.privateRepo ?? p.remote, before = ledgerTip(remote);
  const settings = (tip) => JSON.parse(git(remote, 'show', `${tip}:hb.json`));
  const previous = settings(before), unchanged = previous.integration === branch;
  const r = run(p.project, ['set', 'integration', branch, ...(json ? ['--json'] : [])], { as: 'human:owner' });
  assert.equal(r.status, 0, r.stderr);
  const after = ledgerTip(remote);
  assert.deepEqual(settings(after), { ...previous, integration: branch });
  if (unchanged) assert.equal(after, before);
  else assert.equal(git(remote, 'diff', '--name-only', before, after), 'hb.json');
  if (json) assert.deepEqual(JSON.parse(r.stdout), { key: 'integration', value: branch, ledger: after, unchanged });
  else assert.equal(r.stdout.trim(), unchanged ? 'integration unchanged' : `set integration to "${branch}"`);
  return r.stderr;
}

test('set integration checks only the defaults on a fetched target with no tasks', () => {
  const p = project();
  const push = (...branches) => git(p.project, 'push', '-q', 'origin', ...branches.map((b) => `main:refs/heads/${b}`));
  push('bare');
  manifest(p, JSON.stringify({ integration: { allow: [
    { target: 'team', actors: [NEW] }, { target: 'review', actors: [DEPUTY] }, { target: 'release', actors: [OLD] },
  ] } }));
  push('team', 'review', 'release', 'empty');
  manifest(p, allow(NEW, DEPUTY));
  const noRoles = select(p, 'main');
  defaults(p);
  const before = state(p);
  const team = select(p, 'team'), review = select(p, 'review'), gap = select(p, 'release');
  const repeat = select(p, 'release', true), empty = select(p, 'empty'), bare = select(p, 'bare');
  assert.deepEqual(state(p), before);
  has(team, 'origin/team', 'last fetched', 'integration.allow', `coordinator ${NEW}`);
  assert.ok(!team.includes(DEPUTY), team);
  has(review, 'origin/review', 'last fetched', `PO ${DEPUTY}`);
  assert.ok(!review.includes(NEW), review);
  has(gap, 'warning:', 'origin/release', NEW, DEPUTY, OLD, 'reviewed change of integration.allow in hornbook.json', "owner commits it");
  assert.equal(repeat, gap);
  for (const warning of [empty, bare]) has(warning, 'warning:', 'nobody', 'owner commits a change of integration.allow in hornbook.json');
  has(noRoles, 'unknown', 'defaults', 'hb task who');
});

test('handover: a new coordinator the branch does not name is recorded and warned about once', () => {
  const p = project();
  manifest(p, allow(OLD));
  const { warnings, json } = handover(p);
  assert.equal(warnings.length, 1, warnings.join('\n'));
  has(warnings[0], 'main', NEW, `${OLD} may`, 'as last fetched', 'an agent on that list lands a reviewed change of integration.allow in hornbook.json', "the project's owner commits it");
  assert.deepEqual(json.landingGap, [{ branch: 'main', leads: [NEW], landers: [OLD], manifest: 'hornbook.json', remote: 'origin' }]);
  assert.equal(task(p.project, ['show', 'DH-1', '--json']).roles.coordinator.holder, NEW);

  const named = project();
  manifest(named, allow(OLD, NEW));
  const quiet = handover(named);
  assert.deepEqual([quiet.warnings, quiet.notes, quiet.json.landingGap], [[], [], []]);
});

test('brief: the same line stays until the branch names one of them, a recorded delegate included', () => {
  const p = project();
  manifest(p, allow(DEPUTY));
  const { warnings } = handover(p);
  const text = task(p.project, ['brief']);
  assert.equal(text.split('\nlanding gaps\n')[1]?.split('\n')[0], `  ${warnings[0].slice('warning: '.length)}`, text);
  assert.match(task(p.project, ['brief', '--short']), /^landing gaps: 1 — main: /m);
  assert.equal(brief(p).landingGap.length, 1);
  manifest(p, allow(DEPUTY, NEW));
  assert.doesNotMatch(task(p.project, ['brief']), /landing gaps/);
  assert.equal(brief(p).landingGap, undefined);

  const delegated = project();
  manifest(delegated, allow(DEPUTY));
  for (const id of ['DH-1', 'DH-2']) refine(delegated.project, id, OWNER, { po: OWNER, owner: OWNER, coordinator: OLD });
  assert.deepEqual(brief(delegated).landingGap[0].leads, [OLD, OWNER]);
  task(delegated.project, ['delegate', '*', '--role', 'po', '--delegate', DEPUTY, '--channel', 'chat: deputy'], { as: OWNER });
  assert.equal(brief(delegated).landingGap, undefined);
});

test('private route: only the private branch counts, and the public list is never shown', () => {
  const p = project();
  refine(p.project, 'DH-2', OLD, { ...Object.fromEntries(ROLES.map((role) => [role, OLD])), integration: 'gone/1' });
  manifest(p, allow('codex:public', NEW), { name: 'harness.json' });
  const routed = privateRoute(p);
  const list = (...actors) => JSON.stringify({ ...JSON.parse(allow(...actors)), workflowRemote: PRIVATE });
  manifest(routed, list(OLD), { remote: PRIVATE, name: 'harness.json' });
  defaults(routed);
  const setting = select(routed, 'main');
  const { warnings, notes } = handover(routed);
  assert.equal(warnings.length, 1, warnings.join('\n'));
  has(warnings[0], 'main', `${OLD} may`, PRIVATE, 'harness.json');
  assert.deepEqual(notes, [], 'a branch the private remote no longer has is left out');
  const text = task(routed.project, ['brief']);
  has(text, `  ${warnings[0].slice('warning: '.length)}`);
  assert.doesNotMatch(text + warnings[0], /codex:public|gone\/1: /);
  manifest(routed, list(OLD, NEW), { remote: PRIVATE, name: 'harness.json' });
  assert.equal(brief(routed).landingGap, undefined);
  has(setting, 'warning:', `${PRIVATE}/main`, 'harness.json', OLD);
  assert.doesNotMatch(setting, /origin|codex:public/);
});

test('a branch the backlog names comes with the read, so its gap is named without a fetch by hand', () => {
  const p = project();
  const list = (target, ...actors) => ({ target, actors });
  manifest(p, JSON.stringify({ integration: { allow: [list('main', OLD, NEW), list('release/1', OLD)] } }));
  // Another computer makes the branch and names it on a task; this checkout has heard of neither.
  const other = clone(p.root, p.remote, 'other');
  git(other, 'push', '-q', 'origin', 'main:release/1');
  task(other, ['init']);
  refine(other, 'DH-1', OLD, { ...Object.fromEntries(ROLES.map((role) => [role, OLD])), integration: 'release/1' });
  const [refs, ...rest] = state(p);
  const { warnings, notes, json } = handover(p);
  assert.deepEqual([warnings.length, notes], [1, []], warnings.join('\n'));
  has(warnings[0], 'release/1', NEW, `as last fetched from origin, ${OLD} may`);
  assert.deepEqual(json.landingUnknown, []);
  assert.deepEqual(json.landingGap, [{ branch: 'release/1', leads: [NEW], landers: [OLD], manifest: 'hornbook.json', remote: 'origin' }]);
  assert.deepEqual(brief(p).landingGap, json.landingGap);
  const text = task(p.project, ['brief']);
  assert.equal(text.split('\nlanding gaps\n')[1]?.split('\n')[0], `  ${warnings[0].slice('warning: '.length)}`, text);
  const arrived = `refs/remotes/origin/release/1 ${git(p.remote, 'rev-parse', 'release/1')}`;
  assert.deepEqual(state(p), [[...refs, arrived].sort(), ...rest], 'only the copy of that branch is new here');
});

test('unknown: a branch origin does not have claims no gap, and nothing but the ledger changes', () => {
  const p = project();
  manifest(p, allow(OLD, NEW));
  const roles = Object.fromEntries(ROLES.map((role) => [role, OLD]));
  refine(p.project, 'DH-1', OLD, { ...roles, integration: 'release/1' });
  refine(p.project, 'DH-2', OLD, { ...roles, integration: 'hb/gone' });
  defaults(p);
  const before = state(p);
  const setting = select(p, 'release/1');
  const { warnings, notes, json } = handover(p);
  assert.deepEqual([warnings, json.landingGap], [[], []]);
  assert.deepEqual(json.landingUnknown, [{ branch: 'release/1', remote: 'origin' }], 'a missing hb/ branch no longer exists: every ledger fetch copies those');
  assert.equal(notes.length, 1);
  has(notes[0], 'release/1', 'unknown', 'no copy of it from origin');
  const text = task(p.project, ['brief']);
  assert.match(text, /\nlanding gaps\n  release\/1: .*unknown/);
  assert.doesNotMatch(text, /hb\/gone: /);
  assert.deepEqual(state(p), before);
  // Once origin has the branch, a fetch by hand need not wait until hb asks origin for it again.
  git(clone(p.root, p.remote, 'other'), 'push', '-q', 'origin', 'main:release/1');
  git(p.project, 'fetch', '-q', 'origin');
  assert.equal(brief(p).landingUnknown, undefined);
  // The tracking ref and tree exist, but the manifest blob is only available on the remote.
  const blob = git(p.project, 'rev-parse', 'origin/main:hornbook.json');
  const file = path.join(p.project, '.git', 'objects', blob.slice(0, 2), blob.slice(2));
  git(p.project, 'config', 'remote.origin.promisor', 'true');
  fs.rmSync(file);
  const partial = select(p, 'main');
  assert.equal(fs.existsSync(file), false, 'the diagnostic must not fetch the missing manifest');
  has(partial, 'origin/main', 'unknown', 'fetch');
  has(setting, 'origin/release/1', 'unknown', 'fetch', 'hb task set integration');
  assert.doesNotMatch(setting, /warning:|nobody/);
});

test('the rule gives the answer permission() gives at landing', async () => {
  const { landers } = await import('../components/backlog/lib/landing-gap.mjs');
  const { project: repo } = project();
  const entry = (target, ...actors) => ({ target, actors });
  const of = (...entries) => JSON.stringify({ integration: { allow: entries } });
  const cases = {
    named: [of(entry('main', OLD, NEW)), true], 'named by full ref': [of(entry('refs/heads/main', NEW)), true],
    'not named': [of(entry('main', OLD)), false], 'no entry': [of(entry('release/1', NEW)), false], 'two entries': [of(entry('main', NEW), entry('refs/heads/main', NEW)), false],
    'not JSON': ['{', false], 'a byte order mark': [`\uFEFF${of(entry('main', NEW))}`, false], 'JSON null': ['null', false], 'no list': ['{}', false], 'not a list': ['{"integration":{"allow":{}}}', false],
    'a null entry': ['{"integration":{"allow":[null]}}', false], 'a malformed actor': [of(entry('main', NEW), entry('x', 'nobody')), false], 'an empty target': [of(entry('main', NEW), entry('', NEW)), false],
    'a pattern': [of(entry('main', NEW), entry('release/*', NEW)), false], missing: [null, false],
  };
  for (const [name, [text, expected]] of Object.entries(cases)) {
    const file = path.join(repo, 'hornbook.json');
    if (text === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, text);
    git(repo, 'add', '-A', '--', 'hornbook.json');
    git(repo, 'commit', '-q', '--allow-empty', '-m', name);
    const commit = git(repo, 'rev-parse', 'HEAD');
    for (const branch of ['main', 'refs/heads/main']) {
      assert.equal(permission(repo, commit, branch, NEW).ok, expected, `permission(): ${name}`);
      assert.equal(landers(text, branch).includes(NEW), expected, `landers(): ${name}`);
    }
  }
});
