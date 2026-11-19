import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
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
  'harness-adjudicate': { propose: sol('high') },
  'harness-groom': { draft: repo(OPUS), 'grill-structure': sol('medium'), 'grill-risk': sol('high'), synthesize: { ...OPUS, effort: 'medium' } },
  'harness-integrate': {},
  'harness-recheck': { review: sol('high') },
  'harness-selftest': {},
  'harness-task': { implement: repo(OPUS), review: sol('high'), fix: repo(OPUS) },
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
const identityOf = (rel) => readJson(path.join(rel, 'archon/harness/.shared/identity.json'));
const flowOf = (rel) => read(path.join(rel, 'archon/harness/fixture-flow/fixture-flow.yaml'));
const FLOW_NODES = ['plan', 'build', 'review', 'review-security'];
const every = (pick) => ({ 'fixture-flow': Object.fromEntries(FLOW_NODES.map((n) => [n, pick])), 'fixture-bash': {} });
const lineOf = (name, key) => read(path.join(SETS_DIR, `${name}.yaml`)).split('\n').findIndex((l) => l.startsWith(`${key}:`)) + 1;
const body = (name) => read(path.join(SETS_DIR, `${name}.yaml`)).split('\n').filter((l) => l && !l.startsWith('#'));

test('the builder ships seven model sets, each with one comment line', () => {
  assert.deepEqual(fs.readdirSync(SETS_DIR).sort(), ['claude-only.yaml', 'deepseek-only.yaml', 'mix.yaml', 'openai-only.yaml', 'sonnet-only.yaml', 'terra-haiku.yaml', 'terra-sol-api.yaml']);
  assert.deepEqual(modelSets(), ['claude-only', 'deepseek-only', 'mix', 'openai-only', 'sonnet-only', 'terra-haiku', 'terra-sol-api']);
  assert.deepEqual(body('sonnet-only'), ['default: claude/sonnet high']);
  for (const name of modelSets()) assert.match(read(path.join(SETS_DIR, `${name}.yaml`)), /^# [^\n]+\n[^#]/, name);
  assert.equal(read(path.join(SETS_DIR, 'terra-sol-api.yaml')).split('\n').filter((line) => line.startsWith('#')).length, 1);
  assert.deepEqual(body('claude-only'), ['default: claude/opus']);
  assert.deepEqual(body('openai-only'), ['default: codex/gpt-6.1-sol']);
  assert.deepEqual(body('deepseek-only'), ['default: claude/deepseek-flash']);
  assert.deepEqual(body('terra-haiku'), ['default: codex/gpt-6.1-terra', 'harness-groom.draft: claude/haiku medium']);
  assert.deepEqual(body('terra-sol-api'), [
    'default: pi/openai/gpt-6.1-terra',
    'harness-task.review: pi/openai/gpt-6.2-sol xhigh',
    'harness-groom.grill-risk: pi/openai/gpt-6.2-sol xhigh',
    'harness-groom.grill-structure: pi/openai/gpt-6.2-sol xhigh',
    'harness-adjudicate.propose: pi/openai/gpt-6.2-sol xhigh',
    'harness-recheck.review: pi/openai/gpt-6.2-sol xhigh',
  ]);
  assert.deepEqual(body('mix'), [
    'default: claude/opus',
    'harness-task.review: codex/gpt-6.1-sol high',
    'harness-groom.grill-risk: codex/gpt-6.1-sol high',
    'harness-groom.grill-structure: codex/gpt-6.1-sol medium',
    'harness-adjudicate.propose: codex/gpt-6.1-sol high',
    'harness-recheck.review: codex/gpt-6.1-sol high',
  ]);
});

test("each set resolves against this repository's workflows; mix gives the mix split and openai-only renders no #hb-claude line", () => {
  const dir = path.join(REPO, 'components/workflows');
  const workflows = Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
  const resolve = (mapping) => resolveModels(mapping, workflows, manifest.archon, manifest.agents);
  assert.deepEqual(resolve(readModelSet('mix')), MIX);
  const all = (pick, models) => {
    // The groom synthesis hints its own effort (hb_effort: medium), which stands in for the repository's.
    for (const [w, nodes] of Object.entries(models)) for (const [n, got] of Object.entries(nodes)) assert.deepEqual(got, `${w}.${n}` === 'harness-groom.synthesize' ? { ...pick, effort: 'medium' } : pick, `${w}.${n}`);
  };
  const claude = resolve(readModelSet('claude-only'));
  all(repo(OPUS), claude);
  assert.ok(Object.keys(claude['harness-task']).includes('implement'));
  const openai = resolve(readModelSet('openai-only'));
  all(repo(SOL), openai);
  for (const w of ['harness-task', 'harness-groom']) {
    const text = applyModels(workflows[w], openai[w], manifest.archon.provider);
    assert.doesNotMatch(text, /#hb-claude/, w);
    assert.equal((text.match(/^\s+provider: codex$/gm) ?? []).length, Object.keys(openai[w]).length, w);
    assert.doesNotMatch(text, /^\s+provider: claude$/m, w);
  }
});

// Independent file mapping, not read from the set under test.
const TERRA_SOL = `default: pi/openai/gpt-6.1-terra
harness-task.review: pi/openai/gpt-6.2-sol xhigh
harness-groom.grill-risk: pi/openai/gpt-6.2-sol xhigh
harness-groom.grill-structure: pi/openai/gpt-6.2-sol xhigh
harness-adjudicate.propose: pi/openai/gpt-6.2-sol xhigh
harness-recheck.review: pi/openai/gpt-6.2-sol xhigh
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
    archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing'] },
    components: {
      core: { kind: 'plugin', source: component('core') },
      policy: { kind: 'policy', source: component('policy') },
      backlog: { kind: 'backlog', source: component('backlog') },
      delivery: { kind: 'plugin', source: component('delivery'), codexSkills: ['hb-testing', 'hb-engineering'] },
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
    'harness-adjudicate': { propose: sol },
    'harness-groom': { draft: terra(), 'grill-structure': sol, 'grill-risk': sol, synthesize: terra('medium') },
    'harness-integrate': {},
    'harness-recheck': { review: sol },
    'harness-selftest': {},
    'harness-task': { implement: terra(), review: sol, fix: terra() },
  });
  await assert.rejects(build(shippedProject(['claude', 'codex'], 'terra-sol-api')), /model set terra-sol-api:2: default: provider pi is not in the manifest's agents/);
});

test('doctor models line lists terra-sol-api', () => {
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

  await assert.rejects(build(project({ modelSet: 'mix' })), { message: new RegExp(`model set mix:${lineOf('mix', 'harness-task.review')}: harness-task\\.review: no workflow harness-task in this release`) });
  await assert.rejects(build(project({ modelSet: 'openai-only', agents: ['claude'] })), { message: new RegExp(`model set openai-only:${line}: default: provider codex is not in the manifest's agents`) });
});

