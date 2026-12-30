// DH-2795: a passed run whose supervisor has just recorded it is shown by `hb run --wait` as it was recorded, and its
// worktree is left to that supervisor. Any doubt that the kept answer is about this end of the run brings the full check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { waitRun } from '../src/run-wait.mjs';
import { checkRun } from '../src/verdict-recording.mjs';
import { writeJson } from '../src/util.mjs';
import { HB, RUN, archon, calls, commitAs, git, stage, useArchon } from './run-retrospective-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const actor = 'claude:tester';
const workflow = 'hornbook-task';
const branch = 'hb/hornbook-task-1';
// Loaded before the helpers' stand-in Archon, which answers and exits: one line per question put to Archon.
const counter = path.join(TEST_TMP, 'count.cjs');
fs.writeFileSync(counter, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) require('fs').appendFileSync(process.env.HB_TEST_ASKED, process.argv.slice(2).join(' ') + '\\n');`);

const read = (file) => fs.readFileSync(file, 'utf8');
const append = (file, row) => fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
const batches = (s) => calls(s.p).filter(([command]) => command === 'record-batch').length;

const here = async (s, fn) => { const restore = useArchon(s.detail); try { return await fn(); } finally { restore(); } };

// A passed build in its own linked worktree, one commit ahead of its task branch in a second repository, recorded the way
// the run's supervisor records it. The supervisor has not cleaned up yet.
async function recorded({ launch = {} } = {}) {
  const s = stage({ workflow, seed: false, improvement: { retrospective: 'off' },
    stub: { status: { task: { id: 'DH-1', version: 'v' }, stage: 'IN_PROGRESS', claim: { actor: { id: actor }, branch: 'hb/task/DH-1', paths: ['src'] } } } });
  const detail = JSON.parse(read(s.detail));
  const wt = detail.working_path;
  const remote = `${wt}-origin`;
  git(s.p, 'branch', 'hb/task/DH-1');
  git(s.p, 'clone', '-q', '--bare', '.', remote);
  git(s.p, 'remote', 'add', 'origin', remote);
  fs.renameSync(wt, `${wt}-files`);
  git(s.p, 'worktree', 'add', '-q', '-b', branch, wt, 'main');
  fs.cpSync(`${wt}-files`, wt, { recursive: true });
  fs.appendFileSync(path.join(s.p, '.git/info/exclude'), '\n.archon/\n');
  fs.mkdirSync(path.join(wt, 'src'));
  fs.writeFileSync(path.join(wt, 'src/work.txt'), 'work\n');
  git(wt, 'add', 'src/work.txt');
  commitAs(wt, 'work', 'src/work.txt');
  writeJson(s.detail, { ...detail, id: RUN });
  const provenance = path.join(s.artifacts, 'provenance.json');
  writeJson(provenance, { ...JSON.parse(read(provenance)), task: 'Backlog task DH-1 v', branch });
  s.journal = path.join(s.p, '.harness/runs.jsonl');
  append(s.journal, { launch: 'l1', run: RUN, workflow, ...launch, deliveryLaunch: { task: 'DH-1', branch } });
  s.record = path.join(s.artifacts, 'run-record.json');
  s.first = await here(s, () => checkRun(s.p, RUN, actor, { onVerdict() {} }));
  assert.equal(s.first.verdict, 'passed', JSON.stringify(s.first.problems));
  assert.deepEqual(s.first.recorded.delivery,
    { branch: 'hb/task/DH-1', from: git(s.p, 'rev-parse', 'main'), to: git(wt, 'rev-parse', 'HEAD'), outcome: 'pushed' });
  assert.equal(git(remote, 'rev-parse', 'hb/task/DH-1'), git(wt, 'rev-parse', 'HEAD'));
  assert.equal(batches(s), 1);
  return s;
}

function wait(s) {
  const asked = path.join(s.p, 'asked.txt');
  const env = archon();
  const res = spawnSync(process.execPath, [HB, 'run', '--wait', RUN, '--as', actor, '--project', s.p], {
    cwd: s.p, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, ...env, NODE_OPTIONS: `--require="${counter.replaceAll('\\', '/')}" ${env.NODE_OPTIONS}`,
      ARCHON_HOME: path.join(s.p, 'archon-home'), HB_TEST_DETAIL: s.detail, HB_TEST_ASKED: asked, HB_ACTOR: '',
      HB_READONLY: undefined }, // set in a workflow step, where this test's own project is still cleaned up
  });
  assert.equal(res.status, 0, res.stderr);
  return { summary: JSON.parse(res.stdout.slice(0, res.stdout.lastIndexOf('}') + 1)), stderr: res.stderr, asked: read(asked).trim().split('\n') };
}

const cleanUp = /^run \w{8}: (?:retired|kept) /m;

test('a wait shows what the supervisor has just recorded, records nothing and leaves the clean-up to it', async () => {
  const s = await recorded();
  const before = { record: read(s.record), journal: read(s.journal) };
  const { summary, stderr, asked } = wait(s);
  assert.equal(asked.length, 3, `Archon was asked ${asked.length} times:\n${asked.join('\n')}`);
  assert.equal(batches(s), 1, 'the backlog was written a second time');
  assert.doesNotMatch(stderr, cleanUp);
  assert.deepEqual({ record: read(s.record), journal: read(s.journal) }, before);
  assert.equal(summary.verdict, 'passed');
  assert.deepEqual(summary.recorded, JSON.parse(JSON.stringify(s.first.recorded)));
  assert.equal(summary.retrospective, null);
  assert.deepEqual([summary.suggestions, summary.taskRecord, summary.deliverables], [s.first.suggestions, s.first.taskRecord, s.first.deliverables]);
});

const changeRecord = (s, change) => writeJson(s.record, { ...JSON.parse(read(s.record)), ...change });
for (const [name, change] of Object.entries({
  'ended again later': (s) => writeJson(s.detail, { ...JSON.parse(read(s.detail)), completed_at: '2026-11-05T12:00:00.000Z' }),
  'has a newer attempt': (s) => append(s.journal, { run: RUN, workflow, recovery: 'resume', attempt: 1, state: 'started' }),
  'has a record marked unfinished': (s) => changeRecord(s, { unfinished: 'delivery or receipts refused' }),
  'has no verdict line': (s) => fs.writeFileSync(s.journal, read(s.journal).split('\n').filter((l) => l && !JSON.parse(l).verdict).map((l) => `${l}\n`).join('')),
})) {
  test(`a wait checks and records in full when the run ${name}`, async () => {
    const s = await recorded();
    change(s);
    // In this process, through the function hb deliver waits with too.
    const result = await here(s, () => waitRun(s.p, RUN, actor));
    assert.equal(result.verdict, 'passed');
    assert.equal(result.recorded.delivery.outcome, 'unchanged');
    assert.equal(batches(s), 2);
  });
}

test('a wait checks, records and cleans up in full when the run was adopted', async () => {
  const s = await recorded({ launch: { recovery: 'adopt', attempt: 1, sourceRun: '0a1b2c3d-0000-4000-8000-000000000002' } });
  const { summary, stderr } = wait(s);
  assert.equal(summary.recorded.delivery.outcome, 'unchanged');
  assert.equal(batches(s), 2);
  assert.match(stderr, cleanUp);
});
