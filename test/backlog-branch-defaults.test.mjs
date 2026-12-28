import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseTask, setField } from '../components/backlog/lib/format.mjs';
import { fixtures, git, importCommits, ledgerTip, run, snapshot, task, taskFile, taskPath, writeJsonFile } from './backlog-helpers.mjs';

const actor = { as: 'human:robert' };
const meta = (project, id) => parseTask(fs.readFileSync(taskPath(project, id), 'utf8')).meta;
const badTarget = 'harbor-schema main';
const targets = ['baseline', 'integration'];
const ready = (id) => ['ready', id, '--channel', 'approved in fixture'];
const worker = { as: 'codex:w1' };

function editTarget(project, id, field, value) {
  const file = taskPath(project, id);
  fs.writeFileSync(file, setField(fs.readFileSync(file, 'utf8'), field, value));
}

function targetRefusal({ project, remote }, args, as, id, field, value = badTarget) {
  const before = ledgerTip(remote);
  const result = run(project, args, as);
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.ok(result.stderr.includes(`${id} ${field}`), result.stderr);
  assert.ok(result.stderr.includes(JSON.stringify(value)), result.stderr);
  assert.match(result.stderr, /literal Git branch name/);
  assert.match(result.stderr, field === 'baseline' ? /revision that resolves locally to a commit/ : /on origin/);
  assert.equal(ledgerTip(remote), before);
  return result.stderr;
}

const legacyTargets = () => snapshot('legacy targets', () => {
  const p = fixtures.tasks(0);
  const specs = [
    ['REFINING', { baseline: badTarget }],
    ['REFINING', { integration: badTarget }],
    ['READY', { integration: badTarget }],
    ['REFINING', { baseline: badTarget, integration: badTarget, dependencies: ['DH-3'] }],
    ['READY', {}],
  ];
  const tasks = specs.map(([legacyStage, fields], i) => {
    const { meta, sections } = parseTask(taskFile(`DH-${i + 1}`)[1]);
    delete meta.status;
    return { meta: { ...meta, ...fields, ordinal: i + 1 }, sections, legacyStage, history: 'legacy fixture' };
  });
  task(p.project, ['migrate', '--manifest', writeJsonFile(p.root, 'legacy.json', { schema: 1, tasks })], { as: 'claude:coord' });
  return p;
});

function grill(project, root, id) {
  task(project, ['record', id, 'grill', '--file', writeJsonFile(root, 'empty-grill.json', { findings: [] })], { as: 'claude:reviewer' });
}

function seedLegacyBaseline({ project, remote }, yaml) {
  const file = taskPath(project, 'DH-1');
  const rel = path.relative(path.join(project, 'backlog'), file).split(path.sep).join('/');
  const ref = 'refs/heads/hb/backlog';
  const raw = git(remote, 'show', `${ref}:${rel}`);
  importCommits(remote, ref, [{ files: { [rel]: raw.replace(/^baseline:.*$/m, `baseline: ${yaml}`) + '\n' } }]);
  git(project, 'fetch', '-q', 'origin', `${ref}:refs/remotes/origin/hb/backlog`);
}

test('baseline validation does not retrieve an object from a promisor remote', () => {
  const p = fixtures.tasks(1);
  const { project, remote } = p;
  const tree = git(remote, 'rev-parse', 'main^{tree}');
  const baseline = git(remote, '-c', 'user.name=fixture', '-c', 'user.email=f@example.com', 'commit-tree', tree, '-m', 'Promised baseline');
  git(remote, 'update-ref', 'refs/heads/promised', baseline);
  git(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  git(project, 'config', 'remote.origin.promisor', 'true');
  const locallyAvailable = () => spawnSync('git', ['cat-file', '-e', baseline], {
    cwd: project, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }, windowsHide: true,
  }).status === 0;
  assert.equal(locallyAvailable(), false);
  editTarget(project, 'DH-1', 'baseline', baseline);
  targetRefusal(p, ['save', 'DH-1'], actor, 'DH-1', 'baseline', baseline);
  assert.equal(locallyAvailable(), false);
  seedLegacyBaseline(p, JSON.stringify(baseline));
  targetRefusal(p, ['new', 'Copy a promised baseline', '--source-task', 'DH-1', '--no-fetch'], actor, 'DH-1', 'baseline', baseline);
  assert.equal(locallyAvailable(), false);
});

test('baseline validation refuses a path to a blob even when a suffixed path exists', () => {
  const p = fixtures.tasks(1);
  const { project } = p;
  fs.writeFileSync(path.join(project, 'app.txt^{commit}'), 'another blob\n');
  git(project, 'add', '--', 'app.txt^{commit}');
  git(project, 'commit', '-qm', 'Commit the suffixed path');
  editTarget(project, 'DH-1', 'baseline', 'HEAD:app.txt');
  targetRefusal(p, ['save', 'DH-1'], actor, 'DH-1', 'baseline', 'HEAD:app.txt');
});

