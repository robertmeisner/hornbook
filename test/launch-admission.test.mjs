// DH-1593: hb pump --profile judges route holds and quota pacing, and proves the routes it read, on the selected
// profile's own route and account. The adapter runs on a disposable project with the shipped claude-api and
// claude-subscription profiles; Archon's run list is injected and lists no run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { workflowSteps } from '../src/archon.mjs';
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
const KEY = 'CORI_CLAUDE_API_KEY';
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
const variant = (model) => `name: ${WF}\nnodes:\n  - id: review\n    provider: ${model.provider}\n    model: ${model.model}\n    prompt: review\n  - id: final-gate\n    command: echo ok\n`;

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

test('an unresolvable profile keeps the conservative read', async () => {
  const { profileAdmission } = await admission();
  const { p, env } = project();
  const base = baseIo(p);
  const adapter = profileAdmission(base, p, 'no-such-profile', reads(env));
  assert.deepEqual(adapter.holds(WF), base.holds(WF));
  assert.equal(adapter.quota(), base.quota());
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

test('status proves the selected routes', async () => {
  const { p, env } = project();
  const proved = async (profile) => {
    await observePump(p, ACTOR, { io: fakeIo(), profile, env, builds: 1, grooms: 0, cycles: 1, say: () => {}, sleep: async () => {},
      drift: () => ({ release: 'hornbook-0.0.1', fingerprint: 'x' }), lock: async () => async () => {} });
    return readJson(statePath(p, 'monitor', 'pump-status.json')).holdsRead.workflows;
  };
  assert.deepEqual(await proved('claude-api'), [{ workflow: WF, routes: [API_ROUTE] }]);
  assert.deepEqual(await proved('no-such-profile'), []);
});

test('no profile keeps the base io', async () => {
  const { profileAdmission } = await admission();
  const { p } = project();
  const base = baseIo(p);
  assert.equal(profileAdmission(base, p, undefined), base);
});
