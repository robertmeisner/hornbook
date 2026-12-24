// DH-1169: an optional providerProfiles policy is compiled into a verified release bundle. The fixture project has two
// workflows (one with AI nodes and a review loop); the profile policies here use only synthetic folder and variable
// references, so no real account, key or engine is touched.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { PROVIDER_RECEIPTS } from '../src/archon-home.mjs';
import { buildRelease, checkGateRules, checkSessionRules, recoverRelease } from '../src/build.mjs';
import { providerProfileFacts, releaseFacts } from '../src/host.mjs';
import { checkProviderProfiles, loadManifest } from '../src/manifest.mjs';
import { compileProfiles, parseNodes } from '../src/models.mjs';
import { install } from '../src/project.mjs';
import { statePath } from '../src/names.mjs';
import { toolPath } from '../src/tools.mjs';
import { readJson, run, writeJson } from '../src/util.mjs';
import { validateRelease } from '../src/validate.mjs';
import { placeStandIn, requireShim } from './stand-in-binary.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
const GOLDEN = path.join(FIXTURE, 'golden');
const PLATFORM = `${process.platform}-${process.arch}`;
const PARSER = { checkGateRules, checkSessionRules, parseNodes };
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const ACCOUNTS = path.join(TEST_TMP, 'accounts');

// A copy of the fixture project; providerProfiles undefined leaves the manifest without the key.
function project({ providerProfiles, agents, providers, edit } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'profiles-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  const manifest = readJson(path.join(dir, 'harness.json'));
  if (providerProfiles !== undefined) manifest.providerProfiles = providerProfiles;
  if (agents) manifest.agents = agents;
  if (providers) manifest.providers = providers;
  writeJson(path.join(dir, 'harness.json'), manifest);
  if (edit) edit(dir, manifest);
  return dir;
}

// Each profile uses one route: a Claude subscription folder, a Codex home, a keyed Pi vendor, or a flat inline mapping.
const profiles = () => ({
  sub: { modelSet: 'claude-only', modelClass: 'frontier', accounts: { claude: { claudeConfigDir: path.join(ACCOUNTS, 'claude-personal') } } },
  codework: { mapping: { default: 'codex/gpt-6.2-sol high' }, accounts: { codex: { codexHome: path.join(ACCOUNTS, 'codex-work') } } },
  piwork: { mapping: { default: 'pi/openai/gpt-6.1-terra' }, accounts: { pi: { apiKeyEnv: { openai: 'WORK_OPENAI_API_KEY' } } } },
});
const POLICY = () => ({ profiles: profiles(), allowed: ['sub', 'codework', 'piwork'], failover: true });
const build = (dir) => buildRelease(dir, { outDir: path.join(dir, 'out') });

// The shipped workflow sources, for a profile that names the hornbook workflows (work-claude, deepseek-only).
function repoWorkflows() {
  const dir = path.join(REPO, 'components/workflows');
  return Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
}
const compileWith = (def, workflows = repoWorkflows(), agents = ['claude']) => compileProfiles(
  { archon: { provider: 'claude', model: 'opus', effort: 'high' }, agents, providerProfiles: { profiles: { p: def }, allowed: ['p'] } },
  workflows, agents);

