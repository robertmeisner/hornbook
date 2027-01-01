// DH-1944: a test's local socket gets an address that fits the system's limit, and one that cannot open fails at once.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { SOCKET_PATH_MAX, listenOn, socketAddress } from './socket-address.mjs';

const long = path.join('/', 'x'.repeat(200));

test('on Linux the address is an abstract name with no path, however long the folder', () => {
  const address = socketAddress(long, 'ipc', 'linux');
  assert.match(address, /^\0hb-test-ipc-[0-9a-f]{16}$/);
  assert.equal(socketAddress(long, 'ipc', 'linux'), address, 'one folder and name give one address');
  assert.notEqual(socketAddress(path.join(long, 'other'), 'ipc', 'linux'), address, 'another folder gives another address');
});

test('on Windows the address is a named pipe', () => {
  assert.match(socketAddress(long, 'ipc', 'win32'), /^\\\\\.\\pipe\\hb-test-ipc-[0-9a-f]{16}$/);
});

test('on a path system the address lies under the test root, however long the folder, and a root too long for it is refused naming the limit and HB_TEST_TMP', () => {
  // A short root of its own, because the real one may be long where a socket has no path (DH-3183).
  const short = path.resolve('/t');
  const address = socketAddress(long, 'ipc', 'darwin', short);
  assert.equal(path.dirname(address), short);
  assert.ok(Buffer.byteLength(address) <= SOCKET_PATH_MAX, address);
  assert.equal(socketAddress(long, 'ipc', 'darwin', short), address, 'one folder and name give one address');
  assert.notEqual(socketAddress(path.join(long, 'other'), 'ipc', 'darwin', short), address, 'another folder gives another address');
  const room = SOCKET_PATH_MAX - Buffer.byteLength(path.basename(address)) - 1;
  const root = path.join('/', 'r'.repeat(room - 1));
  assert.equal(Buffer.byteLength(socketAddress(long, 'ipc', 'darwin', root)), SOCKET_PATH_MAX, 'exactly the limit fits');
  assert.throws(() => socketAddress('/t', 'ipc', 'darwin', root + 'r'), (error) => error.message.includes(`limit of ${SOCKET_PATH_MAX}`) && error.message.includes('HB_TEST_TMP'));
});

test('a socket that cannot open rejects at once, naming the address and the system code', { skip: process.platform === 'win32' && 'a path socket is a Unix socket', timeout: 60000 }, async () => {
  const address = path.join(TEST_TMP, 'missing-folder', 's');
  assert.equal(fs.existsSync(path.dirname(address)), false);
  const server = net.createServer();
  await assert.rejects(listenOn(server, address), (error) => error.message.includes(address) && /: E[A-Z]+$/.test(error.message));
  assert.equal(server.listening, false);
});

test('a socket that opens resolves listening and accepts a connection', { timeout: 60000 }, async (t) => {
  const server = net.createServer((sock) => sock.end('hi'));
  t.after(() => server.close());
  await listenOn(server, socketAddress(TEST_TMP, 'ok'));
  assert.equal(server.listening, true);
  const reply = await new Promise((resolve, reject) => {
    const client = net.connect(socketAddress(TEST_TMP, 'ok'));
    let text = '';
    client.on('data', (d) => { text += d; }).on('end', () => resolve(text)).on('error', reject);
  });
  assert.equal(reply, 'hi');
});
