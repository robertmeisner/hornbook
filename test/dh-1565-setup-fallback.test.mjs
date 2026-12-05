// DH-1565: the Setup view's next ready fallback, as the pure `nextFallback` the Workflow authentication block reads. The
// roster is the doctor `profiles` value; the environment and the clock are injected, and the variable names are synthetic.
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextFallback } from '../src/ui-setup.mjs';

const roster = (profiles, extra = {}) => ({ status: 'ok', selectable: true, default: profiles[0].id, allowed: profiles.map((p) => p.id),
  profiles: profiles.map((p, i) => ({ default: i === 0, ...p })), ...extra });
const key = (provider, reference, state = 'ready') => ({ provider, mode: 'api-key', reference, state });
const cli = (provider, reference, state, reset = null) => ({ provider, mode: 'config-dir', reference, state, reset });
const ENV = { HB_T1565_KEY_A: 'a', HB_T1565_KEY_B: 'b' };

test('available case: the first ready profile after the default is named, and a signed-out one is skipped as unavailable', () => {
  const api = { id: 'api', routes: [key('claude', 'HB_T1565_KEY_A')] };
  const pi = { id: 'pi', routes: [key('pi', 'HB_T1565_KEY_B', 'unavailable')] };
  assert.deepEqual(nextFallback(roster([api, { id: 'sub', routes: [cli('claude', '/x/.claude', 'ready')] }, pi]), { env: ENV, now: 0 }),
    { profile: 'sub', skipped: [] });
  assert.deepEqual(nextFallback(roster([api, { id: 'sub', routes: [cli('claude', '/x/.claude', 'unavailable')] }, pi]), { env: ENV, now: 0 }),
    { profile: 'pi', skipped: [{ id: 'sub', reason: 'unavailable' }] }, 'an API key set in the UI process is ready whatever the stored doctor state says');
  assert.deepEqual(nextFallback(roster([api, { id: 'pi', routes: [key('pi', 'HB_T1565_UNSET')] }]), { env: ENV, now: 0 }),
    { profile: null, skipped: [{ id: 'pi', reason: 'unavailable' }] }, 'an API key not set in the UI process is unavailable');
});

test('shared-key case: Pi on the default profile\'s API key is never offered as a fallback', () => {
  const profiles = roster([
    { id: 'claude-api', routes: [key('claude', 'HB_T1565_KEY_A')] },
    { id: 'claude-subscription', routes: [cli('claude', '/x/.claude', 'unavailable')] },
    { id: 'pi', routes: [key('pi', 'HB_T1565_KEY_A')] },
  ]);
  assert.deepEqual(nextFallback(profiles, { env: ENV, now: 0 }),
    { profile: null, skipped: [{ id: 'claude-subscription', reason: 'unavailable' }, { id: 'pi', reason: 'same account as the default' }] });
});

test('reasons case: unavailable, unverified and held stay distinct, and a reset already past does not hold a profile', () => {
  const now = Date.parse('2026-12-05T12:00:00.000Z');
  const profiles = roster([
    { id: 'main', routes: [cli('claude', '/x/.claude-main', 'unavailable')] },
    { id: 'empty', routes: [] },
    { id: 'out', routes: [cli('claude', '/x/.claude-out', 'unavailable'), cli('codex', '/x/.codex-out', 'unknown')] },
    { id: 'probe', routes: [cli('claude', '/x/.claude-probe', 'unknown')] },
    { id: 'held', routes: [cli('claude', '/x/.claude-held', 'ready', '2026-12-05T13:00:00.000Z')] },
    { id: 'past', routes: [cli('claude', '/x/.claude-past', 'ready', '2026-12-05T11:00:00.000Z')] },
    { id: 'later', routes: [cli('claude', '/x/.claude-later', 'ready')] },
  ]);
  assert.deepEqual(nextFallback(profiles, { env: ENV, now }), { profile: 'past', skipped: [
    { id: 'empty', reason: 'no account route' },
    { id: 'out', reason: 'unavailable' },
    { id: 'probe', reason: 'unverified' },
    { id: 'held', reason: 'held until 2026-12-05T13:00:00.000Z' },
  ] });
  assert.equal(nextFallback(profiles, { env: ENV, now: Date.parse('2026-12-05T10:00:00.000Z') }).profile, 'later', 'with an earlier clock the past reset holds too');
});

test('none and nonselectable case: a one-profile roster has no fallback, and a roster runs cannot select gives no line', () => {
  const one = roster([{ id: 'only', routes: [key('claude', 'HB_T1565_KEY_A')] }]);
  assert.deepEqual(nextFallback(one, { env: ENV, now: 0 }), { profile: null, skipped: [] });
  assert.equal(nextFallback({ ...one, selectable: false }, { env: ENV, now: 0 }), null);
  assert.equal(nextFallback({ status: 'unavailable', reason: 'release does not match its content hash' }, { env: ENV, now: 0 }), null);
  assert.equal(nextFallback(undefined, { env: ENV, now: 0 }), null);
});
