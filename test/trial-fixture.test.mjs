import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const root = new URL('../fixtures/shop-api/', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');
const scenarios = JSON.parse(read('scenarios.json'));
const tasks = JSON.parse(read('tasks.json'));
test('scenario contract maps distinct tasks and evidence', () => {
  assert.equal(scenarios.version, 3);
  assert.deepEqual(scenarios.scenarios.map(s => s.id), ['refine', 'deliver', 'refusal', 'workflow', 'gap']);
  assert.deepEqual(new Set(scenarios.scenarios.map(s => s.task)), new Set(tasks.map(t => t.id)));
  for (const s of scenarios.scenarios) {
    assert.deepEqual(Object.keys(s.evidenceRules), s.checks);
    assert.deepEqual(s.allowedBranches, [`hb/task/${s.task}`]);
    assert.equal(s.actors.po, 'human:shop-po');
  }
  for (const t of tasks) {
    assert.equal(t.baseline, 'main'); assert.equal(t.integration, 'main');
    assert.equal(t.owner, 'human:shop-po'); assert.equal(t.implementer, 'pool:agents');
  }
});
test('seeded gate rejects valid input', () => {
  const command = read('workflows/planted-gate.yaml.template').match(/      (test .*)/)[1];
  assert.equal(spawnSync('bash', ['-c', command], { env: { ...process.env, ARGUMENTS: 'valid' } }).status, 1);
});
test('seeded price regression fails', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', new URL('regression.test.mjs', root).pathname], { encoding: 'utf8', env });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /10 !== 20/);
});