// A journal line and its run record, as a finished run of the fixture workflow writes them.
function passedRun(dir, id, nodes) {
  const artifacts = path.join(dir, 'runs', id);
  fs.mkdirSync(artifacts, { recursive: true });
  const names = Object.keys(nodes);
  writeJson(path.join(artifacts, 'run-record.json'), {
    workflow: 'fixture-flow', verdict: 'passed',
    steps: Object.fromEntries(names.map((node) => [node, { provider: 'claude', model: 'opus', state: 'completed' }])),
    bindings: Object.fromEntries(names.map((node) => [node, { provider: 'claude', requestedModel: 'opus', effort: 'high' }])),
    spend: { nodes: Object.fromEntries(names.map((node) => [node, { usd: nodes[node], tokens: 10 }])) },
  });
  const file = statePath(dir, 'runs.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ run: id, workflow: 'fixture-flow', verdict: 'passed', artifacts })}\n`);
}

test('profile manifest: the roster compiles the allowed account references, and invalid settings are refused by field', async () => {
  const built = await build(project({ providerProfiles: POLICY(), agents: ['claude', 'codex', 'pi'] }));
  const release = readJson(path.join(built.dir, 'release.json'));
  const authority = readJson(path.join(built.dir, 'provider-profiles.json'));
  assert.deepEqual(authority, release.providerProfiles, 'release.json mirrors the hashed roster');
  assert.equal(authority.failover, true);
  assert.deepEqual(authority.profiles.map((p) => p.id), ['sub', 'codework', 'piwork'], 'compiled in allowed order');
  assert.deepEqual(authority.profiles.map((p) => [p.id, p.modelClass, p.accounts, p.providers]), [
    ['sub', 'frontier', { claude: { claudeConfigDir: path.join(ACCOUNTS, 'claude-personal') } }, ['claude']],
    ['codework', null, { codex: { codexHome: path.join(ACCOUNTS, 'codex-work') } }, ['codex']],
    ['piwork', null, { pi: { apiKeyEnv: { openai: { child: 'OPENAI_API_KEY', source: 'WORK_OPENAI_API_KEY' } } } }, ['pi']],
  ]);
  // The whole policy is inherited from a base, and a project's own replaces it whole rather than key by key.
  const base = project({ providerProfiles: POLICY() });
  const child = fs.mkdtempSync(path.join(TEST_TMP, 'inherit-'));
  const childManifest = { name: 'child', version: '1.0.0', extends: base };
  writeJson(path.join(child, 'harness.json'), childManifest);
  const inherited = loadManifest(child).providerProfiles;
  assert.deepEqual(inherited, loadManifest(base).providerProfiles);
  const own = { profiles: { only: { modelSet: 'claude-only', accounts: { claude: { claudeConfigDir: path.join(ACCOUNTS, 'only') } } } }, allowed: ['only'] };
  writeJson(path.join(child, 'harness.json'), { ...childManifest, providerProfiles: own });
  assert.deepEqual(loadManifest(child).providerProfiles, own);
  // The work-claude set is the API route: its account reference names the source of the child's ANTHROPIC_API_KEY.
  const work = compileWith({ modelSet: 'work-claude', accounts: { claude: { apiKeyEnv: { anthropic: 'WORK_ANTHROPIC_API_KEY' } } } });
  assert.deepEqual(work.profiles[0].accounts, { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: 'WORK_ANTHROPIC_API_KEY' } } } });
  // The resolved effort map travels with each variant for DH-1173.
  assert.equal(authority.profiles[1].efforts['fixture-flow'].plan, 'high');

  const refuses = (policy, pattern, message) => {
    const dir = project({ providerProfiles: policy, agents: ['claude', 'codex', 'pi'] });
    assert.throws(() => loadManifest(dir), pattern, message);
  };
  const withProfile = (def, extra = {}) => ({ ...POLICY(), profiles: { sub: def }, allowed: ['sub'], ...extra });
  refuses(withProfile({ modelSet: 'claude-only' }, { profiles: { Bad: { modelSet: 'claude-only' } }, allowed: ['Bad'] }), /providerProfiles\.profiles\.Bad: a profile id must match/);
  refuses(withProfile({ modelSet: 'claude-only', token: 'x' }), /providerProfiles\.profiles\.sub\.token is not a setting/);
  refuses(withProfile({ modelSet: 'claude-only', accounts: { openai: {} } }), /providerProfiles\.profiles\.sub\.accounts\.openai is not a provider/);
  refuses(withProfile({ modelSet: 'claude-only', accounts: { claude: { apiKey: 'synthetic-credential-value' } } }), /providerProfiles\.profiles\.sub\.accounts\.claude\.apiKey is not a supported claude account reference/);
  // A credential supplied as a value is refused and never repeated in the message.
  const secret = 'synthetic-credential-value';
  const credential = withProfile({ modelSet: 'claude-only', accounts: { claude: { apiKeyEnv: { anthropic: secret } } } });
  assert.throws(() => loadManifest(project({ providerProfiles: credential })), (err) => {
    assert.match(err.message, /providerProfiles\.profiles\.sub\.accounts\.claude\.apiKeyEnv\.anthropic must name an environment variable, not a credential value/);
    assert.equal(err.message.includes(secret), false, 'the refusal omits the supplied value');
    return true;
  });
  for (const [provider, field] of [['claude', 'claudeConfigDir'], ['codex', 'codexHome']]) {
    for (const value of ['/fixture/$USER', 'relative/.claude', '.claude', './x', '~', '~name/x', '$HOME/x', '~/${USER}']) {
      const policy = withProfile({ modelSet: 'claude-only', accounts: { [provider]: { [field]: value } } });
      assert.throws(() => checkProviderProfiles(policy), (err) => {
        assert.equal(err.message, `the manifest: providerProfiles.profiles.sub.accounts.${provider}.${field} must be an absolute folder path or start with ~/`);
        return true;
      }, value);
    }
  }
  refuses(withProfile({ modelSet: 'claude-only', accounts: { claude: { claudeConfigDir: '/a', apiKeyEnv: { anthropic: 'A_B' } } } }), /sets both claudeConfigDir and apiKeyEnv/);
  refuses(withProfile({ modelSet: 'claude-only' }, { allowed: [] }), /providerProfiles\.allowed must be a nonempty ordered list/);
  refuses(withProfile({ modelSet: 'claude-only' }, { allowed: ['nope'] }), /providerProfiles\.allowed\[0\] names "nope", which is not a defined profile/);
  refuses(withProfile({ modelSet: 'claude-only' }, { allowed: ['sub', 'sub'] }), /providerProfiles\.allowed names sub more than once/);
  refuses(withProfile({ modelSet: 'claude-only' }, { failover: 'yes' }), /providerProfiles\.failover must be true or false/);
  refuses(withProfile({ modelSet: 'claude-only', mapping: { default: 'claude/opus' } }), /must set exactly one of modelSet or mapping/);
  refuses({ profiles: { p: { mapping: { default: 'pi/openai/gpt-6.1-terra' }, accounts: { pi: { apiKeyEnv: { nope: 'A_B' } } } } }, allowed: ['p'] },
    /providerProfiles\.profiles\.p\.accounts\.pi\.apiKeyEnv\.nope is not a Pi vendor/);

  // Account requirements are checked against the providers the profile's own mapping uses.
  assert.throws(() => compileWith({ modelSet: 'claude-only' }), /providerProfiles\.profiles\.p: mapped Claude subscription steps require accounts\.claude\.claudeConfigDir/);
  assert.throws(() => compileWith({ modelSet: 'work-claude', accounts: { claude: { claudeConfigDir: '/a' } } }), /the work-claude set uses the API route, so it excludes accounts\.claude\.claudeConfigDir/);
  assert.throws(() => compileWith({ modelSet: 'work-claude' }), /the work-claude set requires accounts\.claude\.apiKeyEnv\.anthropic/);
  assert.throws(() => compileWith({ modelSet: 'deepseek-only', accounts: { claude: { claudeConfigDir: '/a' } } }), /a DeepSeek profile authenticates with DEEPSEEK_API_KEY/);
  assert.throws(() => compileWith({ mapping: { default: 'codex/gpt-6.2-sol' } }, repoWorkflows(), ['claude', 'codex']), /mapped Codex steps require accounts\.codex\.codexHome/);
  assert.throws(() => compileWith({ mapping: { default: 'pi/openai/gpt-6.1-terra' } }, repoWorkflows(), ['claude', 'pi']), /the Pi vendor openai requires accounts\.pi\.apiKeyEnv\.openai/);
  // A keyless vendor needs no entry, and one is refused.
  const keyless = project({
    providerProfiles: { profiles: { p: { mapping: { default: 'pi/local/qwen' }, accounts: { pi: { apiKeyEnv: { local: 'LOCAL_KEY' } } } } }, allowed: ['p'] },
    agents: ['claude', 'pi'], providers: { pi: { keys: { local: null } } },
  });
  assert.throws(() => loadManifest(keyless), /providerProfiles\.profiles\.p\.accounts\.pi\.apiKeyEnv\.local: vendor local needs no key, so omit the entry/);
});

