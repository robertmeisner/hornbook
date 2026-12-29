import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { launchEnv, runEnv } from '../src/archon.mjs';
import { buildRelease } from '../src/build.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { SETS_DIR, applyModels, modelSets, readModelSet, resolveModels } from '../src/models.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { guideText } from './guide-text.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
const GOLDEN = path.join(FIXTURE, 'golden');
const HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));
process.env.HB_HOME = HOME;

const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const manifest = loadManifest(REPO);
// Picks with no effort in the mapping take this repository's archon effort; fixture and explicitly mapped efforts keep theirs.
const repo = (pick) => ({ ...pick, effort: manifest.archon.effort });
const OPUS = { provider: 'claude', model: 'opus', effort: 'high' };
const SOL = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' };
const sol = (effort) => ({ ...SOL, effort });
// The mix set resolved against this repository's workflows; test/models.test.mjs checks the same object.
const MIX = {
  'hornbook-adjudicate': { propose: sol('high') },
  'hornbook-conflict': { resolve: repo(OPUS), repair: repo(OPUS) },
  'hornbook-groom': { draft: repo(OPUS), 'grill-structure': sol('medium'), 'grill-risk': sol('high'), synthesize: { ...OPUS, effort: 'medium' } },
  'hornbook-integrate': {},
  'hornbook-recheck': { review: sol('high') },
  'hornbook-judge': { judge: repo(OPUS) },
  'hornbook-tryout': { choose: repo(OPUS), 'search-1': repo(OPUS), 'search-2': repo(OPUS), 'search-3': repo(OPUS), refute: repo(OPUS) },
  'hornbook-maintain': { report: repo(OPUS) },
  'hornbook-retro': { report: repo(OPUS) },
  'hornbook-selftest': {},
  'hornbook-task': { implement: repo(OPUS), 'implement-continue': repo(OPUS), review: sol('high'), fix: repo(OPUS) },
};

// A copy of the fixture project; modelSet undefined leaves harness.json without the key.
function project({ modelSet, agents, models } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'model-sets-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  const m = readJson(path.join(dir, 'harness.json'));
  if (modelSet !== undefined) m.modelSet = modelSet;
  if (agents) m.agents = agents;
  writeJson(path.join(dir, 'harness.json'), m);
  if (models !== undefined) writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}

const build = (dir, outDir = 'out') => buildRelease(dir, { outDir: path.join(dir, outDir) });
const releaseOf = (rel) => readJson(path.join(rel, 'release.json'));
const identityOf = (rel) => readJson(path.join(rel, 'archon/hornbook/.shared/identity.json'));
const flowOf = (rel) => read(path.join(rel, 'archon/hornbook/fixture-flow/fixture-flow.yaml'));
const FLOW_NODES = ['plan', 'build', 'review', 'review-security'];
const every = (pick) => ({ 'fixture-flow': Object.fromEntries(FLOW_NODES.map((n) => [n, pick])), 'fixture-bash': {} });
const lineOf = (name, key) => read(path.join(SETS_DIR, `${name}.yaml`)).split('\n').findIndex((l) => l.startsWith(`${key}:`)) + 1;
const body = (name) => read(path.join(SETS_DIR, `${name}.yaml`)).split('\n').filter((l) => l && !l.startsWith('#'));

