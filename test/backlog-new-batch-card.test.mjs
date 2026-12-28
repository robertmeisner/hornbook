// DH-2361: one `hb task new --batch` entry writes a whole card, so a small fix goes to the fast lane without a hand edit.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { extractGitTree } from './archive-fixture.mjs';
import { historicalRevision } from './historical-revision.mjs';
import { fixtures, gate, git, importCommits, ledgerTip, run, stageOf, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

const CO = 'claude:coord';
let p;
// A throwaway project with the fast lane on and the role defaults hb init's setup records.
before(() => {
  p = fixtures.tasks(0);
  task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:ann' });
  for (const [role, value] of Object.entries({ po: 'human:ann', owner: 'human:ann', coordinator: CO, implementer: 'pool:agents' })) {
    task(p.project, ['role-default', role, value], { as: 'human:ann' });
  }
});

const batch = (entries) => {
  const file = path.join(tmp(), 'batch.json');
  fs.writeFileSync(file, JSON.stringify(entries));
  return file;
};
const create = (entries) => task(p.project, ['new', '--batch', batch(entries), '--json'], { as: CO }).ids;
const card = (id) => fs.readFileSync(taskPath(p.project, id), 'utf8');

const FIX = {
  title: 'Fix the guide link',
  description: 'The guide links a moved page. People who follow it land on an error page.',
  scope: '- The link in the guide points at the moved page.',
  acceptance: ['The guide link opens the moved page', 'No other link changes'],
  environment: 'local checkout with node',
  permissions: 'none beyond ordinary local implementation',
  paths: ['docs/guide.md'],
};

test('a one-entry batch card goes straight to the fast lane attest, with no save in between', () => {
  const [id] = create([FIX]);
  const read = parseTask(card(id));
  assert.equal(read.sections.scope, FIX.scope);
  assert.deepEqual(read.sections.acceptance.map((c) => [c.checked, c.text]), FIX.acceptance.map((text) => [false, text]));
  assert.deepEqual([read.meta.environment, read.meta.permissions, read.meta.paths], [FIX.environment, FIX.permissions, FIX.paths]);
  assert.match(card(id), /<!-- AC:BEGIN -->\n- \[ \] #1 The guide link opens the moved page\n- \[ \] #2 No other link changes\n<!-- AC:END -->/);
  task(p.project, ['fast-lane', id, '--attest', 'observable'], { as: CO });
  assert.equal(task(p.project, ['status', id, '--json']).fastLane.selected, true);
  // Only the PO's READY approval is left: the fast-lane gate finds no empty section or field.
  assert.deepEqual(gate(p.project, id, 'READY').reasons, ['no PO approval for the current version']);
});

test('a batch card with excluded, dod and plan leaves no section or field empty at the READY gate', () => {
  const [id] = create([{ ...FIX, title: 'Full card', excluded: 'No other page.', plan: '1. Edit docs/guide.md.', dod: ['Tests pass', 'Guide reviewed'] }]);
  const reasons = gate(p.project, id, 'READY').reasons;
  assert.deepEqual(reasons.filter((r) => /^section .* is empty$|^field (environment|permissions|paths) is empty$/.test(r)), []);
  assert.match(card(id), /<!-- DOD:BEGIN -->\n- \[ \] #1 Tests pass\n- \[ \] #2 Guide reviewed\n<!-- DOD:END -->/);
  assert.deepEqual(parseTask(card(id)).sections.dod.map((c) => c.text), ['Tests pass', 'Guide reviewed']);
});

test('keys left out keep the empty section with its hint', () => {
  const [id] = create([{ title: 'Bare', description: 'Only a description.' }]);
  const raw = card(id);
  assert.match(raw, /## Scope\n\nWhat the change includes/);
  assert.match(raw, /## Definition of Done\n\nChecks every change must pass/);
  assert.deepEqual(parseTask(raw).meta.paths, []);
});

test('a bad second entry refuses the whole batch, naming the entry and the key, with nothing written', () => {
  const before = ledgerTip(p.remote);
  const count = task(p.project, ['list', '--json']).tasks.length;
  const cases = [
    [{ acceptance: 'one criterion' }, 'acceptance'],
    [{ paths: ['docs/a.md', ' '] }, 'paths'],
    [{ environment: 'local\nnetwork' }, 'environment'],
    [{ dod: ['ok', 'two\nlines'] }, 'dod'],
    [{ permissions: '' }, 'permissions'],
    [{ scope: 7 }, 'scope'],
    [{ labels: ['x'] }, 'labels'],
    [{ excluded: 'No <!-- AC:BEGIN --> here.' }, 'excluded'],
  ];
  for (const [bad, key] of cases) {
    const res = run(p.project, ['new', '--batch', batch([FIX, { ...FIX, ...bad }]), '--json'], { as: CO });
    assert.notEqual(res.status, 0, key);
    assert.match(res.stderr, /entry 2\b/, key);
    assert.match(res.stderr, new RegExp(`\\b${key}\\b`), key);
    assert.equal(ledgerTip(p.remote), before, key);
  }
  assert.equal(task(p.project, ['list', '--json']).tasks.length, count);
});

test('a batch file that is not valid JSON is named in the refusal', () => {
  const before = ledgerTip(p.remote);
  const file = path.join(tmp(), 'broken.json');
  fs.writeFileSync(file, '{,');
  const res = run(p.project, ['new', '--batch', file], { as: CO });
  assert.equal(res.status, 1, res.stdout);
  assert.ok(res.stderr.includes(`--batch ${file} `), res.stderr);
  assert.match(res.stderr, /Expected property name or '}' in JSON at position 1/);
  assert.equal(ledgerTip(p.remote), before);
});

test('a batch card names what it depends on and who works on it', () => {
  const [known] = create([FIX]);
  const before = ledgerTip(p.remote);
  const { ids } = task(p.project, ['new', '--batch', batch([{ ...FULL, title: 'First' }, { ...FULL, title: 'Second', dependencies: [` ${known} `] }]),
    '--coordinator', 'codex:lead', '--implementer', 'codex:builder', '--json'], { as: CO });
  assert.equal(git(p.remote, 'rev-parse', `${ledgerTip(p.remote)}^`), before);
  const metas = ids.map((id) => parseTask(card(id)).meta);
  assert.deepEqual(metas.map((m) => m.dependencies), [[], [known]]);
  for (const m of metas) assert.deepEqual([m.po, m.owner, m.coordinator, m.implementer], ['human:ann', 'human:ann', 'codex:lead', 'codex:builder']);
  // The record of the drafter names the version that was filed, so the card needs no save before its review.
  const draft = task(p.project, ['history', '--task', ids[1], '--json']).history.find((r) => r.type === 'draft').receipt;
  assert.equal(JSON.parse(git(p.remote, 'show', `hb/backlog:${draft}`)).taskVersion, task(p.project, ['status', ids[1], '--json']).version);
});

test('single and batch cards keep their original role choices across defaults and reader versions', async () => {
  const { project, remote } = fixtures.tasks(0);
  const as = 'human:ann';
  const defaults = (...pairs) => task(project, ['role-default', ...pairs], { as });
  defaults('coordinator=claude:lead', 'po=codex:po', 'owner=claude:owner', 'implementer=pool:agents');
  const flags = ['--coordinator', 'codex:lead', '--po', 'codex:po', '--json'];
  const single = task(project, ['new', 'Single', ...flags], { as });
  const group = task(project, ['new', '--batch', batch([{ title: 'First' }, { title: 'Second' }]), ...flags], { as });
  const branch = { value: 'main', origin: 'default' };
  const target = (id) => ({ id, defaultBranch: 'main', baseline: branch, integration: branch });
  assert.deepEqual(single, { id: 'DH-1', ledger: git(remote, 'rev-parse', 'hb/backlog^'), targets: [target('DH-1')] });
  assert.deepEqual(group, { ids: ['DH-2', 'DH-3'], targets: [target('DH-2'), target('DH-3')] });
  defaults('coordinator=codex:other', 'po=claude:other', 'owner=human:ann', 'implementer=codex:other');

  const repo = path.resolve(import.meta.dirname, '..'), previous = tmp();
  const revision = historicalRevision(repo, {
    original: 'f0a06e0edd28f48839652708e092efb259fd50db', timestamp: 1798420469, subject: 'Record the costs of the finished batch',
    pins: { '.hornbook/bin': '1380e05fbceea5ff371b0dce10c09de17bf0a7f5' },
  });
  extractGitTree(repo, revision, '.hornbook/bin', previous);
  const { runSync } = await import(pathToFileURL(path.join(previous, '.hornbook/bin/task.mjs')));
  const old = (args) => {
    const r = runSync(args, { project, cwd: project, env: process.env });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return JSON.parse(r.stdout);
  };
  const ledger = ledgerTip(remote);
  const check = ['verify', '--json'];
  for (const result of [old(check), task(project, check)]) {
    assert.deepEqual([result.ledger, result.ok, result.problems], [ledger, true, []]);
  }
  const version = taskVersion(parseTask(fs.readFileSync(taskPath(project, single.id), 'utf8')));
  const sources = {
    coordinator: { source: 'flag', value: 'codex:lead' }, po: { source: 'flag', value: 'codex:po' },
    owner: { source: 'default', value: 'claude:owner' }, implementer: { source: 'default', value: 'pool:agents' },
  };
  const cards = [single.id, ...group.ids].map((id) => {
    const args = ['show', id, '--json'];
    const before = old(args), now = task(project, args);
    assert.equal(before.roleSources, undefined);
    for (const shown of [before, now]) {
      assert.deepEqual([shown.ledger, shown.id, shown.version], [ledger, id, version]);
      for (const [role, { value }] of Object.entries(sources)) assert.equal(shown.roles[role].holder, value);
    }
    assert.deepEqual(now.roles, before.roles);
    return now;
  });
  for (const shown of cards) assert.deepEqual(shown.roleSources, sources);
  defaults('owner', '--clear');
  const { id } = task(project, ['new', 'Awaiting an owner', '--json'], { as });
  defaults('owner=human:ann');
  const later = task(project, ['show', id, '--json']);
  assert.equal(later.roles.owner.holder, as);
  assert.deepEqual(later.roleSources.owner, { source: 'unset', value: '' });

  // An unrelated, malformed or missing record cannot change the holder or prove an origin.
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: {
    'role-sources/DH-1.json': JSON.stringify({ id: 'DH-2', roles: sources }),
    'role-sources/DH-2.json': '{',
    'role-sources/DH-3.json': null,
  } }]);
  for (const card of cards) {
    const shown = task(project, ['show', card.id, '--json'], { env: { HB_FETCH_WINDOW: '0' } });
    assert.equal(shown.roleSources, undefined);
    assert.deepEqual(shown.roles, card.roles);
    assert.equal(shown.version, version);
  }
});

test('an unknown dependency refuses the whole batch and names the entry', () => {
  const before = ledgerTip(p.remote);
  const res = run(p.project, ['new', '--batch', batch([FIX, { ...FIX, dependencies: ['DH-999'] }]), '--json'], { as: CO });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /batch entry 2: .*DH-999/);
  assert.equal(ledgerTip(p.remote), before);
});

test('a batch checks the roles as a single card does', () => {
  const before = ledgerTip(p.remote);
  const file = batch([FIX]);
  for (const [args, message] of [
    [['--owner', 'claude:other'], /may not change the owner/],
    [['--po', ''], /--po needs a non-empty value on one line/],
  ]) {
    const res = run(p.project, ['new', '--batch', file, ...args], { as: CO });
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, message);
  }
  assert.equal(ledgerTip(p.remote), before);
});

