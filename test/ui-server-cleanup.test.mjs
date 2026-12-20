import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { closeServer } from './ui-server-cleanup.mjs';

test('UI fixture shutdown closes an unfinished request without waiting for the client', async () => {
  const server = http.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = net.connect(server.address().port, '127.0.0.1');
  let closed;
  try {
    await once(client, 'connect');
    const request = once(server, 'request');
    client.write('POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\nx');
    const [req] = await request;
    assert.equal(req.complete, false);
    assert.equal(req.socket.destroyed, false);
    closed = closeServer(server);
    assert.equal(req.socket.destroyed, true, 'shutdown left the accepted socket live');
    await closed;
  } finally {
    client.destroy();
    server.closeAllConnections();
    await (closed ?? closeServer(server));
  }
});