test('the builder ships ten model sets, each with one comment line', () => {
  assert.deepEqual(fs.readdirSync(SETS_DIR).sort(), ['claude-only.yaml', 'codex-astra.yaml', 'codex-sol.yaml', 'deepseek-only.yaml', 'mix.yaml', 'openai-only.yaml', 'sonnet-only.yaml', 'terra-haiku.yaml', 'terra-sol-api.yaml', 'work-claude.yaml']);
  assert.deepEqual(modelSets(), ['claude-only', 'codex-astra', 'codex-sol', 'deepseek-only', 'mix', 'openai-only', 'sonnet-only', 'terra-haiku', 'terra-sol-api', 'work-claude']);
  assert.deepEqual(body('sonnet-only'), ['default: claude/sonnet high']);
  for (const name of modelSets()) assert.match(read(path.join(SETS_DIR, `${name}.yaml`)), /^# [^\n]+\n[^#]/, name);
  assert.equal(read(path.join(SETS_DIR, 'terra-sol-api.yaml')).split('\n').filter((line) => line.startsWith('#')).length, 1);
  assert.deepEqual(body('claude-only'), ['default: claude/opus']);
  assert.deepEqual(body('openai-only'), ['default: codex/gpt-6.1-sol']);
  assert.equal(read(path.join(SETS_DIR, 'codex-sol.yaml')).split('\n').filter((line) => line.startsWith('#')).length, 1);
  assert.deepEqual(body('codex-sol'), [
    'default: codex/gpt-6.2-sol high',
    'hornbook-groom.draft: codex/gpt-6.2-sol max',
    'hornbook-groom.grill-structure: codex/gpt-6.2-sol max',
    'hornbook-groom.grill-risk: codex/gpt-6.2-sol max',
    'hornbook-groom.synthesize: codex/gpt-6.2-sol max',
    'hornbook-task.review: codex/gpt-6.2-sol max',
    'hornbook-recheck.review: codex/gpt-6.2-sol max',
    'hornbook-adjudicate.propose: codex/gpt-6.2-sol max',
  ]);
  assert.deepEqual(body('codex-astra'), [
    'default: codex/gpt-6.3-astra medium',
    'hornbook-task.implement: codex/gpt-6.3-astra low',
    'hornbook-task.implement-continue: codex/gpt-6.3-astra low',
    'hornbook-task.fix: codex/gpt-6.3-astra low',
  ]);
  assert.deepEqual(body('deepseek-only'), ['default: claude/deepseek-flash']);
  assert.deepEqual(body('work-claude'), [
    'default: claude/claude-sonnet-5-5',
    'hornbook-task.review: claude/claude-opus-5-5 high',
    'hornbook-recheck.review: claude/claude-opus-5-5 high',
    'hornbook-task.fix: claude/claude-haiku-5-5',
    'hornbook-groom.synthesize: claude/claude-haiku-5-5',
    'hornbook-adjudicate.propose: claude/claude-haiku-5-5',
  ]);
  assert.deepEqual(body('terra-haiku'), ['default: codex/gpt-6.1-terra', 'hornbook-groom.draft: claude/haiku medium']);
  assert.deepEqual(body('terra-sol-api'), [
    'default: pi/openai/gpt-6.1-terra',
    'hornbook-task.review: pi/openai/gpt-6.2-sol xhigh',
    'hornbook-groom.grill-risk: pi/openai/gpt-6.2-sol xhigh',
    'hornbook-groom.grill-structure: pi/openai/gpt-6.2-sol xhigh',
    'hornbook-adjudicate.propose: pi/openai/gpt-6.2-sol xhigh',
    'hornbook-recheck.review: pi/openai/gpt-6.2-sol xhigh',
  ]);
  assert.deepEqual(body('mix'), [
    'default: claude/opus',
    'hornbook-task.review: codex/gpt-6.1-sol high',
    'hornbook-groom.grill-risk: codex/gpt-6.1-sol high',
    'hornbook-groom.grill-structure: codex/gpt-6.1-sol medium',
    'hornbook-adjudicate.propose: codex/gpt-6.1-sol high',
    'hornbook-recheck.review: codex/gpt-6.1-sol high',
  ]);
});

test("each set resolves against this repository's workflows; mix gives the mix split and openai-only renders no #hb-claude line", () => {
  const dir = path.join(REPO, 'components/workflows');
  const workflows = Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
  const resolve = (mapping) => resolveModels(mapping, workflows, manifest.archon, manifest.agents);
  assert.deepEqual(resolve(readModelSet('mix')), MIX);
  const all = (pick, models) => {
    // The groom synthesis hints its own effort (hb_effort: medium), which stands in for the repository's.
    for (const [w, nodes] of Object.entries(models)) for (const [n, got] of Object.entries(nodes)) assert.deepEqual(got, `${w}.${n}` === 'hornbook-groom.synthesize' ? { ...pick, effort: 'medium' } : pick, `${w}.${n}`);
  };
  const claude = resolve(readModelSet('claude-only'));
  all(repo(OPUS), claude);
  assert.ok(Object.keys(claude['hornbook-task']).includes('implement'));
  // Work Claude: Sonnet 5.5 by default, Opus 5.5 high on the two reviews, Haiku 5.5 on the supporting steps.
  const wc = (model, effort) => ({ provider: 'claude', model, effort });
  assert.deepEqual(resolve(readModelSet('work-claude')), {
    'hornbook-adjudicate': { propose: wc('claude-haiku-5-5', manifest.archon.effort) },
    'hornbook-conflict': { resolve: wc('claude-sonnet-5-5', manifest.archon.effort), repair: wc('claude-sonnet-5-5', manifest.archon.effort) },
    'hornbook-groom': { draft: wc('claude-sonnet-5-5', manifest.archon.effort), 'grill-structure': wc('claude-sonnet-5-5', manifest.archon.effort), 'grill-risk': wc('claude-sonnet-5-5', manifest.archon.effort), synthesize: wc('claude-haiku-5-5', 'medium') },
    'hornbook-integrate': {},
    'hornbook-recheck': { review: wc('claude-opus-5-5', 'high') },
    'hornbook-judge': { judge: wc('claude-sonnet-5-5', manifest.archon.effort) },
    'hornbook-tryout': { choose: wc('claude-sonnet-5-5', manifest.archon.effort), 'search-1': wc('claude-sonnet-5-5', manifest.archon.effort), 'search-2': wc('claude-sonnet-5-5', manifest.archon.effort), 'search-3': wc('claude-sonnet-5-5', manifest.archon.effort), refute: wc('claude-sonnet-5-5', manifest.archon.effort) },
    'hornbook-maintain': { report: wc('claude-sonnet-5-5', manifest.archon.effort) },
    'hornbook-retro': { report: wc('claude-sonnet-5-5', manifest.archon.effort) },
    'hornbook-selftest': {},
    'hornbook-task': { implement: wc('claude-sonnet-5-5', manifest.archon.effort), 'implement-continue': wc('claude-sonnet-5-5', manifest.archon.effort), review: wc('claude-opus-5-5', 'high'), fix: wc('claude-haiku-5-5', manifest.archon.effort) },
  });
  // Codex Astra: low effort to build and fix, medium on every other step, whatever effort the project or a step hint names.
  const astra = resolve(readModelSet('codex-astra'));
  const low = ['implement', 'implement-continue', 'fix'];
  for (const [w, nodes] of Object.entries(astra)) {
    for (const [n, got] of Object.entries(nodes)) assert.deepEqual(got, { provider: 'codex', model: 'gpt-6.3-astra', effort: w === 'hornbook-task' && low.includes(n) ? 'low' : 'medium' }, `${w}.${n}`);
  }
  for (const n of [...low, 'review']) assert.ok(n in astra['hornbook-task'], n);
  assert.ok('review' in astra['hornbook-recheck']);
  // The implement loop reads only the workflow's own effort line.
  assert.match(applyModels(workflows['hornbook-task'], astra['hornbook-task'], manifest.archon.provider), /^effort: low$/m);
  const openai = resolve(readModelSet('openai-only'));
  all(repo(SOL), openai);
  for (const w of ['hornbook-task', 'hornbook-groom']) {
    const text = applyModels(workflows[w], openai[w], manifest.archon.provider);
    assert.doesNotMatch(text, /#hb-claude/, w);
    assert.equal((text.match(/^\s+provider: codex$/gm) ?? []).length, Object.keys(openai[w]).length, w);
    assert.doesNotMatch(text, /^\s+provider: claude$/m, w);
  }
});

// Independent file mapping, not read from the set under test.
const TERRA_SOL = `default: pi/openai/gpt-6.1-terra
hornbook-task.review: pi/openai/gpt-6.2-sol xhigh
hornbook-groom.grill-risk: pi/openai/gpt-6.2-sol xhigh
hornbook-groom.grill-structure: pi/openai/gpt-6.2-sol xhigh
hornbook-adjudicate.propose: pi/openai/gpt-6.2-sol xhigh
hornbook-recheck.review: pi/openai/gpt-6.2-sol xhigh
`;

// Build the real shipped workflows with local components, never network or a real provider.
function shippedProject(agents, modelSet, models) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'shipped-models-'));
  const ponytail = path.join(dir, 'ponytail');
  writeJson(path.join(ponytail, '.claude-plugin/plugin.json'), { name: 'ponytail', version: '0.0.1' });
  writeFile(path.join(ponytail, 'skills/ponytail/SKILL.md'), read(path.join(REPO, '.claude/skills/hb-ponytail/skills/ponytail/SKILL.md')));
  const local = (p) => ({ type: 'local', path: p });
  const component = (p) => local(path.join(REPO, 'components', p));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'shipped-models', version: '1.0.0', agents, ...(modelSet && { modelSet }),
    archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'] },
    components: {
      core: { kind: 'plugin', source: component('core') },
      policy: { kind: 'policy', source: component('policy') },
      backlog: { kind: 'backlog', source: component('backlog') },
      delivery: { kind: 'plugin', source: component('delivery'), codexSkills: ['hb-testing', 'hb-engineering', 'hb-project-shape'] },
      ponytail: { kind: 'plugin', source: local(ponytail), codexSkills: ['ponytail'] },
      workflows: { kind: 'workflows', source: component('workflows') },
    },
  });
  if (models) writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}

