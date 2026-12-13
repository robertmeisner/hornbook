// DH-1657: hb bench-replay run --arms attempts each instance once per declared arm (harness or direct kind, each with an
// optional overlay of files) and writes one card per arm; hb bench-replay report compares each arm with the first
// declared. DH-1962: a harness-kind arm may run on its own provider profile or models file, compared within one model
// class. Stand-in claude and hb programs on PATH record what they receive; no network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, git, tmp } from './backlog-helpers.mjs';
import { deliverThrowaway } from '../src/bench.mjs';
import { standInBin } from './bench-replay-standins.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

const ROOT = path.resolve(import.meta.dirname, '..');
// Two provider profiles whose models are both frontier; the Claude one names its own folder, which the arm is trusted in.
const PROFILE_HOME = tmp();
const CLAUDE_HOME = path.join(PROFILE_HOME, 'claude');
fs.mkdirSync(CLAUDE_HOME);
const PROFILES = {
  profiles: {
    'codex-sol': { modelSet: 'codex-sol', accounts: { codex: { codexHome: path.join(PROFILE_HOME, 'codex') } } },
    'claude-opus': { mapping: { default: 'claude/opus' }, accounts: { claude: { claudeConfigDir: '~/claude' } } },
  },
  allowed: ['codex-sol', 'claude-opus'],
};
// The project's own run limit is not the benchmark's 150, so a cap read from it shows.
const MANIFEST = { checkTiers: { full: { test: 'node run-all.mjs' }, singleTest: ['node', '{test}'] }, limits: { runUsd: 7 }, providerProfiles: PROFILES };
const RUN_ALL = `import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const bad = readdirSync('test').filter((f) => f.endsWith('.test.mjs')).filter((f) => spawnSync(process.execPath, ['test/' + f], { windowsHide: true }).status !== 0);
process.exit(bad.length ? 1 : 0);
`;
const ADD_FIX = 'export const add = (a, b) => a + b;\n';
const HELD = ['test/add.test.mjs'];
const OWN_RULE = '.claude/skills/own-rule/SKILL.md';
const BIN = standInBin();
const PATH = [BIN, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);

function commit(project, files) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true });
    fs.writeFileSync(path.join(project, f), text);
  }
  git(project, 'add', '--', ...Object.keys(files));
  git(project, 'commit', '-qm', Object.keys(files).join(' '));
  return git(project, 'rev-parse', 'HEAD');
}

// A baseline where add is wrong and the project keeps its own skill, and an accepted commit that fixes add and adds its test.
let shared;
const fixture = () => shared ??= (() => {
  const { project } = fixtures.tasks(3);
  const baseline = commit(project, {
    'hornbook.json': JSON.stringify(MANIFEST), 'run-all.mjs': RUN_ALL, 'src/add.mjs': 'export const add = (a, b) => a - b;\n', [OWN_RULE]: 'own rule\n',
  });
  const accepted = commit(project, { 'src/add.mjs': ADD_FIX, 'test/add.test.mjs': "import assert from 'node:assert';\nimport { add } from '../src/add.mjs';\nassert.equal(add(2, 3), 5);\n" });
  const setOf = (ids) => {
    const file = path.join(tmp(), 'set.json');
    fs.writeFileSync(file, JSON.stringify({ tasks: ids.map((id) => ({ id, title: `Task ${id}`, baseline, accepted, tests: HELD, size: 'M', kind: 'code' })) }));
    return file;
  };
  return { project, one: setOf(['DH-1']), two: setOf(['DH-1', 'DH-2']) };
})();

// An arms file in its own folder; overlays maps a relative overlay folder to its files and removed paths, and files
// holds other files beside it (models files).
function armsFile(arms, overlays = {}, files = {}) {
  const dir = tmp();
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  for (const [rel, { files = {}, removed = [] }] of Object.entries(overlays)) {
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel, 'files', f)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel, 'files', f), text);
    }
    fs.mkdirSync(path.join(dir, rel), { recursive: true });
    fs.writeFileSync(path.join(dir, rel, 'variant.json'), JSON.stringify({ item: rel, kind: 'test', removed }));
  }
  const file = path.join(dir, 'arms.json');
  fs.writeFileSync(file, JSON.stringify({ arms }));
  return file;
}

