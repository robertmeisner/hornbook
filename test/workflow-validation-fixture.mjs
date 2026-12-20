import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { buildRelease } from '../src/build.mjs';
import { writeJson } from '../src/util.mjs';
import { preparedProviderReceipt, requirePrepared } from './archon-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const local = (name) => path.join(root, 'components', name);

export async function workflowFixture(version) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'candidate-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'candidate', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: local('workflows') } },
      skills: skillsComponent(path.join(dir, 'skills')),
    },
  });
  assert.equal(spawnSync('git', ['init', '-q', dir], { windowsHide: true }).status, 0);
  const release = (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  const workflows = path.join(dir, '.archon/workflows/hornbook');
  fs.cpSync(path.join(release, 'archon/hornbook'), workflows, { recursive: true });
  const receipt = path.join(process.env.ARCHON_HOME, 'plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  // The matching-tag provider receipt staged beside the pinned engine, so the real engine loads the workflow.
  fs.copyFileSync(requirePrepared(preparedProviderReceipt(version), `the Archon ${version} Claude provider receipt`), receipt);
  return { dir, release, workflows };
}
