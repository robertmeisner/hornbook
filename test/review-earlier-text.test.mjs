// DH-2660: a build that ends after its task was corrected, approved and claimed again delivers its commits, but its
// review judged the earlier text and does not count. The same text claimed again keeps its review.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { deliverProject, GATES, writeDeliveryArchonShim } from './deliver-fixture.mjs';

process.env.HB_FETCH_WINDOW = '0';
const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const RUN = '00000000-0000-4000-8000-000000000001';
const BRANCH = 'hb/hornbook-task-1';
const CLAIMANT = 'codex:w1', PO = 'human:robert';

// DH-1 claimed by codex:w1 with one finished, approved build that started on the claimed text.
function built() {
  const { project, root, home, lockFingerprint, builder } = deliverProject();
  const status = task(project, ['status', 'DH-1', '--json']);
  const wt = path.join(root, 'wt');
  const baseline = git(project, 'rev-parse', 'origin/hb/task/DH-1');
  git(project, 'worktree', 'add', '-q', '-b', BRANCH, wt, baseline);
  fs.mkdirSync(path.join(wt, 'src/dh-1'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'src/dh-1/work.txt'), 'work\n');
  git(wt, 'add', 'src');
  git(wt, 'commit', '-qm', 'work');
  const head = git(wt, 'rev-parse', 'HEAD');
  const launch = { task: 'DH-1', branch: BRANCH, version: status.version, claimReceipt: status.claim.receipt };
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run: RUN, workflow: 'hornbook-task', deliveryLaunch: launch })}\n`);
  const message = 'Backlog task DH-1 (version x): Task';
  const artifacts = path.join(root, 'arch/artifacts/runs', RUN);
  fs.mkdirSync(path.join(artifacts, 'reviews'), { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ branch: BRANCH, task: message, release: 'test', lockFingerprint, builder, baseline }));
  fs.writeFileSync(path.join(artifacts, 'reviews/1.json'), JSON.stringify({ n: 1, head, tree: git(wt, 'rev-parse', 'HEAD^{tree}'), verdict: 'approve', findings: [] }));
  const fixture = path.join(root, 'detail.json');
  const attempt = { attempt: { id: 'attempt-1' } };
  const event = (event_type, data) => ({ workflow_run_id: RUN, event_type, step_name: 'review-r1', data: { ...attempt, ...data } });
  fs.writeFileSync(fixture, JSON.stringify({
    workflow_name: 'hornbook-task', status: 'completed', user_message: message, working_path: wt, checkout_baseline: { commit: baseline },
    transcript_path: `${root.replaceAll('\\', '/')}/arch/logs/${RUN}.jsonl`, runs: [],
    events: [event('node_started'), event('node_completed', { node_output: '{"verdict":"approve"}' })],
    nodes: [...GATES.map((nodeId) => ({ nodeId, state: 'completed' })),
      { nodeId: 'review-r1', state: 'completed', outputPreview: '{"verdict":"approve"}', execution: { ...attempt, binding: { sessionOrigin: 'fresh' } } }],
  }));
  const shim = path.join(root, 'archon-shim.cjs');
  writeDeliveryArchonShim(shim, fixture, { listing: path.join(root, 'source-runs.json') });
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const record = () => {
    const res = spawnSync(process.execPath, [HB, 'run', '--check', RUN, '--as', 'claude:coord', '--json', '--project', project], { encoding: 'utf8', env, windowsHide: true });
    assert.ok(res.stdout.trim().startsWith('{'), res.stderr);
    return JSON.parse(res.stdout).recorded;
  };
  return { project, head, record };
}

const claim = (project) => task(project, ['claim', 'DH-1'], { as: CLAIMANT });
const release = (project) => task(project, ['release', 'DH-1', '--reason', 'claimed again'], { as: CLAIMANT });
const approve = (project) => task(project, ['ready', 'DH-1', '--channel', 'chat: yes'], { as: PO });
// The product owner corrects the text; an independent check, the approval and a new claim follow.
function correct(project) {
  task(project, ['scope-change', 'DH-1', '--reason', 'corrected', '--channel', 'chat: yes'], { as: PO });
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('It works', 'It works, and says so'));
  task(project, ['save', 'DH-1'], { as: PO });
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer' });
  approve(project);
  claim(project);
}
const types = (project) => task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => ['run', 'review'].includes(r.type)).map((r) => r.type).sort();

test('a late review of the earlier text does not count', () => {
  const { project, head, record } = built();
  correct(project);
  const recorded = record();
  assert.equal(recorded.status, 'REVIEW');
  assert.equal(recorded.deferred.length, 1, JSON.stringify(recorded));
  assert.match(recorded.deferred[0], /review-r1 judged an earlier text of DH-1/);
  assert.equal(recorded.delivery.outcome, 'pushed');
  assert.equal(git(project, 'ls-remote', 'origin', 'refs/heads/hb/task/DH-1').split(/\s/)[0], head);
  assert.deepEqual(types(project), ['run']);
});

test('the same text claimed again keeps its review', () => {
  const paths = (project) => task(project, ['paths', 'DH-1', 'src/dh-1', 'src/more'], { as: 'claude:coord' });
  for (const [name, change] of [
    ['released and claimed again', (p) => { release(p); approve(p); claim(p); }],
    ['paths corrected under the same claim', paths],
    ['paths corrected, then released and claimed again', (p) => { paths(p); release(p); approve(p); claim(p); }],
  ]) {
    const { project, record } = built();
    change(project);
    const recorded = record();
    assert.equal(recorded.status, 'VERIFY', `${name}: ${JSON.stringify(recorded)}`);
    assert.deepEqual(recorded.deferred, [], name);
    assert.deepEqual(types(project), ['review', 'run'], name);
  }
});
