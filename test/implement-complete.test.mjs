import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';

const gate = path.resolve('components/workflows/.shared/gate.mjs');
const dir = path.join(TEST_TMP, 'artifacts');
fs.mkdirSync(dir);
const run = (...args) => spawnSync(process.execPath, [gate, 'implement-complete', dir, ...args], { encoding: 'utf8' });
const write = (value) => fs.writeFileSync(path.join(dir, 'implement-status.json'), value);

test('completion validates and consumes each fresh report', () => {
  for (const [input, diagnostic] of [
    ['{"complete":true,"remaining":[]}', null],
    ['{"complete":false,"remaining":["finish tests"]}', /finish tests/],
    ['{', /invalid.*JSON/],
    ['{"complete":true,"remaining":[1]}', /schema/],
    [null, /missing/],
  ]) {
    if (input !== null) write(input);
    const result = run();
    assert.equal(result.status, diagnostic ? 1 : 0);
    if (diagnostic) assert.match(result.stderr, diagnostic);
    assert.equal(fs.existsSync(path.join(dir, 'implement-status.json')), false);
  }
  assert.match(run('final').stderr, /implement incomplete after 3 tries: missing/);
  write('{"complete":false,"remaining":["finish tests"]}');
  run();
  assert.match(run('final').stderr, /implement incomplete after 3 tries: finish tests/);
});

test('workflow consumes status before gates and preserves bounded repair scope', () => {
  const yaml = fs.readFileSync('components/workflows/harness-task/harness-task.yaml', 'utf8');
  assert.match(yaml, /fresh_context: false\s+max_iterations: 3/);
  assert.match(yaml, /until_bash:.*implement-complete.*&&.*commits.*&&.*checks/);
  assert.match(yaml, /trigger_rule: all_done[\s\S]*implement-complete "\$ARTIFACTS_DIR" final/);
  assert.match(yaml, /depends_on: \[implement, implement-result\]/);
  assert.match(yaml, /fresh \$ARTIFACTS_DIR\/implement-status.json/);
  assert.match(yaml, /required behaviour that review reports missing/);
});
