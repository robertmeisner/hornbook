import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { writeJson } from '../src/util.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { guideText } from './guide-text.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(file, 'utf8');
const bullet = "- Documentation: a change people can see (a command, a behaviour, a default) updates the project's own user and operating documentation, as its own instructions name it, in the same change, and corrects every other place that still states the old behaviour (pages, help, messages, comments): search the project for its words.";
const old = 'updates `docs/guide.md` and the README in the same change.';
const REGENERATE = `node --input-type=module -e "import fs from 'node:fs'; import { guideIndex } from './src/guide-index.mjs'; import { readTopics } from './src/guide.mjs'; fs.writeFileSync('docs/guide.md', guideIndex(fs.readFileSync('docs/guide.md', 'utf8'), readTopics('.')))"`;

test('documentation duty remains project-neutral in the release', async () => {
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'dh624-'));
  process.env.HB_HOME = path.join(tmp, 'home');
  const project = path.join(tmp, 'project');
  const component = (name, kind) => ({ kind, source: { type: 'local', path: path.join(root, 'components', name) } });
  writeJson(path.join(project, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['hb-testing', 'hb-engineering', 'ponytail', 'hb-project-shape'] },
    components: {
      skills: skillsComponent(path.join(project, 'skills')),
      core: component('core', 'plugin'), policy: component('policy', 'policy'),
      workflows: { ...component('workflows', 'workflows'), include: ['.shared', 'hornbook-task', 'hornbook-groom'] },
    },
  });
  const release = await buildRelease(project);
  const source = read(path.join(root, 'components/policy/policy.md'));
  assert.deepEqual(source.split('\n').filter((line) => line.startsWith('- Documentation:')), [bullet]);
  for (const file of ['policy.md', 'claude/hb-core/policy.md', 'archon/hornbook/.shared/policy.md']) {
    const text = read(path.join(release.dir, file));
    assert.ok(text.includes(bullet), file);
    assert.ok(!text.includes(old), file);
  }
  for (const name of ['hornbook-task', 'hornbook-groom']) {
    const yaml = read(path.join(release.dir, `archon/hornbook/${name}/${name}.yaml`));
    const prompts = [...yaml.matchAll(/^\s*systemPrompt: (".*")$/gm)].map((m) => JSON.parse(m[1]));
    assert.ok(prompts.length, name);
    for (const prompt of prompts) { assert.ok(prompt.includes(bullet)); assert.ok(!prompt.includes(old)); }
  }
  // DH-1536: the rule is narrowed; the README changes only with its value summary, pictures or Quickstart.
  // DH-1783: a change updates its own topic page, never the generated topic list.
  assert.ok(read(path.join(root, 'AGENTS.md')).includes('A change people can see updates its own topic page under `docs/guide/` (and `docs/guide/features.md` where it lists the feature) in the same change, never the topic list in `docs/guide.md`, which a release build generates from the pages; the README changes only when its value summary, its pictures or its Quickstart change.'));
  for (const file of ['docs/readme-reference.md', 'docs/guide.md', path.join(release.dir, 'skills/hb-guide/guide.md')]) {
    const text = path.basename(file) === 'guide.md' ? guideText(path.dirname(path.resolve(root, file))) : read(path.resolve(root, file));
    assert.match(text, /shipped documentation duty is project-neutral; the Hornbook builder repository's own rule to update `docs\/guide\.md` and the README is in its `AGENTS\.md`/);
    if (file !== 'docs/readme-reference.md') {
      assert.ok(text.includes('In the Hornbook builder repository, any change people can see, such as a command, a behaviour or a default, updates its own topic page of this guide (and [the features page](features.md) where it lists the feature) in the same change, never the topic list in [the guide\'s index](../guide.md#topics), which a release build generates from the pages; the README changes only when its value summary, its pictures or its Quickstart change.'));
      // DH-2177: the one exception and the exact command that regenerates the list.
      assert.ok(text.includes("the README changes only when its value summary, its pictures or its Quickstart change. A change that deletes or renames a topic page regenerates the topic list in the same change, never by hand, by running this exact command from the repository root: `" + REGENERATE + '`; a conflict in that list is resolved by running the same command again on the merged pages, never by merging the generated lines by hand.'), file);
      assert.doesNotMatch(text, /updates this guide and the README/);
    }
  }
});
