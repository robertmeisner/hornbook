// DH-1752: the Setup view's "How your work runs" lines, as the pure functions of src/ui-setup-jobs.mjs. The run journal
// rows, the doctor roster, the release's provider profiles, the release record and the environment are injected; the
// variable names are synthetic.
import assert from 'node:assert/strict';
import test from 'node:test';
import { howWorkRuns, pickOf, profileInUse } from '../src/ui-setup-jobs.mjs';

const RELEASE = { archon: { provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', models: {
  'hornbook-task': { implement: { provider: 'claude', model: 'sonnet', effort: 'medium' }, review: { provider: 'codex', model: 'gpt-6.2-sol', effort: 'medium' } },
  'hornbook-groom': { draft: { provider: 'claude', model: 'sonnet', effort: 'high' } },
} } };
const OPUS = { provider: 'claude', model: 'opus', effort: 'high' };
const PROFILES = [
  { id: 'claude-api', models: { 'hornbook-task': { implement: OPUS } } },
  { id: 'claude-subscription', models: { 'hornbook-task': { implement: OPUS, review: OPUS, fix: OPUS }, 'hornbook-groom': { draft: OPUS } } },
];
const roster = (state) => ({ status: 'ok', selectable: true, default: 'claude-api', allowed: ['claude-api', 'claude-subscription'], profiles: [
  { id: 'claude-api', default: true, routes: [{ provider: 'claude', mode: 'api-key', reference: 'HB_T1752_UNSET_KEY', state: 'unavailable' }] },
  { id: 'claude-subscription', default: false, routes: [{ provider: 'claude', mode: 'config-dir', reference: '/x/.claude-work', state }] },
] });
const JOURNAL = [{ run: 'a', profile: { id: 'claude-api' } }, { run: 'b' }, { run: 'c', profile: { id: 'claude-subscription' } }, { run: 'd', verdict: 'passed' }];
// DH-2883: a problem is an entry of the page's list: what is wrong, the step that repairs it and who takes it.
const said = (lines) => lines.problems.map((p) => `${p.what}. ${p.actor}: ${p.step}`);
const job = (lines, name) => lines.jobs.find((j) => j.job === name);

test('profile in use: the newest journal line naming one, else the default of a selectable roster, else none', () => {
  assert.deepEqual(profileInUse(JOURNAL, roster('ready')), { id: 'claude-subscription', from: 'journal' });
  assert.deepEqual(profileInUse([{ run: 'x' }], roster('ready')), { id: 'claude-api', from: 'default' });
  assert.equal(profileInUse([], { ...roster('ready'), selectable: false }), null, 'a roster runs cannot select from leaves the release mapping');
  assert.equal(profileInUse([], undefined), null);
});

