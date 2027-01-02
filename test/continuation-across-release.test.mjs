// DH-2312: a build answered after a new release is activated and then stopped again is not left with a bare
// "restore its release or explicitly start over": with every item answered it names the start-over command, which keeps
// the task branch's commits and the recorded answers; a source that still needs a decision or was spend-stopped keeps its
// own route; and a build paused for a decision can still be answered after the activation (DH-730), also when a git pull
// brought it and removed the folder of the older release (DH-3179).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { answerRun } from '../src/run-answer.mjs';
import { withArchonHome } from '../src/archon-home.mjs';
import { treeHash } from '../src/util.mjs';
import { clone, git, setup, task as ledgerTask } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

// The ledger is changed and read at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-continuation-release-'));
after(() => removeFolder(root));
const version = 'a'.repeat(64), run = '00000000-0000-4000-8000-000000000001';
const claim = { actor: { id: 'codex:builder' }, receipt: 'claim.json', baseline: 'b'.repeat(40) };
const questions = ['coordinator: interpret criterion 1', 'coordinator: perform the reserved action'];
const START_OVER = 'hb run hornbook-task --task APP-1 --as codex:builder';
let n = 0;

// A failed source started on release `test` whose stop the PO answered with --done after a release was activated; its old
// worktree is gone, since the start-over route does not need it.
function answeredSource({ active = { release: 'test' }, lockFingerprint } = {}) {
  const project = path.join(root, String(++n)), artifacts = path.join(project, 'artifacts');
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  fs.mkdirSync(artifacts);
  const write = (file, value) => fs.writeFileSync(path.join(project, file), JSON.stringify(value));
  const proof = { task: 'APP-1', version, actor: claim.actor.id, claimReceipt: claim.receipt, claimBaseline: claim.baseline, baseline: claim.baseline, release: 'test', branch: 'task-run' };
  const provenance = { ...proof, run, workflow: 'hornbook-task', criteriaSnapshot: { id: 'APP-1', version: version.slice(0, 12) }, ...(lockFingerprint && { lockFingerprint }) };
  const record = { run, status: 'failed', verdict: 'blocked', workingPath: path.join(root, 'gone'), provenance };
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), [{ run, workflow: 'hornbook-task', deliveryLaunch: proof }, { run, workflow: 'hornbook-task', artifacts }].map((r) => JSON.stringify(r)).join('\n'));
  write('.harness/active.json', active);
  write('artifacts/run-record.json', record);
  write('artifacts/provenance.json', provenance);
  write('artifacts/implement-diagnostic.json', { blocked: true, coordinatorItems: questions });
  write('artifacts/implement-stop.json', { coordinatorItems: questions, remaining: questions });
  const decisions = questions.map((question) => ({ taskVersion: version, run, question, done: 'Done at the named location.' }));
  const input = { id: 'APP-1', version, claim, decisions };
  return { project, artifacts, proof, provenance, record, write, input, select: () => stoppedContinuation(project, input) };
}

test('an answered source on another release or lock names the start-over command that keeps its answers', () => {
  for (const f of [answeredSource({ active: { release: 'new' } }),
    answeredSource({ active: { release: 'test', lockFingerprint: 'new-lock' }, lockFingerprint: 'old-lock' })]) {
    const result = f.select();
    assert.equal(result.action, 'fresh', result.reason);
    assert.equal(result.run, run);
    assert.equal(result.nextAction, START_OVER);
    assert.match(result.reason, /started on release test/);
    assert.match(result.reason, /keeps the task branch's commits and the recorded answers/);
  }
  assert.match(answeredSource({ active: { release: 'new' } }).select().reason, /active release is new/);
});

test('a source on another release that still needs a decision or was spend-stopped keeps its own route', () => {
  const open = answeredSource({ active: { release: 'new' } });
  open.input.decisions.pop();
  const pending = open.select();
  assert.equal(pending.action, 'blocked');
  assert.match(pending.reason, /unanswered coordinator items: coordinator: perform the reserved action/);
  assert.match(pending.reason, /hb task interpret APP-1 --run/);
  const spent = answeredSource({ active: { release: 'new' } });
  spent.record.stopped = 'token limit';
  spent.write('artifacts/run-record.json', spent.record);
  const stopped = spent.select();
  assert.equal(stopped.action, 'blocked');
  assert.match(stopped.reason, /spend-stopped; preserve its limit record and resolve the limit/);
});

test('a later stop of the start-over run continues by its own answers', () => {
  const f = answeredSource({ active: { release: 'new' } }), second = '00000000-0000-4000-8000-000000000002';
  assert.equal(f.select().action, 'fresh');
  // The start-over run started on `new`, in a worktree on the task branch, and stopped on its own item.
  const worktree = path.join(f.project, 'worktree'), secondArtifacts = path.join(f.project, 'second');
  fs.mkdirSync(worktree);
  git(worktree, 'init', '-q', '-b', 'task-run');
  fs.cpSync(f.artifacts, secondArtifacts, { recursive: true });
  const proof = { ...f.proof, release: 'new' }, provenance = { ...f.provenance, ...proof, run: second };
  fs.writeFileSync(path.join(secondArtifacts, 'run-record.json'), JSON.stringify({ ...f.record, run: second, workingPath: worktree, provenance }));
  fs.writeFileSync(path.join(secondArtifacts, 'provenance.json'), JSON.stringify(provenance));
  fs.appendFileSync(path.join(f.project, '.harness/runs.jsonl'), '\n' + [{ run: second, workflow: 'hornbook-task', deliveryLaunch: proof }, { run: second, workflow: 'hornbook-task', artifacts: secondArtifacts }].map((r) => JSON.stringify(r)).join('\n'));
  const pending = f.select();
  assert.equal(pending.action, 'blocked');
  assert.doesNotMatch(pending.reason, /more than one stopped source/);
  assert.match(pending.reason, /unanswered coordinator items/);
  f.input.decisions.push(...questions.map((question) => ({ taskVersion: version, run: second, question, done: 'Done again.' })));
  const resumed = f.select();
  assert.deepEqual([resumed.action, resumed.run], ['resume', second], resumed.reason);
});

// Writes release `id` and makes it the active one of `project`.
const builder = { fingerprint: 'builder' };
function activate(project, id, lockFingerprint) {
  const relDir = path.join(project, '.harness/releases', id);
  const tools = { archon: { version: '0.16.0', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } };
  fs.mkdirSync(relDir, { recursive: true });
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id, lockFingerprint, builder, content: treeHash(relDir), tools }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: id, lockFingerprint, builder }));
}