// A stand-in engine that checks the providers seeded into its throwaway home and fails a workflow whose file holds the
// configured sentinel, naming the workflow. It records the seeded providers and argv as the scratch setup trace.
const ENGINE = `const fs = require('fs'), path = require('path'), crypto = require('crypto');
const parts = process.execPath.split(path.sep);
if (parts.includes('tools') && parts.includes('archon')) {
  const home = process.env.ARCHON_HOME ?? '';
  const argv = process.argv.slice(1);
  const at = argv.indexOf('--cwd');
  const cwd = at < 0 ? process.cwd() : argv[at + 1];
  const workflow = argv[argv.indexOf('workflows') + 1];
  const problems = [], seeded = [];
  for (const id of (process.env.VALIDATE_PROVIDERS ?? '').split(',').filter(Boolean)) {
    let receipt = null;
    try { receipt = JSON.parse(fs.readFileSync(path.join(home, ...${JSON.stringify(PROVIDER_RECEIPTS)}, 'provider-' + id, 'receipt.json'), 'utf8')); } catch {}
    const files = receipt?.files ?? [];
    const ok = files.length > 0 && files.every((f) => {
      try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(home, ${JSON.stringify(PROVIDER_RECEIPTS[0])}, f.path))).digest('hex') === f.sha256; } catch { return false; }
    });
    if (ok) seeded.push(id); else problems.push("Provider '" + id + "' is not installed. Add it with: archon provider add " + id);
  }
  let text = '';
  try { text = fs.readFileSync(path.join(cwd, '.archon/workflows/hornbook', workflow, workflow + '.yaml'), 'utf8'); } catch {}
  const failed = Boolean(process.env.VALIDATE_FAIL_TEXT) && text.includes(process.env.VALIDATE_FAIL_TEXT);
  if (failed) problems.push('engine check failed for ' + workflow);
  if (process.env.VALIDATE_EVIDENCE) fs.appendFileSync(process.env.VALIDATE_EVIDENCE, JSON.stringify({ seeded, workflow, failed }) + '\\n');
  if (problems.length) { fs.writeSync(2, problems.join('\\n') + '\\n'); process.exit(1); }
  process.exit(0);
}
`;

