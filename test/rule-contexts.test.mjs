// DH-780: which rules act in which session. ruleContexts is pure, so most cases pass it synthetic facts and workflow text;
// the doctor cases run doctor() on a scratch project with an injected probe. Offline: no claude, codex or Archon call.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { NODE_CORE_MARK, buildRelease } from '../src/build.mjs';
import { doctor, doctorProbe, printDoctor } from '../src/doctor.mjs';
import { CODEX_SYSTEM_PROMPT_READ, CONTEXTS, RULES, STATES, codexPolicyText, ruleContexts } from '../src/rule-contexts.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const GUARD = 'plugins: ["hb-read-guard@skills-dir"]';
const POLICY = 'systemPrompt: "# Effective harness policy"';
// A workflow file: the top-level provider, then the nodes. `node` is an AI node with a prompt; `loop` has its prompt under loop:.
const file = (nodes, provider = 'claude') => `name: demo\nprovider: ${provider}\nnodes:\n${nodes.join('')}`;
const node = (id, keys = [], prompt = 'do it') => `  - id: ${id}\n${keys.map((k) => `    ${k}\n`).join('')}    prompt: ${prompt}\n`;
const loop = (id, keys = [], prompt = 'do it') => `  - id: ${id}\n${keys.map((k) => `    ${k}\n`).join('')}    loop:\n      max_iterations: 3\n      prompt: |\n        ${prompt}\n`;
// The heading the build inlines for {{skill-rules:ponytail}}, as a node's block-scalar prompt.
const PONYTAIL_RULES = '|\n      # Ponytail\n      You are a lazy senior developer.';
const bash = (id) => `  - id: ${id}\n    bash: |\n      true\n`;

const plugin = (name, over = {}) => ({ id: `${name}@skills-dir`, enabled: true, ...over });
const ALL_PLUGINS = ['hb-core', 'hb-read-guard', 'ponytail', 'hb-shell-guard'].map((n) => plugin(n));
const GUARDS = ['read-guard', 'shell-guard'].map((id) => ({ id, name: `hb-${id}`, dir: `hb-${id}` }));
const RTK = { version: '1.1.0' };
// The shipped profile's Archon pin, whose Codex provider was read to prepend systemPrompt (docs/evidence.md: DH-910 for 0.14.0, DH-1144 for 0.17.1, DH-1252 for 0.17.2, DH-1802 for 0.18.0, DH-1995 for 0.19.0, DH-2447 for 0.20.2, DH-3107 for 0.21.2).
const READ = '0.21.2';
const release = (over = {}) => ({ agents: ['claude', 'codex'], plugins: GUARDS, skills: {}, tools: { archon: { version: READ }, rtk: RTK }, ...over });
// Facts where every session cell is measured and enforcing; a case overrides what it tests.
const facts = (over = {}) => ({
  release: release(), workflows: { demo: file([node('a', [GUARD, POLICY])]) }, plugins: ALL_PLUGINS, claudeRtk: { exe: 'rtk' },
  codexEntries: [{ kind: 'toml-block' }], codexTrusted: true, codexHook: 'project hook (trusted)', blockSkips: [], rtkExercised: { value: 'yes' }, rtkInstalled: true, ...over,
});
const row = (rule, over) => ruleContexts(facts(over)).find((r) => r.rule === rule);

test('AC 1: five rows in order, each with the four contexts, a known state and a one-line reason', () => {
  const rows = ruleContexts(facts());
  assert.deepEqual(rows.map((r) => r.rule), ['policy', 'read-guard', 'ponytail', 'shell-guard', 'rtk']);
  assert.deepEqual(RULES, rows.map((r) => r.rule));
  for (const r of rows) {
    assert.deepEqual(Object.keys(r), ['rule', ...Object.keys(CONTEXTS)]);
    for (const key of Object.keys(CONTEXTS)) {
      assert.ok(STATES.includes(r[key].state), `${r.rule} ${key}: ${r[key].state}`);
      assert.match(r[key].reason, /^[^\n]+$/, `${r.rule} ${key}`);
      assert.equal('without' in r[key], r[key].state === 'partial');
    }
  }
});

test('AC 2: read guard is partial and names exactly the loop node and the node without a plugins: line', () => {
  const workflows = { demo: file([node('a', [GUARD]), node('b', [GUARD]), loop('c'), node('d')]) };
  const cell = row('read-guard', { workflows }).claudeStep;
  assert.equal(cell.state, 'partial');
  assert.deepEqual(cell.without, ['demo.c', 'demo.d']);
  // Archon ignores plugins: on a loop node, and a plugin never follows a resumed session.
  const ignored = row('read-guard', { workflows: { demo: file([node('a', [GUARD]), loop('c', [GUARD]), node('e', ['context: { resume: a }'])]) } }).claudeStep;
  assert.deepEqual([ignored.state, ignored.without], ['partial', ['demo.c', 'demo.e']]);
  // Every node names it: enforced; none does: absent.
  assert.equal(row('read-guard', { workflows: { demo: file([node('a', [GUARD]), node('b', [GUARD])]) } }).claudeStep.state, 'enforced');
  assert.equal(row('read-guard', { workflows: { demo: file([node('a'), node('b')]) } }).claudeStep.state, 'absent');
  // Bash nodes are not AI nodes, and the node's own provider line wins over the file's.
  const mixed = { demo: file([bash('gate'), node('a', [GUARD]), node('x', ['provider: codex'])]) };
  assert.equal(row('read-guard', { workflows: mixed }).claudeStep.state, 'enforced');
});