function hb(args, { out = tmp(), env = {} } = {}) {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'bench-replay', ...args, '--project', fixture().project], {
    encoding: 'utf8', windowsHide: true,
    env: {
      ...process.env, PATH, HOME: tmp(), HB_CLAUDE_CONFIG_DIR: tmp(), HB_FETCH_WINDOW: '0', HB_REPLAY_FIXTURE_OUT: out,
      HB_REPLAY_FIXTURE_FIX: JSON.stringify({ harness: { 'src/add.mjs': ADD_FIX } }), HB_REPLAY_FIXTURE_HELD: JSON.stringify(HELD), ...env,
    },
  });
  const calls = fs.existsSync(path.join(out, 'calls.jsonl')) ? fs.readFileSync(path.join(out, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...res, out, calls };
}
const run = (set, arms, env, model = 'claude/replay-model', extra = []) => {
  const work = path.join(tmp(), 'work');
  return { ...hb(['run', '--set', set, '--work', work, '--model', model, '--effort', 'high', '--arms', arms, ...extra], { env }), work };
};
const cardOf = (work, arm) => JSON.parse(fs.readFileSync(path.join(work, 'cards', `DH-1-${arm}.json`), 'utf8'));
const throwaway = (work, arm, file = 'hornbook.json') => fs.readFileSync(path.join(work, 'DH-1', arm, file), 'utf8');
const armOf = (call) => path.basename(call.cwd);

// base: a harness arm whose overlay adds a.md and removes the project's own skill; derived: the harness as it is.
let baseDerived;
const baseDerivedRun = () => baseDerived ??= (() => {
  const arms = armsFile([{ name: 'base', kind: 'harness', overlay: 'base-overlay' }, { name: 'derived', kind: 'harness' }],
    { 'base-overlay': { files: { 'a.md': 'base rule\n' }, removed: ['.claude/skills/own-rule'] } });
  const res = run(fixture().one, arms);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  return { ...res, arms };
})();

test('run --arms: one card per declared arm, and only the base attempt sees its overlay', () => {
  const { work, out } = baseDerivedRun();
  assert.deepEqual(fs.readdirSync(path.join(work, 'cards')).sort(), ['DH-1-base.json', 'DH-1-derived.json']);
  for (const arm of ['base', 'derived']) {
    const card = JSON.parse(fs.readFileSync(path.join(work, 'cards', `DH-1-${arm}.json`), 'utf8'));
    assert.deepEqual([card.task, card.arm, card.solved], ['DH-1', arm, true]);
  }
  const seen = (arm) => JSON.parse(fs.readFileSync(path.join(out, `run-DH-1-${arm}.json`), 'utf8')).files;
  assert.ok(seen('base').includes('a.md'));
  assert.ok(!seen('base').includes(OWN_RULE));
  assert.ok(!seen('derived').includes('a.md'));
  assert.ok(seen('derived').includes(OWN_RULE));
  // The parsed arms are saved with the overlay made absolute.
  const saved = JSON.parse(fs.readFileSync(path.join(work, 'batch.json'), 'utf8')).arms;
  assert.deepEqual(saved, [{ name: 'base', kind: 'harness', overlay: path.join(path.dirname(baseDerivedRun().arms), 'base-overlay') }, { name: 'derived', kind: 'harness' }]);
});

