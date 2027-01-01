// DH-2141: a route hold on a Claude route carries the account digest of the Claude login its run was launched on, so a
// usage limit on one login holds only launches on that login. Whatever hb cannot prove about the account stays held.
// The login folders are disposable, with synthetic account uuids; journal lines name a placeholder reference, never a path.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { compileProfiles } from '../src/models.mjs';
import { statePath } from '../src/names.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { holdsForWorkflow, recordHolds } from '../src/route-hold.mjs';
import { toolPath } from '../src/tools.mjs';
import { hashFile, sha256, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { sealRelease } from './release-fixture.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const NOW = Date.parse('2026-12-14T09:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const UUID_A = 'uuid-dh2141-synthetic-account-a';
const UUID_B = 'uuid-dh2141-synthetic-account-b';
// The digest a profile resolution records for a Claude login folder (src/provider-profiles.mjs folderAccountId).
const digest = (uuid) => sha256(`claude-account\0${uuid}`);
const A = digest(UUID_A), B = digest(UUID_B);
const ROUTE = 'claude/claude-sonnet-5-5';
const claudeSteps = [{ provider: 'claude', model: 'claude-sonnet-5-5' }];
const claudeBinding = { provider: 'claude', requestedModel: 'claude-sonnet-5-5' };
const claudeNode = { nodeId: 'review', execution: { binding: { provider: 'claude', model: { requested: 'claude-sonnet-5-5' } } } };
const WEEKLY = 'Claude AI usage limit reached: you have reached your weekly limit, which resets at 2026-12-18T09:00:00Z';

const login = (accountId, reference = 'login-folder') => ({ provider: 'claude', mode: 'config-dir', reference, accountId });

function stateProject() {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'account-'));
  fs.mkdirSync(statePath(project), { recursive: true });
  return project;
}
const journal = (project, row) => fs.appendFileSync(statePath(project, 'runs.jsonl'), `${JSON.stringify(row)}\n`);
// A run's launch line as a profiled launch writes it: its profile names the resolved accounts.
const launchLine = (project, run, accounts) => journal(project, { launch: `launch-${run}`, run, workflow: 'demo', billing: 'estimate', quotaDomain: 'subscription', profile: { id: 'p', accounts } });
const weekly = (project, run, error = WEEKLY) => recordHolds(project, { run, at: iso(NOW), quotaDomain: 'subscription', nodes: [{ ...claudeNode, state: 'failed', error }] });

// A blocked run as `hb run --check` records it a second ago: its run record and its verdict row.
function blockedRun(project, id) {
  const artifacts = path.join(project, 'artifacts', 'runs', id);
  fs.mkdirSync(artifacts, { recursive: true });
  const at = iso(NOW - 1000);
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: id, verdict: 'blocked', completedAt: at, nodeErrors: { review: 'HTTP 429' }, bindings: { review: claudeBinding } }));
  journal(project, { run: id, workflow: 'demo', verdict: 'blocked', at, artifacts });
}

const pausedRuns = [{ id: 'paused-run', status: 'paused', started_at: '2000-01-01T00:00:00Z', metadata: { wait: { kind: 'quota', nodeId: 'review', resumeAt: '2099-01-02T00:00:00.000Z' } } }];
const readDetail = (id) => ({ id, nodes: [claudeNode] });
// The runs whose holds a launch on `account` meets for the demo workflow.
const heldBy = (project, account, runs = []) => holdsForWorkflow(project, 'demo', { now: NOW, steps: claudeSteps, account, runs, readDetail }).map((h) => h.run);

function noPrivate(texts) {
  for (const text of texts) for (const secret of [UUID_A, UUID_B]) assert.equal(text.includes(secret), false, text);
}
const storedText = (project) => fs.existsSync(statePath(project, 'route-holds.json')) ? fs.readFileSync(statePath(project, 'route-holds.json'), 'utf8') : '';

test('a weekly limit recorded on one login holds only launches on that login', () => {
  const project = stateProject();
  launchLine(project, 'run-a', [login(A)]);
  assert.equal(weekly(project, 'run-a'), true);
  assert.deepEqual(heldBy(project, B), [], 'the other login is not held');
  assert.deepEqual(heldBy(project, A), ['run-a'], 'the limited login still waits until the reset');
  assert.equal(JSON.parse(storedText(project))[ROUTE].until, '2026-12-18T09:00:00.000Z');
  noPrivate([storedText(project)]);
});

for (const [source, setup, runs] of [
  ['a five-minute journal hold', (project) => { launchLine(project, 'run-j', [login(A)]); blockedRun(project, 'run-j'); }, []],
  ['a paused quota wait', (project) => launchLine(project, 'paused-run', [login(A)]), pausedRuns],
]) {
  test(`${source} on one login holds only launches on that login`, () => {
    const project = stateProject();
    setup(project);
    assert.deepEqual(heldBy(project, B, runs), []);
    assert.equal(heldBy(project, A, runs).length, 1);
  });
}

