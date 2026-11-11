// Cooperative Node-process leak detection; children clearing NODE_OPTIONS are outside this guard.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
const registry = process.env.HB_TEST_PROCESS_REGISTRY;
if (!isMainThread && workerData?.leakGuard) {
  // The control endpoint stays responsive even when the owned process's main event loop is blocked.
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    socket.once('data', (data) => {
      if (data.trim() !== workerData.nonce) return socket.destroy();
      socket.end('owned\n', () => process.kill(process.pid, 'SIGKILL'));
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  parentPort.postMessage(server.address().port);
} else if (registry) {
  if (process.argv[1]?.endsWith('.test.mjs')) {
    process.env.HB_TEST_PROCESS_OWNER = path.resolve(process.argv[1]);
    const children = new Set();
    const track = (child) => {
      if (child && typeof child.once === 'function') {
        children.add(child);
        child.once('exit', () => children.delete(child));
        child.once('error', () => children.delete(child));
      }
      return child;
    };
    const originalSpawn = cp.spawn;
    cp.spawn = function spawn(command, args, options) {
      return track(originalSpawn.call(this, command, args, options));
    };
    const originalExec = cp.exec;
    cp.exec = function exec(command, options, callback) {
      return track(originalExec.call(this, command, options, callback));
    };
    const originalExecFile = cp.execFile;
    cp.execFile = function execFile(file, args, options, callback) {
      return track(originalExecFile.call(this, file, args, options, callback));
    };
    const originalFork = cp.fork;
    cp.fork = function fork(modulePath, args, options) {
      return track(originalFork.call(this, modulePath, args, options));
    };
    syncBuiltinESMExports();
    const { after } = await import('node:test');
    after(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      const leaked = [...children].filter((child) => child.pid && child.exitCode === null && child.signalCode === null);
      if (!leaked.length) return;
      await Promise.all(leaked.map(async (child) => {
        const exited = new Promise((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve();
          child.once('exit', resolve);
        });
        await endTree(child, { graceMs: 0 });
        let timer;
        await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, 30000); })]);
        clearTimeout(timer);
      }));
      throw new Error('leaked child process from ' + process.env.HB_TEST_PROCESS_OWNER + ' (pid ' + leaked.map((c) => c.pid).join(', ') + ')');
    });
  }
  const owner = process.env.HB_TEST_PROCESS_OWNER;
  if (owner) {
    const nonce = randomBytes(24).toString('hex');
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { leakGuard: true, nonce }, execArgv: [], env: { NODE_OPTIONS: '' },
    });
    const port = await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error('leak guard stopped before registration: ' + code)));
    });
    worker.unref();
    const file = path.join(registry, process.pid + '-' + nonce + '.json');
    fs.writeFileSync(file, JSON.stringify({ owner, pid: process.pid, nonce, port }));
    process.once('exit', () => { try { fs.unlinkSync(file); } catch {} });
  }
}
// An authenticated process ends itself, so a reused PID is never signalled by the supervisor.
export async function collectLeaks(dir) {
  const entries = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  const results = await Promise.all(entries.map(async (file) => {
    let entry;
    try { entry = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { return null; }
    return await new Promise((resolve) => {
      let reply = '';
      const socket = net.connect({ host: '127.0.0.1', port: entry.port });
      const timer = setTimeout(() => { socket.destroy(); resolve(null); }, 10000);
      socket.setEncoding('utf8');
      socket.once('connect', () => socket.write(entry.nonce + '\n'));
      socket.on('data', (data) => { reply += data; });
      socket.once('close', () => { clearTimeout(timer); resolve(reply.trim() === 'owned' ? entry : null); });
      socket.once('error', () => {});
    });
  }));
  await Promise.all(results.map(async (entry) => {
    if (!entry) return;
    const deadline = performance.now() + 30000;
    while (performance.now() < deadline) {
      try { process.kill(entry.pid, 0); } catch (error) {
        if (error.code === 'ESRCH') { entry.stopped = true; return; }
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    entry.stopped = false;
  }));
  return entries.flatMap((file, i) => {
    if (results[i]) return [results[i]];
    try {
      const entry = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      process.kill(entry.pid, 0);
      return [{ ...entry, stopped: false }];
    } catch (error) {
      if (error.code === 'EPERM') return [{ owner: file, pid: '?', stopped: false }];
      return [];
    }
  });
}
