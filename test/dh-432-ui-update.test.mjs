// DH-432: the console observation is read-only and advisory. These fixtures use a fake foreground child and injected
// health answers; no Archon console is started and no operating-system service is touched.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { observeUi, readUiHealth, serve, uiLine } from '../src/archon.mjs';
import { readActive } from '../src/project.mjs';
import { toolPath } from '../src/tools.mjs';
import { formatUpgrade, updateReport, upgrade } from '../src/upgrade.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const PLATFORM = `${process.platform}-${process.arch}`;
const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (name) => path.join(repoRoot, 'components', name);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();

const archonTool = (version) => ({ version, bin: { [PLATFORM]: 'archon' } });
const uiFile = (project) => statePath(project, 'ui.json');

function project(name) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `dh432-${name}-`));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Enough of an installed release for activeFacts/serve: release.json carries the id and Archon pin, and the pinned
// binary exists in the test home so serve's install check passes.
function writeRelease(dir, id, pin) {
  const release = statePath(dir, 'releases', id);
  writeJson(path.join(release, 'release.json'), { id, tools: { archon: archonTool(pin) } });
  writeJson(statePath(dir, 'active.json'), { release: id, content: `${id}-content`, history: [] });
  writeFile(toolPath('archon', archonTool(pin)), 'fake archon');
}

function recordUi(dir, { pid = process.pid, port = 3090, release = 'fixture-1.0.0', pin = '0.13.2', legacy = false, address } = {}) {
  const record = legacy ? { pid, port } : {
    pid, port, project: fs.realpathSync(dir), host: os.hostname(), release, pin, address, startedAt: '2026-11-10T00:00:00.000Z',
  };
  writeJson(uiFile(dir), record);
  return record;
}

function fakeSpawn() {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 50000 + calls.length;
    calls.push({ cmd, args, opts, child });
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  return { calls, spawnImpl };
}

const settle = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); };

test('the health probe reads the version from /api/health and never invents one', async () => {
  const listening = (answer) => new Promise((resolve) => {
    const server = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer)); });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const versioned = await listening({ status: 'ok', version: '0.14.0' });
  const plain = await listening({ status: 'ok' });
  try {
    assert.deepEqual(await readUiHealth(versioned.address().port, { timeout: 10000 }), { version: '0.14.0' });
    assert.equal(await readUiHealth(plain.address().port, { timeout: 10000 }), null, 'a status-only answer is not a version observation');
    assert.equal(await readUiHealth(0), null);
  } finally {
    await new Promise((resolve) => versioned.close(resolve));
    await new Promise((resolve) => plain.close(resolve));
  }
});

test('observeUi reports unconfigured, and legacy metadata stays unknown even when health would answer', async () => {
  const dir = project('legacy');
  writeRelease(dir, 'shop-1.0.0', '0.13.2');
  let probed = 0;
  const health = async () => { probed += 1; return { version: '0.13.2' }; };
  const none = await observeUi(dir, { health });
  assert.equal(none.state, 'unconfigured');
  assert.equal(none.active, 'shop-1.0.0');
  assert.equal(none.pin, '0.13.2');
  assert.equal(none.advisory, true);
  assert.equal(none.owned, false);
  assert.equal(probed, 0);
  recordUi(dir, { legacy: true });
  const legacy = await observeUi(dir, { health });
  assert.equal(legacy.state, 'unknown');
  assert.equal(legacy.advisory, true);
  assert.equal(legacy.owned, false);
  assert.equal(legacy.observed, null, 'a health answer is not evidence of ownership for an incomplete record');
  assert.deepEqual(legacy.configured, { pid: process.pid, port: 3090 });
  assert.equal(probed, 0, 'a legacy endpoint is not probed as if it were this project console');
  assert.match(uiLine(legacy), /ui: unknown.*advisory/);
});

