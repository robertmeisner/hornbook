import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { TEST_TMP } from './temp-root.mjs';
import { spawnTaskArchon } from '../src/task-launch.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const bin = placeStandIn(path.join(TEST_TMP, 'archon.exe'));
const shim = path.join(TEST_TMP, 'record.cjs');
fs.writeFileSync(shim, `
// Node resolves the first argument as a script before loading the recorder.
const [script, ...args] = process.argv.slice(1);
const first = require('node:path').relative(process.cwd(), script);
require('node:fs').writeSync(1, JSON.stringify([first, ...args]));
process.exit(0);
`);
const env = { ...process.env, NODE_OPTIONS: '--require=' + JSON.stringify(shim) };

for (const engine of ['0.18.0', '0.19.0', '0.20.0']) {
  for (const args of [['run', 'hornbook-task', '--branch', 'work', 'message'],
    ['run', 'hornbook-groom', '--no-worktree', 'message\nsecond line'],
    ['run', 'hornbook-task', 'message', '--adopt', 'source'], ['resume', 'source']]) {
    test(engine + ' workflow ' + args.join(' '), async () => {
      const child = spawnTaskArchon(null, bin, ['workflow', ...args], { cwd: TEST_TMP, env, engine });
      let out = '';
      child.stdout.on('data', (data) => { out += data; });
      assert.equal((await once(child, 'close'))[0], 0);
      const expected = ['workflow', ...args];
      if (args[0] === 'run' && engine !== '0.18.0') expected.push('--no-wait');
      assert.deepEqual(JSON.parse(out), expected);
    });
  }
}
