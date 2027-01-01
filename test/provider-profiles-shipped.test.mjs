// DH-1564: this repository's own hornbook.json names its provider profiles (the owner's own Claude subscription, the
// task refinement, builds and code reviews on Codex by default, Claude work subscription, Claude API key, Pi on the
// Anthropic API, Codex since DH-1926, Pi on the owner's OpenAI API key since DH-2406, and work-claude on the owner's Davero Anthropic API key
// since DH-2424). The policy is read and compiled as shipped; the run checks use a fixture project whose
// roster is compiled from that policy, with the committed login folders swapped for a disposable one and only synthetic
// credentials, so no real account, key or network is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { modelClassOf } from '../src/model-classes.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { compileProfiles } from '../src/models.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { toolPath } from '../src/tools.mjs';
import { hashFile, readJson, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { sealRelease } from './release-fixture.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const SENTINEL = 'sentinel-dh1564-not-a-real-key';
const OPENAI_KEY = 'HB_OPENAI_API_KEY';
const OPENAI_SENTINEL = 'sentinel-dh2406-not-a-real-key';
const DAVERO_KEY = 'HB_DAVERO_ANTHROPIC_API_KEY';
const DAVERO_SENTINEL = 'sentinel-dh2424-not-a-real-key';
const IDS = ['codex-builds', 'claude-personal', 'claude-subscription', 'claude-api', 'pi', 'codex', 'pi-openai', 'davero-api-key'];
const platform = `${process.platform}-${process.arch}`;
const ARCHON = { version: 'test', bin: { [platform]: path.basename(process.execPath) }, assets: { [platform]: { name: 'unused', sha256: 'x' } } };

const shipped = readJson(path.join(REPO, 'hornbook.json'));
const KEY = shipped.providerProfiles.profiles['claude-api'].accounts.claude.apiKeyEnv.anthropic;
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
function repoWorkflows() {
  const dir = path.join(REPO, 'components/workflows');
  return Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
}
// The manifest check runs on load, so a policy it refuses fails here first.
const compiled = () => {
  const manifest = loadManifest(REPO);
  return compileProfiles(manifest, repoWorkflows(), manifest.agents);
};
const picks = (profile) => Object.values(profile.models).flatMap((nodes) => Object.values(nodes));

const setters = [];
function withEnv(values) {
  const previous = {};
  for (const [k, v] of Object.entries(values)) { previous[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  setters.push(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
}
afterEach(() => { while (setters.length) setters.pop()(); });

test('shipped profiles: hornbook.json allows codex-builds, claude-personal, claude-subscription, claude-api, pi, codex, pi-openai and davero-api-key in that order, without failover', () => {
  const policy = shipped.providerProfiles;
  assert.ok(policy, 'hornbook.json carries a providerProfiles policy');
  assert.deepEqual(policy.allowed, IDS);
  assert.equal(policy.failover, false);
  assert.deepEqual(Object.keys(policy.profiles).sort(), [...IDS].sort(), 'no profile beyond the eight named');
  assert.deepEqual(policy.profiles['codex-builds'].accounts, { claude: { claudeConfigDir: '~/.claude' }, codex: { codexHome: '~/.codex' } });
  for (const id of ['claude-personal', 'claude-subscription']) {
    assert.equal(policy.profiles[id].modelSet, 'claude-only', id);
    assert.equal(policy.profiles[id].modelClass, 'frontier', id);
    assert.equal(policy.profiles[id].accounts.claude.claudeConfigDir, id === 'claude-personal' ? '~/.claude' : '~/.claude-work');
  }
  assert.notEqual(policy.profiles['claude-personal'].accounts.claude.claudeConfigDir, policy.profiles['claude-subscription'].accounts.claude.claudeConfigDir, 'the two subscriptions use different login folders');
  assert.equal(shipped.providers.pi.keys.anthropic, 'ANTHROPIC_API_KEY');
  assert.equal(shipped.modelSet, 'codex-sol', 'the conventional model set is unchanged');
});

test('shipped profiles: codex uses the subscription for GPT-6.3-Astra at medium for reviews, grills, judging and adjudication and low elsewhere', () => {
  const profile = shipped.providerProfiles.profiles.codex;
  assert.equal(profile.modelClass, 'frontier');
  const codexHome = '~/.codex';
  assert.deepEqual(profile.accounts, { codex: { codexHome } });
  const codex = compiled().profiles.find((p) => p.id === 'codex');
  assert.deepEqual(codex.accounts, { codex: { codexHome } });
  assert.equal(codex.modelClass, 'frontier');
  assert.deepEqual(codex.providers, ['codex']);
  assert.deepEqual(codex.efforts, {
    'hornbook-task': { implement: 'low', 'implement-continue': 'low', fix: 'low', review: 'medium' },
    'hornbook-recheck': { review: 'medium' },
    'hornbook-groom': { draft: 'low', 'grill-structure': 'medium', 'grill-risk': 'medium', synthesize: 'low' },
    'hornbook-judge': { judge: 'medium' },
    'hornbook-tryout': { choose: 'medium', 'search-1': 'medium', 'search-2': 'medium', 'search-3': 'medium', refute: 'medium' },
    'hornbook-adjudicate': { propose: 'medium' },
    'hornbook-conflict': { resolve: 'low', repair: 'low' },
    'hornbook-maintain': { report: 'low' },
    'hornbook-retro': { report: 'low' },
    'hornbook-integrate': {},
    'hornbook-selftest': {},
  });
  for (const [workflow, nodes] of Object.entries(codex.efforts)) {
    for (const [node, effort] of Object.entries(nodes)) {
      assert.deepEqual(codex.models[workflow][node], { provider: 'codex', model: 'gpt-6.3-astra', effort }, `${workflow}.${node}`);
    }
  }
});

test('shipped profiles: codex-builds refines tasks, builds, reviews code and resolves conflicts on GPT-6.3-Astra and runs every other step on Claude', () => {
  const profile = compiled().profiles.find((p) => p.id === 'codex-builds');
  const astra = {
    'hornbook-conflict.resolve': 'high',
    'hornbook-groom.draft': 'high', 'hornbook-groom.grill-structure': 'high',
    'hornbook-groom.grill-risk': 'high', 'hornbook-groom.synthesize': 'high',
    'hornbook-task.implement': 'low', 'hornbook-task.implement-continue': 'low', 'hornbook-task.fix': 'low',
    'hornbook-task.review': 'high', 'hornbook-recheck.review': 'high',
    'hornbook-tryout.choose': 'high', 'hornbook-tryout.search-1': 'high', 'hornbook-tryout.search-2': 'high', 'hornbook-tryout.search-3': 'high', 'hornbook-tryout.refute': 'high',
  };
  const steps = Object.entries(profile.models).flatMap(([wf, nodes]) => Object.entries(nodes).map(([node, pick]) => [`${wf}.${node}`, pick]));
  const claude = ['hornbook-adjudicate.propose', 'hornbook-conflict.repair', 'hornbook-judge.judge', 'hornbook-maintain.report', 'hornbook-retro.report'];
  assert.deepEqual(steps.map(([step]) => step).sort(), [...Object.keys(astra), ...claude].sort());
  for (const [step, pick] of steps) {
    const expected = step in astra ? `codex/gpt-6.3-astra ${astra[step]}` : 'claude/opus high';
    assert.equal(`${pick.provider}/${pick.model} ${pick.effort}`, expected, step);
  }
  // fix resumes the implement session, and the build keeps that only while both run on one provider, model and effort.
  assert.match(repoWorkflows()['hornbook-task'], /^ {10}context: \{ resume: implement \}$/m);
  assert.deepEqual(profile.models['hornbook-task'].fix, profile.models['hornbook-task'].implement);
  assert.equal(profile.modelClass, 'frontier');
  assert.deepEqual(profile.providers.sort(), ['claude', 'codex']);
  const own = shipped.providerProfiles.profiles;
  assert.deepEqual(profile.accounts, { claude: own['claude-personal'].accounts.claude, codex: own.codex.accounts.codex });
  assert.equal(modelClassOf('gpt-6.3-astra'), 'frontier');
  assert.equal(shipped.modelClasses?.['gpt-6.3-astra'], undefined);
  assert.equal(shipped.providerProfiles.allowed[0], 'codex-builds');
});

test('shipped profiles: each compiles with the repository workflows on its own route', () => {
  assert.match(KEY, /._CLAUDE_API_KEY$/, 'claude-api names its own key variable');
  const roster = compiled();
  assert.deepEqual(roster.profiles.map((p) => p.id), IDS);
  const [personal, sub, api, pi, davero] = ['claude-personal', 'claude-subscription', 'claude-api', 'pi', 'davero-api-key'].map((id) => roster.profiles.find((p) => p.id === id));
  assert.deepEqual(api.accounts, { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: KEY } } } });
  assert.equal(api.modelClass, 'frontier');
  assert.deepEqual(davero.accounts, { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: DAVERO_KEY } } } });
  assert.deepEqual([davero.models, davero.modelClass], [api.models, api.modelClass], 'davero-api-key runs the same models as claude-api');
  assert.deepEqual(Object.keys(sub.accounts), ['claude']);
  assert.equal(sub.accounts.claude.claudeConfigDir, '~/.claude-work');
  assert.equal('apiKeyEnv' in sub.accounts.claude, false);
  assert.equal(sub.modelClass, 'frontier');
  assert.deepEqual(Object.keys(personal.accounts), ['claude']);
  assert.equal(personal.accounts.claude.claudeConfigDir, '~/.claude');
  assert.equal('apiKeyEnv' in personal.accounts.claude, false);
  assert.equal(personal.modelClass, 'frontier');
  assert.deepEqual(personal.models, sub.models, 'both subscriptions run the same claude-only models');
  assert.equal('claude' in pi.accounts, false, 'the Pi profile takes no Claude account');
  assert.deepEqual(pi.accounts, { pi: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: KEY } } } });
  const piPicks = picks(pi);
  assert.ok(piPicks.length > 0);
  for (const pick of piPicks) assert.match(`${pick.provider}/${pick.model}`, /^pi\/anthropic\/claude-(sonnet|opus|haiku)-5-5$/);
  // The work-claude step shape: Opus at high on the two reviews, Haiku on the supporting steps, Sonnet elsewhere.
  for (const [wf, node] of [['hornbook-task', 'review'], ['hornbook-recheck', 'review']]) {
    assert.deepEqual([pi.models[wf][node].model, pi.models[wf][node].effort], ['anthropic/claude-opus-5-5', 'high'], `${wf}.${node}`);
  }
  for (const [wf, node] of [['hornbook-task', 'fix'], ['hornbook-groom', 'synthesize'], ['hornbook-adjudicate', 'propose']]) {
    assert.equal(pi.models[wf][node].model, 'anthropic/claude-haiku-5-5', `${wf}.${node}`);
  }
  assert.equal(pi.models['hornbook-task'].implement.model, 'anthropic/claude-sonnet-5-5');
  for (const [wf, nodes] of Object.entries(api.models)) {
    for (const [node, pick] of Object.entries(nodes)) assert.equal(pick.model.replace(/^claude-/, 'anthropic/claude-'), pi.models[wf][node].model, `${wf}.${node} matches work-claude`);
  }
});

