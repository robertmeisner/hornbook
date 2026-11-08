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
const repo = path.join(TEST_TMP, 'repo');
const shared = path.join(repo, '.archon/workflows/harness/.shared');
fs.mkdirSync(dir);
fs.mkdirSync(shared, { recursive: true });
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
git('init', '-q');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
git('commit', '--allow-empty', '-qm', 'baseline');
const baseline = git('rev-parse', 'HEAD');
git('update-ref', 'refs/remotes/origin/main', baseline);
git('commit', '--allow-empty', '-qm', 'work');
fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ baseline }));
const config = (command) => fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify({ test: command }));
config('node -e "process.exit(0)"');
const run = (...args) => spawnSync(process.execPath, [gate, 'implement-complete', dir, ...args], { cwd: repo, env: { ...process.env, HB_INTEGRATION_BRANCH: 'main' }, encoding: 'utf8', windowsHide: true });
const write = (value) => fs.writeFileSync(path.join(dir, 'implement-status.json'), value);
const clear = () => fs.rmSync(path.join(dir, 'implement-diagnostic.json'), { force: true });

test('completion validates and consumes each fresh report', () => {
  for (const [input, diagnostic] of [
    ['{"complete":true,"remaining":[]}', null],
    ['{"complete":false,"remaining":["run: finish tests"]}', /finish tests/],
    ['{', /invalid/],
    ['{"complete":true,"remaining":[1]}', /invalid/],
    ['{"remaining":["run: finish tests",1]}', /invalid.*finish tests/],
    [null, /missing/],
  ]) {
    clear();
    if (input !== null) write(input);
    const result = run();
    assert.equal(result.status, diagnostic ? 1 : 0, result.stderr);
    if (diagnostic) assert.match(result.stderr, diagnostic);
    assert.equal(fs.existsSync(path.join(dir, 'implement-status.json')), false);
  }
  clear();
  write('{"remaining":["run: finish tests",1]}');
  run();
  assert.match(run('final').stderr, /invalid.*finish tests/);
  clear();
  run();
  assert.match(run('final').stderr, /implement incomplete after 5 tries:.*missing/);
  clear();
  write('{"complete":false,"remaining":["run: finish tests"]}');
  run();
  assert.match(run('final').stderr, /implement incomplete after 5 tries:.*finish tests/);
  clear();
  write('{"complete":true,"remaining":["verify: three full-suite passes","Verify: Windows suite"]}');
  assert.equal(run().status, 0);
  clear();
  write('{"complete":false,"remaining":["verify: three full-suite passes","run: finish the parser"]}');
  assert.match(run().stderr, /finish the parser/);
  assert.match(run('final').stderr, /three full-suite passes/);
});