// A card with every section and field the full route's READY gate asks for (issue 370).
const FULL = { ...FIX, excluded: 'No other page.', plan: '1. Edit the guide.', dod: ['Tests pass'] };
const record = (id, type, as, fields) => task(p.project, ['record', id, type, '--file', writeJsonFile(tmp(), `${type}.json`, fields)], { as });
const review = (id, as) => record(id, 'grill', as, { findings: [] });
const approve = (id) => run(p.project, ['ready', id, '--channel', 'chat: approved'], { as: 'human:ann' });

test('a complete batch card is approved after a review by somebody else, with no save', () => {
  const [plain, moved] = create([{ ...FULL, title: 'Approved as filed' }, { ...FULL, title: 'Approved after a role change' }]);
  review(plain, 'codex:rev');
  const first = approve(plain);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(stageOf(p.project, plain), 'READY');

  review(moved, 'codex:rev');
  const file = taskPath(p.project, moved);
  const text = card(moved);
  const edited = text.replace(/^implementer: .*$/m, "implementer: 'codex:builder'");
  assert.notEqual(edited, text);
  fs.writeFileSync(file, edited);
  task(p.project, ['save', moved], { as: CO });
  const second = approve(moved);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(stageOf(p.project, moved), 'READY');
  const shown = task(p.project, ['show', moved, '--json']);
  assert.equal(shown.roles.implementer.holder, 'codex:builder');
  assert.deepEqual(shown.roleSources?.implementer, { source: 'default', value: 'pool:agents' });
});