// As pausedRun in run-answer-console.test.mjs: a paused decision run of DH-1 on release `test`, its one item answered.
// Returns the function that answers it, with every call the stand-in engine got and the lines hb said on stderr.
function pausedBuild(project) {
  const RUN = 'abcdef01-2345-4789-abcd-ef0123456789', ITEM = 'coordinator: choose the retry limit';
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const dir = fs.mkdtempSync(path.join(root, 'answer-'));
  const art = path.join(dir, 'artifacts/runs', RUN), home = path.join(dir, 'archon-home');
  fs.mkdirSync(art, { recursive: true });
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: RUN, workflow: 'hornbook-task', release: 'test', lockFingerprint: 'lock', builder, criteriaSnapshot: { id: 'DH-1', version: show.version.slice(0, 12) } }));
  fs.writeFileSync(path.join(art, 'task-context.json'), JSON.stringify({ id: 'DH-1', version: show.version }));
  fs.writeFileSync(path.join(art, 'implement-stop.json'), JSON.stringify({ coordinatorItems: [ITEM], remaining: [ITEM] }));
  fs.writeFileSync(path.join(art, 'run-input.json'), '[]');
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run: RUN, workflow: 'hornbook-task', verdict: 'paused', artifacts: art }) + '\n');
  ledgerTask(project, ['interpret', 'DH-1', '--run', RUN, '--question', ITEM, '--done', 'Chose three retries.'], { as: show.meta.po ?? 'claude:coord' });
  const detail = {
    id: RUN, workflow_name: 'hornbook-task', status: 'paused', transcript_path: path.join(dir, 'logs', `${RUN}.jsonl`),
    metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1', waitingSince: '2026-01-01T00:00:00.000Z' } },
  };
  return async (t) => {
    let answered = false;
    const calls = [];
    const read = (_project, args) => (args.includes('--events') ? { events: [] } : answered ? { ...detail, status: 'running', metadata: {} } : detail);
    const exec = (bin, args) => { calls.push([bin, ...args]); answered = true; return { once: (event, cb) => { if (event === 'spawn') setImmediate(cb); }, unref: () => {} }; };
    const said = t.mock.method(console, 'error', () => {});
    await withArchonHome({ home, bin: 'fake-archon' }, () => answerRun(project, RUN, 'claude:coord', { read, exec, bin: 'fake-archon', sleep: async () => {}, now: () => '2026-01-01T00:01:00.000Z' }));
    return { calls, lines: said.mock.calls.map((call) => call.arguments.join(' ')) };
  };
}

test('a build paused for a decision can still be answered after a new release is activated', async (t) => {
  const { project } = setup(1);
  activate(project, 'test', 'lock');
  // The run's release copy `test` stays installed while `new` is the active release.
  activate(project, 'new', 'new-lock');
  const { calls, lines } = await pausedBuild(project)(t);
  assert.equal(calls.length, 1);
  assert.deepEqual(lines.filter((line) => /brought back/.test(line)), []);
});

test('a paused build can still be answered after a git pull removed the release it started on', async (t) => {
  const { root: base, remote, project } = setup(1);
  const publish = (dir, id, lockFingerprint) => {
    activate(dir, id, lockFingerprint);
    git(dir, 'add', '-f', '.harness/active.json', `.harness/releases/${id}`);
    git(dir, 'commit', '-qm', `activate ${id}`);
    git(dir, 'push', '-q', 'origin', 'HEAD:main');
  };
  publish(project, 'test', 'lock');
  const answer = pausedBuild(project);
  // Another computer upgrades the project: Git then holds only the folder of the newer release.
  const desk = clone(base, remote, 'desk');
  git(desk, 'rm', '-r', '-q', '--cached', '.harness/releases/test');
  publish(desk, 'new', 'new-lock');
  git(project, 'pull', '-q', '--ff-only', 'origin', 'main');
  const folder = path.join(project, '.harness/releases/test');
  assert.equal(fs.existsSync(folder), false, 'the pull removed the release of the run');
  const { calls, lines } = await answer(t);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(1, 3), ['workflow', 'answer']);
  assert.equal(lines.filter((line) => /release test\b.*brought back/.test(line)).length, 1, lines.join('\n'));
  assert.ok(fs.existsSync(path.join(folder, 'release.json')));
});

test('a missing answer release names the missing branch and how to fetch it', async (t) => {
  const { project } = setup(1);
  activate(project, 'test', 'lock');
  const answer = pausedBuild(project);
  activate(project, 'new', 'new-lock');
  fs.rmSync(path.join(project, '.harness/releases/test'), { recursive: true });
  git(project, 'update-ref', '-d', 'refs/remotes/origin/main');
  await assert.rejects(answer(t), /refs\/remotes\/origin\/main.*git fetch origin/);
});