test('pick: the profile mapping, else the release mapping, else the release default', () => {
  assert.deepEqual(pickOf('hornbook-task', 'implement', { profile: PROFILES[0], release: RELEASE }), { ...OPUS, from: 'profile' });
  assert.deepEqual(pickOf('hornbook-task', 'review', { profile: PROFILES[0], release: RELEASE }), { provider: 'codex', model: 'gpt-6.2-sol', effort: 'medium', from: 'release' });
  assert.deepEqual(pickOf('hornbook-adjudicate', 'propose', { profile: PROFILES[0], release: RELEASE }), { provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', from: 'default' });
});

test('ready case: runs on claude-subscription put Building on claude opus high, signed in with its claude account', () => {
  const lines = howWorkRuns({ rows: JOURNAL, roster: roster('ready'), profiles: PROFILES, release: RELEASE, env: {} });
  assert.deepEqual(lines.inUse, { id: 'claude-subscription', from: 'journal' });
  assert.deepEqual(lines.jobs.map((j) => j.job), ['Building', 'Reviewing', 'Fixing', 'Grooming', 'Settling findings']);
  const building = job(lines, 'Building');
  assert.deepEqual([building.provider, building.model, building.effort, building.sign], ['claude', 'opus', 'high', 'ready']);
  assert.deepEqual(building.signIn, { kind: 'account', provider: 'claude', reference: '/x/.claude-work', label: 'claude account' });
  assert.equal(job(lines, 'Grooming').model, 'opus', "grooming's draft step comes from the profile, not the release's sonnet");
  assert.equal(job(lines, 'Settling findings').model, 'gpt-6.2-sol', 'a step the profile and the release do not map runs on the release default');
});

test('signed-out case: the claude account of the profile in use is signed out, so Building has a problem sign and a sentence says what to do', () => {
  const lines = howWorkRuns({ rows: JOURNAL, roster: roster('unavailable'), profiles: PROFILES, release: RELEASE, env: {} });
  assert.equal(job(lines, 'Building').sign, 'problem');
  assert.ok(said(lines).includes('Building, Reviewing, Fixing and Grooming cannot run: the claude account at /x/.claude-work is signed out. person: run claude auth login with CLAUDE_CONFIG_DIR set to /x/.claude-work'), said(lines).join('\n'));
});

test('default problem: an unready default profile that runs do not use is named once with its key and the profile runs use', () => {
  const lines = howWorkRuns({ rows: JOURNAL, roster: roster('ready'), profiles: PROFILES, release: RELEASE, env: {} });
  assert.deepEqual(said(lines), ['The default profile claude-api cannot run: its key HB_T1752_UNSET_KEY is not set. Runs use claude-subscription. person: to run on claude-api, set HB_T1752_UNSET_KEY where hb runs']);
  assert.deepEqual([lines.problems[0].kind, lines.problems[0].provider, lines.problems[0].reference], ['key', 'claude', 'HB_T1752_UNSET_KEY']);
  const set = howWorkRuns({ rows: JOURNAL, roster: roster('ready'), profiles: PROFILES, release: RELEASE, env: { HB_T1752_UNSET_KEY: 'x' } });
  assert.deepEqual(set.problems, [], 'control: with the key set nothing is wrong');
});

test('no profile: the release mapping, signed in with the usual account; a pending doctor computes the sign', () => {
  const accounts = (provider) => (provider === 'claude' ? 'signed in' : 'signed out');
  const lines = howWorkRuns({ rows: [], roster: undefined, profiles: null, release: RELEASE, env: {}, accounts });
  assert.equal(lines.inUse, null);
  assert.deepEqual([job(lines, 'Building').model, job(lines, 'Building').sign], ['sonnet', 'ready']);
  assert.equal(job(lines, 'Reviewing').sign, 'problem', 'codex is signed out');
  assert.ok(said(lines).includes('Reviewing, Fixing and Settling findings cannot run: the codex account is signed out. person: codex login'), said(lines).join('\n'));
  const pending = howWorkRuns({ rows: [], roster: undefined, profiles: null, release: RELEASE, env: {}, accounts: () => 'being computed', pending: true });
  assert.ok(pending.jobs.every((j) => j.sign === 'computing'));
  assert.deepEqual(pending.problems, []);
});

// DH-2883: a DeepSeek step under a profile signs in with DeepSeek's key, not with the profile's Claude account, and a
// profile in use the release does not hold is said while doctor is still being read.
test('needs: every step and route the runs use counts, a route only another profile has does not, and an unheld profile is named at once', () => {
  const release = { archon: { ...RELEASE.archon, models: { 'hornbook-retro': { report: { provider: 'claude', model: 'deepseek-flash', effort: 'low' } } } } };
  const lines = howWorkRuns({ rows: JOURNAL, roster: { ...roster('ready'), selectable: false }, profiles: PROFILES, release, env: {} });
  assert.deepEqual(said(lines), ['The step hornbook-retro.report cannot run: the key DEEPSEEK_API_KEY is not set. person: set DEEPSEEK_API_KEY where hb runs']);
  assert.ok(lines.needs.has('key:DEEPSEEK_API_KEY') && lines.needs.has('account:claude:/x/.claude-work'));
  assert.ok(!lines.needs.has('key:HB_T1752_UNSET_KEY'), 'runs cannot select the default profile, so its key is not needed');
  const gone = howWorkRuns({ rows: [{ profile: { id: 'gone' } }], roster: undefined, profiles: PROFILES, release: RELEASE, env: {}, pending: true });
  assert.deepEqual(said(gone), ["Runs use the profile gone, which the active release does not hold, so the jobs show the release's own mapping. agent: start runs with a profile the release holds"]);
});