test('AC 2: a guard counts only as an exact <plugin>@skills-dir entry of the node\'s own plugins: list, never a comment or another id', () => {
  const state = (rule, ...keys) => row(rule, { workflows: { demo: file([node('a', keys)]) } }).claudeStep.state;
  for (const plugins of ['plugins: [] # hb-read-guard', 'plugins: ["hb-read-guard@elsewhere"]', 'plugins: ["hb-read-guard"]', 'plugins: ["read-guard@skills-dir"]', 'plugins: ["my-hb-read-guard@skills-dir"]', 'plugins: ["hb-read-guard@' + 'skills-dir.old"]', "plugins: ['x # hb-read-guard@skills-dir']"]) {
    assert.equal(state('read-guard', plugins), 'absent', plugins);
  }
  // Inline or block form, bare or quoted entries, comments ignored: the exact entry counts.
  for (const plugins of ['plugins: [hb-read-guard@skills-dir]', "plugins: ['hb-shell-guard@skills-dir', 'hb-read-guard@skills-dir'] # ok", 'plugins:\n      # the guards\n      - "hb-shell-guard@skills-dir" # one\n      - hb-read-guard@skills-dir']) {
    assert.equal(state('read-guard', plugins), 'enforced', plugins);
  }
});

test('guard diagnostics use the names of the installed release, including legacy releases', () => {
  for (const { id, dir } of GUARDS) {
    const guard = row(id, {
      release: release({ plugins: [{ id, dir, name: id }] }),
      plugins: [plugin(id)],
      workflows: { demo: file([node('a', [`plugins: ["${id}@skills-dir"]`])]) },
    });
    assert.equal(guard.claudeSession.state, 'enforced');
    assert.equal(guard.claudeStep.state, 'enforced');
    assert.ok(guard.claudeStep.reason.includes(`has ${id}@skills-dir`));
  }
  const absent = row('read-guard', { release: release({ plugins: [] }) });
  assert.equal(absent.claudeStep.state, 'absent');
  assert.equal(absent.claudeSession.state, 'absent');
});

test('shell guard in steps: enforced when every Claude AI node lists hb-shell-guard@skills-dir, partial when some do not, absent when none does', () => {
  const SHELL = 'plugins: ["hb-read-guard@skills-dir", "hb-shell-guard@skills-dir"]';
  const cell = (nodes) => row('shell-guard', { workflows: { demo: file(nodes) } }).claudeStep;
  const all = cell([node('a', [SHELL]), node('b', [SHELL]), bash('gate'), node('x', ['provider: codex'])]);
  assert.equal(all.state, 'enforced');
  assert.match(all.reason, /every Claude AI node \(2\) has hb-shell-guard@skills-dir/);
  const some = cell([node('a', [SHELL]), node('b', [GUARD])]);
  assert.deepEqual([some.state, some.without], ['partial', ['demo.b']]);
  assert.equal(cell([node('a', [GUARD])]).state, 'absent');
  // The guard is its own rule: a node that lists only shell-guard is not read-guarded.
  assert.equal(row('read-guard', { workflows: { demo: file([node('a', ['plugins: ["hb-shell-guard@skills-dir"]'])]) } }).claudeStep.state, 'absent');
});

test('AC 2: in a fixture shaped like hornbook-task the policy cell is advisory although the fix nodes carry no systemPrompt', () => {
  // The implement prompt either carries the node core, whose closing line holds NODE_CORE_MARK (DH-776), or, in a release built
  // before that, tells the agent to read .shared/policy.md.
  for (const text of [`The rest of the policy is the section "Further rules" of ${NODE_CORE_MARK}: read it once.`, 'read and follow .archon/workflows/hornbook/.shared/policy.md']) {
    const task = file([
      bash('provenance'),
      loop('implement', [], text),
      node('review-r1', ['context: fresh', POLICY, GUARD]),
      node('fix-r1', ['context: { resume: implement }', GUARD]),
      node('fix-r2', ['context: { resume: fix-r1 }', GUARD]),
    ]);
    const cell = row('policy', { workflows: { 'hornbook-task': task } }).claudeStep;
    assert.equal(cell.state, 'advisory', text);
  }
  // A loop prompt that holds neither is the gap, and the fix nodes that resume it with it.
  const bare = row('policy', { workflows: { 'hornbook-task': file([loop('implement', [], 'do it'), node('fix-r1', ['context: { resume: implement }'])]) } }).claudeStep;
  assert.deepEqual([bare.state, bare.without], ['absent', undefined]);
  // Archon ignores systemPrompt on a loop node, so only a prompt that names .shared/policy.md or holds the node core gives a loop the policy.
  const loopOnly = (...args) => row('policy', { workflows: { demo: file([loop('a', ...args)]) } }).claudeStep;
  assert.equal(loopOnly([POLICY]).state, 'absent');
  // Naming the file or the core's closing line inside that systemPrompt: does not help: Archon ignores the line, so it is not the node's prompt.
  assert.equal(loopOnly(['systemPrompt: "follow .archon/workflows/hornbook/.shared/policy.md"']).state, 'absent');
  assert.equal(loopOnly([`systemPrompt: "${NODE_CORE_MARK}"`]).state, 'absent');
  assert.equal(loopOnly([POLICY], 'read and follow .archon/workflows/hornbook/.shared/policy.md').state, 'advisory');
  assert.equal(loopOnly([POLICY], `see ${NODE_CORE_MARK}`).state, 'advisory');
  // A node that is fresh and names nothing is the gap; a resume cycle ends instead of looping.
  const gap = row('policy', { workflows: { 'hornbook-task': file([node('a', [POLICY]), node('b', ['context: fresh']), node('c', ['context: { resume: d }']), node('d', ['context: { resume: c }'])]) } }).claudeStep;
  assert.deepEqual([gap.state, gap.without], ['partial', ['hornbook-task.b', 'hornbook-task.c', 'hornbook-task.d']]);
});

