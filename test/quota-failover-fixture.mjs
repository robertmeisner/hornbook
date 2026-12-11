// The project test/quota-failover.test.mjs runs a quota-stopped build against: the delivery project (DH-1 claimed, a bare
// origin, the Archon stand-in linked into a disposable HB_HOME) plus a verified provider roster that does or does not opt
// in to failover. Not a test file by name, so `npm test` does not run it on its own.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './backlog-helpers.mjs';
import { deliverProject, writeDeliveryArchonShim } from './deliver-fixture.mjs';
import { gateWorkflow, releaseContent } from './release-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
const sha = (text) => createHash('sha256').update(text).digest('hex');

// Profiles of one class, each with a model-free build variant (one gate, no AI step) whose recorded facts match it, so the
// roster verifies from its own files and a later profile can continue a build: custody is claimed only for a run a
// successor can take over (DH-1255).
export const VARIANT = gateWorkflow(['x'], { name: 'hornbook-task' });
export const roster = (failover, ids = ['first', 'second']) => ({
  runtime: 'profile-selection', failover,
  profiles: ids.map((id) => ({ id, modelClass: 'frontier', accounts: {}, providers: [], efforts: { 'hornbook-task': {} }, models: {}, gates: { 'hornbook-task': ['x'] }, sessions: {}, stepCaps: {}, variants: { 'hornbook-task': sha(VARIANT) } })),
});

