import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

// Supply the outside destination only after Node has started the launcher.
const preload = `
  import fs from 'node:fs';
  import path from 'node:path';
  if (process.env.MODE !== 'v8') delete process.env.NODE_V8_COVERAGE;
  process.env.NODE_COMPILE_CACHE = path.resolve('outside');
  if (process.env.MODE === 'broken') {
    const mkdir = fs.mkdirSync;
    fs.mkdirSync = (dir, ...args) => {
      if (path.basename(dir) === 'compile-cache') {
        fs.writeFileSync('attempted', '');
        throw new Error('cache unavailable');
      }
      return mkdir(dir, ...args);
    };
  }
`;

const fixture = `
  import test from 'node:test';
  import fs from 'node:fs';
  import { spawnSync } from 'node:child_process';
  test('inspect', () => {
    const { NODE_COMPILE_CACHE: cache, NODE_DISABLE_COMPILE_CACHE: disabled, HOME: home } = process.env;
    const observations = [];
    if (process.env.MODE === 'reuse') {
      for (const value of ['one', 'one', 'two']) {
        if (observations.length !== 1) fs.writeFileSync('probe.mjs', 'console.log("' + value + '")');
        const r = spawnSync(process.execPath, ['probe.mjs'], {
          windowsHide: true, encoding: 'utf8', env: { ...process.env, NODE_DEBUG_NATIVE: 'COMPILE_CACHE' },
        });
        if (r.status !== 0) throw Error(r.status + r.stdout + r.stderr);
        observations.push({ value: r.stdout.trim(), hit: /probe[.]mjs was accepted/.test(r.stderr) });
      }
    }
    fs.writeFileSync('seen', JSON.stringify({ cache, disabled, home, observations }));
  });
`;

function run(mode, fail = false) {
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'case-'));
  const file = name => path.join(cwd, name);
  fs.mkdirSync(file('test'));
  fs.writeFileSync(file('test/a.test.mjs'), fixture);
  fs.writeFileSync(file('test/b.test.mjs'), `import test from 'node:test';
    test('outcome', () => { if (${fail}) throw Error('deliberate failure'); });`);
  const files = ['test/a.test.mjs', 'test/b.test.mjs'];
  const coverage = mode === 'coverage';
  const env = {
    ...process.env, MODE: mode, NODE_TEST_CONTEXT: undefined, NODE_COMPILE_CACHE: undefined,
    HB_TEST_COMPILE_CACHE: mode === 'default' ? undefined : '1',
    NODE_DISABLE_COMPILE_CACHE: mode === 'disabled' ? '1' : undefined,
    NODE_V8_COVERAGE: mode === 'v8' ? file('raw') : '',
    HB_TEST_COVERAGE: coverage ? file('coverage') : undefined, HB_TEST_RESULTS: file('results'),
    HB_HEAVY_WORKERS: '1', HB_HEAVY_CHECKS: '0', HB_TEST_TMP: cwd,
  };
  const r = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
    path.join(import.meta.dirname, 'run-suite.mjs'), ...coverage ? [] : files], { cwd, env, windowsHide: true, encoding: 'utf8' });
  assert.equal(r.status, fail ? 1 : 0, r.stdout + r.stderr);
  if (fail) assert.match(r.stdout + r.stderr, /deliberate failure/);
  const read = name => JSON.parse(fs.readFileSync(file(name)));
  assert.deepEqual(read('results').sort((a, b) => a.id.localeCompare(b.id)), [
    { id: files[0], status: 'passed' }, { id: files[1], status: fail ? 'failed' : 'passed' },
  ]);
  const { cache, disabled, home, observations } = read('seen');
  if (mode === 'reuse') {
    assert.deepEqual(observations, [
      { value: 'one', hit: false }, { value: 'one', hit: true }, { value: 'two', hit: false },
    ]);
  }
  if (mode === 'reuse' || mode === 'enabled') {
    assert.equal(cache, path.join(path.dirname(home), 'compile-cache'));
    assert.equal(fs.existsSync(path.dirname(home)), false);
  } else assert.equal(cache, undefined);
  if (mode === 'disabled') assert.equal(disabled, '1');
  if (mode === 'broken') assert.ok(fs.existsSync(file('attempted')));
  assert.equal(fs.existsSync(file('outside')), false);
  return cache;
}

test('children reuse compiled code until the source changes, in private runs', { skip: !Module.enableCompileCache }, () => {
  assert.notEqual(run('reuse'), run('enabled', true));
});

test('coverage and opt-outs discard an inherited cache', () => {
  run('default');
  run('coverage');
  run('v8');
  run('disabled', true);
});

test('cache setup failure preserves the selected files and failure report', { skip: !Module.enableCompileCache }, () => {
  run('broken', true);
});
