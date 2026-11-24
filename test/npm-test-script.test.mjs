// DH-136: npm test runs only the *.test.mjs files under test/, so a fixture or helper kept there does not run as a test.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const { test: testScript } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).scripts;

test('npm test runs the project test script, so a fixture that exits 1 without arguments does not fail it', () => {
  const project = path.join(TEST_TMP, 'npm-test-project');
  fs.mkdirSync(path.join(project, 'test', 'fixtures'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), `${JSON.stringify({ name: 'npm-test-probe', version: '0.0.0', type: 'module', scripts: { test: testScript } }, null, 2)}\n`);
  fs.writeFileSync(path.join(project, 'test', 'ok.test.mjs'), "import assert from 'node:assert/strict';\nimport test from 'node:test';\n\ntest('passes', () => assert.equal(1, 1));\n");
  // Like a fixture that needs arguments: run with none, it exits 1.
  fs.writeFileSync(path.join(project, 'test', 'fixtures', 'fail.mjs'), 'process.exit(1);\n');
  // DH-155: the wrapper and the module it imports, at the paths the repository uses.
  fs.copyFileSync(path.join(repoRoot, 'test', 'run-suite.mjs'), path.join(project, 'test', 'run-suite.mjs'));
  fs.copyFileSync(path.join(repoRoot, 'test', 'test-root.mjs'), path.join(project, 'test', 'test-root.mjs'));
  fs.copyFileSync(path.join(repoRoot, 'test', 'process-leaks.mjs'), path.join(project, 'test', 'process-leaks.mjs'));
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  for (const file of ['util.mjs', 'names.mjs']) fs.copyFileSync(path.join(repoRoot, 'src', file), path.join(project, 'src', file));
  const lib = path.join(project, 'components', 'backlog', 'lib');
  fs.mkdirSync(lib, { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'components', 'backlog', 'lib', 'process-tree.mjs'), path.join(lib, 'process-tree.mjs'));

  // Nested runs: the child must not inherit the parent runner's context or options (docs/testing.md, Nested test runs).
  // The probe counts only its own runs: it takes a test root of its own, so the build's real registry is not touched.
  const env = { ...process.env, npm_config_update_notifier: 'false', HB_TEST_TMP: path.join(TEST_TMP, 'probe-root'), HB_TEST_RESULTS: path.join(TEST_TMP, 'probe-results.json') };
  // The gate sets HB_TEST_RESULTS; this probe has no reporter file beside its runner and must still pass (DH-824).
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  const run = spawnSync('npm test', { cwd: project, encoding: 'utf8', shell: true, env, timeout: 120000, windowsHide: true });
  const out = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, out);
  assert.match(out, /^# hb-test-concurrency \{"value":null,"runningSuites":1,/m);
  assert.match(out, /^(?:ℹ|#) tests 1\s*$/m);
  assert.match(out, /^(?:ℹ|#) pass 1\s*$/m);
  assert.match(out, /^(?:ℹ|#) fail 0\s*$/m);
});