// Each case leaves a hold an account-B launch must still meet: hb cannot prove the hold is account A's alone.
const unproven = [
  ['a run with no launch line', (p) => weekly(p, 'run-x')],
  ['an API-key profile', (p) => { launchLine(p, 'run-k', [{ provider: 'claude', mode: 'api-key', reference: 'WORK_KEY', accountId: A }]); weekly(p, 'run-k'); }],
  ['a line naming two Claude logins', (p) => { launchLine(p, 'run-2', [login(A), login(A, 'other-folder')]); weekly(p, 'run-2'); }],
  ['launch and recovery lines naming different accounts', (p) => {
    launchLine(p, 'run-r', [login(A)]);
    journal(p, { launch: 'launch-run-r-2', run: 'run-r', workflow: 'demo', recovery: 'resume', billing: 'estimate', profile: { id: 'p', accounts: [login(B)] } });
    weekly(p, 'run-r');
  }],
  ['a later limit from a second account widening the entry', (p) => {
    launchLine(p, 'run-a', [login(A)]); launchLine(p, 'run-c', [login(digest('uuid-dh2141-synthetic-account-c'))]);
    weekly(p, 'run-a'); weekly(p, 'run-c', WEEKLY.replace('2026-12-18', '2026-12-19'));
  }],
  ['an earlier limit from a second account widening the entry', (p) => {
    launchLine(p, 'run-a', [login(A)]); launchLine(p, 'run-c', [login(digest('uuid-dh2141-synthetic-account-c'))]);
    weekly(p, 'run-a'); weekly(p, 'run-c', WEEKLY.replace('2026-12-18', '2026-12-17'));
  }],
  ['a stored account whose named run was launched on another account', (p) => {
    launchLine(p, 'run-c', [login(digest('uuid-dh2141-synthetic-account-c'))]);
    writeJson(statePath(p, 'route-holds.json'), { [ROUTE]: { route: ROUTE, run: 'run-c', at: iso(NOW), until: '2099-01-01T00:00:00.000Z', error: '', domain: 'subscription', account: A } });
  }],
  ['a stored account whose named run cannot be read', (p) => {
    writeJson(statePath(p, 'route-holds.json'), { [ROUTE]: { route: ROUTE, run: 'run-gone', at: iso(NOW), until: '2099-01-01T00:00:00.000Z', error: '', domain: 'subscription', account: A } });
  }],
];

test('whatever hb cannot prove about the account stays held', () => {
  for (const [name, setup] of unproven) {
    const project = stateProject();
    setup(project);
    assert.equal(heldBy(project, B).length, 1, name);
    assert.equal(heldBy(project, A).length, 1, name);
    if (name.includes('widening')) assert.equal(JSON.parse(storedText(project))[ROUTE].account ?? null, null, name);
    noPrivate([storedText(project)]);
  }
  const project = stateProject();
  launchLine(project, 'run-a', [login(A)]);
  weekly(project, 'run-a');
  assert.deepEqual(heldBy(project, undefined), ['run-a'], 'a launch with no known account is held by an account-A hold');
  assert.deepEqual(heldBy(project, null), ['run-a']);
});

// --- A launch through hb: the repository's two Claude subscription profiles on two disposable login folders.

