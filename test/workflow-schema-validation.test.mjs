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

function parseWorkflow(yaml) {
  const parsed = spawnSync(bin, ['-e', 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.stdin.text())))'], {
    input: yaml, encoding: 'utf8', env: { ...process.env, BUN_BE_BUN: '1' }, windowsHide: true,
  });
  assert.equal(parsed.status, 0, parsed.stderr);
  return JSON.parse(parsed.stdout);
}

function checkSchemas(workflow) {
  const check = (schema, groomFinding) => {
    if (!schema || typeof schema !== 'object') return;
    if (schema.type === 'object') {
      assert.ok(schema.properties && Array.isArray(schema.required), 'object must declare properties and required');
      const optionalKind = groomFinding && schema.properties.kind && schema.properties.id && schema.properties.severity && schema.properties.text;
      assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).filter((key) => !(optionalKind && key === 'kind')).sort());
    }
    for (const value of Object.values(schema)) check(value, groomFinding);
  };
  for (const node of workflow.nodes) check(node.output_format, /^(grill-structure|grill-risk|synthesize)(-fresh)?-r[123]$/.test(node.id));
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
  const provider = readJson(path.join(root, 'test/fixtures/archon/provider-claude/receipt.json'));
  provider.descriptor.version = readJson(path.join(root, 'harness.lock.json')).components.archon.version;
  fs.writeFileSync(receipt, JSON.stringify(provider));
  const task = path.join(workflows, 'harness-task/harness-task.yaml');
  const yaml = fs.readFileSync(task, 'utf8');
  const check = (workflow) => {
    const reviews = workflow.nodes.filter((node) => /^review-r[123]$/.test(node.id));
    assert.equal(reviews.length, 3);
    for (const review of reviews) {
      assert.deepEqual([...review.output_format.required].sort(), ['advice', 'blockers', 'coverage', 'policy']);
      assert.match(review.prompt, /For each blocker in an earlier round/);
      assert.match(review.prompt, /Return coverage: \[\] only when there are neither accepted code findings nor blockers from earlier rounds/);
    }
  };
  const workflow = parseWorkflow(yaml);
  check(workflow);
  for (const name of Object.keys(readJson(path.join(release, 'release.json')).gates)) {
    checkSchemas(parseWorkflow(fs.readFileSync(path.join(workflows, name, `${name}.yaml`), 'utf8')));
  }
  const review = workflow.nodes.find((node) => node.id === 'review-r1');
  const missing = structuredClone(workflow);
  missing.nodes.find((node) => node.id === 'review-r1').output_format.required = ['policy', 'blockers'];
  assert.throws(() => checkSchemas(missing));
  assert.throws(() => check(missing));
  const nestedMissing = structuredClone(workflow);
  nestedMissing.nodes.find((node) => node.id === 'review-r1').output_format.properties.coverage.items.required = ['receipt', 'finding'];
  assert.throws(() => checkSchemas(nestedMissing));
  const missingObject = structuredClone(workflow);
  missingObject.nodes.find((node) => node.id === 'review-r1').output_format.properties.coverage = { type: 'object' };
  assert.throws(() => checkSchemas(missingObject));
  const reordered = structuredClone(workflow);
  reordered.nodes.find((node) => node.id === 'review-r1').output_format.required = ['advice', 'blockers', 'coverage', 'policy'];
  check(parseWorkflow(JSON.stringify(reordered)));
  for (const required of ['[advice, blockers, coverage, policy]', '\n      - advice\n      - blockers\n      - coverage\n      - policy']) {
    const fixture = `nodes:\n  - id: review-r1\n    prompt: ${JSON.stringify(review.prompt)}\n    output_format:\n      type: object\n      properties: ${JSON.stringify(review.output_format.properties)}\n      required: ${required}\n`;
    const equivalent = parseWorkflow(fixture);
    equivalent.nodes.push(...workflow.nodes.filter((node) => /^review-r[23]$/.test(node.id)));
    check(equivalent);
    equivalent.nodes[0].output_format.required.pop();
    assert.throws(() => check(equivalent));
  }
  const schema = JSON.stringify(review.output_format.properties);
  for (const required of ['[advice, blockers, coverage, policy]', "\n      - advice\n      - 'blockers'\n      - \"coverage\"\n      - policy"]) {
    const fixture = `nodes:\n  - output_format:\n      type: object\n      properties: ${schema}\n      required: ${required}\n`;
    checkSchemas(parseWorkflow(fixture));
    checkSchemas(parseWorkflow(fixture.replace("type: object", "type: 'object'")));
    const absent = parseWorkflow(fixture);
    absent.nodes[0].output_format.required.pop();
    assert.throws(() => checkSchemas(absent));
  }
  assert.throws(() => parseWorkflow('nodes: [invalid'));
  for (const name of Object.keys(readJson(path.join(release, 'release.json')).gates)) {
    const result = spawnSync(bin, ['validate', 'workflows', name, '--cwd', dir], { encoding: 'utf8', env: { ...process.env, DO_NOT_TRACK: '1', NODE_OPTIONS: '' }, windowsHide: true });
    assert.equal(result.status, 0, `${name}: ${result.stdout} ${result.stderr} ${result.error ?? ''}`);
  }
});