test('baseline validation accepts a commit-message search unchanged', () => {
  const { project } = fixtures.tasks(1);
  git(project, 'commit', '--allow-empty', '-qm', 'Record baseline for probe');
  const baseline = ':/Record baseline for probe';
  editTarget(project, 'DH-1', 'baseline', baseline);
  task(project, ['save', 'DH-1'], actor);
  assert.equal(meta(project, 'DH-1').baseline, baseline);
});

test('hex branch names of a different object-ID length need no local tracking ref', () => {
  const { project, remote } = fixtures.tasks(1);
  const head = git(project, 'rev-parse', 'HEAD');
  const branch = 'b'.repeat(head.length === 40 ? 64 : 40);
  git(remote, 'update-ref', `refs/heads/${branch}`, head);
  assert.equal(git(project, 'for-each-ref', '--format=%(refname)', `refs/remotes/origin/${branch}`), '');
  editTarget(project, 'DH-1', 'baseline', branch);
  task(project, ['save', 'DH-1'], actor);
  assert.equal(meta(project, 'DH-1').baseline, branch);
});

test('source copy reports a legacy list-valued baseline as invalid', () => {
  const p = fixtures.tasks(1);
  seedLegacyBaseline(p, '[main]');
  for (const flags of [[], ['--no-fetch']]) {
    const error = targetRefusal(p, ['new', 'Copy a list target', '--source-task', 'DH-1', ...flags], actor, 'DH-1', 'baseline', ['main']);
    assert.match(error, /without --source-task/);
  }
});

test('save refuses a changed malformed target without writing the ledger', () => {
  const p = fixtures.tasks(1);
  const original = fs.readFileSync(taskPath(p.project, 'DH-1'), 'utf8');
  for (const field of targets) {
    fs.writeFileSync(taskPath(p.project, 'DH-1'), setField(original, field, badTarget));
    targetRefusal(p, ['save', 'DH-1'], actor, 'DH-1', field);
  }
});

test('save refuses a full commit ID that resolves to neither a local commit nor a known branch', () => {
  const p = fixtures.tasks(1);
  const missingCommit = 'f'.repeat(git(p.project, 'rev-parse', 'HEAD').length);
  editTarget(p.project, 'DH-1', 'baseline', missingCommit);
  targetRefusal(p, ['save', 'DH-1'], actor, 'DH-1', 'baseline', missingCommit);
});

test('a legacy draft can save a target correction one field at a time', () => {
  const { project } = legacyTargets();
  editTarget(project, 'DH-4', 'baseline', 'main');
  task(project, ['save', 'DH-4'], actor);
  assert.equal(meta(project, 'DH-4').baseline, 'main');
  assert.equal(meta(project, 'DH-4').integration, badTarget);
});

test('ready refuses malformed targets on otherwise approvable legacy drafts', () => {
  const p = legacyTargets();
  for (const [i, field] of targets.entries()) {
    const id = `DH-${i + 1}`;
    grill(p.project, p.root, id);
    targetRefusal(p, ready(id), actor, id, field);
  }
  task(p.project, [...ready('DH-1'), '--decline'], actor);
});

test('source copy validates both fields with or without fetching', () => {
  const p = legacyTargets();
  for (const [i, field] of targets.entries()) {
    const id = `DH-${i + 1}`;
    for (const flags of [[], ['--no-fetch']]) {
      const error = targetRefusal(p, ['new', 'Copy legacy targets', '--source-task', id, ...flags], actor, id, field);
      assert.match(error, /without --source-task/);
    }
  }
});

test('legacy claim refuses a malformed integration before creating a branch', () => {
  const p = legacyTargets();
  const id = 'DH-3';
  const error = targetRefusal(p, ['claim', id], worker, id, 'integration');
  assert.match(error, /PO or recorded delegate.*scope-change .*--regrill.*edit.*save.*Re-groom.*READY/);
  assert.equal(git(p.remote, 'for-each-ref', '--format=%(refname)', `refs/heads/hb/task/${id}`), '');
  assert.equal(task(p.project, ['status', id, '--json']).claim, null);
});

test('next skips the malformed legacy integration and claims the next READY task', () => {
  const { project } = legacyTargets();
  assert.equal(task(project, ['next', '--json'], worker).id, 'DH-5');
});