test('shipped profiles: pi-openai runs every step on GPT-6.3-Astra at medium through Pi with only the OpenAI key from HB_OPENAI_API_KEY', () => {
  const profile = compiled().profiles.find((p) => p.id === 'pi-openai');
  const all = picks(profile);
  assert.ok(all.length > 0);
  for (const pick of all) assert.equal(`${pick.provider}/${pick.model} ${pick.effort}`, 'pi/openai/gpt-6.3-astra medium');
  assert.deepEqual(profile.providers, ['pi']);
  assert.deepEqual(profile.accounts, { pi: { apiKeyEnv: { openai: { child: 'OPENAI_API_KEY', source: OPENAI_KEY } } } });
  assert.equal(shipped.providers.pi.keys.openai, undefined, 'the shipped openai vendor keeps its own child variable');
});

// A variant whose parsed node binding is exactly the profile's recorded model, as test/provider-profiles-run.test.mjs.
const variant = (model) => `name: demo\nnodes:\n  - id: plan\n    provider: ${model.provider}\n    model: ${model.model}\n    prompt: plan\n  - id: final-gate\n    bash: echo ok\n`;

// A project like project() in test/provider-profiles-run.test.mjs, whose roster is this repository's compiled policy:
// each profile keeps its compiled accounts and the binding it gives the hornbook-task review step, and the committed
// login folder is replaced by a disposable folder with a synthetic account identity.
function project() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'shipped-'));
  const p = path.join(root, 'p');
  const rel = path.join(p, '.harness/releases/test');
  const subFolder = path.join(root, 'claude-sub');
  const codexHome = path.join(root, 'codex-home');
  writeFile(path.join(codexHome, 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic-token-2', account_id: 'acct-codex' } }));
  writeFile(path.join(subFolder, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'synthetic-token-1' } }));
  writeFile(path.join(subFolder, '.claude.json'), JSON.stringify({ numStartups: 1, oauthAccount: { accountUuid: 'uuid-sub-account' } }));
  const profiles = compiled().profiles.map((c) => {
    const model = c.models['hornbook-task'].review;
    const accounts = { ...c.accounts, ...(c.accounts.claude?.claudeConfigDir && { claude: { claudeConfigDir: subFolder } }), ...(c.accounts.codex && { codex: { codexHome } }) };
    const def = {
      id: c.id, modelClass: c.modelClass, accounts, providers: c.providers, efforts: { demo: { plan: model.effort } },
      models: { demo: { plan: model } }, gates: { demo: ['final-gate'] }, sessions: { demo: {} }, stepCaps: {},
    };
    writeFile(variantFile(rel, c.id, 'demo'), variant(model));
    def.variants = { demo: hashFile(variantFile(rel, c.id, 'demo')) };
    return def;
  });
  const roster = { runtime: 'profile-selection', failover: false, profiles };
  writeJson(path.join(rel, 'provider-profiles.json'), roster);
  const conventional = { provider: 'claude', model: 'opus', effort: 'high' };
  writeJson(path.join(rel, 'release.json'), { id: 'test', gates: { demo: ['final-gate'] }, sessions: { demo: {} }, tools: { archon: ARCHON }, archon: { provider: 'claude', effort: 'high', models: { demo: { plan: conventional } } }, providerProfiles: roster });
  sealRelease(rel);
  writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
  writeJson(path.join(p, '.harness/ledger.json'), { files: {}, preexisting: {}, reused: {} });
  writeFile(path.join(p, '.archon/workflows/hornbook/demo/demo.yaml'), variant(conventional));
  return { root, p, subFolder, codexHome };
}

