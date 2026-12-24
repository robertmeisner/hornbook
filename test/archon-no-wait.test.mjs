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
// Node resolves argv[1] as a script path. The Bun stand-in already supplies raw argv.
const argv = process.versions.bun ? process.argv : process.report.getReport().header.commandLine;
require('node:fs').writeSync(1, JSON.stringify(argv.slice(1)));
process.exit(0);
`);
const CONFIG = path.join(import.meta.dirname, '../src/step-run-config.yaml');
const env = { ...process.env, NODE_OPTIONS: '--require=' + JSON.stringify(shim) };

async function checkArgs(engine, args, expected) {
  const child = spawnTaskArchon(null, bin, args, { cwd: TEST_TMP, env, engine });
  let out = '', err = '';
  child.stdout.on('data', data => { out += data; });
  child.stderr.on('data', data => { err += data; });
  const [status] = await once(child, 'close');
  const details = JSON.stringify({ status, stdout: out, stderr: err });
  assert.equal(status, 0, details);
  assert.equal(out, JSON.stringify(expected), details);
}

test('the recorder preserves a path-like first token verbatim', async () => {
  await checkArgs('0.18.0', ['./workflow', 'resume', 'source'], ['./workflow', 'resume', 'source']);
});

for (const engine of ['0.18.0', '0.19.0', '0.20.0']) {
  for (const args of [['run', 'hornbook-task', '--branch', 'work', 'message'],
    ['run', 'hornbook-groom', '--no-worktree', 'message\nsecond line'],
    ['run', 'hornbook-task', 'message', '--adopt', 'source'], ['resume', 'source']]) {
    test(engine + ' workflow ' + args.join(' '), async () => {
      const expected = ['workflow', ...args];
      if (args[0] === 'run') expected.splice(args.includes('--adopt') ? 4 : 3, 0, '--config', CONFIG);
      if (args[0] === 'run' && engine !== '0.18.0') expected.push('--no-wait');
      await checkArgs(engine, ['workflow', ...args], expected);
    });
  }
}
