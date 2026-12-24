// DH-2837: a test file whose root is in memory gives the programs it starts a compile cache in its own folder (temp-root.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { TEST_TMP, testRoot } from './temp-root.mjs';
import { ramRoot } from './test-root.mjs';

function node(args, env) {
  const r = spawnSync(process.execPath, args, { windowsHide: true, encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { out: r.stdout.trim(), err: r.stderr };
}

const skip = testRoot(process.env) !== ramRoot(process.getuid?.()) ? 'the test root is on disk'
  : process.env.NODE_DISABLE_COMPILE_CACHE ? 'NODE_DISABLE_COMPILE_CACHE is set' : false;
test('a second start reuses the compiled code, and a changed program is read again', { skip }, () => {
  const program = path.join(TEST_TMP, 'probe.mjs');
  const starts = [];
  for (const text of ['one', 'one', 'two']) {
    if (starts.length !== 1) fs.writeFileSync(program, `console.log('${text}')`);
    const { out, err } = node([program], { NODE_DEBUG_NATIVE: 'COMPILE_CACHE' });
    starts.push(`${out}/${/probe\.mjs was accepted/.test(err) ? 'reused' : 'new'}`);
  }
  assert.deepEqual(starts, ['one/new', 'one/reused', 'two/new']);
  assert.notDeepEqual(fs.readdirSync(path.join(TEST_TMP, 'compile-cache')), []);
});

test('a test root on disk keeps no compiled code, whatever the launching shell sets', () => {
  const root = path.join(TEST_TMP, 'named-root');
  // Named inside the program, so Node itself does not start with a cache.
  const { out } = node(['--input-type=module', '-e', `process.env.NODE_COMPILE_CACHE = 'inherited';
    await import(${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'temp-root.mjs')).href)});
    console.log(JSON.stringify(process.env.NODE_COMPILE_CACHE ?? null));`], { HB_TEST_TMP: root });
  assert.equal(out, 'null');
});