test('terra-sol-api builds shipped workflows like an independent file and records exact picks', async () => {
  const agents = ['claude', 'codex', 'pi'];
  const fromSet = await build(shippedProject(agents, 'terra-sol-api'));
  const fromFile = await build(shippedProject(agents, undefined, TERRA_SOL));
  const set = releaseOf(fromSet.dir).archon;
  const file = releaseOf(fromFile.dir).archon;
  assert.equal(set.modelSource, 'set:terra-sol-api');
  assert.equal(file.modelSource, 'workflow-models.yaml');
  assert.deepEqual(set.models, file.models);
  assert.deepEqual(set.providers, file.providers);
  assert.deepEqual(set.providers, ['claude', 'pi']);
  const pi = (model, effort) => ({ provider: 'pi', model: `openai/gpt-${model}`, effort, key: 'OPENAI_API_KEY' });
  const terra = (effort = 'high') => pi('6.1-terra', effort);
  const sol = pi('6.2-sol', 'xhigh');
  assert.deepEqual(set.models, {
    'hornbook-adjudicate': { propose: sol },
    'hornbook-conflict': { resolve: terra(), repair: terra() },
    'hornbook-groom': { draft: terra(), 'grill-structure': sol, 'grill-risk': sol, synthesize: terra('medium') },
    'hornbook-integrate': {},
    'hornbook-recheck': { review: sol },
    'hornbook-judge': { judge: terra() },
    'hornbook-tryout': { choose: terra(), 'search-1': terra(), 'search-2': terra(), 'search-3': terra(), refute: terra() },
    'hornbook-maintain': { report: terra() },
    'hornbook-retro': { report: terra() },
    'hornbook-selftest': {},
    'hornbook-task': { implement: terra(), 'implement-continue': terra(), review: sol, fix: terra() },
  });
  await assert.rejects(build(shippedProject(['claude', 'codex'], 'terra-sol-api')), /model set terra-sol-api:2: default: provider pi is not in the manifest's agents/);
});

test('doctor models line lists the sets, including terra-sol-api and work-claude', () => {
  const dir = path.join(TEST_TMP, 'doctor-set');
  writeJson(path.join(dir, 'harness.json'), { name: 'fixture', version: '1.0.0', archon: { provider: 'claude' } });
  writeJson(path.join(dir, '.harness/active.json'), { release: 'fixture-1.0.0' });
  writeJson(path.join(dir, '.harness/releases/fixture-1.0.0/release.json'), { id: 'fixture-1.0.0', components: {}, plugins: [], skills: {}, tools: {}, agents: ['claude'], archon: { provider: 'claude' } });
  const probe = { onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: true }), plugins: () => [], codexTrusted: () => true, claudeHook: () => null, local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true, jevLauncher: () => null };
  const external = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] };
  const report = doctor(dir, { probe, external, env: { ...process.env, HB_HOME: HOME, HB_JEV_LAUNCHER: '', DEEPSEEK_API_KEY: '', OPENAI_API_KEY: '' } });
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { printDoctor(report); } finally { console.log = log; }
  assert.match(lines.find((line) => line.startsWith('models:')) ?? '', /\bterra-sol-api\b/);
  assert.match(lines.find((line) => line.startsWith('models:')) ?? '', /\bwork-claude\b/);
});

