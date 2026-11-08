import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { clone, git, makeProject, setup, task } from './backlog-helpers.mjs';

test('doctor compares cached active claims without changing refs and refresh prunes them', () => {
  const { project, remote } = makeProject();
  const write = (file, value) => { const p = path.join(project, file); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(value)); };
  const claims = ['DH-1', 'DH-2', 'DH-3', 'DH-4'].map((task, i) => ({ task, actor: { id: `agent:${i}` }, expires: null, expired: false, integration: i % 2 ? 'hb/integration/a' : 'hb/integration/b' }));
  const script = path.join(project, '.harness/bin/task.mjs');
  fs.writeFileSync(script, `const data = ${JSON.stringify({ list: { ledger: 'tip', tasks: [] }, who: { ledger: 'tip', claims }, verify: { ledger: 'tip', ok: true, problems: [], warnings: [] } })}; console.log(JSON.stringify(data[process.argv[2]]));`);
  write('.harness/active.json', { release: 'new' });
  write('.harness/ledger.json', { release: 'old', files: {}, reused: {}, preexisting: {} });
  git(project, 'add', '-f', '.harness/ledger.json');
  git(project, 'commit', '-qm', 'old release');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1', 'HEAD:refs/heads/hb/task/DH-2');
  write('.harness/ledger.json', { release: 'new', files: {}, reused: {}, preexisting: {} });
  git(project, 'add', '-f', '.harness/ledger.json');
  git(project, 'commit', '-qm', 'new release');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-3');
  git(project, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
  git(project, 'fetch', '--prune', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
  git(remote, 'update-ref', 'refs/heads/hb/task/DH-1', git(project, 'rev-parse', 'HEAD'));
  git(remote, 'update-ref', '-d', 'refs/heads/hb/task/DH-2');
  const originalScript = fs.readFileSync(script, 'utf8');
  const before = git(project, 'show-ref');
  const report = doctor(project);
  assert.deepEqual(report.claimReleases.claims.map((c) => c.state), ['stale', 'stale', 'matching', 'unavailable']);
  assert.equal(report.claimReleases.claims[0].actor, 'agent:0');
  assert.equal(report.claimReleases.claims[0].branchRelease, 'old');
  assert.equal(report.claimReleases.claims[0].activeRelease, 'new');
  assert.equal(git(project, 'show-ref'), before);
  const lines = []; const log = console.log; console.log = (s) => lines.push(s);
  try { printDoctor(report); } finally { console.log = log; }
  assert.match(lines.join('\n'), /claim release stale: DH-1 agent:0 .*branch=old active=new/);
  assert.doesNotMatch(lines.join('\n'), /claim release stale: DH-3/);
  assert.match(lines.join('\n'), /failed fetch leaves the comparison unverified/);
  assert.match(lines.join('\n'), /Run preflight remains authoritative/);
  assert.match(JSON.stringify(report), /git fetch --prune origin/);
  git(project, 'fetch', '--prune', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
  assert.deepEqual(doctor(project).claimReleases.claims.map((c) => c.state), ['matching', 'unavailable', 'matching', 'unavailable']);
  git(project, 'update-ref', 'refs/remotes/origin/hb/task/DH-4', git(project, 'rev-parse', 'HEAD~1'));
  write('.harness/ledger.json', { files: {}, reused: {}, preexisting: {} });
  git(project, 'add', '-f', '.harness/ledger.json');
  git(project, 'commit', '-qm', 'missing release');
  git(project, 'update-ref', 'refs/remotes/origin/hb/task/DH-4', git(project, 'rev-parse', 'HEAD'));
  assert.equal(doctor(project).claimReleases.claims[3].state, 'unavailable');
  fs.writeFileSync(script, `const data = { list: { ledger: 'a', tasks: [] }, who: { ledger: 'b', claims: [] }, verify: { ledger: 'a', ok: true, problems: [], warnings: [] } }; console.log(JSON.stringify(data[process.argv[2]]));`);
  const mismatch = doctor(project);
  assert.equal(mismatch.claimReleases.state, 'unavailable');
  assert.match(mismatch.backlog.reason, /tips differ/);
  assert.ok(mismatch.spend);
  fs.writeFileSync(script, originalScript);
  fs.rmSync(path.join(project, '.harness/active.json'));
  assert.equal(doctor(project).claimReleases.state, 'unavailable');
  fs.rmSync(script);
  assert.equal(doctor(project).claimReleases.state, 'unavailable');
});


test('doctor keeps the cached backlog when its fetch window has expired', () => {
  const { project, remote, root } = setup(0);
  const other = clone(root, remote, 'other');
  const cached = git(project, 'rev-parse', 'refs/remotes/origin/hb/backlog');
  task(other, ['new', 'Remote task'], { as: 'claude:coord' });
  const remoteTip = git(remote, 'rev-parse', 'refs/heads/hb/backlog');
  assert.notEqual(remoteTip, cached);
  const lastFetch = path.join(project, '.git/hb/last-fetch');
  fs.writeFileSync(lastFetch, '0\n');
  const previous = process.env.HB_FETCH_WINDOW;
  process.env.HB_FETCH_WINDOW = '30';
  try {
    const report = doctor(project);
    assert.equal(report.backlog.state, 'ok');
    assert.equal(report.backlog.ledger, cached);
    assert.equal(git(project, 'rev-parse', 'refs/remotes/origin/hb/backlog'), cached);
    assert.equal(fs.readFileSync(lastFetch, 'utf8'), '0\n');
    assert.equal(task(project, ['list', '--json'], { env: { HB_FETCH_WINDOW: '30' } }).ledger, remoteTip);
  } finally {
    if (previous === undefined) delete process.env.HB_FETCH_WINDOW;
    else process.env.HB_FETCH_WINDOW = previous;
  }
});
