// DH-1963: hb bench-replay run --plan shows a comparison's size, each arm's setup, whether a run needs --approved and an
// estimated cost from the replayed tasks' recorded run costs, before anything starts. Stand-in claude and hb programs
// on PATH record any start; the plan must leave them unstarted. No network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, git, tmp } from './backlog-helpers.mjs';
import { standInBin } from './bench-replay-standins.mjs';
import { statePath } from '../src/names.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

const ROOT = path.resolve(import.meta.dirname, '..');
const PATH = [standInBin(), path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);

// A ledger with DH-1..DH-3 whose run journal and run records give DH-1 two delivered runs ($1.25 and $0.50), DH-2 one
// ($2.00) and DH-3 none; a replay set of all three, and an arms file of two harness-kind arms and one direct-kind arm.
let shared;
const fixture = () => shared ??= (() => {
  const { project } = fixtures.tasks(3);
  const head = git(project, 'rev-parse', 'HEAD');
  const journal = statePath(project, 'runs.jsonl');
  fs.mkdirSync(path.dirname(journal), { recursive: true });
  const rows = [];
  [['r1', 'DH-1', 1.25], ['r2', 'DH-1', 0.5], ['r3', 'DH-2', 2]].forEach(([run, task, costUsd], i) => {
    const startedAt = `2026-11-0${i + 1}T10:00:00.000Z`, completedAt = `2026-11-0${i + 1}T11:00:00.000Z`;
    const artifacts = path.join(tmp(), run);
    fs.mkdirSync(artifacts);
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({
      run, workflow: 'hornbook-task', verdict: 'passed', startedAt, completedAt, costUsd, provenance: { run, workflow: 'hornbook-task', criteriaSnapshot: { id: task } },
    }));
    rows.push({ run, workflow: 'hornbook-task', deliveryLaunch: { task }, at: startedAt }, { run, workflow: 'hornbook-task', verdict: 'passed', artifacts, at: completedAt });
  });
  fs.appendFileSync(journal, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const set = path.join(tmp(), 'set.json');
  fs.writeFileSync(set, JSON.stringify({ tasks: ['DH-1', 'DH-2', 'DH-3'].map((id) => ({ id, title: `Task ${id}`, baseline: head, accepted: head, tests: ['test/a.test.mjs'] })) }));
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'tuned.yaml'), 'default: claude/replay-model\n');
  const arms = path.join(dir, 'arms.json');
  fs.writeFileSync(arms, JSON.stringify({ arms: [{ name: 'base', kind: 'harness' }, { name: 'tuned', kind: 'harness', models: 'tuned.yaml' }, { name: 'plain', kind: 'direct' }] }));
  return { project, set, arms };
})();

function hb(args, out = tmp()) {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'bench-replay', 'run', '--project', fixture().project, '--set', fixture().set, '--model', 'claude/replay-model', ...args], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, PATH, HOME: tmp(), HB_CLAUDE_CONFIG_DIR: tmp(), HB_FETCH_WINDOW: '0', HB_REPLAY_FIXTURE_OUT: out, HB_REPLAY_FIXTURE_FIX: '{}', HB_REPLAY_FIXTURE_HELD: '[]' },
  });
  const file = path.join(out, 'calls.jsonl');
  return { ...res, calls: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' };
}

// Both plan calls once: the arms file over three tasks (JSON), and the default arms over the same set (text), given a
// --work folder that must stay absent. The same default-arms call without --plan is the refused run.
let calls;
const plans = () => calls ??= (() => {
  const work = path.join(tmp(), 'work');
  return { work, json: hb(['--plan', '--arms', fixture().arms, '--json']), text: hb(['--plan', '--work', work]), run: hb(['--work', work]) };
})();

test('size, setups and estimate: --plan names the tasks, attempts, each arm\'s setup and the recorded-cost estimate', () => {
  const { json } = plans();
  assert.equal(json.status, 0, json.stderr + json.stdout);
  const p = JSON.parse(json.stdout);
  assert.deepEqual(p.tasks, [{ id: 'DH-1', usd: 1.75 }, { id: 'DH-2', usd: 2 }, { id: 'DH-3', usd: null }]);
  assert.equal(p.attempts, 9);
  assert.deepEqual([p.model, p.effort], ['claude/replay-model', 'high']);
  assert.deepEqual(p.arms, [
    { name: 'base', kind: 'harness', setup: null, overlay: null, estimateUsd: 3.75, unknown: ['DH-3'] },
    { name: 'tuned', kind: 'harness', setup: { models: { default: 'claude/replay-model' } }, overlay: null, estimateUsd: 3.75, unknown: ['DH-3'] },
    { name: 'plain', kind: 'direct', setup: null, overlay: null, estimateUsd: 450, capUsd: 150 },
  ]);
  assert.deepEqual([p.unknown, p.estimateUsd, p.needsApproval], [['DH-3'], 457.5, true]);
});

test('approval: --plan on a set over the unapproved size prints its estimate and says a run needs --approved; the run is still refused', () => {
  const { text, run } = plans();
  assert.equal(text.status, 0, text.stderr + text.stdout);
  assert.match(text.stdout, /3 tasks × 2 arms = 6 attempts on claude\/replay-model, effort high/);
  assert.match(text.stdout, /harness \(harness\): the run's model claude\/replay-model; estimate \$3\.75 from the tasks' recorded run costs, 1 of 3 tasks unknown/);
  assert.match(text.stdout, /direct \(direct\): the run's model claude\/replay-model; up to \$450\.00, its cap of \$150\.00 per attempt/);
  assert.match(text.stdout, /Estimated cost: \$453\.75, plus 1 tasks of unknown cost per harness-kind arm: DH-3/);
  assert.match(text.stdout, /A run needs --approved: more than 2 tasks of 2 arms/);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /3 instances; a run of more than 2 needs --approved/);
});

test('starts nothing: after both --plan calls no stand-in was started and no work folder exists', () => {
  const { json, text, work } = plans();
  // Both plans ran to their end, so their silence is the plan's, not a refused option's.
  assert.deepEqual([json.status, text.status], [0, 0], json.stderr + text.stderr);
  assert.equal(json.calls, '');
  assert.equal(text.calls, '');
  assert.equal(fs.existsSync(work), false);
});
