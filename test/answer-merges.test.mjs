// DH-1711: hb run --answer records a merge of the integration branch the coordinator made in the paused run's worktree,
// so the run's commits gate accepts it, and refuses a merge of another branch before anything is recorded.
// Offline: the integration ref is made with update-ref; Archon's read and exec are injected, as in delivery-entry.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { answerRun } from '../src/run-answer.mjs';
import { treeHash } from '../src/util.mjs';
import { setup, task as ledgerTask } from './backlog-helpers.mjs';

// The ledger is changed and read at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const RUN = 'abcdef01-2345-4789-abcd-ef0123456789';
const ITEM = 'coordinator: merge origin/main into the task branch';

function gitIn(dir, ...a) {
  const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// The run's worktree: a run commit on the start commit, then a merge of origin/main or of a side branch off the start.
function worktree(mergeOf) {
  const repo = fs.mkdtempSync(path.join(TEST_TMP, 'hb-answer-wt-'));
  const commit = (file) => { fs.writeFileSync(path.join(repo, file), `${file}\n`); gitIn(repo, 'add', '-A'); gitIn(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', file); return gitIn(repo, 'rev-parse', 'HEAD'); };
  gitIn(repo, 'init', '-q', '-b', 'task');
  const start = commit('start.txt');
  const integration = commit('integration.txt');
  gitIn(repo, 'update-ref', 'refs/remotes/origin/main', integration);
  gitIn(repo, 'checkout', '-q', '-b', 'side', start);
  const side = commit('side.txt');
  gitIn(repo, 'checkout', '-q', '-B', 'task', start);
  commit('work.txt');
  gitIn(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-ff', '-m', 'merge', mergeOf === 'side' ? 'side' : 'origin/main');
  return { repo, start, theirs: mergeOf === 'side' ? side : integration, merge: gitIn(repo, 'rev-parse', 'HEAD') };
}

// A paused decision run of DH-1 whose one item the PO answered, with its worktree; as pausedDecisionRun in delivery-entry.
function pausedRun(mergeOf) {
  const { project } = setup(1);
  const show = ledgerTask(project, ['show', 'DH-1', '--json']);
  const art = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'hb-answer-')), 'artifacts/runs', RUN);
  fs.mkdirSync(art, { recursive: true });
  const relDir = path.join(project, '.harness/releases/test');
  fs.mkdirSync(relDir, { recursive: true });
  const builder = { fingerprint: 'builder' };
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({
    id: 'test', lockFingerprint: 'lock', builder, content: treeHash(relDir),
    tools: { archon: { version: '0.16.0', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } },
  }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', history: [] }));
  const wt = worktree(mergeOf);
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: RUN, workflow: 'hornbook-task', release: 'test', lockFingerprint: 'lock', builder, baseline: wt.start, criteriaSnapshot: { id: 'DH-1', version: show.version.slice(0, 12) } }));
  fs.writeFileSync(path.join(art, 'task-context.json'), JSON.stringify({ id: 'DH-1', version: show.version }));
  fs.writeFileSync(path.join(art, 'implement-stop.json'), JSON.stringify({ coordinatorItems: [ITEM], remaining: [ITEM] }));
  fs.writeFileSync(path.join(art, 'run-input.json'), JSON.stringify([]));
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run: RUN, workflow: 'hornbook-task', verdict: 'paused', artifacts: art }) + '\n');
  ledgerTask(project, ['interpret', 'DH-1', '--run', RUN, '--question', ITEM, '--done', 'Merged origin/main into the task branch.'], { as: show.meta.po ?? 'claude:coord' });
  const detail = {
    id: RUN, workflow_name: 'hornbook-task', status: 'paused', transcript_path: path.join(path.dirname(path.dirname(path.dirname(art))), 'logs', `${RUN}.jsonl`),
    working_path: wt.repo,
    metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ-1', waitingSince: '2026-01-01T00:00:00.000Z' } },
  };
  return { project, art, detail, ...wt };
}

// Answers with a read that lifts the pause once the answer is sent; returns the injected exec's calls.
async function answer(run, calls = []) {
  let answered = false;
  const read = (_project, args) => (args.includes('--events') ? { events: [] } : answered ? { ...run.detail, status: 'running', metadata: {} } : run.detail);
  const exec = (bin, args) => { calls.push([bin, ...args]); answered = true; return { once: (event, cb) => { if (event === 'spawn') setImmediate(cb); }, unref: () => {} }; };
  await answerRun(run.project, RUN, 'claude:coord', { read, exec, bin: 'fake-archon', sleep: async () => {}, now: () => '2026-01-01T00:01:00.000Z' });
  return calls;
}

test('the answer records an integration merge', async () => {
  const run = pausedRun('integration');
  const calls = await answer(run);
  assert.equal(calls.length, 1);
  const recorded = JSON.parse(fs.readFileSync(path.join(run.art, 'answered-merges.json'), 'utf8'));
  assert.deepEqual(recorded, { merges: [{ merge: run.merge, theirs: run.theirs }] });
});

test('the answer refuses a merge of another branch', async () => {
  const run = pausedRun('side');
  const calls = [];
  await assert.rejects(answer(run, calls), (e) => {
    assert.match(e.message, new RegExp(run.merge.slice(0, 7)));
    assert.match(e.message, /hb task refresh DH-1/);
    assert.match(e.message, /hb run hornbook-task --task DH-1/);
    assert.match(e.message, /nothing recorded/);
    return true;
  });
  assert.equal(calls.length, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(run.art, 'run-input.json'), 'utf8')), []);
  assert.equal(fs.existsSync(path.join(run.art, 'answered-merges.json')), false);
});