test('ready accepts a local commit baseline and claim starts from the slash branch on origin', () => {
  const p = fixtures.tasks(1);
  const { project, remote, root } = p;
  const baseline = git(project, 'rev-parse', 'HEAD');
  assert.equal(git(project, 'for-each-ref', '--format=%(refname)', `refs/heads/${baseline}`), '');
  git(project, 'commit', '-qm', 'Release tip', '--allow-empty');
  const head = git(project, 'rev-parse', 'HEAD');
  assert.notEqual(baseline, head);
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/release/next');
  editTarget(project, 'DH-1', 'baseline', 'release/next~1');
  task(project, ['save', 'DH-1'], actor);
  editTarget(project, 'DH-1', 'baseline', baseline);
  editTarget(project, 'DH-1', 'integration', 'release/next');
  task(project, ['save', 'DH-1'], actor);
  grill(project, root, 'DH-1');
  task(project, ready('DH-1'), actor);
  task(project, ['claim', 'DH-1'], worker);
  assert.equal(task(project, ['status', 'DH-1', '--json']).claim.baseline, head);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/hb/task/DH-1'), head);
});

test('branch configuration, creation and source failures', () => {
  const p = fixtures.tasks(1), { project } = p;
  assert.equal(JSON.parse(git(p.remote, 'show', 'hb/backlog:hb.json')).integration, 'main');
  // `new` refuses an integration origin lacks, so the branches the test names exist there.
  for (const branch of ['hb/integration', 'target/source']) git(project, 'push', '-q', 'origin', `main:refs/heads/${branch}`);
  task(project, ['set', 'integration', 'hb/integration'], actor);
  const before = ledgerTip(p.remote);
  for (const value of ['""', '"bad branch"', '"-option"', '"@{1}"']) {
    assert.match(task(project, ['set', 'integration', value], { ...actor, fail: true }), /valid nonempty Git branch/);
    assert.equal(ledgerTip(p.remote), before);
  }
  const coordinator = { as: 'claude:coord' };
  task(project, ['role-default', 'coordinator=claude:coord', 'po=claude:coord', 'implementer=pool:agents'], actor);
  const sourceFile = taskPath(project, 'DH-1');
  const source = fs.readFileSync(sourceFile, 'utf8');
  const plain = task(project, ['new', 'Default branches'], coordinator);
  const created = meta(project, 'DH-2');
  assert.equal(created.baseline, 'hb/integration');
  assert.equal(created.integration, 'hb/integration');
  assert.equal(created.coordinator, coordinator.as);
  assert.match(plain, /file: backlog\/tasks\//);
  assert.match(plain, /roles from the project's defaults: .*coordinator claude:coord/);
  const follow = task(project, ['new', 'Follow up', '--source-task', 'DH-1'], { ...coordinator, cli: true });
  const copiedMain = meta(project, 'DH-3');
  assert.deepEqual([copiedMain.baseline, copiedMain.integration], ['main', 'main']);
  const description = 'Source DH-1. Explain the change.';
  const reference = task(project, ['new', 'Follow up', '--description', description, '--json'], coordinator);
  const shown = task(project, ['show', reference.id, '--json']);
  assert.equal(shown.sections.description, description);
  assert.deepEqual([shown.meta.baseline, shown.meta.integration], ['hb/integration', 'hb/integration']);
  assert.equal(fs.readFileSync(sourceFile, 'utf8'), source);
  fs.writeFileSync(sourceFile, fs.readFileSync(sourceFile, 'utf8').replace(/^baseline:.*$/m, 'baseline: base/source').replace(/^integration:.*$/m, 'integration: target/source'));
  task(project, ['save', 'DH-1'], actor);
  const out = path.join(p.root, 'new.json');
  const result = run(project, ['new', 'Copied branches', '--source-task', 'DH-1', '--json', '--out', out], actor);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  const copied = JSON.parse(fs.readFileSync(out, 'utf8'));
  const saved = meta(project, copied.id);
  assert.equal(saved.baseline, 'base/source');
  assert.equal(saved.integration, 'target/source');
  assert.equal(JSON.parse(git(p.remote, 'show', 'hb/backlog:hb.json')).integration, 'hb/integration');
  assert.ok(plain.includes(`DH-2 grooming baseline: ${created.baseline} (project default)`), plain);
  assert.ok(plain.includes(`DH-2 integration branch: ${created.integration} (project default)`), plain);
  const advice = follow.indexOf('next: ');
  assert.ok(advice > 0, follow);
  assert.match(follow.slice(0, advice), /warning: DH-3 grooming baseline: main \(from DH-1\).*project default is hb\/integration/);
  assert.match(follow.slice(0, advice), /warning: DH-3 integration branch: main \(from DH-1\).*project default is hb\/integration/);
  assert.deepEqual(copied, { id: 'DH-5', ledger: ledgerTip(p.remote), targets: [{
    id: 'DH-5', defaultBranch: 'hb/integration', sourceTask: 'DH-1',
    baseline: { value: saved.baseline, origin: 'source' }, integration: { value: saved.integration, origin: 'source' },
  }] });
  const body = path.join(p.root, 'body.txt'); fs.writeFileSync(body, 'Details');
  const imp = task(project, ['improvement', '--title', 'A finding', '--body', body, '--cause', 'example', '--run', 'one,two', '--source-task', 'DH-1', '--json'], actor);
  assert.equal(meta(project, imp.task).baseline, 'base/source');
  assert.equal(meta(project, imp.task).integration, 'target/source');
  const copiedLesson = task(project, ['lesson', 'Source lesson', '--source-task', 'DH-1', '--json'], actor).id;
  assert.equal(meta(project, copiedLesson).baseline, 'base/source');
  assert.equal(meta(project, copiedLesson).integration, 'target/source');
  const defaultImp = task(project, ['improvement', '--title', 'Other finding', '--body', body, '--cause', 'other', '--run', 'DH-1', '--json'], actor);
  assert.equal(meta(project, defaultImp.task).baseline, 'hb/integration');
  assert.equal(meta(project, defaultImp.task).integration, 'hb/integration');
  const lesson = task(project, ['lesson', 'A lesson', '--json'], actor).id;
  assert.equal(meta(project, lesson).integration, 'hb/integration');
  const tip = ledgerTip(p.remote);
  assert.match(task(project, ['new', 'Unknown source', '--source-task', 'DH-999'], { ...actor, fail: true }), /no task DH-999/);
  assert.equal(ledgerTip(p.remote), tip);
  fs.writeFileSync(sourceFile, fs.readFileSync(sourceFile, 'utf8').replace(/^baseline:.*$/m, "baseline: ''"));
  task(project, ['save', 'DH-1'], actor);
  const missingTip = ledgerTip(p.remote);
  assert.match(task(project, ['new', 'Missing source', '--source-task', 'DH-1'], { ...actor, fail: true }), /missing baseline/);
  assert.equal(ledgerTip(p.remote), missingTip);
  fs.writeFileSync(sourceFile, fs.readFileSync(sourceFile, 'utf8').replace(/^baseline:.*$/m, 'baseline: base/source').replace(/^integration:.*$/m, "integration: ''"));
  task(project, ['save', 'DH-1'], actor);
  const missingIntegrationTip = ledgerTip(p.remote);
  assert.match(task(project, ['lesson', 'Missing target', '--source-task', 'DH-1'], { ...actor, fail: true }), /missing integration/);
  assert.equal(ledgerTip(p.remote), missingIntegrationTip);
});

test('mismatches warn without suppressing ready recommendations or claims', () => {
  const { project } = fixtures.ready();
  task(project, ['set', 'integration', '"other"'], actor);
  const brief = task(project, ['brief', '--json']);
  assert.ok(brief.plan.claim.includes('DH-1'));
  assert.ok(brief.plan.parallel.includes('DH-1'));
  assert.deepEqual(brief.mismatches.map((m) => m.field), ['baseline', 'integration']);
  assert.match(brief.text, /DH-1 baseline is main; configured default is other.*READY approval/);
  const proposal = task(project, ['next', '--parallel', '1', '--json']);
  assert.equal(proposal.tasks[0].id, 'DH-1');
  assert.equal(proposal.mismatches.length, 2);
  const claimed = run(project, ['claim', 'DH-1', '--json'], { as: 'codex:w1' });
  assert.equal(claimed.status, 0, claimed.stderr);
  assert.match(claimed.stderr, /DH-1 integration is main; configured default is other/);
  assert.equal(JSON.parse(claimed.stdout).mismatches.length, 2);
});

test('next claims a mismatched approved task and keeps authority checks', () => {
  const { project } = fixtures.ready();
  task(project, ['set', 'integration', 'other'], actor);
  assert.match(task(project, ['claim', 'DH-1'], { as: 'human:someone', fail: true }), /this task is for agents/i);
  const result = run(project, ['next', '--json'], { as: 'codex:w1' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).id, 'DH-1');
  assert.match(result.stderr, /DH-1 baseline is main; configured default is other/);
});

test('a ledger created before the setting uses main', () => {
  const { project } = fixtures.tasks(0);
  const checkout = path.join(project, 'backlog');
  const file = path.join(checkout, 'hb.json');
  const hb = JSON.parse(fs.readFileSync(file, 'utf8')); delete hb.integration;
  fs.writeFileSync(file, JSON.stringify(hb));
  git(checkout, 'add', 'hb.json'); git(checkout, 'commit', '-qm', 'old ledger'); git(checkout, 'push', '-q', 'origin', 'HEAD:hb/backlog');
  const id = task(project, ['new', 'Old ledger', '--json'], actor).id;
  assert.equal(meta(project, id).baseline, 'main');
  assert.equal(meta(project, id).integration, 'main');
});
