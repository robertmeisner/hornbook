// DH-145: the optimisation log. One group of tests per acceptance criterion, in throwaway ledgers and in projects built
// from local components. Clock values are passed in (--now), never read from the wall clock.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { readActive, releasePath } from '../src/project.mjs';
import { loadManifest, validate } from '../src/manifest.mjs';
import { hashFile, writeJson } from '../src/util.mjs';
import { upgrade } from '../src/upgrade.mjs';
import { flagged, weight } from '../components/backlog/lib/optimisation.mjs';
import { clone, git, ledgerTip, makeProject, run, setup, snapshot, task } from './backlog-helpers.mjs';

const NOW = '2026-11-06T12:00:00Z';
const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);

// A ledger with no entries, copied per test from one build.
const fresh = () => snapshot('optimisation', () => setup(0));
const second = (p, name) => ({ root: p.root, remote: p.remote, project: clone(p.root, p.remote, name) });

const tipOf = (remote) => { try { return ledgerTip(remote); } catch { return null; } };
const events = (remote) => git(remote, 'show', `${ledgerTip(remote)}:optimisation.jsonl`).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const withNow = (args) => (args.includes('--now') ? args : [...args, '--now', NOW]);
const optimise = (p, args, { as = 'claude:coord', env } = {}) => task(p.project, ['optimise', ...withNow(args)], { as, env });
const list = (p, now = NOW) => task(p.project, ['optimise', 'list', '--json', '--now', now]);

// Runs an optimise command that must be refused: exit 1, its message returned, and the ledger tip unchanged.
// as: '' runs it without --as.
function refused(p, args, { as = 'claude:coord', env } = {}) {
  const before = tipOf(p.remote);
  const res = run(p.project, ['optimise', ...withNow(args)], { as, env });
  assert.equal(res.status, 1, `expected a refusal of optimise ${args.join(' ')}; got ${res.status}: ${res.stdout}`);
  assert.equal(tipOf(p.remote), before, `the refused optimise ${args[0]} moved the ledger`);
  return res.stderr;
}

// Makes the next ledger push from `loser` lose a race: its pre-push hook first runs `winnerArgs` in `winner`,
// once, so the loser's push is rejected and it retries on the new tip. Deterministic: no timing involved.
function armRace(winner, loser, winnerArgs) {
  const flag = path.join(loser.project, '.git', 'race-armed');
  fs.writeFileSync(flag, '');
  const hook = path.join(TEST_TMP, `race-${path.basename(loser.project)}.mjs`);
  const taskUrl = pathToUrl(path.join(repoRoot, 'components/backlog/task.mjs'));
  fs.writeFileSync(hook, [
    "import fs from 'node:fs';",
    `import { runSync } from '${taskUrl}';`,
    `const flag = ${JSON.stringify(flag.replaceAll('\\', '/'))};`,
    'if (!fs.existsSync(flag)) process.exit(0);',
    'fs.rmSync(flag);',
    `const res = runSync(${JSON.stringify(winnerArgs)}, { project: ${JSON.stringify(winner.project.replaceAll('\\', '/'))}, cwd: ${JSON.stringify(winner.project.replaceAll('\\', '/'))}, env: { ...process.env, HB_ACTOR: '', HB_FETCH_WINDOW: '0' } });`,
    'if (res.status) { process.stderr.write(res.stderr); process.exit(1); }',
  ].join('\n'));
  const node = process.execPath.replaceAll('\\', '/');
  fs.writeFileSync(path.join(loser.project, '.git/hooks/pre-push'), `#!/bin/sh\nexec "${node}" "${hook.replaceAll('\\', '/')}"\n`);
  fs.chmodSync(path.join(loser.project, '.git/hooks/pre-push'), 0o755);
}
const pathToUrl = (file) => new URL(`file:///${file.replaceAll('\\', '/')}`).href;