test('a batch card stays an idea, and a review by its writer does not count', () => {
  const [id] = create([{ ...FULL, title: 'Reviewed by its writer' }]);
  assert.equal(stageOf(p.project, id), 'IDEA');
  review(id, CO);
  const res = approve(id);
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /no independent grill: grill by the drafter/);
});

test('the refusal names the command that records the draft', () => {
  const [id] = create([{ ...FULL, title: 'Filed without criteria', acceptance: undefined }]);
  review(id, 'codex:rev');
  const res = approve(id);
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, new RegExp(`no draft receipt for the grilled version: .*hb task record ${id} draft`));
  assert.match(task(p.project, ['status', id]), /no draft receipt/);
  record(id, 'draft', CO, {});
  assert.doesNotMatch(task(p.project, ['status', id]), /no draft receipt/);
});

test('a batch card can depend on an earlier card of the same file', () => {
  const [known] = create([FIX]);
  const [first, second] = create([{ ...FULL, title: 'Comes first', alias: 'the-first' }, { ...FULL, title: 'Waits', dependencies: ['the-first', known] }]);
  assert.deepEqual(task(p.project, ['show', second, '--json']).meta.dependencies, [first, known]);
  for (const id of [first, second]) assert.doesNotMatch(card(id), /the-first|alias/);
  const draft = task(p.project, ['history', '--task', second, '--json']).history.find((r) => r.type === 'draft').receipt;
  assert.equal(JSON.parse(git(p.remote, 'show', `hb/backlog:${draft}`)).taskVersion, task(p.project, ['status', second, '--json']).version);
});

