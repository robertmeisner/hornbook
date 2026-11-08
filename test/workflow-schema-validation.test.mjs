import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { buildRelease } from '../src/build.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const local = (name) => path.join(root, 'components', name);

test('candidate workflows validate with pinned Archon and all review properties required', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'candidate-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'candidate', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['ds-blueprint', 'ds-principles', 'ds-blast-radius', 'ponytail', 'hb-testing'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: local('workflows') } },
      skills: skillsComponent(path.join(dir, 'skills')),
    },
  });
  assert.equal(spawnSync('git', ['init', '-q', dir], { windowsHide: true }).status, 0);
  const release = (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  const workflows = path.join(dir, '.archon/workflows/harness');
  fs.cpSync(path.join(release, 'archon/harness'), workflows, { recursive: true });
  const pin = readJson(path.join(root, 'harness.lock.json')).components.archon;
  const bin = path.join(process.env.HB_TEST_REAL_HOME, '.dev-harness/tools/archon', pin.version, pin.assets[`${process.platform}-${process.arch}`].name);
  const receipt = path.join(process.env.ARCHON_HOME, 'plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  fs.copyFileSync(path.join(root, 'test/fixtures/archon/provider-claude/receipt.json'), receipt);
  const task = path.join(workflows, 'harness-task/harness-task.yaml');
  const yaml = fs.readFileSync(task, 'utf8');
  const check = (text) => {
    for (const node of text.split(/(?=  - id: review-r[123]\n)/).slice(1)) {
      const review = node.split(/\n  - id:/)[0];
      assert.match(review, /required: \[verdict, findings, coverage\]/);
      assert.match(review, /For each finding in an earlier round/);
      assert.match(review, /Return coverage: \[\] only when there are neither accepted code findings nor findings from earlier rounds/);
    }
    assert.equal((text.match(/  - id: review-r[123]\n/g) || []).length, 3);
  };
  check(yaml);
  assert.throws(() => check(yaml.replace('required: [verdict, findings, coverage]', 'required: [verdict, findings]')));
  for (const name of Object.keys(readJson(path.join(release, 'release.json')).gates)) {
    const result = spawnSync(bin, ['validate', 'workflows', name, '--cwd', dir], { encoding: 'utf8', env: { ...process.env, DO_NOT_TRACK: '1', NODE_OPTIONS: '' }, windowsHide: true });
    assert.equal(result.status, 0, `${name}: ${result.stdout} ${result.stderr} ${result.error ?? ''}`);
  }
});