// DH-936: a YAML comment line of a node never carries the policy, but a `#` line in a block scalar's content is prompt text.
test('policy in steps: a YAML comment that names .shared/policy.md does not count, a # line inside a prompt block scalar does', () => {
  const NAMES = '.archon/workflows/hornbook/.shared/policy.md';
  const state = (...nodes) => row('policy', { workflows: { demo: file(nodes) } }).claudeStep.state;
  // AC 1: at the node's key indent (no systemPrompt: key before it, whose lines the policy test skips anyway), and inside loop: before prompt: |.
  assert.equal(state(loop('a', [`# follow ${NAMES}`])), 'absent');
  assert.equal(state(`  - id: a\n    loop:\n      max_iterations: 3\n      # follow ${NAMES}\n      prompt: |\n        do it\n`), 'absent');
  // After the block scalar's content ends, a comment is a comment again.
  assert.equal(state(`${loop('a')}    # follow ${NAMES}\n`), 'absent');
  // AC 2: a `#` line inside the content is prompt text, also after a blank line and under a header with a trailing comment.
  assert.equal(state(loop('a', [], `# follow ${NAMES}`)), 'advisory');
  assert.equal(state(loop('a', [], `do it\n\n        # follow ${NAMES}`)), 'advisory');
  assert.equal(state(`  - id: a\n    loop:\n      prompt: | # note\n        # follow ${NAMES}\n`), 'advisory');
  // A #hb-claude line is a Claude-only key that parseNodes reads, not a comment.
  assert.equal(state(loop('a', [`#hb-claude systemPrompt: "follow ${NAMES}"`])), 'advisory');
});

test('Ponytail in steps: the inlined rules heading in a prompt counts, a mention or a systemPrompt does not, and a resumed node holds them', () => {
  const task = file([
    loop('implement', [], '# Ponytail'),
    node('review-r1', ['context: fresh', 'systemPrompt: "Lean code: Ponytail is the single source"']),
    node('fix-r1', ['context: { resume: implement }']),
  ]);
  const cell = row('ponytail', { workflows: { 'hornbook-task': task } }).claudeStep;
  assert.deepEqual([cell.state, cell.without], ['partial', ['hornbook-task.review-r1']]);
  assert.match(cell.reason, /hooks are not checked in steps/);
  const state = (...nodes) => row('ponytail', { workflows: { demo: file(nodes) } }).claudeStep.state;
  assert.equal(state(node('a', [], PONYTAIL_RULES), node('b', ['context: { resume: a }'])), 'advisory');
  // Naming Ponytail is not carrying its rules, in a prompt, a comment, a skill line or the heading inside systemPrompt.
  assert.equal(state(node('a')), 'absent');
  for (const prompt of ['do not use ponytail', 'Use the ponytail skill and follow the Ponytail rules', 'do it\n    # Ponytail']) assert.equal(state(node('a', [], prompt)), 'absent', prompt);
  assert.equal(state(node('a', ['systemPrompt: |\n      # Ponytail'])), 'absent');
  assert.equal(state(loop('a', [], 'do not use ponytail')), 'absent');
});

test('step cells: no AI node of the provider is absent, then the version gate, then the node rule', () => {
  const claudeOnly = { demo: file([node('a', [GUARD, POLICY])]) };
  // The pin is a version nobody read, so only the order (no Codex AI node first) keeps the Codex-step cells `absent`.
  assert.equal(CODEX_SYSTEM_PROMPT_READ['0.15.0'], undefined, 'the premise: 0.15.0 is not in the table of versions read');
  for (const r of ruleContexts(facts({ workflows: claudeOnly, release: release({ tools: { archon: { version: '0.15.0' }, rtk: RTK } }) }))) {
    assert.equal(r.codexStep.state, 'absent', r.rule);
    assert.match(r.codexStep.reason, /no Codex AI node/, r.rule);
  }
  assert.match(row('rtk', { workflows: { demo: file([bash('a')]) } }).claudeStep.reason, /no Claude AI node/);
  // Nothing was read from the installed folder: every Claude-step cell is unmeasured, and so are the Codex-step cells that
  // depend on the files, RTK included (it follows the policy cell). The Codex-step guards are absent whatever the files hold.
  const unread = ruleContexts(facts({ workflows: null }));
  for (const r of unread) assert.equal(r.claudeStep.state, 'unmeasured', r.rule);
  assert.deepEqual(unread.map((r) => r.codexStep.state), ['unmeasured', 'absent', 'unmeasured', 'absent', 'unmeasured']);
  assert.equal(unread[1].codexStep.reason, 'the guard is a Claude Code plugin');
});