// A provider receipt and its executable, as Archon installs one in a home.
function installProvider(base, id, version = '0.14.0') {
  const plugins = path.join(base, PROVIDER_RECEIPTS[0]);
  const exe = path.join(plugins, `archon-provider-${id}`);
  fs.mkdirSync(plugins, { recursive: true });
  fs.writeFileSync(exe, `provider ${id}\n`);
  const dir = path.join(base, ...PROVIDER_RECEIPTS, `provider-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'receipt.json'), {
    schemaVersion: 1, tag: `v${version}`,
    manifest: { schemaVersion: 1, name: `provider-${id}`, executable: `archon-provider-${id}`, kind: 'provider' },
    files: [{ path: `archon-provider-${id}`, sha256: createHash('sha256').update(fs.readFileSync(exe)).digest('hex') }],
  });
}

// The engine rig: the pinned 0.14.0 executable is this Node binary with a --require shim, and its home holds receipts for
// all three maintained providers.
function engineRig() {
  const base = fs.mkdtempSync(path.join(TEST_TMP, 'engine-'));
  for (const id of ['claude', 'codex', 'pi']) installProvider(base, id);
  const tool = { version: '0.14.0', bin: { [PLATFORM]: path.basename(process.execPath) } };
  const bin = toolPath('archon', tool);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
  const shim = path.join(base, 'engine-shim.cjs');
  fs.writeFileSync(shim, ENGINE);
  const evidence = path.join(base, 'seeded.jsonl');
  return { tool, evidence, run: (wanted, fn) => withEnv({ ARCHON_HOME: base, NODE_OPTIONS: requireShim(shim), VALIDATE_PROVIDERS: wanted, VALIDATE_EVIDENCE: evidence }, fn) };
}
async function withEnv(values, fn) {
  const saved = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  Object.assign(process.env, values);
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
const withTmp = async (fn) => {
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'os-tmp-'));
  const saved = Object.fromEntries(['TEMP', 'TMP', 'TMPDIR'].map((v) => [v, process.env[v]]));
  try { for (const v of Object.keys(saved)) process.env[v] = tmp; return await fn(); }
  finally { for (const [v, value] of Object.entries(saved)) { if (value === undefined) delete process.env[v]; else process.env[v] = value; } }
};
const pinned = (releaseDir, tool) => {
  const file = path.join(releaseDir, 'release.json');
  writeJson(file, { ...readJson(file), tools: { archon: tool } });
};
const results = (res, prefix) => res.results.filter((r) => r.name.startsWith(prefix));

test('profile rendering: both valid variants pass validation, only the conventional render is discovered, and the non-first failure names its profile', async () => {
  const rig = engineRig();
  // Baseline: no providerProfiles policy, so the release carries no roster and validation sees the conventional render only.
  const baseline = await build(project());
  assert.equal('providerProfiles' in readJson(path.join(baseline.dir, 'release.json')), false);
  assert.equal(providerProfileFacts(readJson(path.join(baseline.dir, 'release.json')), baseline.dir, PARSER), null);
  pinned(baseline.dir, rig.tool);
  const baseResult = await withTmp(() => rig.run('claude', () => validateRelease(baseline.dir, (cmd, args, opts) => run(cmd, args, opts))));
  const baseValidation = results(baseResult, 'archon validate ');
  assert.deepEqual(baseValidation.map((r) => r.name), ['archon validate fixture-bash', 'archon validate fixture-flow']);
  assert.ok(baseValidation.every((r) => r.ok), JSON.stringify(baseValidation));

  // A node that continues its source's session, so a profile mapping another provider for it forces the fallback.
  const resumeEdit = (root) => fs.appendFileSync(path.join(root, 'workflows/fixture-flow/fixture-flow.yaml'),
    '\n  - id: follow\n    depends_on: [plan]\n    context: { resume: plan }\n    prompt: continue the plan\n');
  // Two valid profiles: both variants are accepted under their own names, while ordinary discovery keeps the conventional render.
  const validPolicy = () => ({
    profiles: {
      first: { modelSet: 'claude-only', accounts: { claude: { claudeConfigDir: path.join(ACCOUNTS, 'first') } } },
      second: {
        mapping: { default: 'codex/gpt-6.2-sol high', 'fixture-flow.follow': 'claude/opus high' },
        accounts: { codex: { codexHome: '~/.codex-x' }, claude: { claudeConfigDir: '~/.claude-x' } },
      },
    },
    allowed: ['first', 'second'],
  });
  const valid = await build(project({ providerProfiles: validPolicy(), agents: ['claude', 'codex'], edit: resumeEdit }));
  const validRelease = readJson(path.join(valid.dir, 'release.json'));
  assert.deepEqual(Object.keys(validRelease.gates).sort(), ['fixture-bash', 'fixture-flow'], 'the conventional render is the discovered set');
  const validFacts = providerProfileFacts(validRelease, valid.dir, PARSER);
  assert.deepEqual(validFacts.profiles.map((p) => p.id), ['first', 'second']);
  // The second profile maps the continued node to another provider, so its render starts it fresh and records the fact.
  const second = validFacts.profiles[1];
  assert.deepEqual(second.accounts, validPolicy().profiles.second.accounts);
  assert.deepEqual(validRelease.providerProfiles.profiles[1].accounts, second.accounts);
  assert.deepEqual(second.sessionFallbacks['fixture-flow'], [{ node: 'follow', source: 'plan' }]);
  assert.match(read(path.join(valid.dir, 'provider-profiles/second/fixture-flow.yaml')), /- id: follow\n    provider: claude\n    model: "opus"\n    effort: high\n    depends_on: \[plan\]\n    context: fresh/);
  assert.equal(validFacts.profiles[0].sessionFallbacks['fixture-flow'], undefined, 'the first profile keeps its one bindings');
  assert.match(read(path.join(valid.dir, 'provider-profiles/first/fixture-flow.yaml')), /- id: follow\n    provider: claude\n    model: "opus"\n    effort: high\n    depends_on: \[plan\]\n    context: \{ resume: plan \}/);
  // Ordinary installed discovery carries only the conventional workflow files.
  const installed = path.join(valid.dir, 'archon/hornbook');
  assert.deepEqual(fs.readdirSync(installed).sort(), ['.shared', 'fixture-bash', 'fixture-flow']);
  pinned(valid.dir, rig.tool);
  const validResult = await withTmp(() => rig.run('claude,codex', () => validateRelease(valid.dir, (cmd, args, opts) => run(cmd, args, opts))));
  const profileSteps = results(validResult, 'archon validate first/').concat(results(validResult, 'archon validate second/'));
  assert.deepEqual(profileSteps.map((r) => r.name), [
    'archon validate first/fixture-bash', 'archon validate first/fixture-flow',
    'archon validate second/fixture-bash', 'archon validate second/fixture-flow',
  ]);
  assert.ok(profileSteps.every((r) => r.ok), JSON.stringify(profileSteps));
  assert.ok(results(validResult, 'archon validate ').filter((r) => !r.name.includes('/')).every((r) => r.ok), JSON.stringify(validResult.results));

  // A render the engine rejects is named by its profile, and only the non-first profile fails.
  const failingPolicy = () => {
    const p = validPolicy();
    p.profiles.second.mapping.default = 'codex/engine-sentinel high';
    return p;
  };
  const failing = await build(project({ providerProfiles: failingPolicy(), agents: ['claude', 'codex'], edit: resumeEdit }));
  pinned(failing.dir, rig.tool);
  const failingResult = await withTmp(() => rig.run('claude,codex', () => withEnv({ VALIDATE_FAIL_TEXT: 'engine-sentinel' }, () => validateRelease(failing.dir, (cmd, args, opts) => run(cmd, args, opts)))));
  const named = results(failingResult, 'archon validate ').find((r) => r.name === 'archon validate second/fixture-flow');
  assert.ok(named && named.ok === false, JSON.stringify(failingResult.results));
  assert.match(named.detail, /engine check failed for fixture-flow/);
  assert.ok(results(failingResult, 'archon validate first/fixture-flow').every((r) => r.ok), 'the first profile is accepted');
});

test('profile release identity: the bundle is verified against its hashed authority, and recovery reproduces it after the run history changes', async () => {
  const dir = project({ providerProfiles: POLICY(), agents: ['claude', 'codex', 'pi'] });
  // Five passed runs measure the Claude profile's plan step, so its variant carries a derived cap.
  for (let i = 0; i < 5; i++) passedRun(dir, `r${i}`, { plan: 2, build: 0, 'review-r1': 0.5 });
  const built = await build(dir);
  const releaseFile = path.join(built.dir, 'release.json');
  const release = readJson(releaseFile);
  const authority = readJson(path.join(built.dir, 'provider-profiles.json'));
  assert.deepEqual(authority, release.providerProfiles);
  assert.deepEqual(providerProfileFacts(release, built.dir, PARSER).profiles.map((p) => p.id), ['sub', 'codework', 'piwork']);
  // The profile's cap was derived by its own binding: the same claude/opus/high plan step, capped from the measured runs.
  const plan = authority.profiles[0].stepCaps['fixture-flow'].plan;
  assert.deepEqual([plan.usd, plan.samples], [4, 5]);
  // release.json is not hashed, so a change to its mirrored roster is refused against the hashed authority.
  const mirror = structuredClone(release);
  mirror.providerProfiles.profiles[0].accounts.claude.claudeConfigDir = path.join(ACCOUNTS, 'someone-else');
  assert.throws(() => providerProfileFacts(mirror, built.dir, PARSER), /release\.json disagrees with the hashed roster in provider-profiles\.json/);
  // A changed variant byte is refused against its recorded hash.
  const variant = path.join(built.dir, 'provider-profiles/sub/fixture-flow.yaml');
  const saved = fs.readFileSync(variant);
  fs.appendFileSync(variant, '# changed\n');
  assert.throws(() => providerProfileFacts(release, built.dir, PARSER), /profile sub variant fixture-flow differs from its recorded bytes/);
  fs.writeFileSync(variant, saved);

  // Record the activation (and with it the per-profile caps), then change the local run history and lose the release.
  install(dir, built.dir);
  const active = readJson(statePath(dir, 'active.json'));
  assert.deepEqual(Object.keys(active.providerProfileCaps ?? {}), ['sub', 'codework', 'piwork']);
  passedRun(dir, 'later', { plan: 9, build: 0, 'review-r1': 9 });
  fs.rmSync(statePath(dir, 'releases', built.id), { recursive: true, force: true });
  // A fresh build with the changed history would differ; only the recorded caps reproduce the original bundle.
  await assert.rejects(build(dir), /already exists with different content; bump the version/);
  assert.equal(await recoverRelease(dir), true);
  const restored = statePath(dir, 'releases', built.id);
  assert.equal(readJson(path.join(restored, 'release.json')).content, release.content);
  assert.deepEqual(readJson(path.join(restored, 'provider-profiles.json')), authority);
  assert.deepEqual(providerProfileFacts(readJson(path.join(restored, 'release.json')), restored, PARSER).profiles.map((p) => p.id), ['sub', 'codework', 'piwork']);
});

test('profile providers: the scratch setup seeds the deduplicated union from the checked bundle, and the conventional set alone without profiles', async () => {
  const rig = engineRig();
  const baseline = await build(project());
  pinned(baseline.dir, rig.tool);
  await withTmp(() => rig.run('claude', () => validateRelease(baseline.dir, (cmd, args, opts) => run(cmd, args, opts))));
  const before = fs.readFileSync(rig.evidence, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(before.length > 0);
  for (const line of before) assert.deepEqual(line.seeded, ['claude'], 'the baseline seeds the conventional provider only');

  const profiled = await build(project({ providerProfiles: POLICY(), agents: ['claude', 'codex', 'pi'] }));
  pinned(profiled.dir, rig.tool);
  await withTmp(() => rig.run('claude,codex,pi', () => validateRelease(profiled.dir, (cmd, args, opts) => run(cmd, args, opts))));
  const after = fs.readFileSync(rig.evidence, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).slice(before.length);
  assert.ok(after.length > 0);
  for (const line of after) assert.deepEqual(line.seeded, ['claude', 'codex', 'pi'], 'the union is deduplicated and comes from the checked roster');
  // The provider set comes from the checked bundle: a release.json mirror that disagrees is refused before validation seeds anything.
  const tampered = path.join(profiled.dir, 'release.json');
  const original = readJson(tampered);
  writeJson(tampered, { ...original, providerProfiles: { ...original.providerProfiles, profiles: original.providerProfiles.profiles.slice(0, 1) } });
  const refused = await withTmp(() => rig.run('claude,codex,pi', () => validateRelease(profiled.dir, (cmd, args, opts) => run(cmd, args, opts))));
  assert.ok(refused.results.some((r) => r.name === 'provider profiles' && r.ok === false), JSON.stringify(refused.results));
  writeJson(tampered, original);
});

test('profile validation keeps ambient credentials out of the profiled Claude probe', async () => {
  const dir = project({
    providerProfiles: POLICY(), agents: ['claude', 'codex', 'pi'],
    edit: (root) => {
      writeJson(path.join(root, 'plugin/.claude-plugin/plugin.json'), { name: 'sample', version: '1.0.0' });
      const manifest = readJson(path.join(root, 'harness.json'));
      manifest.components.sample = { kind: 'plugin', source: { type: 'local', path: 'plugin' } };
      writeJson(path.join(root, 'harness.json'), manifest);
    },
  });
  const built = await build(dir);
  const calls = [];
  const runCommand = (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts.env });
    return { ok: true, status: 0, stdout: args.includes('stream-json') ? JSON.stringify({ subtype: 'init', plugins: [] }) : '', stderr: '' };
  };
  await withEnv({ ANTHROPIC_API_KEY: 'synthetic-ambient', DEEPSEEK_API_KEY: 'synthetic-ambient', ANTHROPIC_BASE_URL: 'https://example.invalid' },
    () => withTmp(() => validateRelease(built.dir, runCommand)));
  // The session probe is the call that gets an environment; the plugin validate call inherits the caller's.
  const probes = calls.filter((c) => c.cmd === 'claude' && c.env);
  assert.ok(probes.length > 0);
  for (const probe of probes) {
    assert.equal(probe.env.ANTHROPIC_API_KEY, undefined, 'no ambient API key reaches the probe');
    assert.equal(probe.env.DEEPSEEK_API_KEY, undefined);
    assert.equal(probe.env.ANTHROPIC_BASE_URL, undefined);
    assert.ok(probe.env.CLAUDE_CONFIG_DIR, 'the probe runs on its own disposable config folder');
  }
});

// DH-1531: profile variants are validated beside other checks, each in its own copy of the disposable project.
test('profile validation: each variant sees its own bytes while other validations are in flight, and the project keeps its own render', async () => {
  const rig = engineRig();
  const built = await build(project({ providerProfiles: POLICY(), agents: ['claude', 'codex', 'pi'] }));
  pinned(built.dir, rig.tool);
  const release = readJson(path.join(built.dir, 'release.json'));
  const bin = toolPath('archon', rig.tool);
  const installed = (cwd, workflow) => path.join(cwd, '.archon/workflows/hornbook', workflow, `${workflow}.yaml`);
  const conventional = (workflow) => fs.readFileSync(path.join(built.dir, 'archon/hornbook', workflow, `${workflow}.yaml`), 'utf8');
  const expected = [
    ...Object.keys(release.gates).map((workflow) => ({ label: workflow, workflow, bytes: conventional(workflow) })),
    ...providerProfileFacts(release, built.dir, PARSER).profiles.flatMap((profile) => Object.keys(profile.variants).map((workflow) => ({
      label: `${profile.id}/${workflow}`, workflow, bytes: fs.readFileSync(path.join(built.dir, 'provider-profiles', profile.id, `${workflow}.yaml`), 'utf8'),
    }))),
  ];
  assert.ok(expected.length > Object.keys(release.gates).length, 'the release carries profile variants');
  const calls = [];
  let inFlight = 0;
  const runCommand = async (cmd, args) => {
    if (cmd !== bin || args.includes('--json')) return { ok: true, status: 0, stdout: '', stderr: '' };
    const cwd = args[args.indexOf('--cwd') + 1], workflow = args[2];
    const call = { cwd, workflow, start: fs.readFileSync(installed(cwd, workflow), 'utf8') };
    calls.push(call);
    inFlight++;
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
    call.others = inFlight - 1;
    call.end = fs.readFileSync(installed(cwd, workflow), 'utf8');
    // The disposable project's own file stays the conventional render while variants are validated.
    call.project = fs.readFileSync(installed(calls[0].cwd, workflow), 'utf8');
    inFlight--;
    return { ok: true, status: 0, stdout: '', stderr: '' };
  };
  const result = await withTmp(() => validateRelease(built.dir, runCommand));
  assert.deepEqual(calls.map((c) => c.workflow), expected.map((e) => e.workflow));
  calls.forEach((call, i) => {
    assert.equal(call.start, expected[i].bytes, `${expected[i].label} starts on its own bytes`);
    assert.equal(call.end, expected[i].bytes, `${expected[i].label} keeps its own bytes while others run`);
    assert.equal(call.project, conventional(call.workflow), `the project's ${call.workflow} is unchanged during ${expected[i].label}`);
  });
  const variants = calls.slice(Object.keys(release.gates).length);
  assert.ok(variants.some((c) => c.others > 0), 'variant validations overlap others');
  assert.equal(new Set(variants.map((c) => c.cwd).concat(calls[0].cwd)).size, variants.length + 1, 'each variant runs in its own copy of the project');
  assert.deepEqual(results(result, 'archon validate ').map((r) => r.name), expected.map((e) => `archon validate ${e.label}`));
});

