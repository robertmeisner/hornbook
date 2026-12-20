import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { TEST_TMP } from './temp-root.mjs';
import { spawnTaskArchon } from '../src/task-launch.mjs';

const bin = path.join(TEST_TMP, 'archon');
fs.writeFileSync(bin, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
for (const engine of ['0.18.0', '0.19.0', '0.20.0']) {
  for (const args of [['run', 'hornbook-task', '--branch', 'work', 'message'],
    ['run', 'hornbook-groom', '--no-worktree', 'message\nsecond line'],
    ['run', 'hornbook-task', 'message', '--adopt', 'source'], ['resume', 'source']]) {
    test(engine + ' workflow ' + args.join(' '), async () => {
      const child = spawnTaskArchon(null, bin, ['workflow', ...args], { cwd: TEST_TMP, env: process.env, engine });
      let out = '';
      child.stdout.on('data', (data) => { out += data; });
      assert.equal((await once(child, 'close'))[0], 0);
      const actual = out.trim().split('\n');
      assert.deepEqual(actual.filter((arg) => arg !== '--no-wait'), ['workflow', ...args]);
      assert.equal(actual.includes('--no-wait'), args[0] === 'run' && engine !== '0.18.0');
    });
  }
}