test('AC 5: the Codex-step policy cell follows the recorded reading of the pinned Archon version and is unmeasured on one nobody read', () => {
  const workflows = { demo: file([node('a', [POLICY]), node('b', [POLICY])], 'codex') };
  const at = (version) => row('policy', { workflows, release: release({ tools: { archon: { version } } }) }).codexStep;
  // The recorded readings (docs/evidence.md): every version read prepends, so the node rule decides on any of them.
  assert.deepEqual(CODEX_SYSTEM_PROMPT_READ, { '0.13.2': 'prepends', '0.14.0': 'prepends', '0.17.1': 'prepends', '0.17.2': 'prepends', '0.18.0': 'prepends', '0.19.0': 'prepends', '0.20.2': 'prepends', '0.21.2': 'prepends' });
  assert.equal(CODEX_SYSTEM_PROMPT_READ[READ], 'prepends');
  for (const version of Object.keys(CODEX_SYSTEM_PROMPT_READ)) {
    assert.equal(at(version).state, 'advisory', version);
    assert.match(at(version).reason, /every Codex AI node \(2\)/, version);
  }
  // A version nobody read, or no pin at all, is unmeasured and the reason names the versions read and the pin.
  assert.equal(at('0.15.0').state, 'unmeasured');
  assert.match(at('0.15.0').reason, /0\.13\.2 prepends, 0\.14\.0 prepends, 0\.17\.1 prepends.*pins 0\.15\.0/);
  assert.equal(row('policy', { workflows, release: release({ tools: {} }) }).codexStep.state, 'unmeasured');
  assert.match(row('policy', { workflows, release: release({ tools: {} }) }).codexStep.reason, /pins no Archon version/);
  // On a version read as prepending the node rule decides: none, or some, of the Codex nodes carry the prompt.
  assert.equal(row('policy', { workflows: { demo: file([node('a'), node('b')], 'codex') } }).codexStep.state, 'absent');
  const some = row('policy', { workflows: { demo: file([node('a', [POLICY]), node('b')], 'codex') } }).codexStep;
  assert.deepEqual([some.state, some.without], ['partial', ['demo.b']]);
  // The guards are Claude Code plugins even where a Codex node exists.
  assert.deepEqual(['read-guard', 'shell-guard'].map((r) => row(r, { workflows }).codexStep.state), ['absent', 'absent']);
});

test('RTK in a step: absent without an enabled, installed pin, else the policy cell, even when a past run shows a rewrite', () => {
  const cells = (over) => ['claudeStep', 'codexStep'].map((k) => row('rtk', over)[k]);
  const codexNodes = { demo: file([node('a', [POLICY])], 'codex') };
  // A past rewrite cannot establish enforcement for a fresh step.
  const [claude] = cells();
  assert.equal(claude.state, 'advisory');
  assert.match(claude.reason, /hb-rtk.*step PATH/);
  // No rewrite shown: the state of the policy row's cell for the same provider.
  const seen = { rtkExercised: { value: 'no', reason: 'no rewrite' } };
  for (const over of [seen, { workflows: { demo: file([node('a')]) }, ...seen }, { workflows: { demo: file([node('a', [POLICY]), node('b')]) }, ...seen }, { workflows: null }]) {
    assert.equal(row('rtk', over).claudeStep.state, row('policy', over).claudeStep.state);
    assert.equal(row('rtk', over).claudeStep.without?.join(), row('policy', over).claudeStep.without?.join());
  }
  assert.deepEqual([row('rtk', seen).claudeStep.state, row('rtk', { workflows: null }).claudeStep.state], ['advisory', 'unmeasured']);
  // Codex: the policy row's Codex-step cell, which is unmeasured on an Archon version nobody read, whatever the hook did.
  const at = (version) => row('rtk', { workflows: codexNodes, release: release({ tools: { archon: { version }, rtk: RTK } }) }).codexStep;
  assert.deepEqual([at(READ).state, at('0.15.0').state], ['advisory', 'unmeasured']);
  assert.match(at(READ).reason, /hb-rtk.*step PATH/);
  assert.match(at('0.15.0').reason, /hb-rtk.*step PATH.*policy: .*pins 0\.15\.0/);
  // Without a pin that is enabled and installed there is no hb-rtk: absent in both providers, and no reason says hb puts only hb on the PATH.
  const noPin = { release: release({ tools: { archon: { version: READ } } }) };
  const disabled = { release: release({ components: { rtk: { kind: 'tool', enabled: false } } }) };
  for (const over of [noPin, disabled, { rtkInstalled: false }, { workflows: codexNodes, rtkInstalled: false }]) {
    for (const cell of cells(over)) {
      assert.equal(cell.state, 'absent', JSON.stringify(over));
      assert.match(cell.reason, /hb-rtk/);
    }
  }
  assert.match(cells({ rtkInstalled: false })[0].reason, /1\.1\.0 is not installed.*hb tools/);
  for (const cell of [...cells(), ...cells(seen), ...cells(noPin)]) assert.doesNotMatch(cell.reason, /only hb/);
});