test('1: add makes one ledger commit that names the actor, appends one add line and prints the new id', () => {
  const p = fresh();
  const before = Number(git(p.remote, 'rev-list', '--count', ledgerTip(p.remote)));
  const r = optimise(p, ['add', '--option', 'Batch the builds', '--effect', 'wall time falls', '--evidence', 'DH-9 run r1: 40 min against 55 min', '--status', 'works', '--json']);
  assert.equal(r.id, 'O1');
  const tip = ledgerTip(p.remote);
  assert.equal(Number(git(p.remote, 'rev-list', '--count', tip)), before + 1);
  assert.match(git(p.remote, 'log', '-1', '--format=%B', tip), /^Hb-Actor: claude:coord$/m);
  assert.deepEqual(events(p.remote), [{ event: 'add', id: 'O1', date: '2026-11-06', actor: 'claude:coord', option: 'Batch the builds', effect: 'wall time falls', status: 'works', evidence: 'DH-9 run r1: 40 min against 55 min' }]);
  assert.equal(optimise(p, ['add', '--option', 'Cut suite time', '--effect', 'e', '--evidence', 'r', '--status', 'unclear', '--json']).id, 'O2');
});

test('1: the default date is the UTC day of --now, and an id is not reused after an archive', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Late evening', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--now', '2026-11-06T23:30:00-02:00']);
  assert.equal(events(p.remote)[0].date, '2026-11-07');
  optimise(p, ['archive', 'O1', '--reason', 'checked']);
  assert.equal(optimise(p, ['add', '--option', 'Next', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--json']).id, 'O2');
});

test('2: a missing or invalid required part is refused and named, and the ledger tip does not move', () => {
  const p = fresh();
  const full = ['add', '--option', 'Batch', '--effect', 'faster', '--evidence', 'r1', '--status', 'works'];
  const drop = (flag) => { const i = full.indexOf(flag); return full.filter((_, j) => j !== i && j !== i + 1); };
  for (const flag of ['--option', '--effect', '--evidence', '--status']) assert.match(refused(p, drop(flag)), new RegExp(flag));
  assert.match(refused(p, [...full.slice(0, -1), 'good']), /--status/);
  assert.match(refused(p, ['add', '--option', '   ', '--effect', 'e', '--evidence', 'r', '--status', 'works']), /--option/);
  assert.match(refused(p, full, { as: '' }), /--as/);
  assert.match(refused(p, full, { as: '', env: { HB_ACTOR: 'claude:coord' } }), /--as/, 'HB_ACTOR alone must not name the writer');
  assert.match(refused(p, [...full, '--date', '2026-11-07']), /later than 2026-11-06/);
  assert.match(refused(p, [...full, '--date', '2026-13-01']), /--date/);
  assert.match(refused(p, [...full, '--now', 'soon']), /not a date or time/);
  optimise(p, full);
  assert.match(refused(p, ['confirm', 'O1']), /--evidence/);
  assert.match(refused(p, ['confirm', 'O1', '--evidence', 'x', '--status', 'good']), /--status/);
  assert.match(refused(p, ['archive', 'O1']), /--reason/);
  assert.match(refused(p, ['archive', 'O1', '--reason', 'x'], { as: '' }), /--as/);
  const q = makeProject();
  const res = run(q.project, ['optimise', ...full, '--now', NOW], { as: 'claude:coord' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no ledger/);
});

test('3: an option matching an active entry, ignoring case and spaces, is refused and names it; an archived one does not block', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Eat less', '--effect', 'e', '--evidence', 'r', '--status', 'unclear']);
  const msg = refused(p, ['add', '--option', '  Eat   Less ', '--effect', 'e2', '--evidence', 'r2', '--status', 'works']);
  assert.match(msg, /O1/);
  assert.match(msg, /confirm/);
  optimise(p, ['archive', 'O1', '--reason', 'moved to AGENTS.md']);
  assert.equal(optimise(p, ['add', '--option', 'eat less', '--effect', 'e3', '--evidence', 'r3', '--status', 'works', '--json']).id, 'O2');
});

test('4: confirm sets the later-dated fields, keeps an earlier one as evidence only, lets the later line win on a day, and refuses a future date', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Builds beside grooms', '--effect', 'a', '--evidence', 'r1', '--status', 'unclear', '--date', '2026-11-06']);
  const later = '2026-11-08T12:00:00Z';
  optimise(p, ['confirm', 'O1', '--evidence', 'r2', '--date', '2026-11-08', '--status', 'works', '--effect', 'b', '--rule', 'AGENTS.md#parallel', '--now', later]);
  let e = list(p, '2026-11-08T12:00:00Z').entries[0];
  assert.deepEqual([e.status, e.effect, e.rule, e.lastConfirmed, e.evidence.length], ['works', 'b', 'AGENTS.md#parallel', '2026-11-08', 2]);
  // Dated before the last confirmation (the default date is 2026-11-06): the evidence is kept and nothing else changes.
  optimise(p, ['confirm', 'O1', '--evidence', 'r3', '--status', 'fails', '--effect', 'c']);
  e = list(p, '2026-11-08T12:00:00Z').entries[0];
  assert.deepEqual([e.status, e.effect, e.lastConfirmed, e.evidence.length], ['works', 'b', '2026-11-08', 3]);
  // On one day the later line wins.
  optimise(p, ['confirm', 'O1', '--evidence', 'r4', '--date', '2026-11-08', '--status', 'fails', '--now', later]);
  optimise(p, ['confirm', 'O1', '--evidence', 'r5', '--date', '2026-11-08', '--status', 'unclear', '--now', later]);
  assert.equal(list(p, '2026-11-08T12:00:00Z').entries[0].status, 'unclear');
  assert.match(refused(p, ['confirm', 'O1', '--evidence', 'x', '--date', '2026-11-09']), /later than 2026-11-06/);
});

