import test from 'node:test';
import assert from 'node:assert/strict';
import { selectSuccessor } from '../src/quota-failover.mjs';

// A roster of four profiles in allowed order. `b` shares a's Claude pool under another reference, `c` is another class,
// `d` is the first that is genuinely free. Accounts are the non-secret routes resolveAccounts returns.
const profile = (id, extra = {}) => ({
  id, modelClass: 'frontier', efforts: { 'hornbook-task': { implement: 'high' } },
  models: { 'hornbook-task': { implement: { provider: 'claude', model: 'm', effort: 'high' } } },
  variants: { 'hornbook-task': 'h' }, ...extra,
});
const ROUTES = {
  a: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/a', accountId: 'pool-1' }],
  b: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/other-name', accountId: 'pool-1' }],
  c: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/c', accountId: 'pool-3' }],
  d: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/d', accountId: 'pool-4' }],
};
const roster = (extra = {}) => ({ failover: true, profiles: [profile('a'), profile('b'), profile('c', { modelClass: 'cheap' }), profile('d')], ...extra });
const entry = { complete: true, steps: [{ step: 'implement', provider: 'claude', route: ROUTES.a[0] }] };
const resolve = (id) => { if (!ROUTES[id]) throw new Error('no folder'); return ROUTES[id]; };
const pick = (over = {}) => selectSuccessor({ roster: roster(), workflow: 'hornbook-task', source: 'a', entry, resolve, realpath: (p) => p, ...over });

test('quota successor: the first ready later profile of the same class and effort that uses no exhausted pool', () => {
  const got = pick();
  assert.equal(got.profile, 'd');
  assert.match(got.skipped.join('\n'), /b: uses an exhausted claude quota pool/);
  assert.match(got.skipped.join('\n'), /c: another model class/);
  assert.deepEqual(got.tried, ['a']);
  assert.ok(got.exhausted.includes('claude:pool-1'));
});

test('quota successor: a later quota stop skips the tried profiles and the pools carried from earlier stops', () => {
  const next = pick({ source: 'd', tried: ['a'], exhausted: ['claude:pool-1'], roster: roster({ profiles: [...roster().profiles, profile('e')] }),
    entry: { complete: true, steps: [{ step: 'implement', provider: 'claude', route: ROUTES.d[0] }] },
    resolve: (id) => (id === 'e' ? ROUTES.a : resolve(id)) });
  assert.match(next.held, /no later allowed profile/);
  assert.match(next.held, /e: uses an exhausted claude quota pool/);
});

test('quota successor: another effort, no variant or a profile that is not ready is skipped', () => {
  const profiles = [profile('a'), profile('x', { efforts: { 'hornbook-task': { implement: 'low' } } }), profile('y', { variants: {} }), profile('z'), profile('d')];
  const got = pick({ roster: roster({ profiles }) });
  assert.equal(got.profile, 'd');
  assert.match(got.skipped.join('\n'), /x: another per-step effort/);
  assert.match(got.skipped.join('\n'), /y: no hornbook-task variant/);
  assert.match(got.skipped.join('\n'), /z: not ready/);
});

test('quota successor: two references to one login folder are one pool even with different account ids', () => {
  const folder = (p) => (p === '/acct/link' ? '/acct/a' : p);
  const routes = { ...ROUTES, d: [{ provider: 'claude', mode: 'config-dir', reference: '/acct/link', accountId: 'pool-9' }] };
  const got = pick({ realpath: folder, resolve: (id) => routes[id], roster: roster({ profiles: [profile('a'), profile('d')] }) });
  assert.match(got.held, /d: uses an exhausted claude quota pool/);
});

test('quota successor: holds, never guesses, when failover, class, record or pool identity is unproved', () => {
  assert.match(pick({ roster: roster({ failover: false }) }).held, /does not opt in/);
  assert.match(pick({ roster: roster({ failover: undefined }) }).held, /does not opt in/);
  assert.match(pick({ source: 'nope' }).held, /not in the verified roster/);
  assert.match(pick({ entry: { ...entry, complete: false } }).held, /not a complete typed record/);
  assert.match(pick({ roster: roster({ profiles: [profile('a', { modelClass: null }), profile('d')] }) }).held, /no modelClass/);
  const noId = { complete: true, steps: [{ step: 'implement', provider: 'claude', route: { mode: 'config-dir', reference: '/acct/a', accountId: null } }] };
  assert.match(pick({ entry: noId }).held, /no account id/);
  const noAccount = (id) => (id === 'd' ? [] : resolve(id));
  assert.match(pick({ resolve: noAccount }).held, /d has no single provable claude account/);
  assert.match(pick({ source: 'd' }).held, /none is listed after the source|no later allowed profile/);
});
