// DH-2397: a profiled pump paces a Codex route by plan readings only on a ChatGPT sign-in, never on an API-key login, and
// a Codex usage-limit hold carries the Codex account its run was launched on, so it holds only launches on that account.
// The project's release carries two profiles copied from the shipped `codex` one, on disposable Codex homes: a sign-in
// with a synthetic account id and an API-key login with a dummy key. No real key, network or Archon is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
// A namespace import, so the hold cases run (and show their defect) on a tree without pacedAccounts.
import * as admission from '../src/launch-admission.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { compileProfiles } from '../src/models.mjs';
import { statePath } from '../src/names.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { pacingOf } from '../src/quota.mjs';
import { holdRefusal, holdsForWorkflow, recordHolds } from '../src/route-hold.mjs';
import { hashFile, sha256, writeFile, writeJson } from '../src/util.mjs';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'codex-account-'));
after(() => removeFolder(root));

const REPO = path.resolve(import.meta.dirname, '..');
const NOW = Date.parse('2026-12-14T09:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const WF = 'demo';
const KEY = 'sk-dummy-dh2397-not-a-real-key';
// The digests a profile resolution records (src/provider-profiles.mjs): the sign-in home's account and the API key's.
const A = sha256('codex-account\0synthetic-dh2397-a'), KEYED = sha256(`codex-api-key\0${KEY}`);
const B = sha256('codex-account\0synthetic-dh2397-b');
const CLAUDE = sha256('claude-account\0synthetic-dh2397-claude');
const LIMIT = "You've hit your usage limit. Upgrade to Pro or try again at 2026-12-18T09:00:00Z.";

const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
function repoWorkflows() {
  const dir = path.join(REPO, 'components/workflows');
  return Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
}
const manifest = loadManifest(REPO);
const shipped = compileProfiles(manifest, repoWorkflows(), manifest.agents).profiles.find((c) => c.id === 'codex');
const MODEL = shipped.models['hornbook-task'].implement;
const ROUTE = `${MODEL.provider}/${MODEL.model}`;
const codexSteps = [{ provider: MODEL.provider, model: MODEL.model }];
const codexNode = { nodeId: 'implement', execution: { binding: { provider: MODEL.provider, model: { requested: MODEL.model } } } };
const variant = `name: ${WF}\nnodes:\n  - id: implement\n    provider: ${MODEL.provider}\n    model: ${MODEL.model}\n    prompt: implement\n  - id: final-gate\n    bash: echo ok\n`;

let n = 0;
// A Codex home holding `auth` as `codex login` writes it, whose last session reports the plan's weekly window used up.
function codexHome(auth) {
  const home = path.join(root, `codex-home-${n++}`);
  writeFile(path.join(home, 'auth.json'), JSON.stringify(auth));
  const file = path.join(home, 'sessions', '2026', '12', '14', 'rollout-synthetic.jsonl');
  const limits = { primary: { used_percent: 100, window_minutes: 10080, resets_at: Math.floor(NOW / 1000) + 86400 } };
  writeFile(file, `${JSON.stringify({ timestamp: iso(NOW - 60000), type: 'event_msg', payload: { type: 'token_count', rate_limits: limits } })}\n`);
  fs.utimesSync(file, new Date(NOW), new Date(NOW));
  return home;
}
const homes = { 'codex-signin': codexHome({ tokens: { access_token: 'synthetic', account_id: 'synthetic-dh2397-a' } }), 'codex-key': codexHome({ auth_mode: 'apikey', OPENAI_API_KEY: KEY }) };
const env = { CLAUDE_CONFIG_DIR: path.join(root, 'claude-empty') };

// A project whose active release allows both profiles for the demo workflow, which is installed.
function project() {
  const p = path.join(root, `p-${n++}`);
  const rel = path.join(p, '.hornbook/releases/test');
  const profiles = Object.entries(homes).map(([id, home]) => {
    writeFile(variantFile(rel, id, WF), variant);
    return {
      id, modelClass: shipped.modelClass, accounts: { codex: { codexHome: home } }, providers: shipped.providers, efforts: { [WF]: { implement: MODEL.effort } },
      models: { [WF]: { implement: MODEL } }, gates: { [WF]: ['final-gate'] }, sessions: { [WF]: {} }, stepCaps: {}, variants: { [WF]: hashFile(variantFile(rel, id, WF)) },
    };
  });
  const roster = { runtime: 'profile-selection', failover: false, profiles };
  writeJson(path.join(rel, 'provider-profiles.json'), roster);
  writeJson(path.join(rel, 'release.json'), { id: 'test', gates: { [WF]: ['final-gate'] }, sessions: { [WF]: {} }, archon: { provider: 'claude', effort: 'high', models: { [WF]: { implement: MODEL } } }, providerProfiles: roster });
  writeJson(path.join(p, '.hornbook/active.json'), { release: 'test' });
  writeFile(path.join(p, '.archon/workflows/hornbook', WF, `${WF}.yaml`), variant);
  return p;
}

const journal = (p, row) => fs.appendFileSync(statePath(p, 'runs.jsonl'), `${JSON.stringify(row)}\n`);
const signIn = (accountId) => ({ provider: 'codex', mode: 'config-dir', reference: 'codex-home', accountId });
// A run's launch line as a profiled launch writes it: its profile record names the resolved accounts.
const launchLine = (p, run, accounts) => journal(p, { launch: `launch-${run}`, run, workflow: WF, billing: 'estimate', profile: { id: 'codex-signin', accounts } });
const limitHit = (p, run) => recordHolds(p, { run, at: iso(NOW), nodes: [{ ...codexNode, state: 'failed', error: LIMIT }] });
const readDetail = (id) => ({ id, nodes: [codexNode] });
const heldBy = (p, options = {}) => holdsForWorkflow(p, WF, { now: NOW, steps: codexSteps, runs: [], readDetail, ...options }).map((h) => h.run);

// The pump's profiled admission reads for one profile; the base io is never used, since the profile resolves.
const base = { holds: () => { throw new Error('the base holds read is not used'); }, quota: () => { throw new Error('the base quota read is not used'); } };
const admitted = (p, profile) => admission.profileAdmission(base, p, profile, { env, now: NOW, runs: () => [], readDetail });

test('pacing', () => {
  // Through the pump's profiled quota read: both homes show the plan at its limit; only the sign-in workflow is paced by it.
  const p = project();
  const keyed = admitted(p, 'codex-key').quota();
  assert.equal(keyed.readings.find((r) => r.account === 'codex')?.usedPercent, 100, 'the API-key home shows a plan reading');
  assert.deepEqual(keyed.workflows[WF], [], 'an API-key Codex login is not paced');
  assert.equal(pacingOf(keyed.readings, keyed.workflows[WF], NOW), null);
  const signed = admitted(p, 'codex-signin').quota();
  assert.deepEqual(signed.workflows[WF], ['codex']);
  assert.equal(pacingOf(signed.readings, signed.workflows[WF], NOW)?.level, 'stop', 'a ChatGPT sign-in is still paced');

  const { pacedAccounts } = admission;
  assert.equal(typeof pacedAccounts, 'function');
  const rows = [{ account: 'codex', atLimit: true, usedPercent: null, remainingPercent: 0, window: '10080m', reset: iso(NOW + 86400000), observedAt: iso(NOW) }];
  const apiKey = { ...signIn(KEYED), login: 'api-key' };
  assert.equal(pacingOf(rows, pacedAccounts([apiKey], ['codex']), NOW), null, 'an API-key login is not paced by a plan reading');
  assert.equal(pacingOf(rows, pacedAccounts([apiKey, { provider: 'claude', mode: 'config-dir', accountId: CLAUDE }], ['claude', 'codex']), NOW), null);
  assert.equal(pacingOf(rows, pacedAccounts([signIn(A)], ['codex']), NOW)?.level, 'stop', 'a ChatGPT sign-in is still paced');
  assert.deepEqual(pacedAccounts([{ provider: 'claude', mode: 'api-key', accountId: CLAUDE }, signIn(A)], ['claude', 'codex']), ['codex'], 'the Claude API-key rule is unchanged');
});

test('other codex account', () => {
  const stored = project();
  launchLine(stored, 'run-a', [signIn(A), { provider: 'claude', mode: 'config-dir', reference: 'login', accountId: CLAUDE }]);
  assert.equal(limitHit(stored, 'run-a'), true);
  assert.equal(JSON.parse(fs.readFileSync(statePath(stored, 'route-holds.json'), 'utf8'))[ROUTE].account, A, 'the stored hold keeps the Codex digest');
  assert.deepEqual(heldBy(stored, { codexAccount: B, account: CLAUDE }), [], 'a launch on Codex account B is not held');
  assert.deepEqual([...admitted(stored, 'codex-key').holds(WF)], [], 'the pump read on the API-key account starts');
  const [held] = admitted(stored, 'codex-signin').holds(WF);
  const refusal = holdRefusal(held, 'claude:coordinator');
  assert.ok(refusal.includes(`account ${A.slice(0, 12)}`) && !refusal.includes(A), refusal);

  // The five-minute journal hold and the paused quota wait carry the same account.
  const journalled = project();
  launchLine(journalled, 'run-j', [signIn(A)]);
  const artifacts = path.join(journalled, 'artifacts', 'run-j');
  writeJson(path.join(artifacts, 'run-record.json'), { run: 'run-j', verdict: 'blocked', nodeErrors: { implement: 'HTTP 429' }, bindings: { implement: { provider: MODEL.provider, requestedModel: MODEL.model } } });
  journal(journalled, { run: 'run-j', workflow: WF, verdict: 'blocked', at: iso(NOW - 1000), artifacts });
  assert.deepEqual(heldBy(journalled, { codexAccount: B }), []);
  assert.deepEqual(heldBy(journalled, { codexAccount: A }), ['run-j']);
  const paused = project();
  launchLine(paused, 'run-q', [signIn(A)]);
  const runs = [{ id: 'run-q', status: 'paused', metadata: { wait: { kind: 'quota', nodeId: 'implement', resumeAt: '2099-01-01T00:00:00.000Z' } } }];
  assert.deepEqual(heldBy(paused, { codexAccount: B, runs }), []);
  assert.deepEqual(heldBy(paused, { codexAccount: A, runs }), ['run-q']);
});

test('same or unknown account', () => {
  const p = project();
  launchLine(p, 'run-a', [signIn(A)]);
  limitHit(p, 'run-a');
  assert.deepEqual(heldBy(p, { codexAccount: A }), ['run-a'], 'the account that hit the limit stays held');
  assert.deepEqual(heldBy(p), ['run-a'], 'a launch whose Codex account is unknown stays held');
  assert.deepEqual(heldBy(p, { account: A }), ['run-a'], 'a Claude login is never read as the Codex account');
  assert.deepEqual(admitted(p, 'codex-signin').holds(WF).map((h) => h.run), ['run-a']);

  const old = project();
  writeJson(statePath(old, 'route-holds.json'), { [ROUTE]: { route: ROUTE, run: 'run-old', at: iso(NOW), until: '2099-01-01T00:00:00.000Z', error: '', domain: null } });
  assert.deepEqual(heldBy(old, { codexAccount: B }), ['run-old'], 'a stored Codex hold with no account holds every launch');
  assert.deepEqual(admitted(old, 'codex-key').holds(WF).map((h) => h.run), ['run-old']);
});