test('5: archive keeps the lines and the reason, drops the entry from list, and refuses a confirm or archive of it or of an unknown id', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Old rule', '--effect', 'e', '--evidence', 'r', '--status', 'unclear']);
  optimise(p, ['archive', 'O1', '--reason', 'now a rule in AGENTS.md']);
  const ev = events(p.remote);
  assert.deepEqual(ev.map((x) => x.event), ['add', 'archive']);
  assert.equal(ev[1].reason, 'now a rule in AGENTS.md');
  assert.deepEqual(list(p).entries, []);
  assert.match(refused(p, ['confirm', 'O1', '--evidence', 'x']), /O1/);
  assert.match(refused(p, ['archive', 'O1', '--reason', 'again']), /O1/);
  assert.match(refused(p, ['confirm', 'O9', '--evidence', 'x']), /O9/);
});

test('6: the weight is 1, 0.5 and 0.25 at 0, 7 and 14 days, never more than 1, and the half-life sets the rate', () => {
  const e = { lastConfirmed: '2026-11-06' };
  assert.equal(weight(e, '2026-11-06T23:59:00Z', 7), 1);
  assert.equal(weight(e, '2026-11-13T00:00:00Z', 7), 0.5);
  assert.equal(weight(e, '2026-11-20T00:00:00Z', 7), 0.25);
  assert.equal(weight(e, '2026-11-20T00:00:00Z', 14), 0.5);
  assert.equal(weight(e, '2026-11-01T00:00:00Z', 7), 1, 'a day before the confirmation counts as 0 days');
});

test('6: list gives those weights with the default half-life, and names where the half-life came from', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Batch builds', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--date', '2026-11-06']);
  const w = (now) => list(p, now).entries[0].weight;
  assert.deepEqual([w('2026-11-06T12:00:00Z'), w('2026-11-13T12:00:00Z'), w('2026-11-20T12:00:00Z')], [1, 0.5, 0.25]);
  const j = list(p, '2026-11-13T12:00:00Z');
  assert.deepEqual([j.halfLifeDays, j.halfLifeSource, j.release], [7, 'default', null]);
});

