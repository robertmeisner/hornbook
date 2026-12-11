// DH-1910: npm run test:bun (test/bun-files.mjs) runs chosen test files under Bun. A tiny shell script stands in for Bun,
// so this file needs no download: it runs the file it is given with this process's runtime.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DH1753, causeFiles, rowCells } from './bun-files.mjs';
import { TEST_TMP } from './temp-root.mjs';

const skip = process.platform !== 'linux' || process.arch !== 'x64' ? 'test:bun runs on Linux x64 only, where Bun is fetched and process groups are used' : false;
const RUNNER = path.join(import.meta.dirname, 'bun-files.mjs');

// A folder with the fake Bun (`bun test --timeout <ms> <file>` runs <file>) and the named test files.
function project(files) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'bun-files-'));
  const bun = path.join(dir, 'fake-bun');
  fs.writeFileSync(bun, `#!/bin/sh\n[ "$1 $2" = "test --timeout" ] || exit 64\nexec ${JSON.stringify(process.execPath)} "$4"\n`, { mode: 0o755 });
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return { dir, bun };
}

const runner = (cwd, args, env = {}) => spawnSync(process.execPath, [RUNNER, ...args], {
  cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HEAVY_ADMITTED: '1', ...env },
});

test('a failing file makes the runner exit non-zero and name it; a passing file passes, a missing file is reported, a leftover process is ended', { skip }, () => {
  const { dir, bun } = project({
    'pass.test.mjs': `import { spawn } from 'node:child_process';
import fs from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
fs.writeFileSync('leftover.pid', String(child.pid));
child.unref();
`,
    'fail.test.mjs': 'console.log(`HOME=${process.env.HOME}`);\nprocess.exit(1);\n',
  });
  const r = runner(dir, ['pass.test.mjs', 'fail.test.mjs', 'gone.test.mjs'], { HB_TEST_BUN: bun });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^pass {5}pass\.test\.mjs \([\d.]+ s; processes it left were ended\)$/m);
  assert.match(r.stdout, /^FAIL {5}fail\.test\.mjs \(exit 1, [\d.]+ s\)$/m);
  assert.match(r.stdout, /^missing {2}gone\.test\.mjs \(no such file\)$/m);
  assert.match(r.stdout, /^bun test: 3 file\(s\): 1 passed, 1 failed, 0 stopped, 1 missing$/m);
  // The failing file's output follows, and it ran in an isolated home under the test root.
  assert.match(r.stdout, /^--- fail\.test\.mjs \(failed\)\nHOME=.*\/bun-[^/]+\/iso-home$/m);
  const pid = Number(fs.readFileSync(path.join(dir, 'leftover.pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('a file still running at the cap is stopped and fails the run; every file passing exits 0', { skip }, () => {
  const { dir, bun } = project({ 'hang.test.mjs': 'setInterval(() => {}, 1000);\n', 'ok.test.mjs': '' });
  const hung = runner(dir, ['--cap', '300', 'hang.test.mjs'], { HB_TEST_BUN: bun });
  assert.equal(hung.status, 1, hung.stdout + hung.stderr);
  assert.match(hung.stdout, /^stopped {2}hang\.test\.mjs \(still running at the 0\.3 s cap\)$/m);
  const ok = runner(dir, ['ok.test.mjs'], { HB_TEST_BUN: bun });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^bun test: 1 file\(s\): 1 passed, 0 failed, 0 stopped, 0 missing$/m);
});

test('a request without a Bun, without files or with an unknown cause is refused with exit 2', { skip }, () => {
  const { dir, bun } = project({});
  const noBun = runner(dir, ['x.test.mjs'], { HB_TEST_BUN: '' });
  assert.equal(noBun.status, 2);
  assert.match(noBun.stderr, /HB_TEST_BUN must name a Bun binary/);
  assert.equal(runner(dir, [], { HB_TEST_BUN: bun }).status, 2);
  const unknown = runner(dir, ['--dh1753', 'no such cause'], { HB_TEST_BUN: bun });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stdout, /--dh1753 "no such cause": 0 file\(s\) selected/);
});

test('--dh1753 selects the files of a cause, reading an escaped pipe in a cell as text', { skip }, () => {
  const doc = fs.readFileSync(DH1753, 'utf8');
  const nodeTest = causeFiles(doc, 'runner (node --test)');
  assert.deepEqual([...nodeTest].sort(), ['check-tier-quick', 'process-leaks', 'running-suites', 'stall-dump', 'suite-files', 'test-timeout'].map((n) => `test/${n}.test.mjs`));
  assert.deepEqual([...causeFiles(doc, 'runner (mock API)')].sort(), ['test/backlog-workflow-remote.test.mjs', 'test/plugin-prefix.test.mjs']);
  // Row 119 (stall-dump) has `4 \| import` in its error cell: a split on every pipe would shift its cause column.
  assert.match(doc, /\| `test\/stall-dump\.test\.mjs` \|.*\\\|/);
  assert.deepEqual(rowCells('| 1 | `test/a.test.mjs` | failed | 1, 2 | Error: x \\| y | odd \\| cause |'), ['1', '`test/a.test.mjs`', 'failed', '1, 2', 'Error: x | y', 'odd | cause']);
  const table = '### Every Bun-only file\n\n| # | Test file | s | p | e | Cause |\n|---|---|---|---|---|---|\n'
    + '| 1 | `test/a.test.mjs` | f | 1 | Error: x \\| y | odd \\| cause |\n| 2 | `test/b.test.mjs` | f | 1 | e | odd |\n\n## Next\n| 3 | `test/c.test.mjs` | f | 1 | e | odd |\n';
  assert.deepEqual(causeFiles(table, 'odd | cause'), ['test/a.test.mjs']);
  assert.deepEqual(causeFiles(table, 'odd'), ['test/b.test.mjs']);
});
