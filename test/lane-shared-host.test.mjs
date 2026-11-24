// The newer CLI must finish a checked lane through the active release's verified host.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { importHost } from '../src/host.mjs';
import { treeHash, walk } from '../src/util.mjs';
import { fixture as integrateFixture, hb, ROOT, useArchon } from './integrate-helpers.mjs';
import { COORD, originMain, receipts } from './lane-fixture.mjs';

// A second, newer ordinary CLI with its own code and identity; the project's release still binds the real A host.
function newerCli(p, { version = '99.0.0', name = 'newer-hb' } = {}) {
  const root = path.join(p.root, name);
  for (const dir of ['bin', 'src', 'components/backlog/lib']) fs.cpSync(path.join(ROOT, dir), path.join(root, dir), { recursive: true });
  // A successful land must execute the verified retained host, not this newer builder's implementation.
  const lane = path.join(root, 'src/lane.mjs');
  const source = fs.readFileSync(lane, 'utf8');
  const entry = 'export function laneLand(project, { actor }) {';
  assert.ok(source.includes(entry));
  fs.writeFileSync(lane, source.replace(entry, entry + "\n  throw new Error('newer builder lane implementation was called');"));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ ...pkg, version }));
  return (args, env = {}) => spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), ...args, '--project', p.project], { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });
}

test('a newer CLI lands the checked lane through the active release host without rerunning checks', () => {
  const p = integrateFixture();
  const tools = useArchon(p);
  for (const args of [['lane', 'prep', 'DH-1'], ['lane', 'check']]) {
    const r = hb(p, args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  const active = fs.readFileSync(path.join(p.project, '.harness/active.json'), 'utf8');
  const state = JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8'));
  const head = state.result.head;
  const before = originMain(p);
  assert.equal(tools.checksRun(), 1);
  const newer = newerCli(p);
  for (const args of [['lane', 'prep', 'DH-1'], ['lane', 'check'], ['run', 'hornbook-task'], ['deliver', 'DH-1'], ['pump']]) {
    const denied = newer(args);
    assert.equal(denied.status, 1, args.join(' ') + denied.stderr);
    assert.match(denied.stderr, /refuse until the project is updated/);
  }
  const landed = newer(['lane', 'land', '--as', COORD]);
  assert.equal(landed.status, 0, landed.stderr + landed.stdout);
  assert.equal(originMain(p), head);
  const [verify] = receipts(p, 'DH-1', 'verify');
  assert.equal(verify.integrated, head);
  assert.deepEqual(verify.batch, ['DH-1']);
  assert.equal(verify.checks[0].candidate, head);
  assert.equal(tools.checksRun(), 1);
  assert.equal(fs.readFileSync(path.join(p.project, '.harness/active.json'), 'utf8'), active);
});


test('a newer CLI keeps the active host and lane evidence and authority checks', () => {
  const p = integrateFixture();
  const tools = useArchon(p);
  for (const args of [['lane', 'prep', 'DH-1'], ['lane', 'check']]) {
    const r = hb(p, args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  const newer = newerCli(p);
  const before = originMain(p);
  const state = JSON.parse(fs.readFileSync(path.join(p.project, '.harness/integration/lane/current.json'), 'utf8'));
  const land = (actor = COORD) => newer(['lane', 'land', '--as', actor]);
  const wrong = land('claude:other');
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /not the coordinator|not allowed/);
  const stateFile = path.join(p.project, '.harness/integration/lane/current.json');
  const savedState = fs.readFileSync(stateFile, 'utf8');
  fs.writeFileSync(stateFile, JSON.stringify({ ...state, result: { ...state.result, head: '0'.repeat(40) } }));
  const badCandidate = land();
  assert.notEqual(badCandidate.status, 0);
  assert.match(badCandidate.stderr, /checks have not run on/);
  fs.writeFileSync(stateFile, savedState);
  const output = path.join(p.project, state.result.records[0].output);
  const retained = fs.readFileSync(output);
  fs.writeFileSync(output, 'tampered');
  const badLog = land();
  assert.notEqual(badLog.status, 0);
  assert.match(badLog.stderr, /retained log no longer matches/);
  fs.writeFileSync(output, retained);
  const activeFile = path.join(p.project, '.harness/active.json');
  const active = fs.readFileSync(activeFile, 'utf8');
  fs.writeFileSync(activeFile, JSON.stringify({ ...JSON.parse(active), content: 'bad' }));
  const badRelease = land();
  assert.notEqual(badRelease.status, 0);
  assert.match(badRelease.stderr, /active release differs|missing or changed/);
  fs.writeFileSync(activeFile, active);
  const oldRelease = path.join(p.project, '.harness/releases/test');
  const newRelease = path.join(p.project, '.harness/releases/test2');
  fs.cpSync(oldRelease, newRelease, { recursive: true });
  const releaseFile = path.join(newRelease, 'release.json');
  fs.writeFileSync(releaseFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(releaseFile, 'utf8')), id: 'test2' }));
  fs.writeFileSync(activeFile, JSON.stringify({ ...JSON.parse(active), release: 'test2' }));
  const changedRelease = land();
  assert.notEqual(changedRelease.status, 0);
  assert.match(changedRelease.stderr, /active release differs from the project baseline/);
  fs.writeFileSync(activeFile, active);
  const host = path.join(process.env.HB_HOME, '.dev-harness', 'hosts', JSON.parse(active).builder.hostFingerprint);
  const hostFile = path.join(host, 'src/lane.mjs');
  const hostBytes = fs.readFileSync(hostFile);
  fs.chmodSync(hostFile, 0o644);
  fs.writeFileSync(hostFile, 'tampered');
  const badHost = land();
  assert.notEqual(badHost.status, 0);
  assert.match(badHost.stderr, /host fingerprint differs/);
  fs.writeFileSync(hostFile, hostBytes);
  fs.chmodSync(hostFile, 0o444);
  assert.equal(originMain(p), before);
  assert.deepEqual(receipts(p, 'DH-1', 'verify'), []);
  assert.equal(tools.checksRun(), 1);
});


