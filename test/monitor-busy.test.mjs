// DH-2231: a monitor that holds its socket but is busy (its run reads are synchronous) is told from one that is gone.
// Stand-in listeners answer as the real monitor's socket does (allowHalfOpen, as monitorLock), so no monitor process runs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { brief, briefMonitor, briefText } from '../src/brief.mjs';
import { askMonitor, monitorAddress, monitorStatus, monitorStatusText, startMonitor, stopMonitor } from '../src/pump-monitor.mjs';
import { monitorDir, monitorPath } from '../src/pump-status.mjs';
import { fixtures } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';

const NOW = '2000-01-01T00:00:00.000Z';
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };

// Runs fn while a stand-in listener on project's monitor socket hands each accepted socket to onConnection. Accepted
// sockets are destroyed before the listener closes, since a silent half-open socket would hold server.close.
async function standIn(project, onConnection, fn) {
  const sockets = new Set();
  const server = net.createServer({ allowHalfOpen: true }, (s) => {
    sockets.add(s);
    s.on('error', () => {});
    s.on('close', () => sockets.delete(s));
    onConnection(s, server);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(monitorAddress(project, { bind: true }), resolve); });
  try { return await fn(); } finally {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => (server.listening ? server.close(resolve) : resolve()));
  }
}

const key = 'a'.repeat(64);
const withKey = (project) => fs.writeFileSync(path.join(monitorDir(project), 'monitor.key'), key);

