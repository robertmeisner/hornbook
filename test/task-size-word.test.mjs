// The word `taskSize` (DH-2820): a project, or one task's card, says small or large, and the size advice, the drafter's
// aims and the fast lane follow it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setField } from '../components/backlog/lib/format.mjs';
import { mergeCard } from '../components/backlog/lib/merge-card.mjs';
import { childTask } from '../components/backlog/lib/split.mjs';
import { extractGitTree } from './archive-fixture.mjs';
import { git, importCommits, setup, snapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { beforeTaskLimits, historicalRevision } from './historical-revision.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const PO = 'human:robert', COORD = 'claude:coord', BUILDER = 'codex:w1', REVIEWER = 'claude:reviewer';
const SMALL = { maxFiles: 3, maxLines: 300, maxSupportFiles: 6, maxSupportLines: 600 };
const LARGE = { maxFiles: 20, maxLines: 900, maxSupportFiles: 40, maxSupportLines: 1800 };

const read = (project) => fs.readFileSync(taskPath(project, 'DH-1'), 'utf8').replace(/\r\n/g, '\n');
const save = (project, text, as = COORD, fail = false) => {
  const before = read(project);
  fs.writeFileSync(taskPath(project, 'DH-1'), text);
  const said = task(project, ['save', 'DH-1'], { as, fail });
  if (fail) fs.writeFileSync(taskPath(project, 'DH-1'), before);
  return said;
};
const withCriteria = (text, count) => text.replace(/(<!-- AC:BEGIN -->\n)[\s\S]*?(\n<!-- AC:END -->)/,
  (_, open, close) => `${open}${Array.from({ length: count }, (_x, i) => `- [ ] #${i + 1} Part ${i + 1} works`).join('\n')}${close}`);
const word = (project, value) => task(project, ['set', 'taskSize', value], { as: PO });
const limits = (project, value, options = {}) => task(project, ['set', 'taskLimits', typeof value === 'string' ? value : JSON.stringify(value)], { as: PO, ...options });
const sizeLine = (project) => task(project, ['brief']).split('\n').find((l) => l.includes('task size:'))?.trim() ?? '';
const hbJson = (remote, value) => importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': JSON.stringify(value) } }]);
const select = (project, options = {}) => task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: COORD, ...options });
const status = (project) => task(project, ['status', 'DH-1', '--json']);

// One refined task with `count` criteria in a project whose fast lane is on; built once per count, copied per case.
const fixture = (count) => snapshot(`task size ${count}`, () => {
  const p = setup(1);
  task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: PO });
  save(p.project, withCriteria(read(p.project), count));
  return p;
});

// Approves and claims DH-1, commits `files` source files of `lines` lines each and `tests` test files, and records the run and its review.
function reviewed(project, files, lines, tests = 0) {
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: PO });
  task(project, ['claim', 'DH-1'], { as: BUILDER });
  git(project, 'fetch', '-q', 'origin');
  git(project, 'checkout', '-q', '-B', 'work-DH-1', 'origin/hb/task/DH-1');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  for (let i = 1; i <= files; i++) fs.writeFileSync(path.join(project, `src/part-${i}.txt`), 'line\n'.repeat(lines));
  if (tests) fs.mkdirSync(path.join(project, 'test'), { recursive: true });
  for (let i = 1; i <= tests; i++) fs.writeFileSync(path.join(project, `test/part-${i}.test.txt`), 'line\n');
  git(project, 'add', '-A', 'src', ...(tests ? ['test'] : []));
  git(project, 'commit', '-qm', 'work on DH-1');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  git(project, 'fetch', '-q', 'origin');
  const head = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'example', head, verdict: 'pass', claimant: BUILDER, role: 'implementer' })], { as: BUILDER });
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base: status(project).batchBaseline, head, findings: [] })], { as: REVIEWER });
}

