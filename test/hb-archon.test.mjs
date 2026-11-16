import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { readJson, walk, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const source = path.join(repoRoot, 'components/delivery/skills/hb-archon');

// The default profile, with every component that needs the network removed, so the build runs offline.
let built;
test.before(async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-archon-'));
  assert.ok(path.relative(repoRoot, dir).startsWith('..'), `${dir} is outside the repository`);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', extends: 'hb:default',
    // The skills the removed ponytail component would ship, as local stand-ins, for the rules the workflow inlines.
    components: {
      archon: null, rtk: null, ponytail: null, egm: null, ds: null, shunt: null, workflows: { shared: {} },
      'skill-stand-ins': skillsComponent(fs.mkdtempSync(path.join(TEST_TMP, 'hb-archon-skills-')), ['ponytail']),
    },
  });
  built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
});

test('hb-archon ships byte-identical on the Claude and Codex surfaces', () => {
  const files = walk(source);
  assert.ok(files.includes('SKILL.md'));
  for (const f of files) {
    const want = fs.readFileSync(path.join(source, f));
    for (const surface of ['claude/hb-delivery/skills/hb-archon', 'skills/hb-archon']) {
      assert.ok(want.equals(fs.readFileSync(path.join(built.dir, surface, f))), `${surface}/${f} matches the source`);
    }
  }
  const head = fs.readFileSync(path.join(built.dir, 'skills/hb-archon/SKILL.md'), 'utf8').split('---')[1];
  assert.match(head, /^name: hb-archon$/m);
  assert.match(head, /^description: .*create, change or validate harness workflows/im);
});

test('release.json lists hb-archon beside hb-delivery and hb-testing, and the workflows rendered', () => {
  const { skills } = readJson(path.join(built.dir, 'release.json'));
  for (const s of ['hb-archon', 'hb-delivery', 'hb-testing']) {
    assert.deepEqual(skills[s], { surfaces: ['codex'], component: 'delivery', reuse: false }, s);
    for (const surface of [`claude/hb-delivery/skills/${s}`, `skills/${s}`]) assert.ok(fs.existsSync(path.join(built.dir, surface, 'SKILL.md')), `${surface}/SKILL.md`);
  }
  const task = fs.readFileSync(path.join(built.dir, 'archon/harness/harness-task/harness-task.yaml'), 'utf8');
  assert.ok(!task.includes('{{'), 'harness-task is rendered');
});

test('project workflow guidance keeps shipped components and names the duplicate-path error', () => {
  const text = fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8');
  const section = text.split("## A project's own workflows component")[1].split('## Editing rules')[0];
  assert.match(section, /duplicate-path error; choose another path/);
  assert.match(section, /projects keep the shipped component and propose changes upstream/);
  assert.doesNotMatch(section, /hb component remove workflows|overriding its source|remove or override/);
});

test('default guidance replaces DS in the release and rendered workflows', () => {
  const release = readJson(path.join(built.dir, 'release.json'));
  assert.equal(release.components.ds, undefined);
  assert.ok(release.skills['hb-engineering']);
  assert.ok(Object.keys(release.skills).every((name) => !name.startsWith('ds-')));
  for (const name of ['harness-groom', 'harness-task']) {
    const text = fs.readFileSync(path.join(built.dir, `archon/harness/${name}/${name}.yaml`), 'utf8');
    assert.match(text, /Work toward the approved outcome with the smallest complete change/);
    assert.doesNotMatch(text, /ds-(?:blueprint|principles|blast-radius)|\{\{skill/);
  }
});

test('current groom authoring example matches the admitted workflow', () => {
  const examples = fs.readFileSync(path.join(source, 'examples.md'), 'utf8');
  const section = examples.split('## hb_rounds with hb_resume\n')[1].split('\n## ')[0];
  const excerpt = section.match(/```yaml\n([\s\S]*?)\n```/)[1];
  const groom = fs.readFileSync(path.join(repoRoot, 'components/workflows/harness-groom/harness-groom.yaml'), 'utf8');
  assert.match(section, /current/i);
  assert.ok(groom.includes(excerpt), 'groom excerpt matches source');
  assert.match(fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8'), /#hb-claude skills: \[hb-engineering, hb-guide\]/);
});
