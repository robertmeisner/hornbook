import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import testResults from './test-results-reporter.mjs';

test('a later file reports failure while the first is still open', () => {
  const results = path.join(TEST_TMP, 'results.json');
  fs.writeFileSync(path.join(TEST_TMP, 'a.test.mjs'), `
    import fs from 'node:fs';
    import test from 'node:test';
    test('hold', async () => {
      await new Promise(resolve => {
        const recheck = setInterval(check, 250);
        const deadline = setTimeout(done, 15000);
        function done() { clearInterval(recheck); clearTimeout(deadline); resolve(); }
        function check() {
          try {
            const live = JSON.parse(fs.readFileSync('results.json.live'));
            if (!live.some(x => x.id === 'b.test.mjs' && x.status === 'failed')) return;
            fs.writeFileSync('early', JSON.stringify(live));
            done();
          } catch {}
        }
        check();
      });
    });`);
  fs.writeFileSync(path.join(TEST_TMP, 'b.test.mjs'), `
    import test from 'node:test';
    test('fails', () => { throw Error('expected failure'); });
    test('passes', () => {});`);
  const r = spawnSync(process.execPath, [path.resolve('test/run-suite.mjs'), 'a.test.mjs', 'b.test.mjs'], {
    cwd: TEST_TMP, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, HB_TEST_RESULTS: results, HB_HEAVY_WORKERS: '2', HB_HEAVY_CHECKS: '0' },
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const failed = { id: 'b.test.mjs', status: 'failed' };
  assert.deepEqual(JSON.parse(fs.readFileSync(results)).sort((a, b) => a.id.localeCompare(b.id)), [{ id: 'a.test.mjs', status: 'passed' }, failed]);
  assert.ok(fs.existsSync(path.join(TEST_TMP, 'early')), 'failure only available after release');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(TEST_TMP, 'early'))), [failed]);
});

// DH-3151: Node reports a failing test marked todo, and a test skipped after it had failed, as failed too, with the mark beside it.
test('a failure Node marks todo or skipped does not fail its file, and a real one beside it does', async () => {
  const event = (type, file, more) => ({ type, data: { file: path.resolve(file), name: 'a test', nesting: 0, ...more } });
  const events = [
    event('test:fail', 'todo.test.mjs', { todo: true }), event('test:pass', 'todo.test.mjs'),
    event('test:fail', 'skip.test.mjs', { skip: '' }),
    event('test:fail', 'both.test.mjs'), event('test:fail', 'both.test.mjs', { todo: 'known' }),
  ];
  const [list] = await Array.fromAsync(testResults(events));
  assert.deepEqual(JSON.parse(list), [{ id: 'todo.test.mjs', status: 'passed' }, { id: 'skip.test.mjs', status: 'passed' }, { id: 'both.test.mjs', status: 'failed' }]);
});