test('AC 3: Claude-session cells follow the plugin list: loaded, unlisted, disabled, errored, unreadable', () => {
  const cells = (plugins, over) => Object.fromEntries(['policy', 'read-guard', 'ponytail', 'shell-guard'].map((r) => [r, row(r, { plugins, ...over }).claudeSession]));
  const loaded = cells(ALL_PLUGINS);
  assert.deepEqual(Object.values(loaded).map((c) => c.state), ['advisory', 'enforced', 'advisory', 'enforced']);
  const names = { policy: 'hb-core', 'read-guard': 'hb-read-guard', ponytail: 'ponytail', 'shell-guard': 'hb-shell-guard' };
  for (const [rule, name] of Object.entries(names)) {
    const without = ALL_PLUGINS.filter((p) => p.id !== `${name}@skills-dir`);
    assert.deepEqual([cells(without)[rule].state, cells(without)[rule].reason], ['absent', `${name}: not loaded`]);
    const disabled = ALL_PLUGINS.map((p) => (p.id === `${name}@skills-dir` ? { ...p, enabled: false } : p));
    assert.deepEqual([cells(disabled)[rule].state, cells(disabled)[rule].reason], ['absent', `${name}: disabled`]);
    const errored = ALL_PLUGINS.map((p) => (p.id === `${name}@skills-dir` ? { ...p, errors: ['bad manifest'] } : p));
    assert.deepEqual([cells(errored)[rule].state, cells(errored)[rule].reason], ['absent', `${name}: error: bad manifest`]);
  }
  for (const c of Object.values(cells(null))) assert.equal(c.state, 'unmeasured');
  // An unusable Claude config folder leaves the list and the settings unread, the RTK cell included.
  const broken = { claudeError: 'CLAUDE_CONFIG_DIR is not a folder', plugins: null, claudeRtk: null };
  for (const r of ruleContexts(facts(broken))) assert.equal(r.claudeSession.state, 'unmeasured', r.rule);
  assert.match(row('rtk', broken).claudeSession.reason, /Claude config folder is unusable/);
});

test('Claude-session RTK: the hook is enforced, no hook is absent, unreadable settings are unmeasured', () => {
  const state = (claudeRtk) => row('rtk', { claudeRtk }).claudeSession.state;
  assert.deepEqual([{ exe: 'rtk' }, null, { unreadable: true }].map(state), ['enforced', 'absent', 'unmeasured']);
});

test('AC 4: the Codex-session policy cell and the policy row text agree, trusted or not', () => {
  const skip = '.codex/config.toml already sets developer_instructions; policy not added';
  const cases = [
    [{}, 'advisory', 'config block'],
    [{ codexTrusted: false }, 'absent', 'project not trusted'],
    [{ codexEntries: [], codexTrusted: true }, 'absent', 'no config block recorded'],
    [{ codexEntries: [], codexTrusted: false, release: release({ agents: ['claude'] }) }, 'absent', 'no config block recorded'],
    [{ codexEntries: [], blockSkips: [skip] }, 'absent', `block skipped (${skip})`],
    [{ codexEntries: [], blockSkips: [skip], codexTrusted: false }, 'absent', `block skipped (${skip})`],
    // Trust unknown (null: the Codex config file exists but cannot be read) is measured as unknown only where a block is recorded.
    [{ codexTrusted: null }, 'unmeasured', 'project trust unknown (the Codex config file cannot be read)'],
    [{ codexEntries: [], codexTrusted: null }, 'absent', 'no config block recorded'],
    [{ codexTrusted: null, release: release({ agents: ['claude'] }) }, 'absent', 'no config block recorded'],
    [{ blockSkips: [skip], codexTrusted: null }, 'absent', `block skipped (${skip})`],
  ];
  for (const [over, state, text] of cases) {
    const cell = row('policy', over).codexSession;
    assert.equal(cell.state, state, text);
    assert.equal(codexPolicyText(facts(over)), text);
    if (state !== 'advisory') assert.equal(cell.reason, text);
  }
});

// DH-945: the workflow sources of this repository, built into a scratch release the way hb build renders them. The installed copy under
// .archon/workflows/hornbook changes only when a release is activated, so a test that read it broke on main at the next activation.
// Ponytail is a git source that tests cannot reach offline, so its skill is a stand-in with the heading the build inlines.
// shortcut: no model mapping and no external component is built; the steps keep the provider of harness.json, which is Claude.
async function renderedWorkflows() {
  const root = path.join(import.meta.dirname, '..');
  const project = path.join(TEST_TMP, 'project');
  const skills = path.join(project, 'skills');
  for (const name of ['hb-engineering', 'hb-testing', 'hb-project-shape']) writeFile(path.join(skills, name, 'SKILL.md'), fs.readFileSync(path.join(root, 'components/delivery/skills', name, 'SKILL.md'), 'utf8'));
  writeFile(path.join(skills, 'ponytail/SKILL.md'), '---\nname: ponytail\ndescription: stand-in\n---\n\n# Ponytail\nYou are a lazy senior developer.\n');
  const local = (dir, kind) => ({ kind, source: { type: 'local', path: dir } });
  writeJson(path.join(project, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['ponytail', 'hb-engineering', 'hb-testing', 'hb-project-shape'], workflowPlugins: ['read-guard'] },
    components: {
      skills: local(skills, 'skills'), 'read-guard': local(path.join(root, 'components/hb-read-guard'), 'plugin'),
      policy: local(path.join(root, 'components/policy'), 'policy'), workflows: local(path.join(root, 'components/workflows'), 'workflows'),
    },
  });
  const dir = path.join((await buildRelease(project)).dir, 'archon/hornbook');
  // Sorted: Node lists a folder in name order, Bun in the order the filesystem returns, and the cells keep this order.
  const names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, `${d.name}.yaml`))).map((d) => d.name).sort();
  return Object.fromEntries(names.map((name) => [name, fs.readFileSync(path.join(dir, name, `${name}.yaml`), 'utf8')]));
}