test('7: list orders by weight, states the half-life first, flags only entries below 0.25, shows every field in JSON, and writes nothing', () => {
  const p = fresh();
  optimise(p, ['add', '--option', 'Old', '--effect', 'eo', '--evidence', 'ro', '--status', 'unclear', '--date', '2026-10-22']);
  optimise(p, ['add', '--option', 'Edge', '--effect', 'ee', '--evidence', 're', '--status', 'works', '--date', '2026-10-23']);
  optimise(p, ['add', '--option', 'Fresh', '--effect', 'ef', '--evidence', 'rf', '--status', 'fails', '--date', '2026-11-06']);
  const before = ledgerTip(p.remote);
  const j = list(p);
  assert.deepEqual(j.entries.map((e) => e.id), ['O3', 'O2', 'O1']);
  assert.deepEqual(j.entries.map((e) => e.flagged), [false, false, true]);
  assert.equal(j.entries[1].weight, 0.25, 'exactly 0.25 is not flagged');
  assert.deepEqual(j.entries[2].evidence, [{ date: '2026-10-22', actor: 'claude:coord', text: 'ro' }]);
  assert.deepEqual(Object.keys(j.entries[0]).sort(), ['effect', 'evidence', 'firstSeen', 'flagged', 'id', 'lastConfirmed', 'option', 'rule', 'status', 'weight']);
  const text = task(p.project, ['optimise', 'list', '--now', NOW]).split('\n');
  assert.equal(text[0], 'half-life 7 days, from the default (the active release sets none)');
  assert.match(text.find((l) => l.startsWith('O1 ')), /re-test or archive/);
  assert.match(text.find((l) => l.startsWith('O2 ')), /^O2\s+0\.250 /);
  assert.doesNotMatch(text.find((l) => l.startsWith('O2 ')), /re-test or archive/);
  assert.equal(text.filter((l) => l.includes('re-test or archive')).length, 1);
  assert.equal(ledgerTip(p.remote), before, 'list wrote to the ledger');
});

test('7: the flag is true exactly below 0.25', () => {
  assert.equal(flagged(0.2499), true);
  assert.equal(flagged(0.25), false);
});

test('8: validate refuses a half-life that is not a positive number, and an unknown key, naming the key', () => {
  const m = (optimisation) => ({ name: 'x', version: '1.0.0', components: {}, optimisation });
  for (const bad of [0, -1, '14', null, Infinity]) assert.throws(() => validate(m({ halfLifeDays: bad })), /optimisation\.halfLifeDays/, String(bad));
  assert.throws(() => validate(m({ halfLife: 3 })), /optimisation\.halfLife is not a setting/);
  validate(m({ halfLifeDays: 14 }));
});

test('8: an invalid inherited half-life is refused even when the project overrides it with a valid one', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'opt-inherit-'));
  writeJson(path.join(root, 'profile/harness.json'), { name: 'profile', version: '1.0.0', optimisation: { halfLifeDays: 0 }, components: {} });
  writeJson(path.join(root, 'project/harness.json'), { extends: '../profile', optimisation: { halfLifeDays: 10 }, components: {} });
  assert.throws(() => loadManifest(path.join(root, 'project')), /optimisation\.halfLifeDays must be a positive number/);
});