test('observeUi separates a current console, a stale console, a dead record and an unreadable health answer', async () => {
  const dir = project('states');
  writeRelease(dir, 'shop-1.0.0', '0.14.0');
  recordUi(dir, { pin: '0.14.0', release: 'shop-1.0.0' });
  const current = await observeUi(dir, { health: async () => ({ version: '0.14.0' }) });
  assert.equal(current.state, 'current');
  assert.equal(current.owned, true);
  assert.equal(current.advisory, false);
  assert.equal(current.restartRequired, false);
  assert.deepEqual(current.observed, { version: '0.14.0' });
  assert.match(current.detail, /matches pinned 0\.14\.0/);

  const stale = await observeUi(dir, { health: async () => ({ version: '0.13.2' }) });
  assert.equal(stale.state, 'restart-required');
  assert.equal(stale.restartRequired, true);
  assert.equal(stale.advisory, false);
  assert.match(stale.detail, /running Archon 0\.13\.2, pinned 0\.14\.0; restart required/);
  assert.match(uiLine(stale), /ui: restart-required \(pid .* port 3090\).*restart required/);

  // A live start record that expected the old pin is still not an observation of the running version.
  recordUi(dir, { pin: '0.13.2', release: 'shop-1.0.0' });
  const unconfirmed = await observeUi(dir, { health: async () => null });
  assert.equal(unconfirmed.state, 'unknown');
  assert.equal(unconfirmed.advisory, true);
  assert.equal(unconfirmed.restartRequired, false);
  assert.match(unconfirmed.detail, /started with Archon 0\.13\.2, pinned 0\.14\.0.*running version could not be observed; a restart may be required/);

  recordUi(dir, { pin: '0.14.0', release: 'shop-1.0.0' });
  let deadProbes = 0;
  const dead = await observeUi(dir, { health: async () => { deadProbes += 1; return { version: '0.14.0' }; } });
  assert.equal(dead.state, 'current');
  writeJson(uiFile(dir), { pid: 2147483647, port: 3090, project: fs.realpathSync(dir), host: os.hostname(), release: 'shop-1.0.0', pin: '0.14.0', startedAt: '2026-11-10T00:00:00.000Z' });
  const unavailable = await observeUi(dir, { health: async () => { deadProbes += 1; return { version: '0.14.0' }; } });
  assert.equal(unavailable.state, 'unavailable');
  assert.equal(unavailable.advisory, true);
  assert.equal(unavailable.owned, false);
  assert.equal(deadProbes, 1, 'a dead recorded pid is not probed again');

  recordUi(dir, { pin: '0.14.0', release: 'shop-1.0.0' });
  const unreadable = await observeUi(dir, { health: async () => null });
  assert.equal(unreadable.state, 'unknown');
  assert.equal(unreadable.advisory, true);
  assert.equal(unreadable.owned, true);
  assert.equal(unreadable.observed, null);
  assert.match(unreadable.detail, /version could not be observed/);
});

test('observeUi refuses ownership from a record for another host or project and never signals either process', async () => {
  const dir = project('foreign');
  writeRelease(dir, 'shop-1.0.0', '0.14.0');
  let probed = 0;
  const health = async () => { probed += 1; return { version: '0.13.2' }; };
  const otherHost = { pid: process.pid, port: 3090, project: fs.realpathSync(dir), host: 'another-machine', release: 'shop-1.0.0', pin: '0.13.2', startedAt: '2026-11-10T00:00:00.000Z' };
  writeJson(uiFile(dir), otherHost);
  const host = await observeUi(dir, { health });
  assert.equal(host.state, 'unknown');
  assert.equal(host.owned, false);
  assert.equal(probed, 0);
  const otherProject = { ...otherHost, host: os.hostname(), project: path.join(dir, 'somewhere-else') };
  writeJson(uiFile(dir), otherProject);
  const foreign = await observeUi(dir, { health });
  assert.equal(foreign.state, 'unknown');
  assert.equal(foreign.owned, false);
  assert.equal(probed, 0);
  assert.doesNotThrow(() => process.kill(process.pid, 0), 'observation does not terminate the recorded process');
});

test('observeUi leaves a live recorded console running while it reports it stale', async () => {
  const dir = project('live');
  writeRelease(dir, 'shop-1.0.0', '0.14.0');
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
  try {
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    recordUi(dir, { pid: child.pid, pin: '0.13.2', release: 'shop-1.0.0' });
    const ui = await observeUi(dir, { health: async () => ({ version: '0.13.2' }) });
    assert.equal(ui.state, 'restart-required');
    assert.equal(ui.owned, true);
    assert.doesNotThrow(() => process.kill(child.pid, 0), 'the console is still alive after observation');
  } finally {
    // This is test cleanup of the fixture this test started, not hb behaviour.
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
  }
});