test('the current workflow sources of this repository, rendered by the build, give the Claude-step states they gave before the detection was tightened', async () => {
  const workflows = await renderedWorkflows();
  assert.ok(workflows['hornbook-task'] && workflows['hornbook-recheck'], Object.keys(workflows).join(', '));
  const cells = Object.fromEntries(ruleContexts(facts({ workflows })).map((r) => [r.rule, r.claudeStep]));
  assert.equal(cells.policy.state, 'advisory');
  assert.deepEqual([cells['read-guard'].state, cells['read-guard'].without], ['partial', ['hornbook-conflict.resolve', 'hornbook-conflict.repair', 'hornbook-recheck.review', 'hornbook-task.implement']]);
  // implement carries the inlined rules, every fix round resumes it, and since DH-779 the review rounds carry them as well.
  assert.equal(cells.ponytail.state, 'partial');
  assert.ok(!cells.ponytail.without.includes('hornbook-task.implement') && !cells.ponytail.without.some((id) => id.startsWith('hornbook-task.fix-')), cells.ponytail.without.join(', '));
  assert.ok(!cells.ponytail.without.some((id) => id.startsWith('hornbook-task.review-')), cells.ponytail.without.join(', '));
  assert.equal(cells['shell-guard'].state, 'absent');
});

test('Codex session: the guards are absent, Ponytail follows the release, RTK follows the hook state', () => {
  assert.deepEqual(['read-guard', 'shell-guard'].map((r) => row(r).codexSession.state), ['absent', 'absent']);
  const skills = (surfaces) => ({ ponytail: { component: 'ponytail', surfaces } });
  assert.equal(row('ponytail', { release: release({ skills: skills(['codex']) }) }).codexSession.state, 'advisory');
  assert.equal(row('ponytail', { release: release({ skills: skills(['claude']) }) }).codexSession.state, 'absent');
  assert.equal(row('ponytail', { release: release() }).codexSession.state, 'absent');
  const hook = (codexHook) => row('rtk', { codexHook }).codexSession;
  assert.equal(hook('project hook (trusted)').state, 'unmeasured');
  assert.deepEqual([hook('project hook (needs /hooks trust)').state, hook('project hook (needs /hooks trust)').reason], ['absent', 'project hook (needs /hooks trust)']);
  assert.equal(hook('no hook').state, 'absent');
  assert.equal(hook('project hook (trust state unknown)').state, 'unmeasured');
  assert.equal(hook('hook state unknown').state, 'unmeasured');
});

// --- doctor ---------------------------------------------------------------------------------------------------------

const DIR = path.join(TEST_TMP, 'rule-contexts');
fs.mkdirSync(DIR, { recursive: true });
let n = 0;
const pick = (provider) => ({ provider, model: 'm', effort: 'high' });
const doctorRelease = () => ({
  id: 'fixture-1.0.0', components: { policy: { kind: 'policy', enabled: true, version: '1' } }, plugins: GUARDS, skills: {}, tools: {}, agents: ['claude', 'codex'],
  archon: { provider: 'claude', providers: ['claude', 'codex'], models: { 'hornbook-task': { implement: pick('codex') } } },
});
function scratch(rel = doctorRelease()) {
  const dir = path.join(DIR, `project-${++n}`);
  writeJson(path.join(dir, '.harness/active.json'), { release: rel.id });
  writeJson(path.join(dir, `.harness/releases/${rel.id}/release.json`), rel);
  writeFile(path.join(dir, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), file([loop('implement', ['provider: codex'], 'follow .shared/policy.md'), node('review-r1', ['provider: claude', POLICY, GUARD])]));
  return dir;
}
const probe = (over = {}) => ({
  onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: true }),
  plugins: () => ALL_PLUGINS, codexTrusted: () => true, claudeHook: () => ({ exe: 'rtk', bare: true, version: '1.1.0' }),
  local: () => ({ entries: [{ kind: 'toml-block', file: '.codex/config.toml' }], skipped: [] }), toolInstalled: () => true, jevLauncher: () => null, ...over,
});
const report = (dir, over) => doctor(dir, { probe: probe(over), external: { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] } });
const printed = (r) => {
  const out = [];
  const log = console.log;
  console.log = (...a) => out.push(a.join(' '));
  try { printDoctor(r); } finally { console.log = log; }
  return out.join('\n');
};
const policyRow = (r) => r.components.find((c) => c.id === 'policy').active;

test('AC 1: doctor carries the five rows in order, survives JSON, and prints the rules by context block after the component rows', () => {
  const r = report(scratch());
  assert.deepEqual(r.contexts.map((x) => x.rule), ['policy', 'read-guard', 'ponytail', 'shell-guard', 'rtk']);
  for (const x of r.contexts) assert.deepEqual(Object.keys(x), ['rule', 'claudeSession', 'codexSession', 'claudeStep', 'codexStep']);
  assert.deepEqual(JSON.parse(JSON.stringify(r)).contexts, r.contexts);
  // Read from the installed files: the Claude review node names read-guard, the Codex loop node has no policy version to judge.
  const guard = r.contexts.find((x) => x.rule === 'read-guard');
  assert.deepEqual([guard.claudeSession.state, guard.claudeStep.state, guard.codexStep.state], ['enforced', 'enforced', 'absent']);
  assert.equal(r.contexts[0].codexStep.state, 'unmeasured');
  const out = printed(r);
  assert.match(out, /^rules by context/m);
  assert.match(out, /^ {2}read-guard +claude step +enforced: /m);
  assert.ok(out.search(/^policy +\S+ +enabled=/m) < out.search(/^rules by context/m), 'the component rows come first');
});

