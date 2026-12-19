import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { dryRunBuild } from '../src/build.mjs';
import { skillDescription, statesWhenToUse } from '../src/skill-condition.mjs';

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