test('harness.json modelSet must name a shipped set or be null', () => {
  assert.throws(() => loadManifest(project({ modelSet: 'gemini-only' })), { message: 'harness.json: modelSet gemini-only is not a model set; use one of claude-only, deepseek-only, mix, openai-only, sonnet-only, terra-haiku, terra-sol-api' });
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
  for (const f of ['README.md', 'docs/guide.md', 'docs/readme-reference.md']) {
    const text = (f === 'docs/guide.md' ? guideText() : read(path.join(REPO, f))).replace(/\s+/g, ' ');
    for (const phrase of [/terra-sol-api/, /hb doctor/, /OPENAI_API_KEY/, /no per-step USD cap/, /read guard/, /shell can see `OPENAI_API_KEY`/, /What guards a Pi step/]) assert.match(text, phrase, `${f}: ${phrase}`);
  }
  for (const f of ['docs/guide.md', 'docs/readme-reference.md']) {
    const text = (f === 'docs/guide.md' ? guideText() : read(path.join(REPO, f))).replace(/\s+/g, ' ');
    for (const phrase of [/both models.*Pi's catalog with prices/, /workflow-models\.yaml.*wins/, /hb build --bump patch/, /hb apply/, /implement loop takes `archon\.effort`/, /The Pi route/]) assert.match(text, phrase, `${f}: ${phrase}`);
    const switchInstructions = text.match(/(?:To switch to|For) `terra-sol-api`,[^]*?(?= `hb doctor` prints| `HB_CLAUDE_CONFIG_DIR` runs)/)?.[0] ?? '';
    assert.match(switchInstructions, /existing project manifest \(`hornbook\.json`, or legacy `harness\.json`\)/, f);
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

  for (const f of ['README.md', 'docs/guide.md', 'docs/readme-reference.md']) {
    const paragraph = (f === 'docs/guide.md' ? guideText().replace(/\r\n/g, '\n') : read(path.join(REPO, f))).split('\n').find((line) => line.includes('terra-sol-api') && line.includes('[What guards a Pi step]')) ?? '';
    const links = [...paragraph.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)];
    for (const [label, anchor] of [['The Pi route', 'the-pi-route'], ['What guards a Pi step', 'what-guards-a-pi-step']]) {
      const matches = links.filter((link) => link[1] === label);
      assert.equal(matches.length, 1, `${f}: ${label}`);
      const target = new URL(matches[0][2], pathToFileURL(path.join(REPO, f)));
      assert.equal(fileURLToPath(target), path.join(REPO, 'docs/guide.md'), f);
      assert.equal(target.hash, `#${anchor}`, f);
    }
    if (f === 'README.md') assert.ok(links.some((link) => link[2] === 'docs/guide.md#choosing-the-model-for-each-step'));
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
