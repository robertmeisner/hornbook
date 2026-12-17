// DH-2314: hornbook-task offers the Jev advice requests only in a release built with Jev on.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { buildRelease } from '../src/build.mjs';
import { writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const local = (c) => path.join(repoRoot, 'components', c);

async function taskWorkflow(jev) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'advice-build-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'advice-fixture', version: '1.0.0', jev, agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'ds-ship', 'ds-before-ship', 'hb-project-shape'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: local('workflows') } },
      skills: skillsComponent(path.join(dir, 'skills')),
    },
  });
  const release = (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  return fs.readFileSync(path.join(release, 'archon/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
}

// The text of each node, by its id, up to the next node at any depth.
const nodes = (yaml) => {
  const at = [...yaml.matchAll(/^[ \t]*- id: ([\w-]+)/gm)];
  return Object.fromEntries(at.map((m, i) => [m[1], yaml.slice(m.index, at[i + 1]?.index)]));
};

test('with Jev on, provenance marks the launcher ready and the build and review prompts offer the advice requests', async () => {
  const on = nodes(await taskWorkflow(true));
  assert.match(on.provenance, /gate\.mjs jev-ready "\$ARTIFACTS_DIR"/);
  for (const id of ['implement', 'implement-continue', 'fix-r1', 'review-r1']) {
    assert.ok(on[id], `${id} is rendered`);
    assert.match(on[id], /gate\.mjs jev-advice "\$ARTIFACTS_DIR" (criteria|finding)/, `${id} offers a Jev advice request`);
    assert.match(on[id], /jev-advice\/ready\.json/, `${id} asks only when the launcher is ready`);
    assert.match(on[id], /advice only/, `${id} says the answer is advice`);
  }
  assert.match(on['review-r1'], /jev-advice "\$ARTIFACTS_DIR" finding /);
  assert.match(on.implement, /jev-advice "\$ARTIFACTS_DIR" criteria --step implement/);
});

test('with Jev off, hornbook-task holds no Jev text', async () => {
  assert.doesNotMatch(await taskWorkflow(false), /jev/i);
});