test('report: each arm is compared with the first declared, per cohort, and the scorecard lists both arms', () => {
  const { work } = baseDerivedRun();
  const res = hb(['report', '--work', work, '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const r = JSON.parse(res.stdout);
  assert.deepEqual(r.cohorts.map((c) => c.model), ['claude/replay-model']);
  const all = r.cohorts[0].groups.find((g) => g.by === 'all');
  assert.deepEqual([all.arm, all.reference, all.pairs, Object.keys(all.arms)], ['derived', 'base', 1, ['derived', 'base']]);
  assert.equal(all.difference.mean, 0);
  const scorecard = JSON.parse(fs.readFileSync(path.join(work, 'scorecard.json'), 'utf8'));
  assert.deepEqual([scorecard.reference, scorecard.arms], ['base', ['base', 'derived']]);
  assert.deepEqual(scorecard.cards.map((c) => c.arm).sort(), ['base', 'derived']);
  assert.match(fs.readFileSync(path.join(work, 'report.md'), 'utf8'), /^### Overall: derived minus base$/m);
});

test('refusals: a malformed arms file, or more than 4 attempts without --approved, stop the run before any arm starts', () => {
  const harness = { name: 'one', kind: 'harness' };
  for (const [arms, set, message] of [
    [armsFile([harness]), fixture().one, /"arms" must list 2 to 4 arms/],
    [armsFile([harness, { ...harness }]), fixture().one, /the arm name one is declared twice/],
    [armsFile([harness, { name: 'two-head', kind: 'harness' }]), fixture().one, /"two-head" must match/],
    [armsFile([harness, { name: 'two', kind: 'codex' }]), fixture().one, /the arm two has kind "codex"/],
    [armsFile([harness, { name: 'two', kind: 'direct', overlay: 'nowhere' }]), fixture().one, /the overlay folder .*nowhere does not exist/],
    [armsFile([harness, { name: 'two', kind: 'direct' }, { name: 'three', kind: 'direct' }]), fixture().two, /2 instances; a run of more than 1 needs --approved .*6 attempts/],
    [armsFile([harness, { name: 'two', kind: 'harness', profile: 'claude-opus', models: 'm.yaml' }], {}, { 'm.yaml': 'default: claude/opus\n' }), fixture().one, /the arm two names both a profile and a models file/],
    [armsFile([harness, { name: 'two', kind: 'harness', profile: 'nobody' }]), fixture().one, /the arm two names the profile "nobody", which .*hornbook\.json does not define/],
    [armsFile([harness, { name: 'two', kind: 'harness', models: 'missing.yaml' }]), fixture().one, /the arm two: cannot read the models file .*missing\.yaml/],
    [armsFile([harness, { name: 'two', kind: 'harness', models: 'm.yaml' }], {}, { 'm.yaml': 'review: claude/opus\n' }), fixture().one, /the arm two: .*m\.yaml: default is required/],
    [armsFile([harness, { name: 'two', kind: 'harness', model: 'claude/opus' }]), fixture().one, /the arm two has the key "model", which is not an arm setting/],
    [armsFile([harness, { name: 'two', kind: 'direct', profile: 'claude-opus' }]), fixture().one, /the arm two is direct-kind, so it takes no profile or models/],
  ]) {
    const res = run(set, arms);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, message);
    assert.deepEqual(res.calls, []);
    assert.equal(fs.existsSync(path.join(res.work, 'cards')), false);
  }
  // A resume with other arms than the saved ones is refused too.
  const { work } = baseDerivedRun();
  const other = armsFile([{ name: 'derived', kind: 'harness' }, { name: 'base', kind: 'harness' }]);
  const resumed = hb(['run', '--work', work, '--resume', '--arms', other]);
  assert.equal(resumed.status, 1, resumed.stdout);
  assert.match(resumed.stderr, /--arms differs from the arms saved/);
  assert.deepEqual(resumed.calls, []);
});

const budget = (call) => call.argv[call.argv.indexOf('--max-budget-usd') + 1];
test('order and cap: harness-kind arms run first, and every direct session is capped at the benchmark 150', () => {
  const mixed = run(fixture().one, armsFile([{ name: 'plain', kind: 'direct' }, { name: 'full', kind: 'harness' }]));
  assert.equal(mixed.status, 0, mixed.stderr + mixed.stdout);
  assert.deepEqual([...new Set(mixed.calls.map(armOf))], ['full', 'plain']);
  const direct = run(fixture().one, armsFile([{ name: 'plain', kind: 'direct' }, { name: 'tuned', kind: 'direct' }]));
  assert.equal(direct.status, 0, direct.stderr + direct.stdout);
  const claude = [...mixed.calls, ...direct.calls].filter((c) => c.prog === 'claude');
  assert.deepEqual(claude.map(armOf), ['plain', 'plain', 'tuned']);
  assert.deepEqual(claude.map(budget), ['150', '150', '150']);
});

test('surface: an overlay that removes an installed hb-* skill stops the run naming it, before that arm\'s first hb run', () => {
  const ALPHA = 'alpha skill\n';
  const arms = armsFile([{ name: 'strip', kind: 'harness', overlay: 'strip' }, { name: 'plain', kind: 'direct' }], { strip: { removed: ['.claude/skills/hb-alpha'] } });
  const stripped = run(fixture().one, arms, { HB_REPLAY_FIXTURE_ALPHA: ALPHA });
  assert.equal(stripped.status, 1, stripped.stdout);
  assert.match(stripped.stderr, /changes the harness's installed surface.*missing \.claude\/skills\/hb-alpha\/SKILL\.md/);
  assert.ok(stripped.calls.some((c) => c.prog === 'hb' && c.argv[0] === 'apply' && armOf(c) === 'strip'));
  assert.deepEqual(stripped.calls.filter((c) => c.argv[0] === 'run' || c.prog === 'claude'), []);
  // The install ledger stays as hb apply wrote it, and no arm wrote a card.
  const hash = createHash('sha256').update(ALPHA).digest('hex');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stripped.work, 'DH-1', 'strip', '.harness', 'ledger.json'), 'utf8')),
    { files: { '.claude/skills/hb-alpha/SKILL.md': hash }, preexisting: {}, reused: {} });
  assert.deepEqual(fs.readdirSync(path.join(stripped.work, 'cards')), []);
});