// DH-2821: the record beside the hashed bundle, of the model that builds, for each profile and for a run without one.
const HORNBOOK_TASK = `name: hornbook-task
description: Fixture with its own building step.
provider: {{provider}}
model: {{model}}
effort: {{effort}}
nodes:
  - id: start # hb:gate
    bash: echo start

  - id: implement
    depends_on: [start]
    context: fresh
    prompt: |
      Build it with {{skill:x}}.
`;
const withTaskFlow = (dir) => {
  fs.mkdirSync(path.join(dir, 'workflows/hornbook-task'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'workflows/hornbook-task/hornbook-task.yaml'), HORNBOOK_TASK);
};
test('the release records the class of the model that builds, not the label of the profile', async () => {
  const labelled = {
    'label-strong': { mapping: { default: 'claude/sonnet high' }, modelClass: 'frontier', accounts: { claude: { claudeConfigDir: path.join(ACCOUNTS, 'claude-a') } } },
    'label-mid': { mapping: { default: 'claude/opus high' }, modelClass: 'mid', accounts: { claude: { claudeConfigDir: path.join(ACCOUNTS, 'claude-b') } } },
  };
  const recordOf = async (options) => readJson(path.join((await build(project({ edit: withTaskFlow, ...options }))).dir, 'release.json')).buildModels;
  assert.deepEqual(await recordOf({ providerProfiles: { profiles: labelled, allowed: ['label-strong', 'label-mid'] } }), {
    default: { model: 'sonnet', class: 'mid' },
    profiles: { 'label-strong': { model: 'sonnet', class: 'mid' }, 'label-mid': { model: 'opus', class: 'frontier' } },
  });
  assert.deepEqual(await recordOf({}), { default: { model: 'opus', class: 'frontier' } });
});

test('a rebuild of the same version with other modelClasses asks for a new version and keeps the record', async () => {
  const dir = project({ edit: withTaskFlow });
  const first = await build(dir);
  assert.equal((await build(dir)).unchanged, true);
  writeJson(path.join(dir, 'harness.json'), { ...readJson(path.join(dir, 'harness.json')), modelClasses: { opus: 'mid' } });
  await assert.rejects(build(dir), /already exists with a different modelClasses setting; bump the version/);
  assert.equal(readJson(path.join(first.dir, 'release.json')).buildModels.default.class, 'frontier');
});
