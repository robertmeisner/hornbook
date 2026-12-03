import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { storeDir } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { buildRelease } from '../src/build.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { pinnedEngine, preparedProviderReceipt, requirePrepared } from './archon-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const local = (name) => path.join(root, 'components', name);

const pin = pinnedEngine();
const bin = path.join(storeDir({ HB_HOME: process.env.HB_TEST_REAL_HOME }), 'tools/archon', pin.version, pin.assets[`${process.platform}-${process.arch}`].name);

// One pinned-Archon process parses a batch of texts; it reports a value or the parse error for each (DH-1213).
const PARSE = 'const texts = JSON.parse(await Bun.stdin.text()); const rows = texts.map((text) => { try { return { ok: true, value: Bun.YAML.parse(text) }; } catch (error) { return { ok: false, error: String(error) }; } }); console.log(JSON.stringify(rows));';
function parseWorkflows(texts) {
  const parsed = spawnSync(bin, ['-e', PARSE], {
    input: JSON.stringify(texts), encoding: 'utf8', env: { ...process.env, BUN_BE_BUN: '1' }, windowsHide: true,
  });
  assert.equal(parsed.status, 0, parsed.stderr);
  return JSON.parse(parsed.stdout);
}
function checkSchemas(workflow) {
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
  fs.copyFileSync(requirePrepared(preparedProviderReceipt(pin.version), `the Archon ${pin.version} Claude provider receipt`), receipt);
  const task = path.join(workflows, 'hornbook-task/hornbook-task.yaml');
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
  const gateNames = Object.keys(readJson(path.join(release, 'release.json')).gates);
  const [taskRow, ...gateRows] = parseWorkflows([yaml, ...gateNames.map((name) => fs.readFileSync(path.join(workflows, name, `${name}.yaml`), 'utf8'))]);
  assert.equal(taskRow.ok, true, taskRow.error);
  const workflow = taskRow.value;
  check(workflow);
  for (const row of gateRows) {
    assert.equal(row.ok, true, row.error);
    checkSchemas(row.value);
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
  const equivalents = ['[advice, blockers, coverage, policy]', '\n      - advice\n      - blockers\n      - coverage\n      - policy'].map((required) =>
    `nodes:\n  - id: review-r1\n    prompt: ${JSON.stringify(review.prompt)}\n    output_format:\n      type: object\n      properties: ${JSON.stringify(review.output_format.properties)}\n      required: ${required}\n`);
  const schema = JSON.stringify(review.output_format.properties);
  const schemas = [];
  for (const required of ['[advice, blockers, coverage, policy]', "\n      - advice\n      - 'blockers'\n      - \"coverage\"\n      - policy"]) {
    const fixture = `nodes:\n  - output_format:\n      type: object\n      properties: ${schema}\n      required: ${required}\n`;
    schemas.push(fixture, fixture.replace("type: object", "type: 'object'"), fixture);
  }
  const [reorderedRow, ...rows] = parseWorkflows([JSON.stringify(reordered), ...equivalents, ...schemas, 'nodes: [invalid']);
  assert.equal(reorderedRow.ok, true, reorderedRow.error);
  check(reorderedRow.value);
  for (const row of rows.slice(0, equivalents.length)) {
    assert.equal(row.ok, true, row.error);
    const equivalent = row.value;
    equivalent.nodes.push(...workflow.nodes.filter((node) => /^review-r[23]$/.test(node.id)));
    check(equivalent);
    equivalent.nodes[0].output_format.required.pop();
    assert.throws(() => check(equivalent));
  }
  const absentRows = rows.slice(equivalents.length, -1);
  for (let i = 0; i < absentRows.length; i += 3) {
    for (const row of absentRows.slice(i, i + 2)) {
      assert.equal(row.ok, true, row.error);
      checkSchemas(row.value);
    }
    const absent = absentRows[i + 2];
    assert.equal(absent.ok, true, absent.error);
    absent.value.nodes[0].output_format.required.pop();
    assert.throws(() => checkSchemas(absent.value));
  }
  assert.equal(rows.at(-1).ok, false, 'an invalid document must not parse');
  // One call validates every workflow the candidate released, as the per-name calls did.
  const result = spawnSync(bin, ['validate', 'workflows', '--cwd', dir], { encoding: 'utf8', env: { ...process.env, DO_NOT_TRACK: '1', NODE_OPTIONS: '' }, windowsHide: true });
  assert.equal(result.status, 0, `${result.stdout} ${result.stderr} ${result.error ?? ''}`);
});