test('a bad alias refuses the whole batch and names the entry', () => {
  const [last] = create([FIX]);
  const next = (n) => `DH-${Number(last.slice(3)) + n}`;
  const tip = ledgerTip(p.remote);
  for (const [name, entries, message] of [
    ['used twice', [{ alias: 'a' }, { alias: 'a' }], /batch entry 2: alias a /],
    ['like an id', [{}, { alias: 'dh-900' }], /batch entry 2: alias dh-900 looks like a task id/],
    ['blank', [{}, { alias: ' ' }], /batch entry 2: alias must be/],
    ['of a later entry', [{ dependencies: ['b'] }, { alias: 'b' }], /batch entry 1: dependencies names b, .*put entry 2 before it/],
    ['of each other', [{ alias: 'a', dependencies: ['b'] }, { alias: 'b', dependencies: ['a'] }], /batch entry 1: dependencies names b, .*put entry 2 before it/],
    ['its own', [{}, { alias: 'a', dependencies: ['a'] }], /batch entry 2: dependencies names a, its own alias/],
    ['a guessed id', [{ alias: 'a' }, { dependencies: [next(1)] }], new RegExp(`batch entry 2: dependencies names ${next(1)}`)],
  ]) {
    const res = run(p.project, ['new', '--batch', batch(entries.map((entry) => ({ ...FIX, ...entry })))], { as: CO });
    assert.equal(res.status, 1, `${name}: ${res.stdout}`);
    assert.match(res.stderr, message, name);
    assert.equal(ledgerTip(p.remote), tip, name);
  }
});
