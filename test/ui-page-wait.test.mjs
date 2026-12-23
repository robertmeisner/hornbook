// DH-2763: the dashboard tests' shared wait: how long it lasts, which clock it counts by and what ends it early.
// The clocks and the timer are stubbed, so no case waits for real.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import * as pageHelpers from './ui-page-helpers.mjs';
import { detailFixture } from './ui-run-detail-helpers.mjs';
import * as workflowHelpers from './ui-workflow-helpers.mjs';

const HOUR = 3600000;
const ADDRESS = 'http://127.0.0.1:3090/';

// Stubs the time of day, the steady clock and setTimeout: a timer moves both clocks by its delay and fires at once.
// `onTime(clock)` runs after each move; it may move `clock.day` alone, as a leap of the computer's clock does.
function stubClocks(t, onTime = () => {}) {
  const clock = { day: Date.parse('2026-12-23T12:00:00Z'), steady: 0 };
  t.mock.method(Date, 'now', () => clock.day);
  t.mock.method(performance, 'now', () => clock.steady);
  t.mock.method(globalThis, 'setTimeout', (done, ms = 0) => {
    clock.day += ms;
    clock.steady += ms;
    onTime(clock);
    setImmediate(done);
  });
  return clock;
}

for (const [file, { pageUrl, until }] of [['ui-page-helpers', pageHelpers], ['ui-workflow-helpers', workflowHelpers]]) {
  test(`a leap of the computer's clock does not end the wait for the page's address (${file})`, async (t) => {
    const out = pageHelpers.output();
    let leapt = false;
    stubClocks(t, (clock) => {
      if (!leapt && clock.steady >= 1000) { leapt = true; clock.day += HOUR; }
      if (clock.steady >= 2000) out.say(`hb: ui: ${ADDRESS}`);
    });
    assert.equal(await pageUrl(out), ADDRESS);
    assert.ok(leapt, 'the time of day leapt during the wait');
  });

  test(`a page that needs 55 s for its address is waited for (${file})`, async (t) => {
    const out = pageHelpers.output();
    const clock = stubClocks(t, ({ steady }) => { if (steady >= 55000) out.say(`hb: ui: ${ADDRESS}`); });
    assert.equal(await pageUrl(out), ADDRESS);
    assert.ok(clock.steady >= 55000, 'the address came after 55 s');
  });

  test(`a sign that never comes ends the wait and is named (${file})`, async (t) => {
    const clock = stubClocks(t, ({ steady }) => { if (steady > 120000) throw new Error('the wait has no end'); });
    await assert.rejects(until(() => false, 'the sign'), /^Error: timed out waiting for the sign$/);
    assert.ok(clock.steady <= 62000, `the wait ended after ${clock.steady} ms`);
  });
}

test('a page that cannot start ends its test at once and names its own reason', async (t) => {
  const box = pageHelpers.boxFor('wait');
  const out = pageHelpers.output();
  const missing = path.join(box.root, 'no-such-project');
  pageHelpers.startUi(t, [missing], pageHelpers.optionsFor(box, out, { signals: new EventEmitter() }));
  await assert.rejects(pageHelpers.pageUrl(out), (e) => {
    assert.ok(e.message.startsWith(`${missing} is not a harness project`), e.message);
    return true;
  });
});

// The fixture also starts a stand-in console; left open after the failed start, it keeps this file from ending.
test('a page started without a test context that cannot start names its own reason', async () => {
  await assert.rejects(detailFixture({ port: -1 }), /^Error: usage: hb ui/);
});