const setters = [];
function withEnv(values) {
  const previous = {};
  for (const [k, v] of Object.entries(values)) { previous[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  setters.push(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
}
afterEach(() => { while (setters.length) setters.pop()(); });

const platform = `${process.platform}-${process.arch}`;
const ARCHON = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
function repoWorkflows() {
  const dir = path.join(REPO, 'components/workflows');
  return Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
}
const variant = (model) => `name: demo\nnodes:\n  - id: plan\n    provider: ${model.provider}\n    model: ${model.model}\n    prompt: plan\n  - id: final-gate\n    bash: echo ok\n`;

// A project like test/provider-profiles-shipped.test.mjs's, with claude-personal on login folder A and
// claude-subscription on login folder B; both run the same claude-only model, so they share one route.
function profiledProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'profiled-'));
  const p = path.join(root, 'p');
  const rel = path.join(p, '.hornbook/releases/test');
  const folders = { 'claude-personal': path.join(root, 'login-a'), 'claude-subscription': path.join(root, 'login-b') };
  for (const [folder, uuid, token] of [[folders['claude-personal'], UUID_A, 'synthetic-token-a'], [folders['claude-subscription'], UUID_B, 'synthetic-token-b']]) {
    writeFile(path.join(folder, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: token } }));
    writeFile(path.join(folder, '.claude.json'), JSON.stringify({ numStartups: 1, oauthAccount: { accountUuid: uuid } }));
  }
  const manifest = loadManifest(REPO);
  const profiles = compileProfiles(manifest, repoWorkflows(), manifest.agents).profiles.filter((c) => c.id in folders).map((c) => {
    const model = c.models['hornbook-task'].review;
    writeFile(variantFile(rel, c.id, 'demo'), variant(model));
    return {
      id: c.id, modelClass: c.modelClass, accounts: { claude: { claudeConfigDir: folders[c.id] } }, providers: c.providers, efforts: { demo: { plan: model.effort } },
      models: { demo: { plan: model } }, gates: { demo: ['final-gate'] }, sessions: { demo: {} }, stepCaps: {},
      variants: { demo: hashFile(variantFile(rel, c.id, 'demo')) },
    };
  });
  assert.deepEqual(profiles.map((c) => c.id), ['claude-personal', 'claude-subscription']);
  const model = profiles[0].models.demo.plan;
  const roster = { runtime: 'profile-selection', failover: false, profiles };
  writeJson(path.join(rel, 'provider-profiles.json'), roster);
  writeJson(path.join(rel, 'release.json'), { id: 'test', gates: { demo: ['final-gate'] }, sessions: { demo: {} }, tools: { archon: ARCHON }, archon: { provider: 'claude', effort: 'high', models: { demo: { plan: model } } }, providerProfiles: roster });
  sealRelease(rel);
  writeJson(path.join(p, '.hornbook/active.json'), { release: 'test' });
  writeJson(path.join(p, '.hornbook/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  writeFile(path.join(p, '.archon/workflows/hornbook/demo/demo.yaml'), variant(model));
  return { root, p, folders, route: `${model.provider}/${model.model}` };
}

// The Archon stand-in of test/provider-profiles-shipped.test.mjs: it lists no run.
function standIn(root) {
  const shim = path.join(root, 'archon-shim.cjs');
  writeFile(shim, `const sub = process.argv[2]; const out = sub === 'runs' ? '{"runs":[],"total":0}' : sub === 'status' ? '{"runs":[]}' : require('path').basename(process.argv[1] ?? '') === 'project' ? '{"projects":[]}' : '{}'; process.stdout.write(out); process.exit(0);`);
  withEnv({ HB_HOME: path.join(root, 'home'), ARCHON_HOME: path.join(root, 'archon-home'), NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
  placeStandIn(toolPath('archon', ARCHON));
}

test('a launch through hb on the other login starts, and the limited login is refused naming only the account digest prefix', async () => {
  const { root, p, folders, route } = profiledProject();
  standIn(root);
  const [provider, model] = route.split('/');
  launchLine(p, 'run-a', [login(A)]);
  recordHolds(p, { run: 'run-a', at: iso(NOW), quotaDomain: 'subscription', nodes: [{ nodeId: 'plan', state: 'failed', error: WEEKLY.replace('2026-12-18', '2099-01-01'),
    execution: { binding: { provider, model: { requested: model } } } }] });
  const prep = prepareRun(p, 'demo', '', { noWorktree: true, profile: 'claude-subscription' });
  assert.equal(prep.profile.id, 'claude-subscription');
  removeFolder(prep.where[prep.where.indexOf('--workflow-source') + 1]);
  let refusal = '';
  assert.throws(() => prepareRun(p, 'demo', '', { noWorktree: true, profile: 'claude-personal' }), (e) => (refusal = e.message, true));
  assert.ok(refusal.startsWith(`nothing launched: ${route} is held`), refusal);
  assert.ok(refusal.includes('until 2099-01-01T09:00:00.000Z'), refusal);
  assert.ok(refusal.includes(`account ${A.slice(0, 12)}`), refusal);
  assert.equal(refusal.includes(A), false, 'the refusal names only the digest prefix');
  assert.equal(JSON.parse(storedText(p))[route].account, A, 'route-holds.json keeps the digest under the route key');
  for (const text of [refusal, storedText(p)]) {
    for (const folder of Object.values(folders)) assert.equal(text.includes(folder), false, text);
  }
  noPrivate([refusal, storedText(p)]);

  const { profileAdmission } = await import('../src/launch-admission.mjs');
  const base = { holds: () => { throw new Error('the profile resolves, so the base read is not used'); } };
  const reads = { env: { ...process.env }, now: NOW, runs: () => [], readDetail: () => { throw new Error('no run is listed'); } };
  assert.deepEqual([...profileAdmission(base, p, 'claude-subscription', reads).holds('demo')], []);
  assert.deepEqual(profileAdmission(base, p, 'claude-personal', reads).holds('demo').map((h) => h.run), ['run-a']);
});
