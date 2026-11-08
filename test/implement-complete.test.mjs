import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { skillsComponent } from './skill-fixtures.mjs';

const gate = path.resolve('components/workflows/.shared/gate.mjs');
const dir = path.join(TEST_TMP, 'artifacts');
fs.mkdirSync(dir);
const run = (...args) => spawnSync(process.execPath, [gate, 'implement-complete', dir, ...args], { encoding: 'utf8', windowsHide: true });
const write = (value) => fs.writeFileSync(path.join(dir, 'implement-status.json'), value);

test('completion validates and consumes each fresh report', () => {
  for (const [input, diagnostic] of [
    ['{"complete":true,"remaining":[]}', null],
    ['{"complete":false,"remaining":["finish tests"]}', /finish tests/],
    ['{', /invalid.*JSON/],
    ['{"complete":true,"remaining":[1]}', /schema/],
    ['{"remaining":["finish tests",1]}', /schema.*finish tests/],
    [null, /missing/],
  ]) {
    if (input !== null) write(input);
    const result = run();
    assert.equal(result.status, diagnostic ? 1 : 0);
    if (diagnostic) assert.match(result.stderr, diagnostic);
    assert.equal(fs.existsSync(path.join(dir, 'implement-status.json')), false);
  }
  write('{"remaining":["finish tests",1]}');
  run();
  assert.match(run('final').stderr, /schema.*finish tests/);
  run();
  assert.match(run('final').stderr, /implement incomplete after 5 tries: missing/);
  write('{"complete":false,"remaining":["finish tests"]}');
  run();
  assert.match(run('final').stderr, /implement incomplete after 5 tries: finish tests/);
  // Items that only the coordinator can provide at integration do not keep the work incomplete.
  write('{"complete":false,"remaining":["verify: three full-suite passes","Verify: Windows suite"]}');
  assert.equal(run().status, 0);
  write('{"complete":false,"remaining":["verify: three full-suite passes","finish the parser"]}');
  assert.match(run().stderr, /finish the parser/);
  assert.doesNotMatch(run('final').stderr, /three full-suite passes/);
});

test('workflow consumes status before gates and preserves bounded repair scope', () => {
  const yaml = fs.readFileSync('components/workflows/harness-task/harness-task.yaml', 'utf8');
  assert.match(yaml, /fresh_context: false\s+max_iterations: 5/);
  assert.match(yaml, /until_bash:.*implement-complete.*&&.*commits.*&&.*checks/);
  assert.match(yaml, /trigger_rule: all_done[\s\S]*implement-complete "\$ARTIFACTS_DIR" final/);
  assert.match(yaml, /depends_on: \[implement, implement-result\]/);
  assert.match(yaml, /fresh \$ARTIFACTS_DIR\/implement-status.json/);
  assert.match(yaml, /required behaviour that review reports missing/);
});

test('a failed commit or check cannot reuse completion on the next try', () => {
  const yaml = fs.readFileSync('components/workflows/harness-task/harness-task.yaml', 'utf8');
  const condition = yaml.match(/^      until_bash: (.*)$/m)[1];
  const bin = path.join(TEST_TMP, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const wrapper = path.join(bin, 'node');
  fs.writeFileSync(wrapper, `#!/bin/sh\ncase "$2" in\n  implement-complete) exec '${process.execPath}' '${gate}' "$2" "$3";;\n  commits) test "$FAIL_GATE" != commits;;\n  checks) test "$FAIL_GATE" != checks;;\nesac\n`);
  fs.chmodSync(wrapper, 0o755);
  for (const failed of ['commits', 'checks']) {
    const attempt = () => spawnSync('sh', ['-c', condition], { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ARTIFACTS_DIR: dir, FAIL_GATE: failed }, encoding: 'utf8', windowsHide: true });
    write('{"complete":true,"remaining":[]}');
    assert.notEqual(attempt().status, 0);
    const next = attempt();
    assert.notEqual(next.status, 0);
    assert.match(next.stderr, /missing implement-status.json/);
  }
});


test('built workflow retains completion and repair instructions', async () => {
  const project = path.join(TEST_TMP, 'project');
  fs.mkdirSync(project);
  const local = (name) => ({ kind: name === 'workflows' ? 'workflows' : 'policy', source: { type: 'local', path: path.resolve('components', name) } });
  fs.writeFileSync(path.join(project, 'harness.json'), JSON.stringify({
    name: 'fixture', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['ds-blueprint', 'ds-principles', 'ds-blast-radius', 'ponytail', 'hb-testing'] },
    components: { policy: local('policy'), workflows: local('workflows'), skills: skillsComponent(path.join(project, 'skills')) },
  }));
  const release = await buildRelease(project, { outDir: path.join(project, 'out') });
  const yaml = fs.readFileSync(path.join(release.dir, 'archon/harness/harness-task/harness-task.yaml'), 'utf8');
  assert.match(yaml, /fresh_context: false\s+max_iterations: 5/);
  assert.match(yaml, /until_bash:.*implement-complete.*&&.*commits.*&&.*checks/);
  assert.match(yaml, /fresh \$ARTIFACTS_DIR\/implement-status.json/);
  assert.match(yaml, /Implement required behaviour that review reports missing within the task scope and paths, even when it is outside the review diff/);
  assert.match(yaml, /id: implement-result\s+depends_on: \[implement\]\s+trigger_rule: all_done/);
  assert.match(yaml, /id: verify[^\n]*\n    depends_on: \[implement, implement-result\]/);
});