test('empty status probe lets a PID-only listener close without reading', async () => {
  const { project } = fixtures.tasks(0);
  let peer, timedOut = false;
  const server = net.createServer((socket) => {
    peer = socket;
    socket.on('error', () => {});
    socket.setTimeout(2000, () => { timedOut = true; socket.destroy(); });
    socket.end('4242\n');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(monitorAddress(project, { bind: true }), resolve);
  });
  try {
    assert.deepEqual(await askMonitor(project), { pid: 4242, reply: '' });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(peer.bytesRead, 0);
  assert.equal(timedOut, false);
});

if (process.platform !== 'win32') test('legacy POSIX monitor waits for EOF before deciding', async () => {
  const { project } = fixtures.tasks(0);
  withKey(project);
  const result = await standIn(project, (s, server) => {
    let request = '';
    s.write('4242\n');
    s.on('data', (chunk) => { request += chunk; });
    s.on('end', () => {
      if (!request) return s.end();
      if (request.trim() !== `stop ${key}`) return s.end('refused\n');
      s.end('stopping\n');
      server.close();
    });
  }, () => stopMonitor(project, { answerMs: 1000 }));
  assert.deepEqual(result, { code: 0, line: 'monitor stopped (process 4242)' });
});

test('PID first: closing the client before the reply loses the stop decision', async (t) => {
  const { project } = fixtures.tasks(0);
  const request = 'stop ' + key;
  const socketOptions = { platform: 'win32' };
  const pipe = monitorAddress(project, socketOptions);
  const connect = net.createConnection;
  let client;
  t.mock.method(net, 'createConnection', (address) => {
    assert.equal(address, pipe);
    client = connect(monitorAddress(project));
    return client;
  });
  await standIn(project, (s) => {
    s.write('4242\n');
    let data = '';
    s.on('data', (chunk) => {
      data += chunk;
      if (client.writableEnded) return s.destroy();
      if (data.endsWith('\n')) s.end(data === request + '\n' ? 'stopping\n' : 'refused\n');
    });
    // Model a pipe that cannot send the decision after client shutdown.
    s.on('end', () => s.destroy());
  }, async () => {
    assert.deepEqual(await askMonitor(project, { socketOptions, request: 'stop ' + 'b'.repeat(64) }), { pid: 4242, reply: 'refused' });
    assert.deepEqual(await askMonitor(project, { socketOptions, request }), { pid: 4242, reply: 'stopping' });
  });
});

test('Windows status keeps an empty pipe open through the complete PID line', async (t) => {
  const { project } = fixtures.tasks(0);
  const socketOptions = { platform: 'win32' };
  const connect = net.createConnection;
  let peer, suffix = '42\n';
  t.mock.method(net, 'createConnection', (address) => {
    assert.equal(address, monitorAddress(project, socketOptions));
    const client = connect(monitorAddress(project));
    client.once('data', () => {
      // A Windows pipe cannot deliver the rest after the client ends its write side.
      if (client.writableEnded) return peer.destroy();
      assert.equal(client.bytesWritten, 0);
      if (suffix === '') peer.end();
      else peer.write(suffix);
    });
    return client;
  });
  await standIn(project, (socket) => {
    peer = socket;
    socket.write('42');
  }, async () => {
    assert.deepEqual(await askMonitor(project, { socketOptions }), { pid: 4242, reply: '' });
    for (suffix of ['x\n', '']) {
      assert.deepEqual(await askMonitor(project, { socketOptions }), { error: 'no answer' });
    }
  });
});

test('late answer: a monitor that sends its pid 2500 ms after the first connection is stopped on the first try', async () => {
  const { project } = fixtures.tasks(0);
  withKey(project);
  let first = true;
  const result = await standIn(project, (s, server) => {
    if (first) {
      first = false;
      s.resume();
      const timer = setTimeout(() => s.end('4242\n'), 2500);
      s.on('close', () => clearTimeout(timer));
      return;
    }
    // The stop request: answer as the monitor does, then stop listening.
    let request = '';
    s.write('4242\n');
    s.on('data', (d) => {
      request += d;
      if (!request.endsWith('\n')) return;
      if (request !== `stop ${key}\n`) return s.end('refused\n');
      s.end('stopping\n');
      server.close();
    });
  }, () => stopMonitor(project));
  assert.deepEqual(result, { code: 0, line: 'monitor stopped (process 4242)' });
});

test('silent: a monitor that accepts and never answers within answerMs is named and nothing is stopped', async () => {
  const { project } = fixtures.tasks(0);
  withKey(project);
  const result = await standIn(project, () => {}, () => stopMonitor(project, { answerMs: 300 }));
  assert.deepEqual(result, { code: 1, line: 'the monitor holds its socket but did not answer within 0.3 seconds; nothing was stopped' });
});

// DH-2675: a connection that neither opens nor fails, as a busy holder's full Windows pipe leaves it.
test('a monitor that takes no more questions on Windows is busy', async (t) => {
  const { project } = fixtures.tasks(0);
  const ask = (platform) => askMonitor(project, { timeoutMs: 50, socketOptions: { platform } });
  assert.equal(await askMonitor(project, { socketOptions: { platform: 'win32' } }), null, 'without a pipe no monitor runs');
  t.mock.method(net, 'createConnection', () => new net.Socket());
  assert.deepEqual(await ask('win32'), { busy: true, error: 'no answer within 50 ms' });
  assert.deepEqual(await ask('linux'), { error: 'no answer within 50 ms' });
});

test('busy: status and the brief call a silent monitor busy, and a start starts none', async () => {
  const { project } = fixtures.tasks(0);
  await standIn(project, () => {}, async () => {
    const status = await monitorStatus(project, { io: { readStatus: () => null, probe: async () => null, readInFlight: () => ({ runs: [], unavailable: {} }) } });
    assert.deepEqual(status.monitor, { state: 'busy', reason: 'no answer within 2000 ms' });
    assert.ok(monitorStatusText(status).split('\n').includes('monitor: busy (no answer within 2000 ms)'), monitorStatusText(status));
    const monitor = await briefMonitor(project, { archon });
    const text = briefText(brief(project, { fetch: false, now: NOW, archon, monitor }), NOW);
    assert.ok(text.split('\n').includes('monitor: busy (no answer within 2000 ms)'), text);
    // Last, so on unchanged code the assertions above fail before a real start is tried.
    assert.deepEqual(await startMonitor(project, { actor: 'claude:test' }), { code: 0, line: 'monitor already running (busy: no answer within 2000 ms)' });
    assert.equal(fs.existsSync(path.join(monitorPath(project), 'monitor.log')), false);
  });
});
