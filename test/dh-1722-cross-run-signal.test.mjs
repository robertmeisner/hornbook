// DH-1722 (issue #179): two runs that share one engine home, launched the way hb run --detach and the pump launch them,
// end on their own terms: the short run completing and its supervisor recording it sends no SIGTERM to the long run.
// Green-only by the coordinator's decision: no sender was reproduced (docs/investigations/dh-1722-cross-run-sigterm.md).
// Uses the pinned cached Archon, bash-only nodes and the test's own ARCHON_HOME (temp-root), which is removed at exit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { thawWorkflowSources } from './archon-fixtures.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { launchDetached } from '../src/detach.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { sha256, storeDir } from '../src/util.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const plat = `${process.platform}-${process.arch}`;
const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'hornbook.lock.json'), 'utf8')).components.archon;
const archon = process.env.HB_TEST_REAL_ARCHON ?? path.join(storeDir({ HB_HOME: process.env.HB_TEST_REAL_HOME }), 'tools/archon', pin.version, pin.assets[plat]?.name ?? '');
const python = spawnSync('python3', ['--version'], { windowsHide: true }).status === 0;
const skip = process.platform === 'win32' ? 'POSIX signals only'
  : !fs.existsSync(archon) ? `the pinned Archon ${pin.version} is not cached at ${archon}`
    : !python && 'python3 is not installed';

// The long run's node: SIGTERM is blocked before it waits, so one sent to its group is taken, not lost, and the sender's
// pid and command line are written. It ends when the release file appears.
const PROBE = `import os, signal, sys
out, release = sys.argv[1], sys.argv[2]
# macOS has no sigtimedwait. Install the handler before publishing readiness.
if not hasattr(signal, 'sigtimedwait'):
    import threading
    received = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: received.set())
    open(out + '.ready', 'w').write(str(os.getpid()))
    while not received.wait(0.2):
        if os.path.exists(release):
            open(out, 'w').write('no signal'); sys.exit(0)
    open(out, 'w').write('SIGTERM'); sys.exit(143)
signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
open(out + '.ready', 'w').write(str(os.getpid()))
while True:
    info = signal.sigtimedwait({signal.SIGTERM}, 0.2)
    if info:
        try: cmd = open(f'/proc/{info.si_pid}/cmdline', 'rb').read().replace(b'\\0', b' ').decode()
        except Exception as e: cmd = repr(e)
        open(out, 'w').write(f'SIGTERM from pid {info.si_pid}: {cmd}'); sys.exit(143)
    if os.path.exists(release):
        open(out, 'w').write('no signal'); sys.exit(0)
`;

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// Waits on a ready file or a process exit, failing at the deadline with what it waited for.
async function until(what, done, ms = 180000) {
  const end = performance.now() + ms;
  while (!done()) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('DH-1722: the end of one run in a shared engine home sends no SIGTERM to another running run', { skip, timeout: 240000 }, async () => {
  const home = path.join(TEST_TMP, 'hb-home');
  const p = path.join(TEST_TMP, 'project');
  const out = path.join(TEST_TMP, 'long.out');
  const release = path.join(TEST_TMP, 'release');
  fs.writeFileSync(path.join(TEST_TMP, 'probe.py'), PROBE);
  // A link, not a copy: the engine is large and read-only.
  const bin = path.join(storeDir({ HB_HOME: home }), 'tools/archon', pin.version, path.basename(archon));
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.symlinkSync(archon, bin);

  const relDir = path.join(p, '.harness/releases/test');
  fs.mkdirSync(relDir, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
  const texts = {
    'hornbook-selftest': `name: hornbook-selftest\ndescription: long probe\nnodes:\n  - id: x # hb:gate\n    bash: "python3 ${path.join(TEST_TMP, 'probe.py')} ${out} ${release}"\n    timeout: 600000\n`,
    'hornbook-groom': 'name: hornbook-groom\ndescription: short\nnodes:\n  - id: x # hb:gate\n    bash: "echo short done"\n',
  };
  const facts = writeWorkflows(relDir, { 'hornbook-selftest': ['x'], 'hornbook-groom': ['x'] }, texts);
  installWorkflows(p, relDir);
  const tools = { archon: { version: pin.version, bin: { [plat]: path.basename(archon) }, assets: { [plat]: { name: path.basename(archon), sha256: sha256(fs.readFileSync(archon)) } } } };
  const lockFingerprint = writeLock(relDir, tools);
  const content = releaseContent(relDir);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} }));
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools }));
  spawnSync('git', ['add', '-f', '-A'], { cwd: p, windowsHide: true });
  spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'release'], { cwd: p, windowsHide: true });
  importHost(ROOT, builder, { HB_HOME: home });
  const before = process.env.HB_HOME;
  process.env.HB_HOME = home;
  const supervisors = [];
  try {
    const start = async (workflow, message) => {
      const r = await launchDetached(p, workflow, message, { actor: 'claude:dh1722' });
      if (r.supervisorPid) supervisors.push(r.supervisorPid);
      assert.ok(r.started?.run, `${message} run started: ${JSON.stringify(r)}`);
      return r;
    };
    const long = await start('hornbook-selftest', 'long');
    await until('the long run probe to be ready', () => fs.existsSync(`${out}.ready`));
    const short = await start('hornbook-groom', 'short');
    // The short run ends and its supervisor records it (checkRun) while the long run still waits.
    await until('the short run supervisor to exit', () => !alive(short.supervisorPid));
    const early = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : 'no signal yet';
    fs.writeFileSync(release, '');
    await until('the long run supervisor to exit', () => !alive(long.supervisorPid));

    const get = (run) => {
      const r = spawnSync(bin, ['workflow', 'get', run, '--json'], { cwd: p, env: { ...process.env, ARCHON_HOME: engineHome(pin.version) }, encoding: 'utf8', windowsHide: true });
      try { return JSON.parse(r.stdout).status; } catch { throw new Error(`workflow get ${run}: status ${r.status}\n${r.stdout}\n${r.stderr}`); }
    };
    assert.equal(early, 'no signal yet', 'the long run received a SIGTERM while the short run ended');
    assert.equal(get(short.started.run), 'completed');
    assert.equal(fs.readFileSync(out, 'utf8'), 'no signal', 'the long run probe saw no SIGTERM');
    assert.equal(get(long.started.run), 'completed', 'the long run ended on its own terms');
  } finally {
    if (before === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = before;
    fs.writeFileSync(release, '');
    // Every supervisor this test started has ended (DoD 5); nothing it did not start is touched.
    await until('every started supervisor to exit', () => supervisors.every((pid) => !alive(pid)), 60000).catch(() => {});
    thawWorkflowSources(process.env.ARCHON_HOME);
    assert.deepEqual(supervisors.filter(alive), [], 'every started supervisor ended');
  }
});
