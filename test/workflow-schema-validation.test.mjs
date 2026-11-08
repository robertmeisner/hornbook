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

const pin = readJson(path.join(root, 'harness.lock.json')).components.archon;
const bin = path.join(process.env.HB_TEST_REAL_HOME, '.dev-harness/tools/archon', pin.version, pin.assets[`${process.platform}-${process.arch}`].name);

function checkSchemas(yaml) {
  const parsed = spawnSync(bin, ['-e', 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.stdin.text())))'], {
    input: yaml, encoding: 'utf8', env: { ...process.env, BUN_BE_BUN: '1' }, windowsHide: true,
  });
  assert.equal(parsed.status, 0, parsed.stderr);
  const workflow = JSON.parse(parsed.stdout);
  const check = (schema) => {
    if (!schema || typeof schema !== 'object') return;
    if (schema.type === 'object') {
      assert.ok(schema.properties && Array.isArray(schema.required), 'object must declare properties and required');
      assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
    }
    for (const value of Object.values(schema)) check(value);
  };
  for (const node of workflow.nodes) check(node.output_format);
}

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
  for (const name of Object.keys(readJson(path.join(release, 'release.json')).gates)) {
    checkSchemas(fs.readFileSync(path.join(workflows, name, `${name}.yaml`), 'utf8'));
  }
  assert.throws(() => checkSchemas(yaml.replace('required: [verdict, findings, coverage]', 'required: [verdict, findings]')));
  assert.throws(() => checkSchemas(yaml.replace('required: [receipt, finding, result]', 'required: [receipt, finding]')));
  assert.throws(() => checkSchemas(yaml.replace('coverage:\n', 'coverage: { type: object }\n')));
  const blockRequired = yaml.replace('required: [receipt, finding, result]', 'required:\n                  - receipt\n                  - finding\n                  - result');
  checkSchemas(blockRequired);
  const quotedRequired = blockRequired.replace('- receipt', "- 'receipt'").replace('- finding', '- "finding"');
  checkSchemas(quotedRequired);
  assert.throws(() => checkSchemas(quotedRequired.replace('                  - result\n', '')));
  assert.throws(() => checkSchemas(blockRequired.replace('                  - result\n', '')));
  const quotedObject = yaml.replace(/type: object/g, "type: 'object'");
  checkSchemas(quotedObject);
  assert.throws(() => checkSchemas(yaml.replace('type: object', 'type: [object')));
  assert.throws(() => checkSchemas(quotedObject.replace('required: [receipt, finding, result]', 'required: [receipt, finding]')));
  assert.throws(() => check(yaml.replace('required: [verdict, findings, coverage]', 'required: [verdict, findings]')));
  for (const name of Object.keys(readJson(path.join(release, 'release.json')).gates)) {
    const result = spawnSync(bin, ['validate', 'workflows', name, '--cwd', dir], { encoding: 'utf8', env: { ...process.env, DO_NOT_TRACK: '1', NODE_OPTIONS: '' }, windowsHide: true });
    assert.equal(result.status, 0, `${name}: ${result.stdout} ${result.stderr} ${result.error ?? ''}`);
  }
});
