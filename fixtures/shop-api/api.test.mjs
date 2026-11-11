import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { price, server } from './api.mjs';

test('unit price for one item', () => assert.equal(price(10, 1), 10));
test('endpoint validates requests', async () => {
  const app = server().listen(0, '127.0.0.1');
  await new Promise(resolve => app.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    assert.deepEqual(await (await fetch(`${base}/price?unit=10&quantity=1`)).json(), { total: 10 });
    assert.equal((await fetch(`${base}/price?unit=-1&quantity=1`)).status, 400);
    assert.equal((await fetch(`${base}/missing`)).status, 404);
  } finally { app.closeAllConnections(); await new Promise(resolve => app.close(resolve)); }
});