// DH-1144: the doctor cell follows the same table on the pinned 0.17.1; the workflow file has a non-loop Codex node carrying systemPrompt.
test('AC 4: doctor reports the Codex-step policy cell advisory on a 0.17.1 release whose non-loop Codex node carries systemPrompt', () => {
  const dir = scratch({ ...doctorRelease(), tools: { archon: { version: '0.17.1' } } });
  writeFile(path.join(dir, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), file([node('implement', ['provider: codex', POLICY])]));
  const r = report(dir);
  assert.equal(r.contexts[0].codexStep.state, 'advisory');
  assert.match(printed(r), /^ {2}policy +codex step +advisory: /m);
});

// DH-1252: the same cell on the pinned 0.17.2, whose Codex provider was read the same way.
test('AC 3: doctor reports the Codex-step policy cell advisory on a 0.17.2 release whose non-loop Codex node carries systemPrompt', () => {
  const dir = scratch({ ...doctorRelease(), tools: { archon: { version: '0.17.2' } } });
  writeFile(path.join(dir, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), file([node('implement', ['provider: codex', POLICY])]));
  const r = report(dir);
  assert.equal(r.contexts[0].codexStep.state, 'advisory');
  assert.match(printed(r), /^ {2}policy +codex step +advisory: /m);
});

// DH-1802: the same cell on the earlier 0.18.0, whose Codex provider was read the same way.
test('AC 4: doctor reports the Codex-step policy cell advisory on a 0.18.0 release whose non-loop Codex node carries systemPrompt', () => {
  const dir = scratch({ ...doctorRelease(), tools: { archon: { version: '0.18.0' } } });
  writeFile(path.join(dir, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), file([node('implement', ['provider: codex', POLICY])]));
  const r = report(dir);
  assert.equal(r.contexts[0].codexStep.state, 'advisory');
  assert.match(printed(r), /^ {2}policy +codex step +advisory: /m);
});

