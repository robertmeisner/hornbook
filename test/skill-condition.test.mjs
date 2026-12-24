import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, dryRunBuild, recoverRelease } from '../src/build.mjs';
import { skillDescription, statesWhenToUse } from '../src/skill-condition.mjs';
import { snapshotDir } from '../src/resolve.mjs';
import { readJson, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';

// DH-2402: every skill's description says when to use it, so an agent reading the skill list knows when to load it.
const ROOT = path.join(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');

test('shipped: every SKILL.md under components/ and the hb-guide source say when to use the skill', () => {
  const files = fs.readdirSync(path.join(ROOT, 'components'), { recursive: true })
    .filter((rel) => path.basename(rel) === 'SKILL.md').map((rel) => path.join('components', rel));
  assert.ok(files.length >= 14, `found only ${files.length} SKILL.md files`);
  const failing = [...files, 'docs/agent-guide.md']
    .filter((rel) => !statesWhenToUse(skillDescription(fs.readFileSync(path.join(ROOT, rel), 'utf8'))));
  assert.deepEqual(failing, []);
});

test('the hb-guide description, all that a chat in the Codex app gets of the rules, names Hornbook and says the rule in the words of the policy', () => {
  const source = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const description = skillDescription(source('docs/agent-guide.md'));
  assert.match(description, /Hornbook \(hb\)/);
  assert.ok(description.includes('work goes through hb and the installed workflows'), description);
  assert.match(source('components/policy/policy.md'), /^- Use hb: Work goes through hb and the installed workflows\./m);
});

test('check: a use or load verb needs a condition word after it in the same sentence', () => {
  assert.ok(statesWhenToUse('Required: load this skill whenever you act as coordinator.'));
  assert.ok(statesWhenToUse('Report in a panel. Use for every progress update.'));
  assert.ok(statesWhenToUse('Load before work and after a refusal.'));
  assert.ok(!statesWhenToUse('Practical design and debugging guidance for scoped engineering work.'));
  assert.ok(!statesWhenToUse('When in doubt, ask. Use this skill.'), 'the condition is in another sentence');
  assert.ok(!statesWhenToUse('Use the house style when writing.'.replace('when', 'for')));
  assert.ok(!statesWhenToUse(null));
});

test('reader: plain, quoted and block descriptions read without throwing; an unreadable one is null', () => {
  const front = (body) => `---\nname: s\n${body}\n---\n\n# S\n`;
  assert.equal(skillDescription(front('description: Use when x.')), 'Use when x.');
  assert.equal(skillDescription(front('description: "Required: load it \\"now\\" if x."')), 'Required: load it "now" if x.');
  assert.equal(skillDescription(front("description: 'It''s a skill. Use when x.'")), "It's a skill. Use when x.");
  assert.equal(skillDescription(front('description: >\n  A skill.\n  Use when x.')), 'A skill. Use when x.');
  assert.equal(skillDescription(front('description: |-\n  A skill.\n  Use when x.')), 'A skill. Use when x.');
  assert.equal(skillDescription(front('description: A skill.\n  Use when x.')), 'A skill. Use when x.');
  assert.equal(skillDescription(front('description: "never closed')), null);
  assert.equal(skillDescription('# No front matter\n'), null);
  assert.equal(skillDescription(undefined), null);
});

// The models fixture with a local skills component holding one skill and a README that is not a skill.
function project(description) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'skill-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.basename(src) !== 'golden' });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'harness.json'), 'utf8'));
  fs.rmSync(path.join(dir, 'harness.json'));
  manifest.components['my-skills'] = { kind: 'skills', source: { type: 'local', path: 'my-skills' } };
  fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify(manifest, null, 2));
  fs.mkdirSync(path.join(dir, 'my-skills/house-style'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'my-skills/README.md'), 'Not a skill.\n');
  fs.writeFileSync(path.join(dir, 'my-skills/house-style/SKILL.md'), `---\nname: house-style\ndescription: ${description}\n---\n\n# House style\n`);
  return dir;
}

