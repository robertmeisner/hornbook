import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { collectLeaks } from './process-leaks.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';

const wrapper = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run-suite.mjs');
function fixture(mode) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'leak-'));
  fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'child.cjs'), ['busy', 'shellbusy'].includes(mode)
    ? "require('fs').writeFileSync(process.argv[2], String(process.pid)); const end = performance.now() + 10000; while (performance.now() < end) {}"
    : "require('fs').writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 10000)");
  fs.writeFileSync(path.join(dir, 'launcher.cjs'),
    "const path = require('path'); const cp = require('child_process'); cp.spawn(process.execPath, [path.join(process.cwd(), 'child.cjs'), path.join(process.cwd(), 'ready')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();");
  fs.writeFileSync(path.join(dir, 'owned.sh'), 'sleep 10\n');
  fs.writeFileSync(path.join(dir, 'owned.cmd'), '@ping -n 10 127.0.0.1 >nul\r\n');
  const body = mode === 'clean' ? '' : `
  if (${mode === 'nonnode'}) {
    const command = process.platform === 'win32' ? 'cmd.exe' : 'sh';
    const script = path.join(process.cwd(), process.platform === 'win32' ? 'owned.cmd' : 'owned.sh');
    const args = process.platform === 'win32' ? ['/d', '/c', script] : [script];
    const c = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    fs.writeFileSync(path.join(process.cwd(), 'ready'), String(c.pid));
    c.unref();
  } else {
    const ready = path.join(process.cwd(), 'ready');
    const program = path.join(process.cwd(), 'child.cjs');
    if (${['shell', 'shellbusy'].includes(mode)}) {
      const launcher = path.join(process.cwd(), 'launcher.cjs');
      const result = spawnSync([process.execPath, launcher].map(x => JSON.stringify(x)).join(' '), { shell: true, stdio: 'ignore', windowsHide: true });
      if (result.status !== 0) throw Error('launcher failed');
    } else {
      const c = spawn(process.execPath, [program, ready], { detached: true, stdio: 'ignore', windowsHide: true });
      c.unref();
    }
    await new Promise((resolve, reject) => {
      const end = performance.now() + 10000;
      const poll = () => fs.existsSync(ready) ? resolve() : performance.now() > end ? reject(Error('child not ready')) : setImmediate(poll);
      poll();
    });
  }`;
  fs.writeFileSync(path.join(dir, 'test', 'owned.test.mjs'), `import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
test('fixture', async () => { ${body} });
`);
  return dir;
}
for (const mode of ['clean', 'direct', 'shell', 'busy', 'shellbusy', 'nonnode']) {
  test('suite reports ' + mode + ' descendants', async () => {
    const dir = fixture(mode);
    const env = { ...process.env, HB_TEST_TMP: path.join(dir, 'tmp') };
    delete env.NODE_OPTIONS;
    delete env.NODE_TEST_CONTEXT;
    delete env.HB_TEST_PROCESS_REGISTRY;
    delete env.HB_TEST_PROCESS_OWNER;
    let run;
    let endedAtReturn = false;
    try {
      run = spawnSync(process.execPath, [wrapper], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      if (mode !== 'clean' && fs.existsSync(path.join(dir, 'ready'))) {
        const pid = Number(fs.readFileSync(path.join(dir, 'ready'), 'utf8'));
        try { process.kill(pid, 0); } catch (error) { endedAtReturn = error.code === 'ESRCH'; }
      }
    } finally {
      // On a wrapper failure, authenticate and stop any responsive processes from this fixture only.
      const tmp = path.join(dir, 'tmp');
      if (fs.existsSync(tmp)) {
        for (const name of fs.readdirSync(tmp).filter((n) => n.startsWith('run-'))) {
          const registry = path.join(tmp, name, 'processes');
          if (fs.existsSync(registry)) await collectLeaks(registry);
        }
      }
      const ready = path.join(dir, 'ready');
      if (fs.existsSync(ready)) {
        const pid = Number(fs.readFileSync(ready, 'utf8'));
        let line;
        try {
          line = process.platform === 'win32'
            ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8', windowsHide: true }).stdout
            : fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        } catch { /* already gone */ }
        // The unique fixture directory identifies even a busy or non-Node child after wrapper failure.
        if (line?.includes(dir)) await endTree(pid, { graceMs: 0 });
      }
    }
    assert.ifError(run.error);
    assert.equal(run.status, mode === 'clean' ? 0 : 1, run.stdout + run.stderr);
    if (mode !== 'clean') assert.match(run.stdout + run.stderr, /leaked (?:Node |child )process from .*owned\.test\.mjs/);
    if (mode !== 'clean') assert.equal(endedAtReturn, true, 'guard must end the child before returning, before fixture cleanup');
  });
}
