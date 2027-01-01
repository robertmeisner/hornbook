import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import * as runner from '../src/release.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const actor = 'codex:release-test';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data));

function stopped(pid) {
  try {
    process.kill(pid, 0);
    return process.platform === 'linux' && /^[ZX]/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]);
  } catch (e) {
    if (['ESRCH', 'ENOENT'].includes(e.code)) return true;
    throw e;
  }
}

async function confirmExit(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  for (let n = 0; n < 500 && !stopped(pid); n++) await delay(20);
  assert.ok(stopped(pid), 'finite helper still running');
}

for (const stage of ['checks', 'after', 'success-after', 'failed-shell', 'drained-shell', 'unresolved-shell', 'unresolved', 'unresolved-after']) test(`${stage}: release accounts for the descendant before cleanup`, async t => {
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-release-tree-'));
  const p = path.join(tmp, 'work'), bare = path.join(tmp, 'origin.git');
  const ready = path.join(tmp, 'ready'), helper = path.join(tmp, 'helper.mjs'), token = randomUUID();
  const active = path.join(p, '.hornbook/active.json'), manifest = path.join(p, 'hornbook.json');
  const success = stage === 'success-after';
  const failedShell = stage.endsWith('-shell');
  const restore = stage === 'checks' || stage === 'drained-shell';
  const injected = stage.startsWith('unresolved');
  const after = stage.endsWith('after');
  t.after(async () => {
    // Only the helper with this private stop file responds. Never signal a recorded PID.
    fs.writeFileSync(ready + '.stop', '');
    if (fs.existsSync(ready)) await confirmExit(read(ready).pid);
    removeFolder(tmp);
  });
  fs.writeFileSync(helper, `import fs from 'node:fs';
import { fork } from 'node:child_process';
const [ready, token, mode] = process.argv.slice(2);
if (mode === 'success-after') {
  const worker = fork(process.argv[1], [ready, token, 'detached'], {
    windowsHide: true, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  worker.once('message', () => process.exit(0));
} else if (mode === 'probe') {
  fs.writeFileSync(ready + '.request', token);
} else if (mode === 'failed-shell' || mode === 'drained-shell') {
  // Avoid libuv's Windows parent-lifetime job. The release job still contains the worker.
  const detached = process.platform === 'win32' && mode === 'failed-shell';
  const worker = fork(process.argv[1], [ready, token, 'worker'], { windowsHide: true, detached });
  worker.once('message', () => {
    if (mode === 'failed-shell') process.exit(7);
    worker.once('exit', code => process.exit(code === 0 ? 7 : 8));
    worker.send('finish');
  });
} else {
  setTimeout(() => { fs.writeFileSync(ready + '.expired', ''); process.exit(2); }, 8000);
  setInterval(() => {
    if (fs.existsSync(ready + '.stop')) process.exit(3);
    if (mode === 'detached' && fs.existsSync(ready + '.request')) {
      fs.copyFileSync(ready, ready + '.reply');
      process.exit(0);
    }
  }, 20);
  console.log('helper started');
  fs.writeFileSync(ready, JSON.stringify({ token, pid: process.pid }));
  process.once('message', msg => { if (msg === 'finish') process.exit(0); });
  process.send?.('ready');
}
`);
  const base = `node "${helper}" "${ready}" ${token}`;
  const command = `${base}${failedShell || success ? ' ' + stage : ''}`;
  fs.mkdirSync(path.dirname(active), { recursive: true });
  write(active, { release: 'tree-1.0.0' });
  write(manifest, { name: 'tree', version: '1.0.0', components: {}, checkLimitSeconds: failedShell || success ? 5 : 1,
    integration: { allow: [{ target: 'main', actors: [actor] }] },
    release: after ? { after: [command, success ? base + ' probe' : 'node -e "process.exit(4)"'] } : { checks: { slow: command } } });
  git(p, 'init', '-q', '-b', 'main');
  for (const [k, v] of Object.entries({ 'maintenance.auto': 'false', 'gc.auto': '0', 'user.name': 'test', 'user.email': 'test@invalid' })) git(p, 'config', k, v);
  git(p, 'add', '.');
  git(p, 'commit', '-qm', 'initial');
  git(tmp, 'clone', '-q', '--bare', p, bare);
  git(p, 'remote', 'add', 'origin', bare);
  const initial = git(p, 'rev-parse', 'HEAD');
  let rollback = 0, goneAtRollback;
  const io = {
    integration: () => 'main',
    upgrade() {
      write(active, { release: 'tree-1.0.1' });
      write(manifest, { ...read(manifest), version: '1.0.1' });
      return { activated: true, release: 'tree-1.0.1', setup: {} };
    },
    rollback() {
      rollback++;
      goneAtRollback = !injected && stopped(read(ready).pid);
    },
  };
  if (injected) io[after ? 'command' : 'check'] = (cmd, { cwd, seconds }) => {
    assert.equal(cmd, command);
    assert.equal(cwd, p);
    assert.equal(seconds, failedShell ? 5 : 1);
    // The supervisor returned successfully at the stop bound, but the job was still occupied.
    return runner.jobResult(failedShell ? '7:unresolved' : 'unresolved', { ok: true, status: 0, stdout: 'root exited, descendant alive', stderr: '' });
  };
  const steps = await runner.release(p, { actor, io });
  const report = runner.formatRelease(steps);
  if (success) {
    assert.deepEqual(steps.filter(s => s.step === 'after').map(s => s.status), ['ok', 'ok'], report);
    const identity = read(ready);
    assert.equal(identity.token, token);
    await confirmExit(identity.pid);
    assert.ok(fs.existsSync(ready + '.reply'), 'worker did not survive until the next command');
    assert.deepEqual(read(ready + '.reply'), identity);
    t.diagnostic(`detached worker ${identity.pid} answered the next command and exited`);
    return;
  }
  assert.match(report, failedShell ? /exited 7 after/ : /ran past its limit of 1 s/);
  if (!injected) {
    assert.ok(fs.existsSync(ready), 'missing startup handshake');
    const identity = read(ready);
    assert.equal(identity.token, token);
    assert.ok(Number.isSafeInteger(identity.pid) && identity.pid > 0);
    const gone = stopped(identity.pid);
    t.diagnostic(`${stage} helper ${identity.pid} matched token, stopped at rollback: ${goneAtRollback ?? 'blocked or after push'}, stopped before fallback: ${gone}`);
    if (stage === 'failed-shell') assert.match(report, /shutdown unresolved[\s\S]*rollback blocked/);
    else assert.ok(gone, 'identified helper survived command cleanup');
    assert.ok(!fs.existsSync(ready + '.expired'), 'helper reached self-exit');
    assert.match(report, /helper started/);
  }
  assert.equal(rollback, restore ? 1 : 0, report);
  if (restore) {
    assert.equal(goneAtRollback, true);
    assert.match(report, /rollback: ok/);
    assert.doesNotMatch(report, /shutdown unresolved/);
  }
  if (injected) assert.match(report, /shutdown unresolved[\s\S]*root exited, descendant alive/);
  if (injected && !after) assert.match(report, /shutdown unresolved[\s\S]*rollback.*blocked[\s\S]*after.*shutdown.*hb rollback --to tree-1\.0\.0/i);
  const head = git(p, 'rev-parse', 'HEAD');
  if (after) {
    assert.notEqual(head, initial);
    assert.match(report, /not run: node -e .*no claimed task branch was refreshed; the pushed release stays/);
  } else assert.equal(head, initial);
  assert.equal(git(bare, 'rev-parse', 'main'), head);
  const version = restore ? '1.0.0' : '1.0.1';
  assert.equal(read(active).release, 'tree-' + version);
  assert.equal(read(manifest).version, version);
});

test('an occupied Windows job preserves the failed exit and prevents rollback', () => {
  const result = runner.jobResult('7:unresolved', { ok: true, status: 0, stdout: '', stderr: 'failed' });
  assert.deepEqual(result, { ok: false, exitCode: 7, timedOut: false, shutdownUnresolved: true, output: 'failed' });
});