test('an oriented agent lands through the newer CLI and the verified release host', () => {
  const p = integrateFixture();
  useArchon(p);
  for (const args of [['lane', 'prep', 'DH-1'], ['lane', 'check']]) {
    const r = hb(p, args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  const proc = path.join(p.root, 'fake-proc');
  for (const [pid, parent, argv, start] of [[300, 200, ['bash'], 9], [200, 1, ['codex'], 777]]) {
    fs.mkdirSync(path.join(proc, String(pid)), { recursive: true });
    fs.writeFileSync(path.join(proc, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(proc, String(pid), 'stat'), `${pid} (${argv[0]}) ${['S', String(parent), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  }
  const env = { NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: proc, HB_PROC_START: '300' };
  const newer = newerCli(p);
  const unoriented = newer(['lane', 'land', '--as', COORD], env);
  assert.notEqual(unoriented.status, 0);
  assert.match(unoriented.stderr, /Run hb start --as/);

  const anotherProject = integrateFixture();
  const otherStart = newerCli(anotherProject)(['start', '--as', COORD], env);
  assert.equal(otherStart.status, 0, otherStart.stderr);
  const otherMark = newer(['lane', 'land', '--as', COORD], env);
  assert.notEqual(otherMark.status, 0);
  assert.match(otherMark.stderr, /Run hb start --as/);
  const active = JSON.parse(fs.readFileSync(path.join(p.project, '.harness/active.json'), 'utf8'));
  const host = path.join(process.env.HB_HOME, '.dev-harness', 'hosts', active.builder.hostFingerprint);
  const hostStart = spawnSync(process.execPath, [path.join(host, 'bin/hb.mjs'), 'start', '--as', COORD, '--project', p.project], { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });
  assert.equal(hostStart.status, 0, hostStart.stderr);
  const onlyA = newer(['lane', 'land', '--as', COORD], env);
  assert.notEqual(onlyA.status, 0);
  assert.match(onlyA.stderr, /Run hb start --as/);

  const start = () => newer(['start', '--as', COORD], env);
  assert.equal(start().status, 0);
  const mark = path.join(process.env.HB_HOME, '.dev-harness/sessions/200-777.json');
  fs.rmSync(mark);
  const cleared = newer(['lane', 'land', '--as', COORD], env);
  assert.notEqual(cleared.status, 0);
  assert.match(cleared.stderr, /Run hb start --as/);
  assert.equal(start().status, 0);
  const stale = newerCli(p, { version: '99.0.1', name: 'newest-hb' })(['lane', 'land', '--as', COORD], env);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /hb changed from 99\.0\.0/);
  const before = fs.readFileSync(mark, 'utf8');
  const landed = newer(['lane', 'land', '--as', COORD], env);
  assert.equal(landed.status, 0, landed.stderr + landed.stdout);
  assert.equal(fs.readFileSync(mark, 'utf8'), before);

});


test('a newer CLI keeps the origin and integration permission fences', () => {
  const p = integrateFixture();
  useArchon(p);
  for (const args of [['lane', 'prep', 'DH-1'], ['lane', 'check']]) {
    const r = hb(p, args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  const newer = newerCli(p);
  // Move origin without the lane. The gate must reach the host and refuse the stale base.
  fs.writeFileSync(path.join(p.project, 'other.txt'), 'other work\n');
  git(p.project, 'add', 'other.txt');
  git(p.project, 'commit', '-qm', 'other work');
  git(p.project, 'push', '-q', 'origin', 'HEAD:main');
  const moved = originMain(p);
  const stale = newer(['lane', 'land', '--as', COORD]);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /origin's main is at .*lane starts at/);
  assert.equal(originMain(p), moved);
  assert.deepEqual(receipts(p, 'DH-1', 'verify'), []);
});

test('a newer CLI retains proof-backed post-push recovery without rerunning checks', () => {
  const p = integrateFixture();
  const tools = useArchon(p);
  for (const args of [['lane', 'prep', 'DH-1'], ['lane', 'check']]) {
    const r = hb(p, args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  const newer = newerCli(p);
  const stopped = newer(['lane', 'land', '--as', COORD], { HB_TEST_LANE_FAIL: 'before-record' });
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, /stopped by HB_TEST_LANE_FAIL/);
  const stateFile = path.join(p.project, '.harness/integration/lane/current.json');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(originMain(p), state.result.head);
  assert.equal(state.pushed, state.result.head);
  assert.equal(state.pushProof.to, state.result.head);
  const output = path.join(p.project, state.result.records[0].output);
  fs.writeFileSync(output, 'changed after proven push');
  const saved = fs.readFileSync(stateFile, 'utf8');
  fs.writeFileSync(stateFile, JSON.stringify({ ...state, pushProof: null }));
  const noProof = newer(['lane', 'land', '--as', COORD]);
  assert.notEqual(noProof.status, 0);
  assert.match(noProof.stderr, /retained log no longer matches/);
  assert.deepEqual(receipts(p, 'DH-1', 'verify'), []);
  fs.writeFileSync(stateFile, saved);
  const recovered = newer(['lane', 'land', '--as', COORD], { HB_TEST_LANE_FAIL: 'cleanup' });
  assert.equal(recovered.status, 0, recovered.stderr + recovered.stdout);
  assert.match(recovered.stdout, /checks are not run again/);
  assert.deepEqual(receipts(p, 'DH-1', 'verify').map((r) => r.integrated), [state.result.head]);
  const repeated = newer(['lane', 'land', '--as', COORD]);
  assert.equal(repeated.status, 0, repeated.stderr + repeated.stdout);
  assert.deepEqual(receipts(p, 'DH-1', 'verify').map((r) => r.integrated), [state.result.head]);
  assert.equal(tools.checksRun(), 1);
});


test('a newer CLI still requires integration permission at origin', () => {
  const p = integrateFixture({ allow: [{ target: 'main', actors: ['claude:other'] }] });
  useArchon(p);
  for (const args of [['lane', 'prep', 'DH-1'], ['lane', 'check']]) {
    const r = hb(p, args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  const before = originMain(p);
  const denied = newerCli(p)(['lane', 'land', '--as', COORD]);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /not allowed|integration.allow/);
  assert.equal(originMain(p), before);
  assert.deepEqual(receipts(p, 'DH-1', 'verify'), []);
});


test('a verified host without the supported lane export refuses without using the newer builder', () => {
  const p = integrateFixture();
  useArchon(p);
  for (const args of [['lane', 'prep', 'DH-1'], ['lane', 'check']]) {
    const r = hb(p, args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
  }
  const activeFile = path.join(p.project, '.harness/active.json');
  const active = JSON.parse(fs.readFileSync(activeFile, 'utf8'));
  const oldHost = path.join(process.env.HB_HOME, '.dev-harness', 'hosts', active.builder.hostFingerprint);
  const incompatible = path.join(p.root, 'incompatible-host');
  fs.cpSync(oldHost, incompatible, { recursive: true });
  const lane = path.join(incompatible, 'src/lane.mjs');
  fs.chmodSync(lane, 0o644);
  const source = fs.readFileSync(lane, 'utf8');
  assert.ok(source.includes('export function laneLand('));
  fs.writeFileSync(lane, source.replace('export function laneLand(', 'function laneLand('));
  const builder = { ...active.builder, hostFingerprint: treeHash(incompatible, walk(incompatible)) };
  importHost(incompatible, builder);
  fs.writeFileSync(activeFile, JSON.stringify({ ...active, builder }));
  git(p.project, 'add', '-f', '.harness/active.json');
  git(p.project, 'commit', '-qm', 'fixture host without lane export');
  const before = originMain(p);
  const denied = newerCli(p)(['lane', 'land', '--as', COORD]);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /active release host does not support verified lane landing/);
  assert.equal(originMain(p), before);
  assert.deepEqual(receipts(p, 'DH-1', 'verify'), []);
});
