import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { fixtureEnv } from './fixture-program.mjs';

const bin = fs.mkdtempSync(path.join(TEST_TMP, 'programs with spaces '));
const launch = (file, args, env) => spawnSync(file, args, { env, cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });

test('a script under a spaced path receives literal arguments, cwd and environment and exits nonzero', () => {
  const script = path.join(bin, 'record invocation.mjs');
  fs.writeFileSync(script, `console.log(JSON.stringify([process.argv.slice(2), process.cwd(), process.env.VALUE]));
process.exitCode = 17;`);
  const env = fixtureEnv(bin, { [script]: script }, { ...process.env, VALUE: 'a & b' });
  const args = ['--version', '', 'two words', '"%PATH%" & | ^ ! > <', '$HOME; $(echo bad)', 'end \\'];
  const result = launch(script, args, env);
  assert.equal(result.status, 17, result.error?.message ?? result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [args, TEST_TMP, env.VALUE]);
});

test('competing Path and PATH cannot supply a missing program or intercept unrelated Node', () => {
  const decoy = fs.mkdtempSync(path.join(TEST_TMP, 'decoy-'));
  const marker = path.join(decoy, 'called');
  const name = 'hb-fixture-selected';
  const script = path.join(bin, name + '.mjs');
  fs.writeFileSync(script, "console.log('selected')");
  placeStandIn(path.join(decoy, name + (process.platform === 'win32' ? '.exe' : '')));
  const args = ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'called')`];
  const env = fixtureEnv(bin, { [name]: script }, { ...process.env, Path: decoy, PATH: decoy });
  const result = launch(name, args, env);
  assert.equal(result.stdout?.trim(), 'selected', result.error?.message ?? result.stderr);
  assert.deepEqual(Object.keys(env).filter(key => key.toLowerCase() === 'path'), ['PATH']);
  const lookup = () => launch(process.platform === 'win32' ? 'where' : 'which', [name], env);
  assert.equal(lookup().stdout.trim(), script);
  fs.unlinkSync(script);
  assert.equal(lookup().status, 1);
  assert.equal(launch(name, args, env).error?.code, 'ENOENT');
  assert.equal(fs.existsSync(marker), false);
  assert.equal(launch(process.execPath, ['-p', '6 * 7'], env).stdout.trim(), '42');
});
