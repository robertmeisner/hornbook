// DH-1128: a run Archon failed at launch, with no provenance, is recorded once as launch-failed by hb run --check and
// --wait, names the incomplete workspace with its removal command, leaves that folder alone and leaves the brief's list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { deliverProject } from './deliver-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const R = '00000000-0000-4000-8000-000000000128';

// A project whose fake Archon lists R as an ended run and reports it failed at launch, with an empty workspace folder.
function project() {
  const { project: p, root, home } = deliverProject();
  const dir = path.join(root, 'half-made');
  fs.mkdirSync(dir);
  const detail = {
    id: R, workflow_name: 'hornbook-groom', status: 'failed', user_message: 'Backlog task DH-1 (version x): Task',
    transcript_path: `${root.replaceAll('\\', '/')}/arch/logs/${R}.jsonl`, runs: [], events: [], nodes: [],
    metadata: { stop_reason: { reason: 'launch_failed' }, error: `**Error:** Timed out creating workspace. Git repository may be slow or unavailable. The incomplete workspace at ${dir} was left behind (stdout maxBuffer length exceeded); remove it after inspecting it and preserving any changes before retrying.` },
  };
  const fixture = path.join(root, 'detail.json');
  fs.writeFileSync(fixture, JSON.stringify(detail));
  const listing = path.join(root, 'runs.json');
  fs.writeFileSync(listing, JSON.stringify({ runs: [{ id: R, workflow_name: detail.workflow_name, status: 'failed', user_message: detail.user_message, started_at: '2026-11-28T10:00:00Z', completed_at: '2026-11-28T10:05:00Z' }] }));
  const shim = path.join(root, 'archon-shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { const fs = require('fs'); const [cmd, sub] = [require('path').basename(process.argv[1] ?? ''), process.argv[2]];
    process.stdout.write(cmd === 'project' ? '{"projects":[]}' : cmd === 'workflow' && sub === 'runs' ? fs.readFileSync(${JSON.stringify(listing)}, 'utf8') : fs.readFileSync(${JSON.stringify(fixture)}, 'utf8')); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const hb = (...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', p], { encoding: 'utf8', env, windowsHide: true });
    return { ...r, text: `${r.stdout}${r.stderr}` };
  };
  const verdicts = () => fs.readFileSync(path.join(p, '.harness/runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.run === R && r.verdict);
  const toRecord = () => {
    const r = hb('brief', '--json', '--as', 'claude:coord');
    const runs = JSON.parse(r.stdout).runs.toRecord;
    assert.ok(Array.isArray(runs), r.stdout);
    return runs.map((e) => e.run);
  };
  return { hb, dir, verdicts, toRecord };
}

const reported = (r, dir) => {
  assert.equal(r.status, 1, r.text);
  assert.match(r.text, /launch-failed/);
  assert.match(r.text, /Timed out creating workspace/);
  assert.ok(r.text.includes(`git -c core.longpaths=true worktree remove --force --force "${dir}"`), r.text);
  assert.ok(fs.existsSync(dir), 'hb deletes nothing');
};

const recordedOnce = (lines, dir) => {
  assert.equal(lines.length, 1, JSON.stringify(lines));
  assert.equal(lines[0].verdict, 'launch-failed');
  assert.equal(lines[0].workflow, 'hornbook-groom');
  assert.equal(lines[0].by, 'claude:coord');
  assert.match(lines[0].cause, /Timed out creating workspace/);
  assert.equal(lines[0].workspace, dir);
};

test('check records a launch failure once, reports its workspace and leaves the brief list', () => {
  const { hb, dir, verdicts, toRecord } = project();
  assert.ok(toRecord().includes(R), 'listed to record before the check');
  for (let i = 0; i < 2; i++) reported(hb('run', '--check', R, '--as', 'claude:coord'), dir);
  recordedOnce(verdicts(), dir);
  assert.ok(!toRecord().includes(R), 'not listed to record after the check');
});

test('wait records a launch failure once and reports it as check does', () => {
  const { hb, dir, verdicts } = project();
  reported(hb('run', '--wait', R, '--as', 'claude:coord'), dir);
  recordedOnce(verdicts(), dir);
});

test('a launch failure without error text names no workspace; other details are not launch failures', async () => {
  const { launchFailureOf, launchFailureReport } = await import('../src/launch-failure.mjs');
  const bare = launchFailureOf({ status: 'failed', metadata: { stop_reason: { reason: 'launch_failed' } } });
  assert.deepEqual(bare, { cause: 'Archon recorded no error text', workspace: null });
  assert.match(launchFailureReport(R, bare), /Archon named no incomplete workspace/);
  assert.equal(launchFailureOf({ status: 'failed', metadata: { error: 'x' } }), null);
  assert.equal(launchFailureOf({ status: 'running', metadata: { stop_reason: { reason: 'launch_failed' } } }), null);
  const long = launchFailureOf({ status: 'failed', metadata: { stop_reason: { reason: 'launch_failed' }, error: `a\nb\u0007${'c'.repeat(2000)}` } });
  assert.equal(long.cause.length, 1000);
  assert.ok(long.cause.startsWith('a b '));
});