// The Archon stand-in of test/provider-profiles-run.test.mjs: a link to this node binary (a launcher under Bun, DH-1911)
// that logs each call.
function standIn(root) {
  const home = path.join(root, 'home');
  const log = path.join(root, 'archon-calls.jsonl');
  const shim = path.join(root, 'archon-shim.cjs');
  writeFile(shim, `const fs = require('fs'); const args = process.argv.slice(1); if (process.env.HB_SHIM_LOG) fs.appendFileSync(process.env.HB_SHIM_LOG, JSON.stringify(args) + '\\n'); const sub = process.argv[2]; const out = sub === 'runs' ? '{"runs":[],"total":0}' : sub === 'status' ? '{"runs":[]}' : require('path').basename(process.argv[1] ?? '') === 'project' ? '{"projects":[]}' : '{}'; process.stdout.write(out); process.exit(0);`);
  withEnv({ HB_HOME: home, ARCHON_HOME: path.join(root, 'archon-home'), HB_SHIM_LOG: log, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
  const tool = toolPath('archon', ARCHON);
  placeStandIn(tool);
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  return { tool, calls };
}

const auth = () => ({ claude: true, codex: true });
const unmet = (report) => report.lines.filter((l) => l.startsWith('unmet:')).join('\n');

test('shipped profiles: an unset key refuses claude-api, pi, pi-openai and davero-api-key before Archon, and codex-builds and both Claude subscriptions still resolve', () => {
  const { p, root, subFolder, codexHome } = project();
  const stand = standIn(root);
  withEnv({ [KEY]: undefined, [OPENAI_KEY]: undefined, [DAVERO_KEY]: undefined });
  const env = { ...process.env };
  const outputs = [];
  for (const [requested, id, route, key] of [['claude-api', 'claude-api', 'ANTHROPIC_API_KEY', KEY], ['pi', 'pi', 'the Pi vendor anthropic', KEY], ['pi-openai', 'pi-openai', 'the Pi vendor openai', OPENAI_KEY], ['davero-api-key', 'davero-api-key', 'ANTHROPIC_API_KEY', DAVERO_KEY]]) {
    const report = preflightReport(p, 'demo', { noWorktree: true, env, auth, profile: requested });
    assert.equal(report.ok, false, report.lines.join('\n'));
    assert.equal(unmet(report), `unmet: provider profile "${id}" is unavailable: the variable ${key} it reads for ${route} is not set. Nothing was started`);
    assert.equal(report.lines.some((l) => l.startsWith('profile:')), false, 'no other profile is reported in its place');
    assert.throws(() => prepareRun(p, 'demo', '', { noWorktree: true, profile: requested }), (e) => {
      outputs.push(e.message);
      return e.message.includes(`provider profile "${id}" is unavailable`) && e.message.includes(key);
    });
    outputs.push(...report.lines);
  }
  assert.deepEqual(stand.calls(), [], 'no Archon process was started for a refused profile');
  assert.equal(fs.existsSync(path.join(p, '.harness/runs.jsonl')), false, 'no run was recorded on another profile');
  // A run without --profile takes the first allowed profile, with no key set.
  for (const [requested, id] of [[undefined, 'codex-builds'], ['claude-personal', 'claude-personal'], ['claude-subscription', 'claude-subscription']]) {
    const sub = preflightReport(p, 'demo', { noWorktree: true, env, auth, profile: requested });
    assert.equal(sub.ok, true, sub.lines.join('\n'));
    const folders = id === 'codex-builds' ? `claude ${subFolder}, codex ${codexHome}` : `claude ${subFolder}`;
    assert.ok(sub.lines.some((l) => l.startsWith(`profile: ${id} (`) && l.endsWith(`accounts ${folders})`)), sub.lines.join('\n'));
  }
});

test('shipped profiles: with the keys set all eight resolve, and their values reach no bundle, output or receipt', () => {
  const { p, root } = project();
  const stand = standIn(root);
  withEnv({ [KEY]: SENTINEL, [OPENAI_KEY]: OPENAI_SENTINEL, [DAVERO_KEY]: DAVERO_SENTINEL });
  const env = { ...process.env };
  const outputs = [];
  const scratch = [];
  for (const requested of [undefined, ...IDS]) {
    const id = requested ?? 'codex-builds';
    const report = preflightReport(p, 'demo', { noWorktree: true, env, auth, profile: requested });
    assert.equal(report.ok, true, report.lines.join('\n'));
    assert.ok(report.lines.some((l) => l.startsWith(`profile: ${id} (`)), report.lines.join('\n'));
    outputs.push(...report.lines);
    // shortcut: the launch checks a Pi vendor's child variable before the profile maps its source onto it (a src/
    // defect DH-1564 reports, not fixes), so the pi launch gets another launcher-wide value the selected key must replace.
    if (id === 'pi') withEnv({ ANTHROPIC_API_KEY: 'launcher-wide-synthetic' });
    if (id === 'pi-openai') withEnv({ OPENAI_API_KEY: 'launcher-wide-synthetic-openai' });
    const prep = prepareRun(p, 'demo', '', { noWorktree: true, profile: requested });
    assert.equal(prep.profile.id, id);
    const vendor = { pi: 'anthropic', 'pi-openai': 'openai' }[id];
    for (const lines of [report.lines, prep.warnings]) {
      const catalog = lines.filter(l => l.includes('warning: Pi catalog'));
      assert.equal(catalog.length, vendor ? 1 : 0, id);
      if (vendor) assert.ok(catalog[0].includes(`Pi catalog ${vendor}/`), catalog[0]);
    }
    if (['claude-api', 'pi'].includes(id)) assert.equal(prep.env.ANTHROPIC_API_KEY, SENTINEL, `${id} authenticates with the selected key`);
    if (id === 'davero-api-key') assert.equal(prep.env.ANTHROPIC_API_KEY, DAVERO_SENTINEL, 'davero-api-key authenticates with its own key, not claude-api\'s');
    if (id === 'pi-openai') assert.equal(prep.env.OPENAI_API_KEY, OPENAI_SENTINEL, 'pi-openai authenticates with the selected key, not the ambient one');
    outputs.push(JSON.stringify(prep.profile), ...prep.warnings);
    scratch.push(prep.where[prep.where.indexOf('--workflow-source') + 1]);
  }
  for (const text of outputs) for (const s of [SENTINEL, OPENAI_SENTINEL, DAVERO_SENTINEL]) assert.equal(text.includes(s), false, text);
  // Every file the fixture wrote (release bundle, state, run evidence, Archon and hb homes, launch sources), except
  // the linked node binary.
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.isFile() && f !== stand.tool) files.push(f);
    }
  };
  for (const dir of [root, ...scratch]) walk(dir);
  assert.ok(files.some((f) => f.endsWith('provider-profiles.json')));
  for (const f of files) for (const s of [SENTINEL, OPENAI_SENTINEL, DAVERO_SENTINEL]) assert.equal(fs.readFileSync(f, 'latin1').includes(s), false, f);
  for (const dir of scratch) removeFolder(dir);
});