test('workflow consumes status before gates and preserves bounded repair scope', () => {
  const yaml = fs.readFileSync('components/workflows/harness-task/harness-task.yaml', 'utf8');
  assert.match(yaml, /fresh_context: false\s+max_iterations: {{implementMaxTries}}/);
  assert.match(yaml, /until_bash:.*implement-complete/);
  const gateSource = fs.readFileSync(gate, 'utf8');
  assert.match(gateSource, /for \(const gate of \['commits', 'checks'\]\)/);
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
  fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nshift\nexec '${process.execPath}' '${gate}' "$@"\n`);
  fs.chmodSync(path.join(bin, 'node'), 0o755);
  for (const failed of ['commits', 'checks']) {
    clear();
    if (failed === 'commits') fs.writeFileSync(path.join(dir, 'provenance.json'), '{}');
    else config('node -e "process.exit(1)"');
    write('{"complete":true,"remaining":[]}');
    assert.notEqual(run().status, 0);
    assert.match(run('final').stderr, new RegExp(`${failed} gate`));
    const next = run();
    assert.equal(next.status, 0);
    assert.match(next.stdout + next.stderr, /missing.*implement-status.json/);
    assert.notEqual(run('final').status, 0);
    clear();
    const shell = spawnSync('sh', ['-c', condition], { cwd: repo, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ARTIFACTS_DIR: dir }, encoding: 'utf8', windowsHide: true });
    assert.notEqual(shell.status, 0);
    assert.match(fs.readFileSync(path.join(dir, 'implement-gate.txt'), 'utf8'), /missing.*implement-status.json/);
    fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ baseline }));
    config('node -e "process.exit(0)"');
  }
});

test('a coordinator item ends the implement loop at once and fails the run with all items', () => {
  for (const [remaining, items] of [
    [['run: finish tests', '  Coordinator: approve the new path', 'verify: Windows suite'], 'Coordinator: approve the new path; run: finish tests; verify: Windows suite'],
    [['coordinator: a child task', 'COORDINATOR: an approval'], 'coordinator: a child task; COORDINATOR: an approval'],
  ]) {
    clear();
    write(JSON.stringify({ complete: false, remaining }));
    const loop = run();
    assert.equal(loop.status, 0, loop.stderr);
    assert.equal(loop.stdout.trim(), `coordinator-owned work stops retries; ${items}`);
    const result = run('final');
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `GATE FAILED: coordinator-owned work stops retries; ${items}`);
    assert.doesNotMatch(result.stderr, /after \d+ tries/);
  }
  clear();
  write('{"complete":"no","remaining":["coordinator: approve"]}');
  assert.equal(run().status, 0);
  assert.match(run('final').stderr, /coordinator-owned work stops retries; coordinator: approve; run: invalid/);
  clear();
  write('{"complete":true,"remaining":["  verify: three full-suite passes"]}');
  assert.equal(run().status, 0);
  fs.writeFileSync(path.join(dir, 'implement-diagnostic.json'), JSON.stringify({ ok: false, blocked: true, message: 'coordinator: x' }));
  const verify = spawnSync(process.execPath, [gate, 'checks', dir, 'verify', '--reuse'], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(verify.status, 0);
  assert.doesNotMatch(verify.stdout, /passed through/);
});

test('failed completion gates count separately and a later fresh report can recover', () => {
  clear();
  fs.writeFileSync(path.join(dir, 'provenance.json'), '{}');
  config('node -e "process.exit(1)"');
  write('{"complete":true,"remaining":[]}');
  assert.equal(run().status, 1);
  const first = JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8'));
  assert.equal(first.count, 2);
  assert.match(first.message, /commits gate/);
  assert.match(first.message, /checks gate/);
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ baseline }));
  git('commit', '--allow-empty', '-qm', 'repair commits');
  write('{"complete":true,"remaining":[]}');
  assert.equal(run().status, 1);
  const second = JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8'));
  assert.equal(second.count, 1);
  assert.match(second.message, /checks gate/);
  config('node -e "process.exit(0)"');
  git('commit', '--allow-empty', '-qm', 'repair checks');
  write('{"complete":true,"remaining":[]}');
  assert.equal(run().status, 0);
  assert.equal(run('final').status, 0);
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
  assert.match(yaml, /until_bash:.*implement-complete/);
  assert.match(yaml, /implement-complete \"\$ARTIFACTS_DIR\" final 5/);
  assert.match(yaml, /fresh \$ARTIFACTS_DIR\/implement-status.json/);
  assert.match(yaml, /Implement required behaviour that review reports missing within the task scope and paths, even when it is outside the review diff/);
  assert.match(yaml, /id: implement-result\s+depends_on: \[implement\]\s+trigger_rule: all_done/);
  assert.match(yaml, /id: verify[^\n]*\n    depends_on: \[implement, implement-result\]/);
  const manifestFile = path.join(project, 'harness.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.implementMaxTries = 7;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const configured = await buildRelease(project, { outDir: path.join(project, 'configured') });
  const configuredYaml = fs.readFileSync(path.join(configured.dir, 'archon/harness/harness-task/harness-task.yaml'), 'utf8');
  assert.match(configuredYaml, /fresh_context: false\s+max_iterations: 7/);
  assert.match(configuredYaml, /implement-complete "\$ARTIFACTS_DIR" final 7/);
});
