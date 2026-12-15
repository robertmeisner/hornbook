// DH-2182: a project's Overview names the pump in one line: running (with economy mode's pool places or its builds and
// grooms, and whether it lands), stopped, or unknown with its reason. The module's read is fed stand-in status-file and
// lock-probe answers over a real Git fixture; the page is started with a stand-in reader and an injected clock.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, pageUrl, startUi } from './ui-page-helpers.mjs';

const AT = Date.parse('2026-12-15T08:00:00.000Z');
const ECONOMY = 'Pump: running, economy: agent pool total 5, build 2, small-fix 1, refine 1, landing';
// Loaded per test, so each case shows its own failing assertion before the module exists.
const pumpModule = () => import('../src/ui-pump.mjs');
const shopFixture = () => snapshot('ui-overview-pump-shop', () => setup(1));
const status = (extra) => ({ schema: 1, pid: 4242, phase: 'cycle', startedAt: '2026-12-15T07:00:00.000Z', lastCycleAt: '2026-12-15T07:59:00.000Z', grooms: 1, ...extra });

test('the line says running in economy mode and landing, running without it, stopped, or unknown with the reason', async () => {
  const { readPump } = await pumpModule();
  const fixture = shopFixture();
  const dir = fixture.project ?? fixture;
  const held = async () => ({ pid: 4242 });
  const line = (readStatus, probe) => readPump({ dir, io: { readStatus, probe } });
  assert.equal(await line(() => status({ builds: 2, land: true, economy: true, pool: { total: 5, roles: { build: 2, 'small-fix': 1, refine: 1 } } }), held), ECONOMY);
  assert.equal(await line(() => status({ builds: 2, land: false }), held), 'Pump: running, builds 2, grooms 1, not landing (started without --land)');
  assert.equal(await line(() => null, async () => null), 'Pump: stopped');
  assert.equal(await line(() => status({ builds: 2 }), async () => new Error('the pump lock probe failed (EACCES)')), 'Pump: unknown (the pump lock probe failed (EACCES))');
  assert.equal(await line(() => { throw new Error('status read broke\nsecond line'); }, held), 'Pump: unknown (status read broke)', 'a read that throws is unknown with its message');
});

test('a project\'s Overview shows the line first in its live part, before Needs you; All projects shows none', async (t) => {
  const out = output();
  const dir = install(shopFixture(), { name: 'shop' });
  const extra = { now: () => new Date(AT), pump: async () => ECONOMY };
  startUi(t, [dir], optionsFor(boxFor('overview-pump'), out, { signals: new EventEmitter(), extra }));
  const url = await pageUrl(out);
  const load = async (rel) => { const res = await fetch(new URL(rel, url)); assert.equal(res.status, 200); return res.text(); };
  assert.doesNotMatch(await load('/p/shop/overview'), /Pump:/, 'no line before the first reading');
  await new Promise(setImmediate);
  const page = await load('/p/shop/overview');
  const live = page.indexOf('<div data-live="overview">');
  const line = page.indexOf(`<p class="ov-pump">${ECONOMY}</p>`);
  assert.ok(live >= 0 && line > live, 'the line is inside the live part');
  assert.ok(line < page.indexOf('id="needs-you"'), 'the line comes before Needs you');
  assert.doesNotMatch(await load('/overview'), /Pump:/, 'All projects holds no pump line');
});

test('a reader that never answers slows no page: twenty Overview loads in a minute are served and start one read', async (t) => {
  let clock = AT;
  let calls = 0;
  const out = output();
  const dir = install(shopFixture(), { name: 'shop' });
  const extra = { now: () => new Date(clock), pump: () => { calls += 1; return new Promise(() => {}); } };
  startUi(t, [dir], optionsFor(boxFor('overview-pump-hang'), out, { signals: new EventEmitter(), extra }));
  const url = await pageUrl(out);
  for (let i = 0; i < 20; i += 1, clock += 2500) {
    const res = await fetch(new URL('/p/shop/overview', url));
    assert.equal(res.status, 200, `Overview load ${i + 1} is served`);
    assert.doesNotMatch(await res.text(), /Pump:/, 'nothing read yet, no line');
  }
  assert.equal(calls, 1, 'twenty Overview loads within a minute, one read');
});