test('one word sets the limits that hb brief shows, and only small and large are words', () => {
  const { project } = fixture(1);
  word(project, 'large');
  assert.equal(sizeLine(project), 'task size: large (the setting taskSize); criteria 8, checks 40, planSteps 12, sourceFiles 20, sourceLines 900, supportFiles 40, supportLines 1800, characters 80000 (advice above 40000)');
  assert.match(task(project, ['set', 'taskSize', 'medium'], { as: PO, fail: true }), /taskSize must be small or large/);
  assert.match(task(project, ['set', 'taskSize', 'small'], { as: BUILDER, fail: true }), /codex:w1 may not change taskSize/);
  // A number in fastLane stays a stricter limit under large, and today's maximum of each stays the highest it may name.
  task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":2}'], { as: PO });
  assert.match(sizeLine(project), /sourceFiles 2 \(fastLane\), sourceLines 900,/);
  assert.match(task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":4}'], { as: PO, fail: true }), /invalid fast lane limits/);
});

// What one word lets through: at its limits, one source file above them, one test file above them.
for (const [size, criteria, files, tests] of [['large', 8, 20, 40], ['small', 3, 3, 6]]) {
  test(`under ${size} a change of ${files} source and ${tests} test files is attested, one source file more is refused and one test file more needs a reason`, () => {
    const at = fixture(criteria).project;
    word(at, size);
    select(at);
    reviewed(at, files, 10, tests);
    const { digest, source, support } = task(at, ['fast-lane-diff', 'DH-1', '--json']);
    assert.deepEqual([source, support.files], [{ files, lines: files * 10 }, tests]);
    task(at, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest], { as: COORD });
    const { fastLane } = status(at);
    assert.deepEqual([fastLane.eligible, fastLane.limits], [true, size === 'large' ? LARGE : SMALL]);

    const source1 = fixture(criteria).project;
    word(source1, size);
    select(source1);
    reviewed(source1, files + 1, 1);
    assert.match(task(source1, ['fast-lane-diff', 'DH-1'], { fail: true }), new RegExp(`source cap of ${files} files and ${size === 'large' ? 900 : 300} lines`));

    const support1 = fixture(criteria).project;
    word(support1, size);
    select(support1);
    reviewed(support1, 1, 1, tests + 1);
    const over = task(support1, ['fast-lane-diff', 'DH-1', '--json']);
    assert.match(over.supportOver, new RegExp(`support cap of ${tests} files`));
    const attest = ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', over.digest];
    assert.match(task(support1, attest, { as: COORD, fail: true }), /support cap/);
    task(support1, [...attest, '--reason', 'reviewed tests only'], { as: COORD });
    assert.equal(status(support1).fastLane.eligible, true);
  });
}

test('under small the change of 5 files and 500 lines is refused', () => {
  const { project } = fixture(3);
  select(project);
  reviewed(project, 5, 100);
  assert.match(task(project, ['fast-lane-diff', 'DH-1'], { fail: true }), /source cap of 3 files and 300 lines/);
});

test('9 criteria are above the lane of a large task, by hand and by signs', () => {
  const { project } = fixture(9);
  assert.match(select(project, { fail: true }), /one to 3 nonempty acceptance criteria are required/);
  word(project, 'large');
  task(project, ['set', 'fastLane', '{"enabled":true,"auto":true}'], { as: PO });
  assert.match(select(project, { fail: true }), /one to 8 nonempty acceptance criteria are required/);
  assert.match(task(project, ['fast-lane', 'DH-1', '--attest', 'signs'], { as: COORD, fail: true }), /one to 8 nonempty acceptance criteria are required/);
  save(project, withCriteria(read(project), 8));
  task(project, ['fast-lane', 'DH-1', '--attest', 'signs'], { as: COORD });
  assert.deepEqual(status(project).fastLane.limits, LARGE);
});

test('a later word never widens a selected task, and a new selection before the claim takes it', () => {
  const { project } = fixture(3);
  select(project);
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: PO });
  const before = status(project);
  word(project, 'large');
  assert.match(save(project, setField(read(project), 'taskSize', 'large'), BUILDER, true), /codex:w1 may not change taskSize of DH-1/);
  save(project, setField(read(project), 'taskSize', 'large'));
  const after = status(project);
  assert.deepEqual([after.stage, after.version, after.fastLane.limits], ['READY', before.version, SMALL]);
  select(project);
  assert.deepEqual(status(project).fastLane.limits, LARGE);
  task(project, ['claim', 'DH-1'], { as: BUILDER });
  assert.match(select(project, { fail: true }), /before the task is claimed/);
  word(project, 'small');
  save(project, setField(read(project), 'taskSize', 'small'));
  assert.deepEqual(status(project).fastLane.limits, LARGE);
});

test('the word on a card wins over the project, in the brief and in status alike', () => {
  const { project } = fixture(8);
  assert.match(save(project, setField(read(project), 'taskSize', 'huge'), COORD, true), /taskSize must be small or large/);
  const offered = () => [status(project).fastLaneProposal.eligible, task(project, ['brief', '--json']).decisions.some((d) => d.kind === 'fast-lane')];
  assert.deepEqual(offered(), [false, false]);
  save(project, setField(read(project), 'taskSize', 'large'));
  assert.deepEqual(offered(), [true, true]);
  assert.match(save(project, read(project).replace(/^taskSize:.*\n/m, ''), BUILDER, true), /codex:w1 may not change taskSize of DH-1/);
  word(project, 'large');
  save(project, setField(read(project), 'taskSize', 'small'), PO);
  assert.deepEqual(offered(), [false, false]);
});

