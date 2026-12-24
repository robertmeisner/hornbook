// DH-1241: the cap on the test files a run starts at once, the wrapper's arguments, its printed line and its exit status.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { exitCodeOf, suiteArgs, testConcurrency } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('testConcurrency: the fixed share floor(cores / limit) of the heavy-check limit, at least 2, and no cap without a limit (DH-1241)', () => {
  assert.equal(testConcurrency({ cores: 20, limit: 2 }), 10);
  assert.equal(testConcurrency({ cores: 20, limit: 3 }), 6);
  assert.equal(testConcurrency({ cores: 20, limit: 4 }), 5);
  assert.equal(testConcurrency({ cores: 20, limit: 12 }), 2);
  assert.equal(testConcurrency({ cores: 1, limit: 4 }), 2);
  assert.equal(testConcurrency({ cores: 20, limit: 0 }), null);
  // A copy of the runner without hb's admission module has no limit.
  assert.equal(testConcurrency({ cores: 20 }), null);
});

test('suiteArgs: every run gets the timeout; a limit adds the cap before the files', () => {
  assert.deepEqual(suiteArgs({ cores: 20 }), ['--test', '--test-timeout=1800000', 'test/**/*.test.mjs']);
  assert.deepEqual(suiteArgs({ cores: 20, limit: 3 }), ['--test', '--test-timeout=1800000', '--test-concurrency=6', 'test/**/*.test.mjs']);
  assert.deepEqual(suiteArgs({ cores: 20, limit: 0 }), ['--test', '--test-timeout=1800000', 'test/**/*.test.mjs']);
});

test('exitCodeOf: the suite status; a signal, a missing status or a start error is 1', () => {
  assert.equal(exitCodeOf({ status: 0 }), 0);
  assert.equal(exitCodeOf({ status: 3 }), 3);
  assert.equal(exitCodeOf({ status: null, signal: 'SIGKILL' }), 1);
  assert.equal(exitCodeOf({ status: null, error: new Error('spawn ENOENT') }), 1);
  assert.equal(exitCodeOf({ status: 0, error: new Error('spawn EPERM') }), 1);
});

// A preload for the wrapper process only: writes the arguments of the test process it starts to ARGS_FILE.
const RECORD_SPAWN = `import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const spawn = cp.spawn;
cp.spawn = function (command, args, options) {
  fs.writeFileSync(process.env.ARGS_FILE, JSON.stringify(args));
  options = { ...options, windowsHide: true };
  return spawn.call(this, command, args, options);
};
syncBuiltinESMExports();
`;

// Bun's test runner does not replace Node's own (node --test), which this case starts (DH-1910).
const skip = process.versions.bun ? "under Bun: this case starts Node's test runner (node --test)" : false;
test('a run prints its cap, hands it to node --test and ends with the status of the tests (DH-1241)', { skip }, () => {
  const line = '# hb-test-concurrency ';
  const cores = os.availableParallelism();
  const value = Math.max(2, Math.floor(cores / 3));
  for (const [name, status] of [['pass', 0], ['fail', 1]]) {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, `cap-${name}-`));
    const at = (file) => path.join(dir, file);
    for (const folder of ['test', 'proc']) fs.mkdirSync(at(folder));
    fs.writeFileSync(at('record.mjs'), RECORD_SPAWN);
    fs.writeFileSync(at(`test/${name}.test.mjs`), `import test from 'node:test';\n\ntest('case', () => { if (${status}) throw new Error('fails'); });\n`);
    // Its own test root and slot store, an empty process list for the slot's release (DH-1418) and no inherited test context.
    const env = { ...process.env, HB_TEST_TMP: at('root'), HB_HOME: at('hb-home'), HB_HEAVY_CHECKS: '3', HB_TEST_PROC_ROOT: at('proc'), ARGS_FILE: at('args.json') };
    for (const key of ['HB_TEST_HEAVY_CHECK_STOP_WAIT_MS', 'HB_HEAVY_ADMITTED', 'HB_HEAVY_CUSTODY', 'HB_HEAVY_WORKERS', 'HB_TEST_RESULTS', 'NODE_TEST_CONTEXT', 'NODE_OPTIONS']) delete env[key];
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(at('record.mjs')).href, path.join(import.meta.dirname, 'run-suite.mjs')],
      { cwd: dir, encoding: 'utf8', env, windowsHide: true });
    assert.equal(run.status, status, run.stdout + run.stderr);
    assert.equal(run.stderr, '');
    const printed = run.stdout.split(/\r?\n/).filter((l) => l.startsWith(line)).map((l) => JSON.parse(l.slice(line.length)));
    assert.deepEqual(printed, [{ value, cores }]);
    assert.ok(JSON.parse(fs.readFileSync(at('args.json'), 'utf8')).includes(`--test-concurrency=${value}`));
  }
});