// Writes the roster and its variant files into the release folder `rel` and re-seals the release and its activation file.
export function placeRoster(rel, active, value) {
  fs.writeFileSync(path.join(rel, 'provider-profiles.json'), JSON.stringify(value));
  for (const profile of value.profiles) {
    fs.mkdirSync(path.join(rel, 'provider-profiles', profile.id), { recursive: true });
    for (const workflow of Object.keys(profile.variants)) fs.writeFileSync(path.join(rel, 'provider-profiles', profile.id, `${workflow}.yaml`), VARIANT);
  }
  const content = releaseContent(rel);
  const file = path.join(rel, 'release.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), content, providerProfiles: value }));
  fs.writeFileSync(active, JSON.stringify({ ...JSON.parse(fs.readFileSync(active, 'utf8')), content }));
}

// Writes the roster into the active release and re-seals the release, as a build with that policy would have.
export function writeRoster(p, value) {
  placeRoster(path.join(p, '.harness/releases/test'), path.join(p, '.harness/active.json'), value);
  git(p, 'add', '-f', '.harness/active.json');
  git(p, 'commit', '-qm', 'roster');
  git(p, 'push', '-q', 'origin', 'main');
  // The task branches are cut from the integration branch, so they carry the same release baseline.
  for (const id of ['DH-1', 'DH-2']) git(p, 'push', '-q', 'origin', `main:refs/heads/hb/task/${id}`);
}

export function quotaProject({ failover = true, warm = null } = {}) {
  const copy = warm ?? deliverProject();
  const { project: p, root, home, lockFingerprint, builder } = copy;
  if (failover !== null) writeRoster(p, roster(failover));
  const fixture = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon-shim.cjs');
  writeDeliveryArchonShim(shim, fixture, { listing: path.join(root, 'source-runs.json') });
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const hb = (...args) => {
    const r = spawnSync(process.execPath, [HB, ...args, '--project', p], { encoding: 'utf8', env, windowsHide: true });
    let out = null;
    try { out = JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf('}') + 1)); } catch { /* not a summary */ }
    return { ...r, out };
  };
  const journal = () => { const f = path.join(p, '.harness/runs.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
  const origin = (id = 'DH-1') => git(p, 'ls-remote', 'origin', `refs/heads/hb/task/${id}`).split(/\s/)[0];
  // A failed build whose last pass ended on one typed provider usage-limit failure, with uncommitted edits in its checkout.
  let n = 0;
  const failedBuild = ({ dirty = true, profile = true, workflow = 'hornbook-task' } = {}) => {
    n += 1;
    const run = `00000000-0000-4000-8000-${String(n + 500).padStart(12, '0')}`;
    const wt = path.join(root, `wt-${n}`);
    git(p, 'fetch', '-q', 'origin');
    git(p, 'worktree', 'add', '-q', '--detach', wt, 'origin/hb/task/DH-1');
    fs.mkdirSync(path.join(wt, 'src/dh-1'), { recursive: true });
    fs.writeFileSync(path.join(wt, 'src/dh-1/first.txt'), `committed ${n}\n`);
    git(wt, 'add', '-A', 'src');
    git(wt, 'commit', '-qm', 'run commit');
    const head = git(wt, 'rev-parse', 'HEAD');
    if (dirty) fs.writeFileSync(path.join(wt, 'src/dh-1/unsaved.txt'), 'edited before the usage limit\n');
    const branch = `hb/hornbook-task-${n}`;
    git(p, 'branch', branch, head);
    const baseline = git(p, 'rev-parse', 'origin/hb/task/DH-1');
    // The launch profile, as the host journal line and provenance.json both record it: the proof a quota stop needs to be complete.
    const launched = { id: 'first', variant: 'v1', accounts: [{ provider: 'claude', mode: 'config-dir', reference: path.join(root, 'acct-first'), accountId: 'acct-1' }] };
    fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ run, workflow, ...(workflow === 'hornbook-task' && { deliveryLaunch: { task: 'DH-1', branch } }), ...(profile && { profile: launched }) })}\n`);
    const art = path.join(root, 'arch/artifacts/runs', run);
    fs.mkdirSync(path.join(art, 'reviews'), { recursive: true });
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ branch, task: 'Backlog task DH-1 (version x): Task', release: 'test', lockFingerprint, builder, baseline, ...(profile && { profile: launched }) }));
    const event = (id, type, step, data = {}) => ({ id, workflow_run_id: run, event_type: type, step_name: step, data, created_at: '2026-12-01T09:00:00.000Z' });
    const detail = {
      id: run, workflow_name: workflow, status: 'failed', user_message: 'Backlog task DH-1 (version x): Task', working_path: wt, checkout_baseline: { commit: baseline },
      transcript_path: `${root.replaceAll('\\', '/')}/arch/logs/${run}.jsonl`, runs: [], metadata: {},
      events: [event('ev-q1', 'node_failed', 'implement', { provider_failure: { class: 'quota_exhausted', evidence: 'synthetic usage limit' } }), event('ev-q2', 'workflow_failed', null, { exit_reason: 'failed' })],
      nodes: [{ nodeId: 'implement', state: 'failed', execution: { path: 'implement', runId: run, binding: { provider: 'claude' } } }],
    };
    fs.writeFileSync(fixture, JSON.stringify(detail));
    fs.writeFileSync(`${fixture}.run`, JSON.stringify({ id: run, workflow_name: workflow, status: 'failed', user_message: detail.user_message, metadata: { execution_owner: { host: os.hostname(), pid: process.pid }, workflow_source: { origin: p } } }));
    return { run, wt, branch, head, detail };
  };
  // The four things the settlement must not move while custody is unproved: the checkout (files, index and HEAD), the run
  // branch tip and the remote task-branch tip.
  const snapshot = (r) => ({
    head: git(r.wt, 'rev-parse', 'HEAD'),
    status: git(r.wt, 'status', '--porcelain=v1', '--untracked-files=all'),
    index: sha(git(r.wt, 'ls-files', '--stage')),
    files: sha(fs.readdirSync(path.join(r.wt, 'src/dh-1')).sort().map((f) => `${f}\0${fs.readFileSync(path.join(r.wt, 'src/dh-1', f), 'utf8')}`).join('\n')),
    runBranch: git(p, 'rev-parse', r.branch),
    origin: origin(),
  });
  return { p, root, home, env, hb, journal, origin, failedBuild, snapshot, fixture };
}