async function dryRunErrors(dir) {
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.join(' '));
  try {
    assert.equal((await dryRunBuild(dir)).id, 'models-fixture-1.0.0');
  } finally { console.error = original; }
  return lines;
}

test('project skill: the build warns once for a skill that does not say when to use it, goes on, and is silent once it does', async () => {
  // The fixture's workflows draw warnings of their own (no hb:about line); only the lines about skills count here.
  const about = (lines) => lines.filter((l) => /house-style|README|when to use it/.test(l));
  const bare = about(await dryRunErrors(project('The house style for this project.')));
  assert.equal(bare.length, 1, bare.join('\n'));
  assert.match(bare[0], /skill house-style \(component my-skills\) does not say when to use it/);
  assert.deepEqual(about(await dryRunErrors(project('The house style for this project. Use whenever you write prose here.'))), []);
});

const pins = {
  egm: ['google/elephant-goldfish-model', '0.2.0', '95a088f4348798a1e0053d026d27d9b4b81ec613'],
  ponytail: ['DietrichGebert/ponytail', '5.4.0', '4b36f09c2754e7663f93afe1ee8b79b684e59356'],
};
const descriptions = {
  'egm-bootstrap': 'Bootstrap directory README.md files across a repository subtree.',
  'egm-brainstorm': '>-\n  Interactive ideation and brainstorming skill for the Elephant &\n  Goldfish Model (EGM).',
  'egm-review': '>-\n  Orchestrates the EGM Goldfish Review Protocol.\n  Executes five review phases.',
  'egm-resolve': '>-\n  The Elephant resolution skill. Ingests flat deficiency reports from\n  concurrent Goldfish reviewers.',
  'ponytail-review': '>\n  Quality review of a change: is the logic right, is it safe, does it hold\n  under real load? Use for "review this".',
};
const skillsIn = dir => walk(dir).filter(f => f.endsWith('/SKILL.md'));
const read = file => fs.readFileSync(file, 'utf8');
const notice = '<!-- Modified by Hornbook to clarify when to use this skill. -->';

