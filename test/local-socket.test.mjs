import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { localSocket } from '../src/local-socket.mjs';
import { pumpLock } from '../src/pump.mjs';
import { askMonitor, monitorAddress, monitorLock, probePump } from '../src/pump-monitor.mjs';
import { pumpLockAddress } from '../src/pump-status.mjs';
import { listenOn } from './socket-address.mjs';
import { TEST_TMP } from './temp-root.mjs';

fs.mkdirSync(path.join(TEST_TMP, '.git'));
const unix = { skip: process.platform === 'win32' };
const token = 'a'.repeat(24);

test('Darwin measures the monitor separately when the pump still fits', unix, (t) => {
  const platform = process.platform;
  t.after(() => Object.defineProperty(process, 'platform', { value: platform }));
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  let tmp = '/' + 'x'.repeat(61);
  t.mock.method(os, 'tmpdir', () => tmp);
  assert.equal(Buffer.byteLength(monitorAddress(TEST_TMP)), 103);
  tmp += 'x';
  assert.equal(Buffer.byteLength(pumpLockAddress(TEST_TMP)), 101);
  const bytes = Buffer.byteLength(monitorAddress(TEST_TMP, { root: fixture(t, tmp).root }));
  assert.ok(bytes <= 103, `monitor address is ${bytes} bytes, maximum 103`);
});

test('short paths, pipes and abstract names keep their exact spelling', () => {
  for (const name of [token, `pump-${token}`, `monitor-${token}`]) {
    assert.equal(localSocket(name, { platform: 'darwin', tmp: '/tmp' }), path.join('/tmp', `hb-${name}.sock`));
    assert.equal(localSocket(name, { platform: 'win32' }), `\\\\.\\pipe\\hb-${name}`);
    assert.equal(localSocket(name, { platform: 'linux' }), `\0hb-${name}`);
  }
});

// Relative roots keep real Unix sockets short even under a long test scratch path.
function fixture(t, tmp) {
  const cwd = process.cwd();
  process.chdir(TEST_TMP);
  t.after(() => process.chdir(cwd));
  return { platform: 'darwin', tmp, root: fs.mkdtempSync('s-') };
}

for (const tmp of ['/' + 'x'.repeat(90), '/' + '界'.repeat(25)]) {
  test(`cold start and exclusive ownership with a ${Buffer.byteLength(tmp)}-byte temporary directory`, unix, async (t) => {
    const socketOptions = fixture(t, tmp);
    const { root } = socketOptions;
    assert.equal(await askMonitor(TEST_TMP, { socketOptions }), null);
    assert.equal(await probePump(TEST_TMP, { socketOptions }), null);
    assert.equal(localSocket(token, { ...socketOptions, probe: true }), null);
    assert.deepEqual(fs.readdirSync(root), []);

    const release = await monitorLock(TEST_TMP, 'b'.repeat(64), assert.fail, socketOptions);
    try {
      assert.equal((await askMonitor(TEST_TMP, { socketOptions })).pid, process.pid);
      const addresses = [monitorAddress(TEST_TMP, socketOptions), pumpLockAddress(TEST_TMP, socketOptions), localSocket(token, socketOptions)];
      assert.equal(new Set(addresses).size, 3);
      for (const at of addresses) {
        const before = Buffer.byteLength(path.join(tmp, path.basename(at)));
        const after = Buffer.byteLength(at);
        t.diagnostic(`${before} -> ${after} bytes`);
        assert.ok(before > 103 && after <= 103);
      }
      const linked = path.join(TEST_TMP, 'linked');
      fs.mkdirSync(linked, { recursive: true });
      fs.writeFileSync(path.join(linked, '.git'), 'gitdir: ../.git\n');
      const unlock = await pumpLock(TEST_TMP, socketOptions);
      try {
        await assert.rejects(pumpLock(linked, socketOptions), /a pump is already running/);
        const server = await listenOn(net.createServer(socket => socket.end('ready')), localSocket(token, { ...socketOptions, bind: true }));
        try {
          const client = net.createConnection(localSocket(token, { ...socketOptions, probe: true }));
          assert.equal(String((await once(client, 'data'))[0]), 'ready');
        } finally { await new Promise(resolve => server.close(resolve)); }
        assert.deepEqual(await probePump(linked, { socketOptions }), { pid: process.pid });
      } finally { await unlock(); }
      await (await pumpLock(linked, socketOptions))();
    } finally { await release(); }
  });
}

test('overflow preserves the final token digit and separates users', () => {
  const options = { platform: 'darwin', tmp: '/'.padEnd(100, 'x'), uid: 501, root: TEST_TMP };
  const at = localSocket(token, options);
  assert.notEqual(at, localSocket(token.slice(1) + 'b', options));
  assert.notEqual(at, localSocket(token, { ...options, uid: 502 }));
});

test('unsafe fallback directories refuse both bind and probe', unix, (t) => {
  const options = fixture(t, '/'.padEnd(100, 'x'));
  for (const kind of ['symlink', 'foreign', 'shared', 'file']) {
    const uid = process.getuid() + Number(kind === 'foreign');
    const root = path.join(options.root, kind);
    fs.mkdirSync(root);
    const dir = path.join(root, `hb-${uid}`);
    if (kind === 'symlink') fs.symlinkSync('.', dir);
    else if (kind === 'file') fs.writeFileSync(dir, '');
    else fs.mkdirSync(dir, { mode: 0o700 });
    if (kind === 'shared') fs.chmodSync(dir, 0o720);
    for (const mode of [{ bind: true }, { probe: true }]) {
      assert.throws(() => localSocket(token, { ...options, root, uid, ...mode }), /unsafe socket directory/, kind);
    }
  }
});
