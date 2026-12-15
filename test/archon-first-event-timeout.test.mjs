// DH-2203: Archon gives a Claude step ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS (its default 60000) to produce its first
// output; two groom reviewers starting together on a busy machine miss it. hb gives its Archon calls three minutes
// unless the person set the limit.
import assert from 'node:assert/strict';
import test from 'node:test';
import './temp-root.mjs';
import { archonEnv } from '../src/archon.mjs';

const KEY = 'ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS';

function withVar(value, fn) {
  const saved = process.env[KEY];
  if (value === undefined) delete process.env[KEY]; else process.env[KEY] = value;
  try { return fn(); } finally { if (saved === undefined) delete process.env[KEY]; else process.env[KEY] = saved; }
}

test('an Archon call gets three minutes for a Claude step to start when the limit is unset', () => {
  assert.equal(withVar(undefined, () => archonEnv()[KEY]), '180000');
});

test('a limit the person set in their environment is kept', () => {
  assert.equal(withVar('90000', () => archonEnv()[KEY]), '90000');
});