test('a foreground hb ui start records identity, and a simulated restart selects the new active pin', async () => {
  const dir = project('serve');
  writeRelease(dir, 'shop-0.1.0', '0.13.2');
  const { calls, spawnImpl } = fakeSpawn();
  const first = serve(dir, 3099, { spawnImpl, env: {} });
  await settle();
  const record = readJson(uiFile(dir));
  assert.equal(record.pid, 50000);
  assert.equal(record.port, 3099);
  assert.equal(record.project, fs.realpathSync(dir));
  assert.equal(record.host, os.hostname());
  assert.equal(record.release, 'shop-0.1.0');
  assert.equal(record.pin, '0.13.2');
  assert.equal(record.address, '127.0.0.1');
  assert.match(record.startedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(calls[0].cmd, toolPath('archon', archonTool('0.13.2')));
  assert.deepEqual(calls[0].args, ['serve', '--port', '3099']);
  assert.equal(calls[0].opts.cwd, dir);
  assert.equal(calls[0].opts.windowsHide, true);
  calls[0].child.emit('close', 0);
  assert.equal(await first, 0);
  assert.equal(fs.existsSync(uiFile(dir)), false);

  writeRelease(dir, 'shop-0.2.0', '0.14.0');
  // A simulated foreground restart: a second start of the same fixture, not an operating-system reboot or a real
  // console. Its only job is to show which pinned binary and metadata a fresh start selects.
  const second = serve(dir, 3099, { spawnImpl, env: {} });
  await settle();
  const restarted = readJson(uiFile(dir));
  assert.equal(restarted.release, 'shop-0.2.0');
  assert.equal(restarted.pin, '0.14.0');
  assert.equal(calls[1].cmd, toolPath('archon', archonTool('0.14.0')));
  assert.equal(calls[1].opts.windowsHide, true);
  calls[1].child.emit('close', 1);
  assert.equal(await second, 1);
});

test('an up-to-date release with an older running console is restart-required, not a failed upgrade', async () => {
  const root = project('upgrade');
  const p = path.join(root, 'p');
  fs.mkdirSync(p);
  git(root, 'init', '-q', '--bare', '-b', 'main', path.join(root, 'remote.git'));
  git(p, 'init', '-q', '-b', 'main');
  git(p, 'config', 'user.name', 't');
  git(p, 'config', 'user.email', 't@t');
  git(p, 'remote', 'add', 'origin', path.join(root, 'remote.git'));
  writeFile(path.join(p, 'AGENTS.md'), 'user agents\n');
  writeJson(path.join(p, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: components('backlog') } },
    },
  });
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'user');
  const pass = () => ({ ok: true, results: [] });
  const first = await upgrade(p, { validate: pass });
  assert.equal(first.activated, true);
  const active = readActive(p);
  const releaseFile = statePath(p, 'releases', active.release, 'release.json');
  const release = readJson(releaseFile);
  release.tools = { archon: archonTool('0.14.0') };
  writeJson(releaseFile, release);
  recordUi(p, { release: active.release, pin: '0.13.2' });

  const result = await upgrade(p, { validate: () => { throw new Error('must not validate'); }, health: async () => ({ version: '0.13.2' }) });
  assert.equal(result.upToDate, true);
  assert.equal(result.active, active.release);
  assert.equal(result.pin, '0.14.0');
  assert.equal(result.ui.state, 'restart-required');
  assert.equal(result.ui.restartRequired, true);
  assert.equal(result.ui.advisory, false);
  assert.deepEqual(result.ui.observed, { version: '0.13.2' });
  assert.equal(result.failed, undefined, 'console state is advisory and does not fail an otherwise up-to-date upgrade');
  const text = formatUpgrade(result);
  assert.match(text, new RegExp(`active release: ${active.release}`));
  assert.match(text, /pinned Archon CLI: 0\.14\.0/);
  assert.match(text, /ui: restart-required .*running Archon 0\.13\.2, pinned 0\.14\.0; restart required/);
  assert.match(text, /nothing newer/);

  // DH-3137: a console that listens at another address of this computer is asked there.
  recordUi(p, { release: active.release, pin: '0.13.2', address: '127.0.0.2' });
  const elsewhere = await upgrade(p, { validate: () => { throw new Error('must not validate'); }, health: async (_port, { address } = {}) => (address === '127.0.0.2' ? { version: '0.13.2' } : null) });
  assert.match(formatUpgrade(elsewhere), /ui: restart-required .*running Archon 0\.13\.2, pinned 0\.14\.0; restart required/);
});

test('hb update JSON labels a different lock-only Archon pin planned, never activated or running', async () => {
  const dir = project('update');
  writeRelease(dir, 'shop-1.0.0', '0.13.2');
  const changes = ['~ archon 0.13.2 -> 0.14.0'];
  const report = await updateReport(dir, {
    lock: async () => ({ diff: changes, lock: { fingerprint: 'fp-1', components: { archon: { version: '0.14.0' } } } }),
    health: async () => ({ version: '0.13.2' }),
  });
  assert.equal(report.lockFingerprint, 'fp-1');
  assert.deepEqual(report.changes, changes);
  assert.equal(report.active, 'shop-1.0.0');
  assert.equal(report.pin, '0.13.2', 'the top-level pin is the active release pin');
  assert.deepEqual(report.planned, { status: 'planned', pin: '0.14.0', activated: false });
  assert.equal('running' in report.planned, false);
  assert.equal(report.ui.state, 'unconfigured');
  assert.equal('active' in report.planned, false, 'a lock candidate is not called an active release');

  const same = await updateReport(dir, {
    lock: async () => ({ diff: [], lock: { fingerprint: 'fp-2', components: { archon: { version: '0.13.2' } } } }),
  });
  assert.equal(same.planned, null, 'a candidate equal to the active pin is not planned as a new console');
});
