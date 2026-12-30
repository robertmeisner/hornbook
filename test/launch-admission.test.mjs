// DH-1593: hb pump --profile judges route holds and quota pacing, and proves the routes it read, on the selected
// profile's own route and account. The adapter runs on a disposable project with the shipped claude-api and
// claude-subscription profiles; Archon's run list is injected and lists no run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { workflowSteps } from '../src/run-effort.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { compileProfiles } from '../src/models.mjs';
import { statePath } from '../src/names.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { observePump } from '../src/pump-status.mjs';
import { pacingOf } from '../src/quota.mjs';
import { holdsForWorkflow } from '../src/route-hold.mjs';
import { git, hashFile, readJson, writeFile, writeJson } from '../src/util.mjs';

// Loaded in each case, so the status case runs (and shows its defect) on a tree without the module.
const admission = () => import('../src/launch-admission.mjs');

const REPO = path.resolve(import.meta.dirname, '..');
const KEY = readJson(path.join(REPO, 'hornbook.json')).providerProfiles.profiles['claude-api'].accounts.claude.apiKeyEnv.anthropic;
const SYNTHETIC = 'synthetic-dh1593-not-a-real-key';
const WF = 'hornbook-task';
const ACTOR = 'claude:coordinator';
const NOW = Date.parse('2026-11-28T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const SUB_ROUTE = 'claude/opus';
const API_ROUTE = 'claude/claude-opus-5-5';

const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
function repoWorkflows() {
  const dir = path.join(REPO, 'components/workflows');
  return Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
}
const manifest = loadManifest(REPO);
const shipped = compileProfiles(manifest, repoWorkflows(), manifest.agents).profiles.filter((c) => ['claude-api', 'claude-subscription'].includes(c.id));
const variant = (model) => `name: ${WF}\nnodes:\n  - id: review\n    provider: ${model.provider}\n    model: ${model.model}\n    prompt: review\n  - id: final-gate\n    bash: echo ok\n`;

// A charged usage-limit failure on one route, with the launch line that proves its domain, as test/route-hold.test.mjs.
function chargedFailure(p, id, model) {
  const artifacts = path.join(p, 'artifacts', 'runs', id);
  const at = iso(NOW - 1000);
  writeJson(path.join(artifacts, 'run-record.json'), {
    run: id, verdict: 'blocked', completedAt: at, quotaDomain: 'charged',
    nodeErrors: { review: 'usage limit reached; the limit resets at 2099-01-01T00:00:00Z' }, bindings: { review: { provider: 'claude', requestedModel: model } },
  });
  fs.appendFileSync(statePath(p, 'runs.jsonl'), [
    { launch: `launch-${id}`, run: id, workflow: WF, billing: 'charged', quotaDomain: 'charged' },
    { run: id, workflow: WF, verdict: 'blocked', at, artifacts, quotaDomain: 'charged' },
  ].map((r) => `${JSON.stringify(r)}\n`).join(''));
}

// A Git project whose active release compiles both shipped profiles with a hornbook-task variant; the subscription's
// login folder is a disposable one with a synthetic identity, and the installed render runs on claude/opus.
function project() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'admission-'));
  const p = path.join(root, 'p');
  fs.mkdirSync(p);
  assert.ok(git(p, 'init', '-q').ok);
  const rel = path.join(p, '.hornbook/releases/test');
  const subFolder = path.join(root, 'claude-sub');
  writeFile(path.join(subFolder, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'synthetic-token-1' } }));
  writeFile(path.join(subFolder, '.claude.json'), JSON.stringify({ numStartups: 1, oauthAccount: { accountUuid: 'uuid-sub-account' } }));
  const profiles = shipped.map((c) => {
    const model = c.models[WF].review;
    const accounts = c.accounts.claude?.claudeConfigDir ? { ...c.accounts, claude: { claudeConfigDir: subFolder } } : c.accounts;
    writeFile(variantFile(rel, c.id, WF), variant(model));
    return {
      id: c.id, modelClass: c.modelClass, accounts, providers: c.providers, efforts: { [WF]: { review: model.effort } },
      models: { [WF]: { review: model } }, gates: { [WF]: ['final-gate'] }, sessions: { [WF]: {} }, stepCaps: {},
      variants: { [WF]: hashFile(variantFile(rel, c.id, WF)) },
    };
  });
  const roster = { runtime: 'profile-selection', failover: false, profiles };
  writeJson(path.join(rel, 'provider-profiles.json'), roster);
  const conventional = { provider: 'claude', model: 'opus', effort: 'high' };
  writeJson(path.join(rel, 'release.json'), { id: 'test', gates: { [WF]: ['final-gate'] }, sessions: { [WF]: {} }, archon: { provider: 'claude', effort: 'high', models: { [WF]: { review: conventional } } }, providerProfiles: roster });
  writeJson(path.join(p, '.hornbook/active.json'), { release: 'test' });
  writeFile(path.join(p, '.archon/workflows/hornbook', WF, `${WF}.yaml`), variant(conventional));
  chargedFailure(p, 'paused-run', 'opus');
  chargedFailure(p, 'api-run', 'claude-opus-5-5');
  // The launcher's environment: the synthetic key both routes could read, and empty default Claude and Codex homes.
  const env = { [KEY]: SYNTHETIC, ANTHROPIC_API_KEY: SYNTHETIC, CLAUDE_CONFIG_DIR: path.join(root, 'claude-default'), CODEX_HOME: path.join(root, 'codex') };
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR);
  return { p, subFolder, env };
}

