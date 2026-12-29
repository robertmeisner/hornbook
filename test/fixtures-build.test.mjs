import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { install } from '../src/project.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const gate = '.archon/workflows/hornbook/.shared/gate.mjs';

function run(program, args, cwd, env = process.env, timeout = 120_000) {
  const result = spawnSync(program, args, { cwd, env, encoding: 'utf8', timeout, windowsHide: true });
  if (result.error && result.error.code !== 'ENOENT') throw result.error;
  return result;
}

function expectExit(result, code) {
  if (result.error) throw result.error;
  assert.equal(result.status, code, result.stdout + result.stderr);
}

// The builder and installer run in this process and launch Git with its environment.
const gitLocal = run('git', ['rev-parse', '--local-env-vars'], TEST_TMP);
expectExit(gitLocal, 0);
for (const key of gitLocal.stdout.trim().split(/\s+/)) delete process.env[key];

const scratchEnv = {
  ...process.env, TMPDIR: TEST_TMP, TMP: TEST_TMP, TEMP: TEST_TMP,
  NODE_OPTIONS: '--import=' + new URL('./process-leaks.mjs', import.meta.url).href,
};

async function installFixture(name) {
  const source = path.join(repo, 'fixtures', name);
  const scratch = path.join(TEST_TMP, name);
  const project = path.join(scratch, 'project');
  fs.cpSync(source, project, { recursive: true });
  expectExit(run('git', ['init', '-q'], project), 0);
  const manifest = readJson(path.join(project, 'harness.json'));
  for (const component of Object.values(manifest.components)) {
    component.source.path = path.resolve(source, component.source.path);
  }
  writeJson(path.join(project, 'harness.json'), manifest);
  const release = await buildRelease(project, { outDir: path.join(scratch, 'build') });
  install(project, release.dir);
  return { scratch, project };
}

function check({ scratch, project }, attempt, env, { name, command, exit, output }) {
  const artifacts = path.join(scratch, attempt);
  fs.mkdirSync(artifacts);
  // The gate ends a check at the fixture's own limit; the test waits longer, so a slow check shows hb's refusal and not the end of this test.
  const wait = (readJson(path.join(project, 'harness.json')).checkLimitSeconds + 30) * 1000;
  // The nested gate runs a native fixture test without competing for the outer suite's slots.
  const result = run(process.execPath, [gate, 'checks', artifacts], project, { ...env, HB_HEAVY_CHECKS: '0' }, wait);
  expectExit(result, exit);
  const checks = readJson(path.join(artifacts, 'checks.json'));
  assert.equal(checks.length, 1);
  const record = checks[0];
  assert.deepEqual(
    { name: record.name, command: record.command, exit: record.exitCode, reused: record.reused },
    { name, command, exit, reused: false },
  );
  assert.equal(record.log, path.join(artifacts, `check-${name}.log`));
  const log = fs.readFileSync(record.log, 'utf8');
  for (const match of output) assert.match(log, match);
}

test('Python fixture checks through its installed gate', async (t) => {
  const env = { ...scratchEnv };
  for (const key of Object.keys(env)) {
    if (/^(PYTEST|PYTHON(?!(?:PATH|USERBASE)$))/i.test(key)) delete env[key];
  }
  if (env.PYTHONPATH) env.PYTHONPATH = env.PYTHONPATH.split(path.delimiter).map((dir) => path.resolve(dir)).join(path.delimiter);
  // Resolve the optional account user site without running site startup code or moving the check out of its scratch home.
  const python = run('python3', ['-E', '-S', '-c', 'import site; print(site.getuserbase())'], TEST_TMP, {
    ...env, HOME: env.HB_TEST_REAL_HOME, USERPROFILE: env.HB_TEST_REAL_HOME,
  });
  if (python.error?.code === 'ENOENT') return t.skip('missing prerequisite: python3');
  expectExit(python, 0);
  Object.assign(env, { PYTHONUSERBASE: python.stdout.trim(), PYTHONDONTWRITEBYTECODE: '1', PYTEST_DISABLE_PLUGIN_AUTOLOAD: '1' });
  const pytest = run('python3', ['-c', 'import importlib.util; print(importlib.util.find_spec("pytest") is not None)'], TEST_TMP, env);
  expectExit(pytest, 0);
  if (pytest.stdout.trim() === 'False') return t.skip('missing prerequisite: pytest (python3 module)');
  assert.equal(pytest.stdout.trim(), 'True');

  const fixture = await installFixture('python-checks');
  const name = 'pytest';
  const command = 'python3 -m pytest -v -c pytest.ini --confcutdir=. test_sum.py';
  await t.test('named pytest test passes', () => {
    check(fixture, 'pass', env, { name, command, exit: 0, output: [/test_sum\.py::test_sum PASSED/] });
  });
  await t.test('a native assertion failure fails the gate', () => {
    const file = path.join(fixture.project, 'test_sum.py');
    const source = fs.readFileSync(file, 'utf8');
    assert.match(source, /== 5/);
    fs.writeFileSync(file, source.replace('== 5', '== 6'));
    check(fixture, 'fail', env, {
      name, command, exit: 1, output: [/test_sum\.py::test_sum FAILED/, /assert 5 == 6/],
    });
  });
});

test('Go fixture checks through its installed gate', async (t) => {
  const env = {
    ...scratchEnv,
    GOCACHE: path.join(TEST_TMP, 'go-cache'), GOCACHEPROG: '', GOMODCACHE: path.join(TEST_TMP, 'go-mod-cache'),
    GOENV: 'off', GOFLAGS: '', GONOPROXY: 'none', GOPROXY: 'off', GOSUMDB: 'off',
    GOTELEMETRY: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off',
  };
  const go = run('go', ['version'], TEST_TMP, env);
  if (go.error?.code === 'ENOENT') return t.skip('missing prerequisite: go');
  expectExit(go, 0);

  check(await installFixture('go-checks'), 'pass', env, {
    name: 'go-test', command: 'go test -count=1 -v ./...', exit: 0, output: [/^--- PASS: TestSum \(/m],
  });
});