function plugin(root, id, names) {
  writeJson(path.join(root, '.claude-plugin/plugin.json'), { name: id });
  for (const name of names) {
    const manual = name.startsWith('egm-') ? 'license: Apache-2.0\ndisable-model-invocation: true\n' : '';
    const description = descriptions[name] ?? 'Use when requested.';
    writeFile(path.join(root, 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\n${manual}description: ${description}\nmetadata:\n  logo: assets/icon.svg\n---\n\n# ${name}\nCopyright upstream\n`);
  }
}

test('default release inventories both surfaces, changes only five pinned descriptions and recovers both generations', async () => {
  process.env.HB_HOME = TEST_TMP;
  const dir = project('Use when writing.');
  const profile = path.join(ROOT, 'profiles/default');
  const { agents, components } = readJson(path.join(profile, 'hornbook.json'));
  const manifest = readJson(path.join(dir, 'hornbook.json'));
  manifest.agents = agents;
  const lock = { components: {} };
  const expected = new Map([['skills/hb-guide/SKILL.md', null], ['skills/house-style/SKILL.md', read(path.join(dir, 'my-skills/house-style/SKILL.md'))]]);
  const inputs = new Map();
  for (const [id, c] of Object.entries(components)) {
    if (c.enabled === false || !['plugin', 'skills'].includes(c.kind)) continue;
    manifest.components[id] = c;
    let root;
    if (c.source.type === 'local') {
      root = c.source.path = path.resolve(profile, c.source.path);
    } else {
      const [repo, version, commit] = pins[id];
      assert.deepEqual(c.source, { type: 'git', repo, constraint: version });
      root = snapshotDir(commit);
      writeFile(path.join(root, 'LICENSE'), id === 'egm' ? 'Apache License' : 'MIT License');
      plugin(root, id, id === 'egm' ? ['egm-bootstrap', 'egm-brainstorm', 'egm-draft', 'egm-drift-report', 'egm-lite', 'egm-resolve', 'egm-review', 'egm-review-loop'] : ['ponytail', 'ponytail-review']);
      writeFile(path.join(root, '.hb-complete'), '');
      lock.components[id] = { source: c.source, version, commit, tag: 'v' + version };
      inputs.set(root, treeHash(root));
    }
    for (const file of skillsIn(root)) {
      const name = path.posix.basename(path.posix.dirname(file));
      const text = read(path.join(root, file));
      let output = text;
      if (descriptions[name]) {
        assert.ok(!statesWhenToUse(skillDescription(text)));
        const condition = id === 'egm' ? `Use only when the user explicitly invokes /${name}.` : 'Use when the user asks for a change review.';
        output = text.replace(descriptions[name], descriptions[name] + ' ' + condition).replace('\n---\n', '\n---\n' + notice + '\n');
      }
      if (c.kind === 'skills') expected.set('skills/' + file, output);
      else {
        expected.set('claude/hb-' + id + '/' + file, output);
        if (c.codexSkills?.includes(name)) expected.set(file, output);
      }
    }
  }
  writeJson(path.join(dir, 'hornbook.json'), manifest);
  writeJson(path.join(dir, 'hornbook.lock.json'), lock);
  const build = (folder, options) => buildRelease(dir, { outDir: path.join(dir, folder), ...options });
  const first = await build('first');
  const probe = await build('probe', { recovery: true });
  const release = result => readJson(path.join(result.dir, 'release.json'));
  for (const result of [first, probe]) {
    const files = skillsIn(result.dir);
    assert.deepEqual(files, [...expected.keys()].sort());
    assert.deepEqual(files.filter(f => !statesWhenToUse(skillDescription(read(path.join(result.dir, f))))), []);
    for (const [file, text] of expected) if (text !== null) assert.equal(read(path.join(result.dir, file)), text, file);
  }
  assert.equal(release(first).content, release(probe).content);
  const old = await build('old', { recovery: true, originalPluginSkills: true });
  assert.notEqual(release(old).content, release(first).content);
  for (const [id, [, , commit]] of Object.entries(pins)) {
    for (const file of skillsIn(snapshotDir(commit))) {
      assert.equal(read(path.join(old.dir, 'claude/hb-' + id, file)), read(path.join(snapshotDir(commit), file)));
    }
  }
  for (const result of [old, first]) {
    const { content, stepCaps } = release(result);
    writeJson(path.join(dir, '.hornbook/active.json'), { release: result.id, content, stepCaps });
    assert.equal(await recoverRelease(dir), true);
    fs.renameSync(path.join(dir, '.hornbook/releases', result.id), result.dir + '-restored');
  }
  for (const [root, hash] of inputs) assert.equal(treeHash(root), hash);
});

test('custom plugin warns once for a nested skill delivered twice and preserves both copies', async t => {
  const dir = project('Use when writing.');
  const manifest = readJson(path.join(dir, 'hornbook.json'));
  manifest.components.egm = { kind: 'plugin', source: { type: 'local', path: 'custom' }, codexSkills: ['egm-review', 'valid'] };
  writeJson(path.join(dir, 'hornbook.json'), manifest);
  const root = path.join(dir, 'custom');
  plugin(root, 'egm', ['egm-review', 'valid']);
  const warnings = t.mock.method(console, 'error', () => {});
  const result = await buildRelease(dir);
  for (const file of skillsIn(root)) for (const prefix of ['', 'claude/hb-egm']) {
    assert.equal(read(path.join(result.dir, prefix, file)), read(path.join(root, file)));
  }
  const lines = warnings.mock.calls.map(c => c.arguments.join(' ')).filter(l => l.includes('when to use it'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /skill egm-review \(component egm\) does not say when to use it/);
});