test('9: two clones adding different options keep both entries under different ids; the same option is refused', () => {
  const p = fresh();
  const other = second(p, 'other');
  optimise(p, ['add', '--option', 'Batch builds', '--effect', 'e', '--evidence', 'r', '--status', 'works']);
  assert.equal(optimise(other, ['add', '--option', 'Cut suite time', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--json'], { as: 'claude:other' }).id, 'O2');
  assert.match(refused(other, ['add', '--option', 'batch  BUILDS', '--effect', 'e', '--evidence', 'r', '--status', 'works'], { as: 'claude:other' }), /O1/);
  assert.deepEqual(events(p.remote).map((e) => [e.id, e.option]), [['O1', 'Batch builds'], ['O2', 'Cut suite time']]);
});

test('9: a push that loses a race retries on the new tip: different options are both kept, the same option is refused', () => {
  const p = fresh();
  const loser = second(p, 'racer');
  armRace(p, loser, ['optimise', 'add', '--option', 'Batch builds', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--now', NOW, '--as', 'claude:winner']);
  const r = optimise(loser, ['add', '--option', 'Cut suite time', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--json'], { as: 'claude:racer' });
  assert.equal(r.id, 'O2');
  assert.deepEqual(events(p.remote).map((e) => [e.id, e.option]), [['O1', 'Batch builds'], ['O2', 'Cut suite time']]);

  const again = second(p, 'racer2');
  armRace(p, again, ['optimise', 'add', '--option', 'Eat less', '--effect', 'e', '--evidence', 'r', '--status', 'unclear', '--now', NOW, '--as', 'claude:winner']);
  const res = run(again.project, ['optimise', 'add', '--option', 'eat  LESS', '--effect', 'e2', '--evidence', 'r2', '--status', 'works', '--now', NOW], { as: 'claude:racer2' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /O3 already has this option/);
});

test('9: an add with --expect-next writes nothing when the log moved since its check', () => {
  const p = fresh();
  const loser = second(p, 'checker');
  armRace(p, loser, ['optimise', 'add', '--option', 'Batch builds', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--now', NOW, '--as', 'claude:winner']);
  const res = run(loser.project, ['optimise', 'add', '--option', 'Cut suite time', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--expect-next', 'O1', '--now', NOW], { as: 'claude:checker' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /--expect-next O1 is not the next id, O2/);
  assert.deepEqual(events(p.remote).map((e) => e.option), ['Batch builds'], 'the refused add wrote a line');
});

test('10: hb task help lists optimise with add, confirm, archive and list', () => {
  const res = run(fresh().project, ['help']);
  const line = res.stdout.split('\n').find((l) => l.includes('optimise'));
  assert.ok(line, res.stdout);
  for (const sub of ['add', 'confirm', 'archive', 'list']) assert.match(line, new RegExp(`\\b${sub}\\b`));
});

// --- projects built from local components (criterion 6 and 8: the setting reaches the release) ---

const base = (own = {}) => ({
  name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
  archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
  checks: { ok: 'node -e 0' },
  components: {
    core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
    policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
    backlog: { kind: 'backlog', source: { type: 'local', path: components('backlog') } },
  },
  ...own,
});

const buildRoot = () => fs.mkdtempSync(path.join(TEST_TMP, 'opt-build-'));
const setting = (release) => path.join(release, 'bin/optimisation-setting.json');

test('6: a project that extends a profile setting 14 builds 14; its own 10 replaces it; a changed value at the same version is refused', async () => {
  const root = buildRoot();
  writeJson(path.join(root, 'profile/harness.json'), base({ name: undefined, version: undefined, optimisation: { halfLifeDays: 14 } }));
  const dir = path.join(root, 'project');
  writeJson(path.join(dir, 'harness.json'), { extends: '../profile', name: 'fixture', version: '1.0.0' });
  const out = path.join(root, 'out');
  const first = await buildRelease(dir, { outDir: out });
  assert.deepEqual(JSON.parse(fs.readFileSync(setting(first.dir), 'utf8')), { halfLifeDays: 14 });
  writeJson(path.join(dir, 'harness.json'), { extends: '../profile', name: 'fixture', version: '1.0.0', optimisation: { halfLifeDays: 10 } });
  await assert.rejects(buildRelease(dir, { outDir: out }), /different content; bump the version/);
  const own = await buildRelease(dir, { outDir: path.join(root, 'out-10') });
  assert.equal(JSON.parse(fs.readFileSync(setting(own.dir), 'utf8')).halfLifeDays, 10);
});

test('6: a bumped build carries the new value; a build without the setting writes no file', async () => {
  const root = buildRoot();
  const dir = path.join(root, 'project');
  writeJson(path.join(dir, 'harness.json'), base({ optimisation: { halfLifeDays: 10 } }));
  const bumped = await buildRelease(dir, { bump: 'patch', outDir: path.join(root, 'out') });
  assert.equal(bumped.id, 'fixture-1.0.1');
  assert.equal(JSON.parse(fs.readFileSync(setting(bumped.dir), 'utf8')).halfLifeDays, 10);
  const plain = path.join(root, 'plain');
  writeJson(path.join(plain, 'harness.json'), base());
  const none = await buildRelease(plain, { outDir: path.join(root, 'out-plain') });
  assert.equal(fs.existsSync(setting(none.dir)), false);
});

test('8: the build refuses an invalid half-life, even one inherited and overridden by a valid value, and a refused bump leaves harness.json alone', async () => {
  const root = buildRoot();
  writeJson(path.join(root, 'profile/harness.json'), base({ name: undefined, version: undefined, optimisation: { halfLifeDays: 0 } }));
  const dir = path.join(root, 'project');
  writeJson(path.join(dir, 'harness.json'), { extends: '../profile', name: 'fixture', version: '1.0.0', optimisation: { halfLifeDays: 10 } });
  await assert.rejects(buildRelease(dir, { outDir: path.join(root, 'out') }), /optimisation\.halfLifeDays must be a positive number/);
  const bad = path.join(root, 'bad');
  writeJson(path.join(bad, 'harness.json'), base({ optimisation: { halfLifeDays: null } }));
  await assert.rejects(buildRelease(bad, { bump: 'minor', outDir: path.join(root, 'out-bad') }), /optimisation\.halfLifeDays/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(bad, 'harness.json'), 'utf8')).version, '1.0.0');
});

// A project with its own git remote, as upgrade needs, with the backlog component's ledger set up.
function gitProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'opt-up-'));
  git(root, 'init', '-q', '--bare', '-b', 'main', path.join(root, 'remote.git'));
  git(root, 'clone', '-q', path.join(root, 'remote.git'), 'p');
  const p = path.join(root, 'p');
  git(p, 'config', 'user.name', 't');
  git(p, 'config', 'user.email', 't@t');
  fs.writeFileSync(path.join(p, 'AGENTS.md'), 'user agents\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'base');
  git(p, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  return p;
}

test('8: upgrade activates a changed half-life; with no change it reports nothing newer; the active release value is what list shows', async () => {
  const p = gitProject();
  writeJson(path.join(p, 'harness.json'), base({ optimisation: { halfLifeDays: 10 } }));
  const first = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(first.activated, true);
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const shown = () => task(p, ['optimise', 'list', '--json', '--now', NOW], { cli: true });
  const s = shown();
  assert.deepEqual([s.halfLifeDays, s.halfLifeSource, s.release], [10, 'release', readActive(p).release]);
  assert.equal((await upgrade(p, { validate: () => { throw new Error('must not validate'); } })).upToDate, true);
  const current = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  writeJson(path.join(p, 'harness.json'), { ...current, optimisation: { halfLifeDays: 14 } });
  const second = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(second.activated, true);
  assert.equal(shown().halfLifeDays, 14);
});

test('8: an active release whose installed half-life is invalid makes hb task optimise list refuse, naming the key', async () => {
  const p = gitProject();
  writeJson(path.join(p, 'harness.json'), base({ optimisation: { halfLifeDays: 10 } }));
  assert.equal((await upgrade(p, { validate: () => ({ ok: true, results: [] }) })).activated, true);
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const hb = (args) => spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), '--project', p, 'task', 'optimise', 'list', ...args], { encoding: 'utf8', env: { ...process.env, HB_FETCH_WINDOW: '0' } });
  const ok = hb(['--json', '--now', NOW]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).halfLifeDays, 10);
  // The installed file, the release copy and the ledger's recorded hash all hold 0, so the drift check passes and the script refuses.
  const key = '.harness/bin/optimisation-setting.json';
  const ledgerFile = path.join(p, '.harness/ledger.json');
  const ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
  assert.ok(ledger.files[key], `the active release does not record ${key}`);
  writeJson(path.join(p, key), { halfLifeDays: 0 });
  writeJson(path.join(releasePath(p, readActive(p).release), 'bin/optimisation-setting.json'), { halfLifeDays: 0 });
  ledger.files[key] = hashFile(path.join(p, key));
  writeJson(ledgerFile, ledger);
  const bad = hb([]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /optimisation\.halfLifeDays/);
});
