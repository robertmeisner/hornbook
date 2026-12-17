// DH-2277: the Pipeline view left hb ui; a bookmark of its old address opens Workflows, where the open landing heads the
// runs. One page is started for the file and read over loopback, as test/ui-not-found.test.mjs does.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, startUi } from './ui-page-helpers.mjs';

const shopFixture = () => snapshot('ui-pipeline-redirect-shop', () => setup(1));

test('the old Pipeline address answers 302 to Workflows', async (t) => {
  const out = output();
  startUi(t, [install(shopFixture(), { name: 'shop' })], optionsFor(boxFor('pipeline-redirect'), out, { signals: new EventEmitter() }));
  const res = await fetch(new URL('/p/shop/pipeline', await pageUrl(out)), { redirect: 'manual' });
  assert.equal(res.status, 302, '/p/shop/pipeline redirects');
  assert.equal(res.headers.get('location'), '/p/shop/workflows', 'to the Workflows list');
});