// The unprofiled read projectIo's holds makes, with no Archon run, and a quota answer that stands for projectIo's.
const baseIo = (p) => {
  const quota = { readings: [], workflows: { [WF]: ['claude'] } };
  return { holds: (workflow) => holdsForWorkflow(p, workflow, { steps: workflowSteps(p, workflow), runs: [], now: NOW }), quota: () => quota };
};
const reads = (env) => ({ env, now: NOW, runs: () => [], readDetail: () => { throw new Error('no run is listed'); } });
const routes = (holds) => holds.map((h) => [h.route, h.domain, h.run]);

test('subscription profile is not held by a charged hold', async () => {
  const { profileAdmission } = await admission();
  const { p, env } = project();
  const base = baseIo(p);
  assert.deepEqual(routes(base.holds(WF)), [[SUB_ROUTE, 'charged', 'paused-run']], 'the unprofiled read holds the subscription route');
  assert.deepEqual(profileAdmission(base, p, 'claude-subscription', reads(env)).holds(WF), []);
});

test('API-key profile stays held', async () => {
  const { profileAdmission } = await admission();
  const { p, env } = project();
  const held = profileAdmission(baseIo(p), p, 'claude-api', reads(env)).holds(WF);
  assert.deepEqual(routes(held), [[API_ROUTE, 'charged', 'api-run']]);
  assert.equal(JSON.stringify(held).includes(SYNTHETIC), false);
});

test('pacing reads the selected account', async () => {
  const { profileAdmission } = await admission();
  const { p, subFolder, env } = project();
  const report = path.join(subFolder, 'projects', '-synthetic-project', 'session-synthetic.jsonl');
  fs.mkdirSync(path.dirname(report), { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, 'fixtures/quota/claude-home/projects/-synthetic-project/session-synthetic.jsonl'), report);
  fs.utimesSync(report, new Date(NOW), new Date(NOW));
  const sub = profileAdmission(baseIo(p), p, 'claude-subscription', reads(env)).quota();
  assert.equal(pacingOf(sub.readings, sub.workflows[WF], NOW)?.level, 'stop');
  const api = profileAdmission(baseIo(p), p, 'claude-api', reads(env)).quota();
  assert.equal(api.workflows[WF].includes('claude'), false, JSON.stringify(api.workflows));
  assert.equal(JSON.stringify([sub, api]).includes(SYNTHETIC), false);
});

// A pump io whose one cycle reads hornbook-task's holds, finds none and starts nothing, as test/pump-status.test.mjs.
const fakeIo = () => ({
  max: () => 1, runs: () => [], recorded: () => new Map(), refining: () => [], propose: () => ({ ids: [], free: 0 }),
  brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
  launches: () => ({ tasks: [], unnamed: [] }), verifying: () => [], holds: () => [],
  claim() { throw new Error('nothing is claimed here'); }, start: () => ({ noWork: 'nothing' }),
});

// One pump cycle of observePump with `profile` over the real adapter on fakeIo merged with baseIo; the status it writes.
async function statusOf(p, profile, options) {
  const { profileAdmission } = await admission();
  const io = profileAdmission({ ...fakeIo(), ...baseIo(p) }, p, profile, options);
  await observePump(p, ACTOR, { io, profile, env: options.env, builds: 1, grooms: 0, cycles: 1, say: () => {}, sleep: async () => {},
    drift: () => ({ release: 'hornbook-0.0.1', fingerprint: 'x' }), lock: async () => async () => {} });
  return readJson(statePath(p, 'monitor', 'pump-status.json'));
}

test('an unresolvable profile keeps the conservative read and proves nothing', async () => {
  const { profileAdmission } = await admission();
  const { p, env } = project();
  const base = baseIo(p);
  const adapter = profileAdmission(base, p, 'no-such-profile', reads(env));
  assert.deepEqual(adapter.holds(WF), base.holds(WF));
  assert.equal(adapter.quota(), base.quota());
  const status = await statusOf(p, 'no-such-profile', reads(env));
  assert.deepEqual(status.held.map((h) => [h.workflow, h.route]), [[WF, SUB_ROUTE]], 'the base read\'s charged hold is held');
  assert.deepEqual(status.holdsRead.workflows, []);
});

test('status evidence comes from the exact read', async () => {
  const { launchFacts } = await admission();
  const { p, env } = project();
  // The release changes under the cycle: every resolution after the first names another route and no domain.
  let calls = 0;
  const facts = (...args) => (calls++ ? { steps: [{ provider: 'codex', model: 'gpt-6' }], routes: ['codex/gpt-6'] } : launchFacts(...args));
  const status = await statusOf(p, 'claude-api', { ...reads(env), facts });
  assert.deepEqual(status.held, [{ workflow: WF, route: API_ROUTE, until: '2099-01-01T00:00:00.000Z', domain: 'charged' }]);
  assert.deepEqual(status.holdsRead.workflows, [{ workflow: WF, routes: [API_ROUTE], domain: 'charged', profile: 'claude-api' }]);
  assert.equal(status.profile, 'claude-api');
  assert.equal(status.schema, 1);
  assert.equal(JSON.stringify(status).includes(SYNTHETIC), false);
});

test('no profile keeps the base io', async () => {
  const { profileAdmission } = await admission();
  const { p } = project();
  const base = baseIo(p);
  assert.equal(profileAdmission(base, p, undefined), base);
});
