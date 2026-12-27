// The exact list of settings hb brief reports, asked of briefOf without a project or a process, so that every build which
// changes the backlog modules can run it. The printed brief is checked in test/dh-51-brief.test.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { briefOf } from '../components/backlog/task.mjs';

test('the brief of an empty ledger reports exactly these settings, with their defaults', () => {
  const b = briefOf({ now: '2000-01-01T00:00:00.000Z', commit: 'f'.repeat(40), hb: {}, receipts: new Map(), tasks: new Map(), children: new Map() });
  // The settings view marks a value the ledger does not store as the default; the model above stores nothing.
  assert.deepEqual(b.settings, { admission: { value: 'auto', source: 'default' }, pumpConfirm: { value: true, source: 'default' }, keepQuotes: { value: true } });
});
