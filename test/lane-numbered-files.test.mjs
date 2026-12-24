// DH-2869: tasks that each add a numbered file can land in any order. `parallel.sequences` names what stands before the
// number, `hb lane prep` merges the lowest number first and gives a number that comes too late the next one.
// Before the change `hb task set` refused the setting with `not parallel.sequences`, so every case that sets it failed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractGitTree } from './archive-fixture.mjs';
import { git, makeReady, refine, run, setup, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { historicalRevision } from './historical-revision.mjs';
import { BUILTIN, parallelSettings, pathOverlap } from '../components/backlog/lib/groom.mjs';
import { sequencesOf } from '../components/backlog/lib/sequences.mjs';
import { ownershipOverlap } from '../components/backlog/task.mjs';
import { laneCheck, laneDrop, laneLand, lanePrep, laneRefresh, laneSplit } from '../src/lane.mjs';
import { launchIntegrate } from '../src/integrate.mjs';
import { landingOrder } from '../src/lane-numbers.mjs';
import { COORD, fixture, message } from './lane-fixture.mjs';

// No case here exercises heavy-slot admission, and the lane check of the fixture asks for files these lanes lack.
Object.assign(process.env, { HB_HEAVY_CHECKS: '0', FAKE_CHECK_PASS: '1' });

const PERSON = 'human:robert';
const WORKER = { 'DH-1': 'codex:w1', 'DH-2': 'codex:w2', 'DH-3': 'codex:w3' };
const set = (p, value, as = PERSON) => run(p.project, ['set', 'parallel.sequences', JSON.stringify(value)], { as });
const sequences = (p, ...value) => {
  const r = set(p, value);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const write = (p, files) => {
  for (const [file, text] of Object.entries(files)) {
    const at = path.join(p.project, file);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    if (text === null) fs.rmSync(at); else fs.writeFileSync(at, text);
    git(p.project, 'add', '-f', '--', file);
  }
};
const branchHead = (p, id) => git(p.remote, 'rev-parse', `refs/heads/hb/task/${id}`);
// A commit with these files on top of `from`, on the branch of `id`; a null text removes a file.
const commit = (p, id, files, from = 'origin/main') => {
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', `work-${id}`, from);
  write(p, files);
  git(p.project, 'commit', '-qm', `${id} changes ${Object.keys(files)[0]}`);
  return git(p.project, 'rev-parse', 'HEAD');
};
// The same as the reviewed change of the task.
const change = (p, id, files, from) => {
  commit(p, id, files, from);
  git(p.project, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/hb/task/${id}`);
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', 'main');
  const t = tmp(), head = branchHead(p, id), claimant = WORKER[id];
  const { batchBaseline: base } = task(p.project, ['status', id, '--json']);
  task(p.project, ['record', id, 'run', '--file', writeJsonFile(t, 'run.json', { run: `run-${id}-${head.slice(0, 8)}`, head, verdict: 'pass', claimant, role: 'implementer' })], { as: claimant });
  task(p.project, ['record', id, 'review', '--file', writeJsonFile(t, 'r.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  assert.equal(stageOf(p.project, id), 'VERIFY');
};
// Files that land on main outside these tasks.
const landed = (p, files) => {
  write(p, files);
  git(p.project, 'commit', '-qm', `land ${Object.keys(files)[0]}`);
  git(p.project, 'push', '-q', 'origin', 'main');
};
const prep = (p, ...ids) => {
  const r = lanePrep(p.project, ids);
  assert.equal(r.ok, true, r.lines.join('\n'));
  return r;
};
const order = (r) => r.steps.map((s) => s.task);
const step = (r, id) => r.steps.find((s) => s.task === id);
const filesIn = (p, commit, folder) => git(p.project, 'ls-tree', '-r', '--name-only', commit, '--', folder).split('\n').filter(Boolean);
const textIn = (p, commit, file) => git(p.project, 'show', `${commit}:${file}`);
const lineOf = (r, id) => r.lines.filter((l) => l.startsWith(`${id}: `)).join('\n');

test('tasks that add numbered files join the lane from the lowest number to the highest', () => {
  const p = fixture({ third: true });
  change(p, 'DH-1', { 'migrations/20261128000300_name.sql': 'one\n' });
  change(p, 'DH-2', { 'migrations/20261128000100_index.sql': 'two\n' });
  assert.deepEqual(order(prep(p, 'DH-1', 'DH-2')), ['DH-1', 'DH-2']);
  laneDrop(p.project);
  sequences(p, 'migrations/', 'db/V');
  // A task without a numbered file keeps its place between the two.
  const sorted = prep(p, 'DH-1', 'DH-3', 'DH-2');
  assert.deepEqual(sorted.steps.map((s) => [s.task, s.samePatch]), [['DH-2', true], ['DH-3', true], ['DH-1', true]]);
});

test('a task started on the branch of another stays after it, whatever its number', () => {
  const p = fixture();
  sequences(p, 'migrations/');
  change(p, 'DH-1', { 'migrations/20261128000300_name.sql': 'one\n' });
  change(p, 'DH-2', { 'migrations/20261128000100_index.sql': 'two\n' }, 'origin/hb/task/DH-1');
  const r = prep(p, 'DH-1', 'DH-2');
  assert.deepEqual(order(r), ['DH-1', 'DH-2']);
  assert.deepEqual(filesIn(p, r.head, 'migrations'), ['migrations/20261128000300_name.sql', 'migrations/20261128000301_index.sql']);
});

test('the order given stays where the numbers do not decide it', () => {
  const p = fixture();
  const made = {
    A: commit(p, 'A', { 'migrations/0003_a.sql': 'a\n', 'db/V1__a.sql': 'a\n' }), B: commit(p, 'B', { 'migrations/0001_b.sql': 'b\n', 'db/V2__b.sql': 'b\n' }),
    C: commit(p, 'C', { 'migrations/0001_c.sql': 'c\n' }), D: commit(p, 'D', { 'db/V9__d.sql': 'd\n' }), E: commit(p, 'E', { 'plain.txt': 'e\n' }),
  };
  made.F = commit(p, 'F', { 'migrations/0002_f.sql': 'f\n' }, made.A);
  const sorted = (...ids) => landingOrder(p.project, sequencesOf(['migrations/', 'db/V']), 'origin/main', ids, new Map(ids.map((id) => [id, made[id]]))).join('');
  // Two folders that ask for opposite orders, two tasks without a common folder, and tasks without a number.
  for (const typed of ['AB', 'BA', 'CD', 'DC', 'EA', 'AE']) assert.equal(sorted(...typed), typed);
  assert.equal(sorted(...'AEC'), 'CEA');
  // F was started on A, so it follows A, and a lower number of another task goes before both.
  for (const typed of ['FA', 'AF']) assert.equal(sorted(...typed), 'AF');
  assert.equal(sorted(...'FAC'), 'CAF');
});

test('a number that comes too late gets the next one, and the changed merge lands only after its recheck', () => {
  const p = fixture();
  sequences(p, 'migrations/');
  landed(p, { 'log.md': 'first 20261128000100\n' });
  change(p, 'DH-1', { 'migrations/20261128000300_name.sql': 'one\n' });
  change(p, 'DH-2', {
    'migrations/20261128000100_index.sql': '-- 20261128000100\n-- 202611280001009 and 20261128000300\n',
    'log.md': 'first 20261128000100\nadded 20261128000100_index\n',
  });
  const reviewed = branchHead(p, 'DH-2');
  prep(p, 'DH-1');
  const r = prep(p, 'DH-2'), { merge, samePatch } = step(r, 'DH-2');
  assert.deepEqual(filesIn(p, merge, 'migrations'), ['migrations/20261128000300_name.sql', 'migrations/20261128000301_index.sql']);
  assert.equal(textIn(p, merge, 'migrations/20261128000301_index.sql'), '-- 20261128000301\n-- 202611280001009 and 20261128000300');
  assert.equal(textIn(p, merge, 'log.md'), 'first 20261128000100\nadded 20261128000301_index');
  const said = /20261128000100 became 20261128000301 in 2 files, because 20261128000300 was already there/;
  assert.match(lineOf(r, 'DH-2'), said);
  assert.equal(samePatch, false);

  const material = r.lines.join('\n').match(/Material: (.+)$/m)[1];
  assert.match(fs.readFileSync(material, 'utf8'), said);
  assert.equal(laneCheck(p.project).ok, true);
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /has no recheck/);
  task(p.project, ['record', 'DH-2', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head: merge, findings: [] })], { as: 'claude:reviewer' });
  const done = laneLand(p.project, { actor: COORD });
  assert.equal(done.ok, true, done.lines.join('\n'));
  assert.deepEqual([stageOf(p.project, 'DH-2'), branchHead(p, 'DH-2')], ['ACCEPTANCE', reviewed]);
});

test('files of a landed number, dashed dates and dotted versions keep their names and the reviewed patch', () => {
  const p = fixture();
  sequences(p, 'migrations/', 'chapters/', 'notes/', 'db/V');
  landed(p, {
    'migrations/0005_users.sql': 'a\n', 'migrations/0007_roles.sql': 'b\n', 'chapters/03-intro/text.md': 'c\n', 'chapters/04-end/text.md': 'd\n',
    'notes/2026-11-28-a.md': 'e\n', 'db/V1.2__a.sql': 'f\n',
  });
  change(p, 'DH-1', {
    'migrations/0005_users.undo.sql': 'undo 0005\n', 'chapters/03-intro/picture.svg': '<svg/>\n', 'notes/2026-11-29-b.md': 'on 2026-11-29\n', 'db/V1.3__b.sql': '1.3\n',
  });
  const r = prep(p, 'DH-1');
  assert.equal(step(r, 'DH-1').samePatch, true, r.lines.join('\n'));
});

test('several new numbers keep their order, and files that share a number keep sharing one', () => {
  const p = fixture({ third: true });
  sequences(p, 'db/V', 'migrations/', 'docs/adr/', 'chapters/', 'steps/');
  landed(p, { 'db/V7__last.sql': 'x\n', 'migrations/0014.sql': 'x\n', 'docs/adr/0008-log.md': 'x\n', 'chapters/04-end/text.md': 'x\n', 'steps/7/up.sql': 'x\n' });
  change(p, 'DH-1', {
    'db/V5__up.sql': 'takes 5 steps\n', 'db/V5__down.sql': 'undoes V5__up.sql, not xV5__up.sql\n', 'db/V6__more.sql': 'after V5\n',
    'migrations/0012.sql': 'before 0013\n', 'migrations/0013.sql': '0015 follows\n', 'migrations/0015.sql': '0012 and 0014\n',
    'docs/adr/0007-2fa-login.md': '# 0007 2fa\n', 'chapters/04-more/a.md': 'see 04-end and chapter 04\n', 'chapters/04-more/b.md': 'in 04-more\n',
    'steps/5/up.sql': 'code VARCHAR(5), see steps/5/up.sql\n', 'src/app.js': 'const retries = 5;\n',
  });
  const r = prep(p, 'DH-1'), { merge } = step(r, 'DH-1');
  assert.deepEqual(filesIn(p, merge, 'db'), ['db/V7__last.sql', 'db/V8__down.sql', 'db/V8__up.sql', 'db/V9__more.sql']);
  assert.equal(textIn(p, merge, 'db/V8__up.sql'), 'takes 5 steps');
  assert.equal(textIn(p, merge, 'db/V8__down.sql'), 'undoes V8__up.sql, not xV5__up.sql');
  assert.equal(textIn(p, merge, 'db/V9__more.sql'), 'after V5');
  assert.deepEqual(filesIn(p, merge, 'migrations'), ['0014', '0015', '0016', '0017'].map((n) => `migrations/${n}.sql`));
  assert.deepEqual(['0015', '0016', '0017'].map((n) => textIn(p, merge, `migrations/${n}.sql`)), ['before 0016', '0017 follows', '0015 and 0014']);
  assert.equal(textIn(p, merge, 'docs/adr/0009-2fa-login.md'), '# 0009 2fa');
  assert.deepEqual([textIn(p, merge, 'chapters/05-more/a.md'), textIn(p, merge, 'chapters/05-more/b.md')], ['see 04-end and chapter 05', 'in 05-more']);
  // A folder named only by a short number: its path changes, a lone 5 does not, in its own file and in any other.
  assert.deepEqual([textIn(p, merge, 'steps/8/up.sql'), textIn(p, merge, 'src/app.js')], ['code VARCHAR(5), see steps/8/up.sql', 'const retries = 5;']);
});

test('a task that cannot get a new number is left out, and the lane goes on', () => {
  const p = fixture();
  sequences(p, 'migrations/');
  landed(p, { 'migrations/0014.sql': 'x\n' });
  change(p, 'DH-1', { 'migrations/0012.sql': 'y\n' });
  // The project's own hook refuses the commit that holds the new number; a clean merge does not run it.
  const hook = path.join(git(p.project, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks/pre-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\necho "no commits today" >&2\nexit 1\n', { mode: 0o755 });
  const failed = lanePrep(p.project, ['DH-1']);
  assert.deepEqual([failed.ok, failed.missing, failed.steps], [false, ['DH-1'], []]);
  assert.match(lineOf(failed, 'DH-1'), /left out: a new number could not be given: .*no commits today/);
  assert.deepEqual(order(prep(p, 'DH-2')), ['DH-2']);
});

test('a rebuilt lane gives the numbers again and keeps its order; a split keeps the merges before the one it drops', () => {
  const p = fixture({ third: true });
  sequences(p, 'migrations/');
  landed(p, { 'migrations/0003_old.sql': 'a landed file\nof two lines\n', 'migrations/0014_last.sql': 'x\n' });
  change(p, 'DH-1', { 'migrations/0013_first.sql': 'x\n' });
  change(p, 'DH-2', { 'migrations/0012_late.sql': '-- 0012\r\nselect 1;\r\n', 'migrations/0003_old.sql': null, 'migrations/0004_moved.sql': 'a landed file\nof two lines\n' });
  prep(p, 'DH-1');
  const third = prep(p, 'DH-2', 'DH-3');
  const names = (commit) => filesIn(p, commit, 'migrations').map((f) => f.slice('migrations/'.length));
  assert.deepEqual(names(third.head), ['0004_moved.sql', '0014_last.sql', '0015_first.sql', '0016_late.sql']);
  // git() of the helpers trims the end, so the last line ending is read by its size.
  assert.equal(textIn(p, third.head, 'migrations/0016_late.sql'), '-- 0016\r\nselect 1;');
  assert.equal(git(p.project, 'cat-file', '-s', `${third.head}:migrations/0016_late.sql`), '20');

  const split = laneSplit(p.project, ['DH-3']);
  assert.deepEqual(split.steps.map((s) => s.merge), third.steps.slice(0, 2).map((s) => s.merge));

  landed(p, { 'migrations/0015_other.sql': 'x\n' });
  const fresh = laneRefresh(p.project);
  assert.deepEqual(order(fresh), ['DH-1', 'DH-2']);
  assert.deepEqual(names(fresh.steps.at(-1).merge), ['0004_moved.sql', '0014_last.sql', '0015_other.sql', '0016_first.sql', '0017_late.sql']);
});

test('a single landing refuses a number that comes too late before its run starts', () => {
  const p = fixture();
  landed(p, { 'migrations/0014_last.sql': 'x\n' });
  change(p, 'DH-1', { 'migrations/0012_late.sql': 'x\n' });
  change(p, 'DH-2', { 'migrations/0015_next.sql': 'x\n' });
  const preflight = (id) => launchIntegrate(p.project, { task: id, actor: COORD, preflight: true, listRuns: () => ({ runs: [] }) });
  assert.equal(preflight('DH-1'), null, 'without the setting');
  sequences(p, 'migrations/');
  assert.equal(preflight('DH-2'), null, 'the next number');
  assert.throws(() => preflight('DH-1'), (e) => {
    assert.equal(e.code, 'range-differs');
    for (const part of ['migrations/0012_late.sql', '0014', 'main', 'hb lane prep DH-1']) assert.ok(e.message.includes(part), `${part}: ${e.message}`);
    return true;
  });
});

test('two tasks that name the folder of a sequence share it, and the same existing file there still blocks', () => {
  const plain = parallelSettings({}).exclusive, listed = parallelSettings({ parallel: { sequences: ['migrations/', 'db/V'] } }).exclusive;
  assert.equal(pathOverlap(['migrations/'], ['migrations/'], plain).blocking.length, 1);
  const upper = (paths) => paths.map((x) => x.toUpperCase().replaceAll('/', '\\'));
  for (const overlap of [pathOverlap, (a, b, e) => ownershipOverlap(a, b, e, 'linux'), (a, b, e) => ownershipOverlap(upper(a), b, e, 'win32')]) {
    assert.deepEqual(overlap(['migrations/'], ['migrations/'], listed).blocking, []);
    assert.equal(overlap(['migrations/'], ['migrations/'], listed).shared.length, 1);
    assert.equal(overlap(['db/schema.sql'], ['db/schema.sql'], listed).blocking.length, 1);
    assert.equal(overlap(['other/'], ['other/'], listed).blocking.length, 1);
  }
  const coarse = BUILTIN.find((r) => r.id === 'coarse-paths');
  const ready = { id: 'T', meta: { paths: ['migrations/', 'src/'] } }, model = { derived: () => ({ stage: 'READY', claim: null }) };
  const flagged = (hb) => coarse.check(ready, model, hb).map((m) => m.split(' ')[0]);
  assert.deepEqual([flagged({}), flagged({ parallel: { sequences: ['migrations/'] } })], [['migrations/', 'src/'], ['src/']]);
});

test('a claim beside another in the folder, who may set it, what it answers, and an older hb', async () => {
  const p = setup(2);
  for (const id of ['DH-1', 'DH-2']) { refine(p.project, id, COORD, { path: 'migrations/' }); makeReady(p.project, id); }
  task(p.project, ['claim', 'DH-1'], { as: WORKER['DH-1'] });
  assert.match(task(p.project, ['claim', 'DH-2'], { as: WORKER['DH-2'], fail: true }), /DH-2 paths overlap DH-1/);
  const refused = set(p, ['migrations/'], WORKER['DH-1']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /codex:w1 may not change parallel\.sequences/);
  const said = sequences(p, 'migrations/', 'db/migration/V');
  assert.match(said, /migrations\/, a name that starts with the number/);
  assert.match(said, /db\/migration\/, a name that starts with V and the number/);
  task(p.project, ['claim', 'DH-2'], { as: WORKER['DH-2'] });

  // The task script of the release before this change reads the ledger and keeps the setting it does not know.
  const cwd = fileURLToPath(new URL('..', import.meta.url)), previous = tmp();
  extractGitTree(cwd, historicalRevision(cwd, { original: '93d65b1698eaf7e9eca6f2989a292bedd451ad02', timestamp: 1798113411, subject: 'Activate Hornbook 0.12.754 for three reviewed repairs',
    pins: { '.hornbook/bin': '6d23339649f1d3a848287193043989078baa2e07' } }), '.hornbook/bin', previous);
  const { runSync } = await import(pathToFileURL(path.join(previous, '.hornbook/bin/task.mjs')));
  const old = (...args) => {
    const r = runSync(args, { project: p.project, cwd: p.project, env: { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0' } });
    assert.equal(r.status, 0, r.stderr);
  };
  old('status', 'DH-1', '--json');
  old('set', 'parallel.max', '5', '--as', PERSON);
  assert.deepEqual(JSON.parse(git(p.remote, 'show', 'refs/heads/hb/backlog:hb.json')).parallel, { sequences: ['migrations/', 'db/migration/V'], max: 5 });
});

test('a wrong value is refused with an example of a right one', () => {
  for (const bad of ['migrations', '../migrations/', 'a/../b/', '/migrations/', 'C:/migrations/', 'db/*/', 'db/V?', 'db\\V', 'db/V1', '', './', 7, null]) {
    assert.throws(() => parallelSettings({ parallel: { sequences: [bad] } }), (e) => e.message.includes('parallel.sequences') && e.message.includes('["migrations/"]') && e.message.includes(JSON.stringify(bad)), String(bad));
  }
  assert.throws(() => parallelSettings({ parallel: { sequences: 'migrations/' } }), /parallel\.sequences/);
  assert.doesNotThrow(() => parallelSettings({ parallel: { sequences: [] } }));
});