test('a drafted text cannot choose the word: a groomed card keeps its own and a split child takes its parent\'s', () => {
  const { project } = fixture(1);
  const card = read(project), large = setField(card, 'taskSize', 'large');
  const wordOf = (text) => text.match(/^taskSize: *(.*)$/m)?.[1] ?? '';
  assert.equal(wordOf(mergeCard(card, card, large)), '');
  assert.equal(wordOf(mergeCard(large, large, card)), 'large');
  const child = (draft, parentRaw) => wordOf(childTask(draft, { id: 'DH-2', parent: 'DH-1', ordinal: 2, ids: ['DH-2'], parentRaw }).text);
  assert.match(child(large, card), /^(''|"")?$/);
  assert.equal(child(card, large), 'large');
  assert.equal(child(card, card), '');
});

test('the size advice and the aims of the draft follow the word, and a project\'s own number only lowers them', () => {
  const { project, remote } = fixture(8);
  const advice = () => task(project, ['groom', '--json']).findings.some((f) => f.rule === 'task-checks');
  const aims = () => task(project, ['show', 'DH-1', '--json']).aims;
  const large = { taskSize: 'large', criteria: 8, checks: 40, splitAbove: 8, planSteps: 12, characters: 40000, advice: { criteria: 8, checks: 40, planSteps: 12, characters: 40000 } };
  assert.equal(advice(), true);
  assert.deepEqual(aims(), { taskSize: 'small', criteria: 5, checks: 10, splitAbove: 6, planSteps: 6, characters: 20000 });
  word(project, 'large');
  assert.equal(advice(), false);
  assert.deepEqual(aims(), large);
  hbJson(remote, { taskSize: 'large', maxTaskCriteria: 5 });
  assert.equal(advice(), true);
  assert.deepEqual(aims(), { ...large, criteria: 5, advice: { ...large.advice, criteria: 5 } });
  // A higher number moves only the advice, and null only turns it off.
  hbJson(remote, { taskSize: 'large', maxTaskCriteria: 12, maxTaskChecks: null });
  assert.deepEqual(aims(), { ...large, advice: { ...large.advice, criteria: 12, checks: null } });
  hbJson(remote, { taskSize: 'large' });
  save(project, withCriteria(read(project), 9));
  assert.equal(advice(), true);
});

test('taskLimits changes only the numbers it names, for a card with that word too, and {} brings hb\'s own back', () => {
  const { project } = fixture(1);
  const said = limits(project, { large: { supportFiles: 60, criteria: 10, characters: 100000 } });
  assert.match(said, /taskLimits/);
  assert.match(sizeLine(project), /^task size: small .*criteria 5 \(split above 6, fast lane 3\), checks 10, planSteps 6, sourceFiles 3, .*supportFiles 6, .*characters 40000 \(advice above 20000\)$/);
  const shown = () => { const { aims, size } = task(project, ['show', 'DH-1', '--json']); return [aims.taskSize, aims.criteria, aims.splitAbove, aims.checks, aims.planSteps, aims.characters, size.budget]; };
  assert.deepEqual(shown(), ['small', 5, 6, 10, 6, 20000, 40000]);
  save(project, setField(read(project), 'taskSize', 'large'));
  assert.deepEqual(shown(), ['large', 10, 10, 40, 12, 50000, 100000]);
  word(project, 'large');
  assert.match(sizeLine(project), /criteria 10 \(own\), checks 40, .*supportFiles 60 \(own\), supportLines 1800, characters 100000 \(own, advice above 50000\)$/);
  // The command replaces the whole setting: a name left out has hb's number again.
  limits(project, { large: { sourceFiles: 5 } });
  assert.match(sizeLine(project), /criteria 8, .*sourceFiles 5 \(own\), .*supportFiles 40, /);
  limits(project, {});
  assert.doesNotMatch(sizeLine(project), /own/);
  assert.deepEqual(shown(), ['large', 8, 8, 40, 12, 40000, 80000]);
});

test('a wrong taskLimits is refused with the list of names, and a hand-written one by the reads that need it', () => {
  const { project, remote } = fixture(1);
  const names = /criteria, checks, planSteps, sourceFiles, sourceLines, supportFiles, supportLines, characters/;
  const wrong = [['{"medium":{"criteria":3}}', /medium/], ['{"large":{"files":3}}', /files/], ['{"large":{"checks":0}}', /checks/], ['{"large":{"checks":1.5}}', /checks/],
    ['{"small":{"checks":"9"}}', /checks/], ['{"small":7}', /small/], ['[]', /taskLimits/], ['7', /taskLimits/], ['null', /taskLimits/]];
  for (const [value, named] of wrong) {
    const said = limits(project, value, { fail: true });
    assert.match(said, named, value);
    assert.match(said, names, value);
  }
  hbJson(remote, { taskLimits: { large: { files: 3 } } });
  for (const args of [['show', 'DH-1'], ['groom']]) assert.match(task(project, args, { fail: true }), /hb\.json taskLimits .*files/, args[0]);
  assert.match(sizeLine(project), /hb\.json taskLimits .*files/);
});

