import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

test('a later file reports failure while the first is still open', () => {
  const results = path.join(TEST_TMP, 'results.json');
  fs.writeFileSync(path.join(TEST_TMP, 'a.test.mjs'), `
    import fs from 'node:fs';
    import test from 'node:test';
    test('hold', async () => {
      await new Promise(resolve => {
        const watcher = fs.watch('.', check);
        const recheck = setInterval(check, 250); // Watches can miss a change.
        const deadline = setTimeout(done, 15000);
        function done() { watcher.close(); clearInterval(recheck); clearTimeout(deadline); resolve(); }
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