test('doctor returns before reading a release when none is active: no contexts, no block', () => {
  const dir = path.join(DIR, `empty-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const r = report(dir);
  assert.equal('contexts' in r, false);
  assert.doesNotMatch(printed(r), /rules by context/);
});

test('AC 4: the policy row says what the Codex-session cell says: config block, not trusted, none recorded, skipped', () => {
  const dev = '.codex/config.toml already sets developer_instructions; policy not added';
  const tracked = '.codex/config.toml is tracked; policy not added';
  const cases = [
    [{}, 'advisory', 'codex: config block'],
    [{ codexTrusted: () => false }, 'absent', 'codex: project not trusted'],
    [{ local: () => ({ entries: [], skipped: [] }) }, 'absent', 'codex: no config block recorded'],
  ];
  for (const [over, state, text] of cases) {
    const r = report(scratch(), over);
    assert.equal(r.contexts[0].codexSession.state, state, text);
    assert.ok(policyRow(r).endsWith(text), `${text}: ${policyRow(r)}`);
  }
  // An existing developer_instructions: the skip holds while the file still sets it.
  const own = scratch();
  writeFile(path.join(own, '.codex/config.toml'), 'developer_instructions = "mine"\n');
  for (const trusted of [true, false]) {
    const r = report(own, { codexTrusted: () => trusted, local: () => ({ entries: [], skipped: [dev] }) });
    assert.equal(r.contexts[0].codexSession.state, 'absent');
    assert.ok(policyRow(r).endsWith(`codex: block skipped (${dev})`), policyRow(r));
  }
  // A tracked .codex/config.toml: the skip holds while git tracks the file.
  const repo = scratch();
  writeFile(path.join(repo, '.codex/config.toml'), 'model = "x"\n');
  for (const args of [['init', '-q'], ['add', '.codex/config.toml']]) assert.equal(spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).status, 0);
  const r = report(repo, { local: () => ({ entries: [], skipped: [tracked] }) });
  assert.equal(r.contexts[0].codexSession.state, 'absent');
  assert.ok(policyRow(r).endsWith(`codex: block skipped (${tracked})`), policyRow(r));
});

test('a project with no Codex provider keeps its policy row and gets no codex: text', () => {
  const dir = scratch();
  writeJson(path.join(dir, '.harness/releases/fixture-1.0.0/release.json'), { ...doctorRelease(), archon: { provider: 'claude', providers: ['claude'], models: {} } });
  assert.equal(policyRow(report(dir)), 'claude: session hook');
});

// DH-936: releaseProviders keeps a listed provider unless it is the default one and no mapped step uses it. The release is
// written directly: a build lists its default and mapped providers, so these shapes come from a release without that list.
test('a listed Codex that is not the default provider counts although every mapped step uses Claude: the codex: part and the Codex steps appear', () => {
  const dir = scratch({ ...doctorRelease(), archon: { provider: 'claude', providers: ['claude', 'codex'], models: { 'hornbook-task': { implement: pick('claude') } } } });
  const r = report(dir, { onPath: (b) => b !== 'codex' });
  assert.equal(policyRow(r), 'claude: session hook, codex: config block');
  assert.deepEqual(r.nextSteps.map((i) => i.id).filter((id) => id.startsWith('codex-')), ['codex-cli']);
});

test('a Codex that is only the default provider does not count while every mapped step uses Claude: no codex: part and no Codex step', () => {
  const dir = scratch({ ...doctorRelease(), archon: { provider: 'codex', providers: ['codex', 'claude'], models: { 'hornbook-task': { implement: pick('claude') } } } });
  const r = report(dir, { onPath: (b) => b !== 'codex', codexTrusted: () => false });
  assert.equal(policyRow(r), 'claude: session hook');
  assert.deepEqual(r.nextSteps.map((i) => i.id).filter((id) => id.startsWith('codex-')), []);
});

test('AC 1: with the Codex trust unknown, the policy row and cell say so, no codex-trust step is raised, and the step is raised when trust is known to be missing', () => {
  const unknown = report(scratch(), { codexTrusted: () => null });
  assert.equal(unknown.contexts[0].codexSession.state, 'unmeasured');
  assert.ok(policyRow(unknown).endsWith('codex: project trust unknown (the Codex config file cannot be read)'), policyRow(unknown));
  assert.match(printed(unknown), /^ {2}policy +codex session +unmeasured: project trust unknown/m);
  assert.deepEqual(unknown.nextSteps.map((i) => i.id).filter((id) => id === 'codex-trust'), []);
  assert.deepEqual(report(scratch(), { codexTrusted: () => false }).nextSteps.map((i) => i.id).filter((id) => id === 'codex-trust'), ['codex-trust']);
});

test('AC 1: the real probe gives the Codex trust as true, false or unknown, and doctor completes on an unreadable config, also with no Codex provider', () => {
  const home = path.join(DIR, `home-${++n}`);
  const dir = scratch();
  const trust = () => doctorProbe(dir, { ...process.env, HB_HOME: home }, { home }).codexTrusted();
  assert.equal(trust(), false, 'no config file');
  writeFile(path.join(home, '.codex/config.toml'), `[projects.'${dir.toLowerCase()}']\ntrust_level = "trusted"\n`);
  assert.equal(trust(), true, 'the project is listed');
  writeFile(path.join(home, '.codex/config.toml'), "[projects.'/elsewhere']\n");
  assert.equal(trust(), false, 'the project is not listed');
  // A folder where the file should be is a read error on every platform, also as root, where a mode change blocks nothing.
  fs.rmSync(path.join(home, '.codex/config.toml'));
  fs.mkdirSync(path.join(home, '.codex/config.toml'));
  assert.equal(trust(), null, 'the file exists but cannot be read');
  const withBlock = report(dir, { codexTrusted: trust });
  assert.equal(withBlock.contexts[0].codexSession.state, 'unmeasured');
  assert.equal(withBlock.nextSteps.some((i) => i.id === 'codex-trust'), false);
  const claudeOnly = scratch();
  writeJson(path.join(claudeOnly, '.harness/releases/fixture-1.0.0/release.json'), { ...doctorRelease(), agents: ['claude'], archon: { provider: 'claude', providers: ['claude'], models: {} } });
  const r = report(claudeOnly, { codexTrusted: trust });
  assert.equal(policyRow(r), 'claude: session hook');
  assert.equal(r.contexts[0].codexSession.state, 'absent');
});

// existsSync is false on any stat error, so a path that cannot be searched must not read as "no file".
const canLink = (() => {
  const probe = path.join(DIR, `link-${process.pid}`);
  try { fs.symlinkSync('x', probe); fs.rmSync(probe); return true; } catch { return false; }
})();
const canChmod = process.platform !== 'win32' && process.getuid?.() !== 0;
const trustAt = (home) => doctorProbe(path.join(DIR, 'any-project'), { ...process.env, HB_HOME: home }, { home }).codexTrusted();

test('AC 1: a Codex config whose path cannot be searched is trust unknown, not "no file": a symlink loop, also as root', { skip: !canLink && 'symlinks need a privilege here' }, () => {
  const home = path.join(DIR, `home-${++n}`);
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.symlinkSync('config.toml', path.join(home, '.codex/config.toml'));
  assert.equal(trustAt(home), null);
});

test('AC 1: a Codex config under a folder without search permission is trust unknown, not "no file"', { skip: !canChmod && 'a mode change blocks nothing for root or on Windows' }, () => {
  const home = path.join(DIR, `home-${++n}`);
  writeFile(path.join(home, '.codex/config.toml'), 'model = "x"\n');
  fs.chmodSync(path.join(home, '.codex'), 0);
  try { assert.equal(trustAt(home), null); } finally { fs.chmodSync(path.join(home, '.codex'), 0o755); }
});

test('a missing Codex folder or a file in its place is plain "not trusted", not unknown', () => {
  const home = path.join(DIR, `home-${++n}`);
  assert.equal(trustAt(home), false);
  writeFile(path.join(home, '.codex'), 'not a folder');
  assert.equal(trustAt(home), false);
});

test('DH-778: doctor gives the rtk step cells the pin and whether its file is installed, and the printed rows name hb-rtk', () => {
  const pinned = { ...doctorRelease(), components: { rtk: { kind: 'tool', enabled: true, version: '1.1.0' } }, tools: { rtk: { version: '1.1.0', bin: {} } } };
  const rtkRow = (r) => r.contexts.find((x) => x.rule === 'rtk');
  const installed = report(scratch(pinned), { toolInstalled: () => true });
  assert.deepEqual([rtkRow(installed).claudeStep.state, rtkRow(installed).codexStep.state], ['advisory', 'unmeasured']);
  assert.match(printed(installed), /^ {2}rtk +claude step +advisory: hb-rtk, the pinned RTK, is on the step PATH/m);
  const missing = report(scratch(pinned), { toolInstalled: () => false });
  assert.deepEqual([rtkRow(missing).claudeStep.state, rtkRow(missing).codexStep.state], ['absent', 'absent']);
  assert.match(rtkRow(missing).codexStep.reason, /1\.1\.0 is not installed.*hb tools/);
  const none = report(scratch(), { toolInstalled: () => true });
  assert.match(rtkRow(none).claudeStep.reason, /pins no enabled RTK/);
});