test('of taskLimits and fastLane the lower number counts, and maxRunChars moves the refusal unless it is the old default', () => {
  const { project, remote } = fixture(1);
  const lane = () => task(project, ['brief']) && sizeLine(project).match(/sourceFiles (\d+)/)?.[1];
  const budget = () => task(project, ['show', 'DH-1', '--json']).size.budget;
  for (const [own, set, counts] of [[8, 2, '2'], [1, 2, '1']]) {
    hbJson(remote, { taskSize: 'large', taskLimits: { large: { sourceFiles: own } }, fastLane: { enabled: true, maxFiles: set } });
    assert.equal(lane(), counts);
  }
  for (const [taskSize, maxRunChars, taskLimits, refusal] of [
    ['large', 30000, undefined, 30000], ['small', 30000, undefined, 30000], ['large', 40000, undefined, 80000], ['small', 40000, undefined, 40000],
    ['large', 30000, { large: { characters: 50000 } }, 50000], ['large', undefined, { large: { characters: 40000 } }, 40000], ['large', undefined, undefined, 80000],
  ]) {
    hbJson(remote, { taskSize, maxRunChars, taskLimits });
    assert.equal(budget(), refusal, JSON.stringify([taskSize, maxRunChars, taskLimits]));
  }
});

test('a selection records its numbers, and no later setting or card changes them', () => {
  const { project, remote } = fixture(4);
  word(project, 'large');
  limits(project, { large: { sourceFiles: 6, criteria: 4 } });
  select(project);
  const recorded = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.taskSize);
  const own = { ...LARGE, maxFiles: 6 };
  assert.deepEqual([recorded.taskSize, recorded.limits], ['large', { maxCriteria: 4, ...own }]);
  assert.deepEqual(status(project).fastLane.limits, own);
  limits(project, { large: { sourceFiles: 30 } });
  assert.deepEqual(status(project).fastLane.limits, own);
  word(project, 'small');
  save(project, setField(read(project), 'taskSize', 'small'));
  assert.deepEqual(status(project).fastLane.limits, own);
  // The project's fastLane setting still applies on top.
  task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":2}'], { as: PO });
  assert.deepEqual(status(project).fastLane.limits, { ...own, maxFiles: 2 });
});

test('a selection an older release wrote without numbers takes hb\'s numbers of its word, not the project\'s', () => {
  const { project, remote } = fixture(3);
  word(project, 'large');
  select(project);
  const files = git(remote, 'ls-tree', '-r', '--name-only', 'hb/backlog').split('\n').filter((f) => f.endsWith('.json') && f !== 'hb.json');
  const file = files.find((f) => { const r = JSON.parse(git(remote, 'show', `hb/backlog:${f}`)); return r.attestation === 'observable'; });
  const { limits: recorded, ...older } = JSON.parse(git(remote, 'show', `hb/backlog:${file}`));
  assert.ok(recorded);
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { [file]: `${JSON.stringify(older, null, 2)}\n`, 'hb.json': JSON.stringify({ fastLane: { enabled: true }, taskLimits: { large: { sourceFiles: 30 } } }) } }]);
  assert.deepEqual(status(project).fastLane.limits, LARGE);
});

test('a release that does not know taskLimits reads the ledger without error and uses its own numbers for the word', async () => {
  const { project } = fixture(3);
  word(project, 'large');
  limits(project, { large: { sourceFiles: 30 } });
  select(project);
  assert.deepEqual(status(project).fastLane.limits, { ...LARGE, maxFiles: 30 });
  const previous = tmp(), cwd = fileURLToPath(new URL('..', import.meta.url));
  extractGitTree(cwd, historicalRevision(cwd, beforeTaskLimits), '.hornbook/bin', previous);
  const { runSync } = await import(pathToFileURL(path.join(previous, '.hornbook/bin/task.mjs')));
  const old = (...args) => {
    const result = runSync(args, { project, cwd: project, env: { ...process.env, HB_FETCH_WINDOW: '0' } });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(old('status', 'DH-1', '--json').fastLane.limits, { maxFiles: 10, maxLines: 900, maxSupportFiles: 18, maxSupportLines: 1800 });
  assert.equal(old('show', 'DH-1', '--json').aims.taskSize, 'large');
  old('set', 'parallel.max', '4', '--json', '--as', PO);
  assert.match(sizeLine(project), /sourceFiles 30 \(own\)/, 'its write keeps the setting');
});
