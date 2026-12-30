import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { readModelSet, readModels, resolveModels } from '../src/models.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { guideText } from './guide-text.mjs';

const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
const GOLDEN = path.join(FIXTURE, 'golden');
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

// A copy of the fixture project with harness.json patched and, when given, a workflow-models.yaml.
function project({ archon = {}, agents, models } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'models-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  const m = readJson(path.join(dir, 'harness.json'));
  Object.assign(m.archon, archon);
  if (agents) m.agents = agents;
  writeJson(path.join(dir, 'harness.json'), m);
  if (models !== undefined) writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}

const build = async (dir) => (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;

// The files the golden copies hold: rendered workflows, identity.json with the lock fingerprint masked, release.json archon.
const outputs = (rel) => ({
  'fixture-flow.yaml': read(path.join(rel, 'archon/hornbook/fixture-flow/fixture-flow.yaml')),
  'fixture-bash.yaml': read(path.join(rel, 'archon/hornbook/fixture-bash/fixture-bash.yaml')),
  'identity.json': `${JSON.stringify({ ...readJson(path.join(rel, 'archon/hornbook/.shared/identity.json')), lockFingerprint: '<masked>' }, null, 2)}\n`,
  'archon.json': `${JSON.stringify(readJson(path.join(rel, 'release.json')).archon, null, 2)}\n`,
});

const PROVIDERS = { claude: { provider: 'claude', model: 'opus' }, codex: { provider: 'codex', model: 'gpt-6.1-sol' } };

test('without workflow-models.yaml the build equals the golden copies', async () => {
  for (const [name, archon] of Object.entries(PROVIDERS)) {
    const got = outputs(await build(project({ archon })));
    for (const [f, text] of Object.entries(got)) {
      const golden = path.join(GOLDEN, name, f);
      if (process.env.UPDATE_GOLDEN) writeFile(golden, text);
      assert.equal(text, read(golden), `${name}/${f}`);
    }
  }
});

// --- mapping file ---

const MIXED = 'default: claude/opus high\nreview: codex/gpt-6.1-sol medium\nbuild: "codex/gpt-6.1-sol"\n';
const flow = (rel) => read(path.join(rel, 'archon/hornbook/fixture-flow/fixture-flow.yaml'));
// Each node's lines in a rendered workflow, by id.
const nodesOf = (text) => Object.fromEntries(text.split(/\n(?=  - id: |  # )/).filter((b) => b.startsWith('  - id: ')).map((b) => [b.match(/^  - id: ([\w-]+)/)[1], b]));
const picks = (block) => ({ provider: block.match(/^    provider: (.*)$/m)?.[1], model: block.match(/^    model: (.*)$/m)?.[1], effort: block.match(/^    effort: (.*)$/m)?.[1] });
const releaseOf = (rel) => readJson(path.join(rel, 'release.json'));

test('default, exact, wildcard and workflow-qualified keys resolve by precedence on every AI node and round', async () => {
  const models = [
    'default: claude/opus low',
    'plan: codex/p1 high',
    'fixture-flow.plan: codex/p2 xhigh',
    'review*: codex/w1 medium',
    'fixture-flow.review-*: claude/w2 max',
    '',
    '# build takes archon.effort, written on the workflow effort line',
    "build: 'claude/opus'",
  ].join('\n');
  const rel = await build(project({ models }));
  assert.deepEqual(releaseOf(rel).archon.models, {
    'fixture-flow': {
      plan: { provider: 'codex', model: 'p2', effort: 'xhigh' },
      build: { provider: 'claude', model: 'opus', effort: 'high' },
      review: { provider: 'codex', model: 'w1', effort: 'medium' },
      'review-security': { provider: 'claude', model: 'w2', effort: 'max' },
    },
    'fixture-bash': {},
  });
  const nodes = nodesOf(flow(rel));
  for (const r of [1, 2]) {
    assert.deepEqual(picks(nodes[`review-r${r}`]), { provider: 'codex', model: '"w1"', effort: 'medium' });
    assert.deepEqual(picks(nodes[`review-security-r${r}`]), { provider: 'claude', model: '"w2"', effort: 'max' });
  }
  for (const id of ['start', 'save-r1', 'save-r2', 'review-cycle-check-r1', 'review-cycle-check-r2', 'review-cycle', 'final-gate']) {
    assert.doesNotMatch(nodes[id], /^\s+(provider|model|effort):/m, id);
  }
  assert.doesNotMatch(read(path.join(rel, 'archon/hornbook/fixture-bash/fixture-bash.yaml')), /^\s+(provider|model|effort):/m);
});

test('two wildcards matching one node fail naming both; an exact key wins; a qualified wildcard beats an unqualified exact key', async () => {
  const base = 'default: claude/opus high\n';
  await assert.rejects(build(project({ models: `${base}review-*: codex/a\n*-security: codex/b\n` })), (e) => /review-\* \(line 2\)/.test(e.message) && /\*-security \(line 3\)/.test(e.message));
  const exact = releaseOf(await build(project({ models: `${base}review-*: codex/a\n*-security: codex/b\nreview-security: claude/c\n` })));
  assert.deepEqual(exact.archon.models['fixture-flow']['review-security'], { provider: 'claude', model: 'c', effort: 'high' });
  const qualified = releaseOf(await build(project({ models: `${base}review: claude/exact\nfixture-flow.review*: codex/wild\n` })));
  assert.equal(qualified.archon.models['fixture-flow'].review.model, 'wild');
  assert.equal(qualified.archon.models['fixture-flow']['review-security'].model, 'wild');
});

test('a byte-order mark at the start of workflow-models.yaml is ignored', () => {
  const entries = (text) => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'bom-'));
    writeFile(path.join(dir, 'workflow-models.yaml'), text);
    return readModels(dir).entries.map(({ matches, ...e }) => e);
  };
  const plain = entries(MIXED);
  assert.equal(plain.length, 3);
  assert.deepEqual(entries(`\uFEFF${MIXED}`), plain);
});

test('each malformed or inconsistent mapping fails the build naming its key or line', async () => {
  const d = 'default: claude/opus high\n';
  const cases = [
    ['plan: codex/x\n', {}, /workflow-models\.yaml: default is required/],
    [`${d}plan: codex/x\nplan: codex/y\n`, {}, /:3: duplicate key plan \(first on line 2\)/],
    [`${d}  plan: codex/x\n`, {}, /:2: expected one unindented/],
    [`${d}  # indented comment\n`, {}, /:2: expected one unindented/],
    [`${d}fixture-flow*.x: codex/x\n`, {}, /:2: invalid key fixture-flow\*\.x/],
    [`${d}plan: claude\n`, {}, /:2: plan: value must be <provider>\/<model>/],
    [`${d}plan: claude/a/b\n`, {}, /:2: plan: value must be <provider>\/<model>/],
    [`${d}plan: gemini/x\n`, {}, /:2: plan: unknown provider gemini/],
    [`${d}plan: codex/x\n`, { agents: ['claude'] }, /:2: plan: provider codex is not in the manifest's agents/],
    [`${d}plan: claude/opus huge\n`, {}, /:2: plan: unknown effort huge/],
    [`${d}plan: claude/opus high # note\n`, {}, /:2: plan: invalid model or trailing content/],
    [`${d}nope.review: codex/x\n`, {}, /:2: nope\.review: no workflow nope/],
    [`${d}nothing-here: codex/x\n`, {}, /:2: nothing-here: matches no AI node/],
  ];
  for (const [models, opts, reason] of cases) await assert.rejects(build(project({ models, ...opts })), reason, models);
});

// DH-1998: Archon gives a loop step the workflow's own effort, so the build writes the loop's effort there.
test('a loop step runs at its own effort on the workflow effort line while every other AI step keeps its own', async () => {
  const low = flow(await build(project({ models: 'default: claude/opus high\nbuild: claude/opus low\n' })));
  assert.match(low, /^provider: claude\nmodel: opus\neffort: low$/m);
  const nodes = nodesOf(low);
  assert.deepEqual(picks(nodes.build), { provider: 'claude', model: '"opus"', effort: undefined });
  for (const id of ['plan', 'review-r1', 'review-r2', 'review-security-r1', 'review-security-r2']) assert.equal(picks(nodes[id]).effort, 'high', id);
  // With equal efforts only that line could differ, and it keeps the manifest's effort.
  const equal = flow(await build(project({ models: 'default: claude/opus high\n' })));
  assert.match(equal, /^provider: claude\nmodel: opus\neffort: high$/m);
  assert.equal(low.replace(/^effort: low$/m, 'effort: high'), equal);
  // A workflow without its own effort line gets one.
  const dir = project({ models: 'default: claude/opus high\nbuild: claude/opus low\n' });
  const f = path.join(dir, 'workflows/fixture-flow/fixture-flow.yaml');
  fs.writeFileSync(f, read(f).replace('effort: {{effort}}\n', ''));
  assert.match(flow(await build(dir)), /^model: opus\neffort: low\nnodes:$/m);
});

test('two loop steps of one workflow that ask for different efforts fail the build naming both', async () => {
  const dir = project({ models: 'default: claude/opus high\nbuild: claude/opus low\nbuild-two: claude/opus high\n' });
  const f = path.join(dir, 'workflows/fixture-flow/fixture-flow.yaml');
  const text = read(f);
  const loop = text.slice(text.indexOf('  - id: build\n'), text.indexOf('  - id: review-cycle\n'));
  fs.writeFileSync(f, text.replace(loop, `${loop}${loop.replace('- id: build', '- id: build-two').replace('[plan]', '[build]')}`));
  await assert.rejects(build(dir), /fixture-flow: loop nodes build and build-two ask for efforts low and high/);
});

test('a source node that names its own provider, or a Codex node that keeps skills, fails the build', async () => {
  const edit = (dir, from, to) => {
    const f = path.join(dir, 'workflows/fixture-flow/fixture-flow.yaml');
    const text = read(f);
    assert.ok(text.includes(from));
    fs.writeFileSync(f, text.replace(from, to));
    return dir;
  };
  const own = edit(project({ models: 'default: claude/opus high\n' }), '        - id: review\n', '        - id: review\n          provider: claude\n');
  await assert.rejects(build(own), /node review declares provider: on line \d+/);
  const skills = edit(project({ models: 'default: claude/opus high\nreview: codex/x\n' }), '          #hb-claude skills: [x]', '          skills: [x]');
  await assert.rejects(build(skills), /node review keeps skills: on line \d+, which Codex cannot load; workflow-models\.yaml:2: review maps it to codex/);
  // plan's output_format property named model is not a node key.
  await build(project({ models: 'default: claude/opus high\nplan: codex/x\n' }));
});

test('a mixed mapping renders node lines and per-node skill syntax in every round', async () => {
  const text = flow(await build(project({ models: MIXED })));
  const nodes = nodesOf(text);
  assert.deepEqual(picks(nodes.plan), { provider: 'claude', model: '"opus"', effort: 'high' });
  assert.deepEqual(picks(nodes.build), { provider: 'codex', model: '"gpt-6.1-sol"', effort: undefined });
  assert.match(nodes.plan, /Use the x skill\./);
  assert.match(nodes.plan, /^    skills: \[x\]$/m);
  assert.match(nodes.build, /Build it with \$x\./);
  for (const r of [1, 2]) {
    const review = nodes[`review-r${r}`];
    assert.deepEqual(picks(review), { provider: 'codex', model: '"gpt-6.1-sol"', effort: 'medium' });
    assert.match(review, /Review the change with \$x\./);
    assert.doesNotMatch(review, /skills:|#hb-claude/);
    assert.deepEqual(picks(nodes[`review-security-r${r}`]), { provider: 'claude', model: '"opus"', effort: 'high' });
  }
  assert.doesNotMatch(text, /#hb-claude|\{\{/);
  // Workflow-level lines keep the harness.json values.
  assert.match(text, /^provider: claude\nmodel: opus\neffort: high$/m);
});

test('a non-loop pi step waits a minute and retries a provider error; a pi loop step and a codex step carry no retry', async () => {
  const rel = await build(project({
    agents: ['claude', 'codex', 'pi'],
    models: 'default: pi/openai/gemini-4-neon\nreview: codex/gpt-6.1-sol\n',
  }));
  const nodes = nodesOf(flow(rel));
  const retry = '^    retry: \\{ max_attempts: 3, on_error: all, delay_ms: 60000 \\}$';
  // A provider's error arrives unclassified (coleam00/Archon#6337), so only on_error: all retries it.
  assert.match(nodes.plan, new RegExp(retry, 'm'));
  assert.match(nodes['review-security-r1'], new RegExp(retry, 'm'));
  assert.match(nodes.plan, /^    pi: \{ enableExtensions: false \}$/m);
  // Archon 0.14.0 refuses on_error: all on a loop step, so the build leaves the retry off.
  assert.match(nodes.build, /^    provider: pi$/m);
  assert.doesNotMatch(nodes.build, /^\s+retry:/m);
  assert.match(nodes.build, /^    pi: \{ enableExtensions: false \}$/m);
  assert.match(nodes['review-r1'], /^    provider: codex$/m);
  assert.doesNotMatch(nodes['review-r1'], /^\s+retry:/m);
});

test('release.json lists the mapping and providers; a changed value changes the content hash', async () => {
  const dir = project({ models: MIXED });
  const rel = await build(dir);
  const first = releaseOf(rel);
  assert.deepEqual(first.archon.models['fixture-bash'], {});
  assert.deepEqual(Object.keys(first.archon.models['fixture-flow']).sort(), ['build', 'plan', 'review', 'review-security']);
  assert.deepEqual(first.archon.providers, ['claude', 'codex']);
  const { modelSource, ...identity } = readJson(path.join(rel, 'archon/hornbook/.shared/identity.json'));
  assert.deepEqual(identity, readJson(path.join(await build(project()), 'archon/hornbook/.shared/identity.json')));
  writeFile(path.join(dir, 'workflow-models.yaml'), MIXED.replace('medium', 'low'));
  await assert.rejects(build(dir), /already exists with different content/);
  const other = releaseOf((await buildRelease(dir, { outDir: path.join(dir, 'out2') })).dir);
  assert.notEqual(other.content, first.content);
  assert.deepEqual(releaseOf(await build(project({ models: 'default: claude/opus high\n' }))).archon.providers, ['claude']);
});

test('the mix set maps half of the AI nodes to Codex', () => {
  const repo = path.resolve(import.meta.dirname, '..');
  const manifest = loadManifest(repo);
  const dir = path.join(repo, 'components/workflows');
  const workflows = Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
  const models = resolveModels(readModelSet('mix'), workflows, manifest.archon, manifest.agents);
  const sol = (effort) => ({ provider: 'codex', model: 'gpt-6.1-sol', effort });
  const opus = { provider: 'claude', model: 'opus', effort: manifest.archon.effort };
  assert.deepEqual(models, {
    'hornbook-adjudicate': { propose: sol('high') },
    'hornbook-conflict': { resolve: opus, repair: opus },
    'hornbook-groom': { draft: opus, 'grill-structure': sol('medium'), 'grill-risk': sol('high'), synthesize: { ...opus, effort: 'medium' } },
    'hornbook-integrate': {},
    'hornbook-recheck': { review: sol('high') },
    'hornbook-judge': { judge: opus },
    'hornbook-tryout': { choose: opus, 'search-1': opus, 'search-2': opus, 'search-3': opus, refute: opus },
    'hornbook-maintain': { report: opus },
    'hornbook-retro': { report: opus },
    'hornbook-selftest': {},
    'hornbook-task': { implement: opus, 'implement-continue': opus, review: sol('high'), fix: opus },
  });
});

test('the README, the guide and docs/workflows.md describe the mapping file, bindings and the new problems', () => {
  const repo = path.resolve(import.meta.dirname, '..');
  const text = (f) => (f === 'docs/guide.md' ? guideText() : read(path.join(repo, f))).replace(/\s+/g, ' ');
  for (const f of ['docs/readme-reference.md', 'docs/guide.md']) {
    for (const phrase of [/workflow-models\.yaml/, /`default` is required/, /exact key wins over a wildcard/, /model must offer the effort/, /`hb tools` registers/, /bindings/, /the release maps it to/, /new (release )?content hash/, /full file access/]) assert.match(text(f), phrase, `${f}: ${phrase}`);
  }
  const guide = text('docs/guide.md');
  for (const phrase of [/mutates_checkout: false/, /\$ARTIFACTS_DIR/, /loop steps/, /has no provider binding/]) assert.match(guide, phrase);
  assert.doesNotMatch(guide, /choosing the model for each workflow step/i);
  for (const phrase of [/has no provider binding in Archon's record/, /the release maps it to/, /`bindings`/]) assert.match(text('docs/workflows.md'), phrase);
});