test('the work-claude set builds on the work Claude account and passes its ambient credentials through', async () => {
  const built = await build(shippedProject(['claude'], 'work-claude'));
  const rel = releaseOf(built.dir);
  assert.equal(rel.archon.modelSource, 'set:work-claude');
  assert.deepEqual(rel.archon.providers, ['claude']);
  const pick = (model, effort = 'high') => ({ provider: 'claude', model, effort });
  assert.deepEqual(rel.archon.models['hornbook-task'], { implement: pick('claude-sonnet-5-5'), 'implement-continue': pick('claude-sonnet-5-5'), review: pick('claude-opus-5-5'), fix: pick('claude-haiku-5-5') });
  assert.deepEqual(rel.archon.models['hornbook-groom'].synthesize, pick('claude-haiku-5-5', 'medium'));
  assert.deepEqual(rel.archon.models['hornbook-recheck'].review, pick('claude-opus-5-5'));
  assert.deepEqual(rel.archon.models['hornbook-adjudicate'].propose, pick('claude-haiku-5-5'));
  for (const nodes of Object.values(rel.archon.models)) for (const p of Object.values(nodes)) assert.equal('key' in p, false, 'the route key stays with the set, not the pick');

  const release = { archon: rel.archon };
  const missing = 'ANTHROPIC_API_KEY is not set; this release runs AI steps that need it. Set it in your environment, not in a file';
  for (const value of [undefined, '', '   ']) {
    const env = { PATH: '/bin', CLAUDE_CONFIG_DIR: '/work/claude', DEEPSEEK_API_KEY: 'deepseek-made-up', ...(value !== undefined && { ANTHROPIC_API_KEY: value }) };
    assert.throws(() => runEnv(release, env), { message: missing }, JSON.stringify(value));
    assert.throws(() => launchEnv(release, env, false), { message: missing }, JSON.stringify(value));
  }
  const ambient = { PATH: '/bin', ANTHROPIC_API_KEY: 'made-up', CLAUDE_CONFIG_DIR: '/work/claude', DEEPSEEK_API_KEY: 'deepseek-made-up', ANTHROPIC_BASE_URL: 'https://example.invalid' };
  const before = structuredClone(ambient);
  assert.equal(runEnv(release, ambient), ambient, 'the environment passes through unchanged');
  assert.deepEqual(ambient, before, 'the input environment is not modified');
  assert.equal(runEnv(release, ambient).ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(runEnv(release, ambient).ANTHROPIC_API_KEY, 'made-up');
  assert.equal(runEnv(release, ambient).CLAUDE_CONFIG_DIR, '/work/claude');
  // The same picks copied into workflow-models.yaml are an ordinary Claude mapping and ask for no ambient key.
  const own = { archon: { ...rel.archon, modelSource: 'workflow-models.yaml' } };
  const plain = { PATH: '/bin' };
  assert.equal(runEnv(own, plain), plain);
});

test('no shipped set, guide or README holds a credential value', () => {
  const files = [
    ...fs.readdirSync(SETS_DIR).sort().map((f) => path.join(SETS_DIR, f)),
    path.join(REPO, 'docs/guide/models.md'), path.join(REPO, 'docs/readme-reference.md'), path.join(REPO, 'README.md'),
  ];
  for (const f of files) {
    const text = read(f);
    assert.doesNotMatch(text, /\bsk-[A-Za-z0-9_-]{20,}/, f);
    assert.doesNotMatch(text, /(?:ANTHROPIC_API_KEY|DEEPSEEK_API_KEY|OPENAI_API_KEY)\s*[:=]\s*\S/, f);
  }
  // The set names only the variables.
  const work = read(path.join(SETS_DIR, 'work-claude.yaml'));
  assert.match(work, /ANTHROPIC_API_KEY/);
  assert.match(work, /CLAUDE_CONFIG_DIR/);
});

test('the work-claude set ships in the package and the guide names it, its tiering and its env prerequisite', () => {
  assert.ok(readJson(path.join(REPO, 'package.json')).files.includes('model-sets'));
  assert.ok(fs.existsSync(path.join(SETS_DIR, 'work-claude.yaml')));
  const text = (f) => read(path.join(REPO, f)).replace(/\s+/g, ' ');
  const guide = guideText().replace(/\s+/g, ' ');
  for (const [f, t] of [['docs/guide.md', guide], ['docs/readme-reference.md', text('docs/readme-reference.md')]]) {
    for (const phrase of [/`work-claude`/, /ANTHROPIC_API_KEY/, /CLAUDE_CONFIG_DIR/, /modelSet/]) assert.match(t, phrase, `${f}: ${phrase}`);
  }
  for (const phrase of [/claude\/claude-sonnet-5-5/, /claude\/claude-opus-5-5` at high/, /claude\/claude-haiku-5-5/,
    /Source the env file/, /stops before Archon starts/, /modelSet": "work-claude/]) assert.match(guide, phrase, `guide: ${phrase}`);
});


test('a modelSet maps every fixture AI node and records set:<name> as the source', async () => {
  const claude = await build(project({ modelSet: 'claude-only' }));
  assert.equal(claude.modelSource, 'set:claude-only');
  assert.equal('modelSetIgnored' in claude, false);
  const rel = releaseOf(claude.dir);
  assert.equal(rel.archon.modelSource, 'set:claude-only');
  assert.deepEqual(rel.archon.models, every(OPUS));
  assert.equal(identityOf(claude.dir).modelSource, 'set:claude-only');

  const openai = await build(project({ modelSet: 'openai-only' }));
  assert.deepEqual(releaseOf(openai.dir).archon.models, every(SOL));
  // Each node's lines in the rendered workflow, by id.
  const nodes = Object.fromEntries(flowOf(openai.dir).split(/\n(?=  - id: |  # )/).filter((b) => b.startsWith('  - id: ')).map((b) => [b.match(/^  - id: ([\w-]+)/)[1], b]));
  for (const id of ['plan', 'build', 'review-r1', 'review-r2', 'review-security-r1', 'review-security-r2']) assert.match(nodes[id], /^    provider: codex$/m, id);
});

test('workflow-models.yaml wins over modelSet, and hb build reports it on stderr', async () => {
  const models = 'default: claude/opus high\nreview: codex/gpt-6.1-sol medium\n';
  const dir = project({ modelSet: 'openai-only', models });
  const b = await build(dir);
  assert.equal(b.modelSource, 'workflow-models.yaml');
  assert.equal(b.modelSetIgnored, 'openai-only');
  const rel = releaseOf(b.dir);
  assert.equal(rel.archon.modelSource, 'workflow-models.yaml');
  assert.deepEqual(rel.archon.models['fixture-flow'], { plan: OPUS, build: OPUS, review: { ...SOL, effort: 'medium' }, 'review-security': OPUS });

  const cli = spawnSync(process.execPath, [path.join(REPO, 'bin/hb.mjs'), 'build'], { cwd: dir, encoding: 'utf8', env: { ...process.env, HB_HOME: HOME }, windowsHide: true });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).modelSource, 'workflow-models.yaml');
  assert.match(cli.stderr, /modelSet openai-only ignored: workflow-models\.yaml takes precedence/);
});

test('without a mapping the build has no modelSource, and modelSet null is the same as none', async () => {
  const none = await build(project());
  const nulled = await build(project({ modelSet: null }));
  for (const b of [none, nulled]) {
    assert.equal('modelSource' in b, false);
    assert.equal('modelSource' in releaseOf(b.dir).archon, false);
    assert.equal('models' in releaseOf(b.dir).archon, false);
    assert.equal('modelSource' in identityOf(b.dir), false);
  }
  assert.equal(releaseOf(nulled.dir).content, releaseOf(none.dir).content);
});

test('a set that cannot be applied is refused naming the set and its line', async () => {
  const dir = project({ modelSet: 'openai-only' });
  const flow = path.join(dir, 'workflows/fixture-flow/fixture-flow.yaml');
  const lines = read(flow).split('\n');
  const at = lines.findIndex((l, i) => l.includes('#hb-claude skills: [x]') && lines.slice(0, i).some((x) => x.includes('- id: review')));
  lines[at] = lines[at].replace('#hb-claude ', '');
  writeFile(flow, lines.join('\n'));
  const line = lineOf('openai-only', 'default');
  await assert.rejects(build(dir), { message: new RegExp(`node review keeps skills: on line ${at + 1}, which Codex cannot load; model set openai-only:${line}: default maps it to codex`) });

  await assert.rejects(build(project({ modelSet: 'mix' })), { message: new RegExp(`model set mix:${lineOf('mix', 'hornbook-task.review')}: hornbook-task\\.review: no workflow hornbook-task in this release`) });
  await assert.rejects(build(project({ modelSet: 'openai-only', agents: ['claude'] })), { message: new RegExp(`model set openai-only:${line}: default: provider codex is not in the manifest's agents`) });
});

test('harness.json modelSet must name a shipped set or be null', () => {
  assert.throws(() => loadManifest(project({ modelSet: 'gemini-only' })), { message: 'harness.json: modelSet gemini-only is not a model set; use one of claude-only, codex-astra, codex-sol, deepseek-only, mix, openai-only, sonnet-only, terra-haiku, terra-sol-api, work-claude' });
  for (const value of [1, ['mix'], { name: 'mix' }]) {
    assert.throws(() => loadManifest(project({ modelSet: value })), { message: 'harness.json: modelSet must be a set name or null' }, JSON.stringify(value));
  }
});

test('switching from an equal file to a set changes the content hash', async () => {
  const dir = project({ models: 'default: claude/opus\n' });
  await build(dir);
  fs.rmSync(path.join(dir, 'workflow-models.yaml'));
  const m = readJson(path.join(dir, 'harness.json'));
  writeJson(path.join(dir, 'harness.json'), { ...m, modelSet: 'claude-only' });
  await assert.rejects(build(dir), /already exists with different content; bump the version/);
});

test('the Terra Sol API documentation covers setup and Pi safeguards', () => {
  for (const f of ['docs/guide.md', 'docs/readme-reference.md']) {
    const text = (f === 'docs/guide.md' ? guideText() : read(path.join(REPO, f))).replace(/\s+/g, ' ');
    for (const phrase of [/terra-sol-api/, /hb doctor/, /OPENAI_API_KEY/, /no per-step USD cap/, /read guard/, /shell can see `OPENAI_API_KEY`/, /What guards a Pi step/]) assert.match(text, phrase, `${f}: ${phrase}`);
  }
  for (const f of ['docs/guide.md', 'docs/readme-reference.md']) {
    const text = (f === 'docs/guide.md' ? guideText() : read(path.join(REPO, f))).replace(/\s+/g, ' ');
    for (const phrase of [/both models.*Pi's catalog with prices/, /workflow-models\.yaml.*wins/, /hb build --bump patch/, /hb apply/, /implement loop takes `archon\.effort`/, /The Pi route/]) assert.match(text, phrase, `${f}: ${phrase}`);
    const switchInstructions = text.match(/(?:To switch to|For) `terra-sol-api`,[^]*?(?= `hb doctor` prints| `HB_CLAUDE_CONFIG_DIR` runs)/)?.[0] ?? '';
    assert.match(switchInstructions, /In the existing project manifest \(`hornbook\.json` in new projects\), add `pi` to `agents`/, f);
  }
});

test('model-set Pi links lead to unique targets at the guide passages', () => {
  const guide = guideText().replace(/\r\n/g, '\n');
  for (const [anchor, title, opening] of [
    ['the-pi-route', 'The Pi route', 'To run a step on an OpenAI model through the API:'],
    ['what-guards-a-pi-step', 'What guards a Pi step', 'A Pi step has less than a Claude step.'],
  ]) {
    const targets = new RegExp(`(?:id|name)=["']${anchor}["']|^#{1,6} +${title} *#* *$`, 'gmi');
    assert.equal([...guide.matchAll(targets)].length, 1, anchor);
    assert.ok(guide.includes(`<a name="${anchor}"></a>\n\n**${title}.** ${opening}`), anchor);
  }

  for (const f of ['docs/guide/models.md', 'docs/readme-reference.md']) {
    const paragraph = read(path.join(REPO, f)).replace(/\r\n/g, '\n').split('\n').find((line) => line.includes('terra-sol-api') && line.includes('[What guards a Pi step]')) ?? '';
    const links = [...paragraph.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)];
    for (const [label, anchor] of [['The Pi route', 'the-pi-route'], ['What guards a Pi step', 'what-guards-a-pi-step']]) {
      const matches = links.filter((link) => link[1] === label);
      assert.equal(matches.length, 1, `${f}: ${label}`);
      const target = new URL(matches[0][2], pathToFileURL(path.join(REPO, f)));
      assert.equal(fileURLToPath(target), path.join(REPO, 'docs/guide/models.md'), f);
      assert.equal(target.hash, `#${anchor}`, f);
    }
  }
});

test('the guide, README and docs/workflows.md describe the model sets', () => {
  const text = (f) => read(path.join(REPO, f)).replace(/\s+/g, ' ');
  const guide = guideText().replace(/\s+/g, ' ');
  const readme = text('docs/readme-reference.md');
  assert.doesNotMatch(guide, /ships no mapping/);
  for (const [f, t] of [['docs/guide.md', guide], ['docs/readme-reference.md', readme]]) {
    for (const phrase of [/`modelSet`|"modelSet"/, /`claude-only` \(?(runs )?every AI step on `claude\/opus`/, /`openai-only` \(?(runs )?every AI step on `codex\/gpt-6\.1-sol`/,
      /`mix`/, /workflow-models\.yaml wins over `modelSet`/, /`hb build` reports/, /`modelSource`/, /`mix` names the default workflows/, /without an effort uses `archon\.effort`/]) {
      assert.match(t, phrase, `${f}: ${phrase}`);
    }
  }
  assert.match(guide, /`openai-only` runs every AI step on `codex\/gpt-6\.1-sol`\. It runs no step with the Claude plugins, so no step gets the policy at session start or the read guard/);
  assert.match(text('docs/workflows.md'), /`bindings`[^]*- `modelSource`, only for a release built with a mapping: `set:<name>`/);
});