const flag = (call) => (call.argv.includes('--profile') ? call.argv[call.argv.indexOf('--profile') + 1] : null);
test('profiles: two harness arms on two provider profiles, with no direct arm, launch on their own profile and wait without one', () => {
  const arms = armsFile([{ name: 'sol', kind: 'harness', profile: 'codex-sol' }, { name: 'opus', kind: 'harness', profile: 'claude-opus' }]);
  const res = run(fixture().one, arms, { HOME: PROFILE_HOME, HB_REPLAY_FIXTURE_TRUST: JSON.stringify([CLAUDE_HOME]) }, 'codex/gpt-6.2-sol');
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const runs = res.calls.filter((c) => c.prog === 'hb' && c.argv[0] === 'run');
  for (const [arm, profile, provider] of [['sol', 'codex-sol', 'codex'], ['opus', 'claude-opus', 'claude']]) {
    const launches = runs.filter((c) => armOf(c) === arm && c.argv[1] !== '--wait');
    assert.deepEqual(launches.map((c) => [c.argv[1], flag(c)]), [['hornbook-groom', profile], ['hornbook-task', profile], ['hornbook-integrate', profile]]);
    // The throwaway allows its own profile alone, copied from the project's manifest, and its agents hold its provider.
    const manifest = JSON.parse(throwaway(res.work, arm));
    assert.deepEqual(manifest.providerProfiles, { profiles: { [profile]: PROFILES.profiles[profile] }, allowed: [profile] });
    assert.ok(manifest.agents.includes(provider), JSON.stringify(manifest.agents));
    assert.deepEqual(manifest.archon, { provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' });
    const card = cardOf(res.work, arm);
    assert.deepEqual([card.setup, card.model, card.effort], [{ profile }, 'codex/gpt-6.2-sol', 'high']);
  }
  const waits = runs.filter((c) => c.argv[1] === '--wait');
  assert.equal(waits.length, 6);
  assert.deepEqual(waits.map(flag), [null, null, null, null, null, null]);
  // Only the arm whose profile names a Claude folder is trusted in that folder.
  const trusted = (arm) => JSON.parse(fs.readFileSync(path.join(res.out, `run-DH-1-${arm}.json`), 'utf8')).trusted;
  assert.deepEqual([trusted('opus'), trusted('sol')], [[CLAUDE_HOME], []]);
});

const MIXED = '# grill steps on Codex\ndefault: claude/opus\nhornbook-groom.grill-*: codex/gpt-6.2-sol\n';
test('models: an arm with its own step models gets them in its throwaway and its card; an arm without keeps the run\'s model', () => {
  const arms = armsFile([{ name: 'plain', kind: 'harness' }, { name: 'mixed', kind: 'harness', models: 'mixed.yaml' }], {}, { 'mixed.yaml': MIXED });
  const res = run(fixture().one, arms, {}, 'claude/opus');
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.equal(throwaway(res.work, 'mixed', 'workflow-models.yaml'), MIXED);
  assert.match(throwaway(res.work, 'plain', 'workflow-models.yaml'), /^default: claude\/opus$/m);
  assert.ok(JSON.parse(throwaway(res.work, 'mixed')).agents.includes('codex'));
  assert.deepEqual(cardOf(res.work, 'mixed').setup, { models: { default: 'claude/opus', 'hornbook-groom.grill-*': 'codex/gpt-6.2-sol' } });
  assert.equal(cardOf(res.work, 'plain').setup, null);
  assert.deepEqual(res.calls.filter((c) => c.argv[0] === 'run').map(flag).filter(Boolean), []);
  // The models text is saved with the arm, so a resume uses the same mapping.
  const saved = JSON.parse(fs.readFileSync(path.join(res.work, 'batch.json'), 'utf8'));
  assert.deepEqual(saved.arms[1], { name: 'mixed', kind: 'harness', models: path.join(path.dirname(arms), 'mixed.yaml'), mapping: MIXED });
  assert.equal(Object.hasOwn(saved, 'crossClass'), false);
});

test('classes: arms whose models for one step differ in class are refused before any stand-in, unless --cross-class, which the report names', () => {
  const arms = armsFile([{ name: 'opus', kind: 'harness' }, { name: 'cheap', kind: 'harness', models: 'cheap.yaml' }], {},
    { 'cheap.yaml': 'default: claude/opus\nhornbook-task.review: claude/haiku\n' });
  const refused = run(fixture().one, arms, {}, 'claude/opus');
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /hornbook-task\.review/);
  assert.match(refused.stderr, /opus claude\/opus \(frontier\)/);
  assert.match(refused.stderr, /cheap claude\/haiku \(light\)/);
  assert.match(refused.stderr, /--cross-class/);
  assert.deepEqual(refused.calls, []);
  assert.equal(fs.existsSync(refused.work), false);

  const crossed = run(fixture().one, arms, {}, 'claude/opus', ['--cross-class']);
  assert.equal(crossed.status, 0, crossed.stderr + crossed.stdout);
  assert.equal(JSON.parse(fs.readFileSync(path.join(crossed.work, 'batch.json'), 'utf8')).crossClass, true);
  const report = hb(['report', '--work', crossed.work]);
  assert.equal(report.status, 0, report.stderr + report.stdout);
  assert.match(fs.readFileSync(path.join(crossed.work, 'report.md'), 'utf8'), /^- Cross-class: /m);
});

test('invalid replay folders are refused before writing trust', () => {
  const dir = tmp();
  const claudeConfigDir = path.join(dir, '$USER');
  const definition = { accounts: { claude: { claudeConfigDir } } };
  const { arm } = deliverThrowaway({ dir, checkout() {}, env: { HOME: dir }, hb: 'missing-fixture-hb',
    armSetup: { profile: { id: 'invalid', definition } } });
  assert.match(arm.reason, /claudeConfigDir must be an absolute folder path or start with ~/);
  assert.equal(fs.existsSync(claudeConfigDir), false);
});
