import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import manifest from '../package.json' with { type: 'json' };
import { TEST_TMP } from './temp-root.mjs';

const builder = path.resolve(import.meta.dirname, '../scripts/build-release-archive.mjs');
const native = (process.platform === 'win32' ? 'windows' : process.platform) + '-' + process.arch;

function fails(target, reason, options = {}) {
  const out = fs.mkdtempSync(path.join(TEST_TMP, 'empty output '));
  const result = spawnSync(process.execPath, [...(options.args ?? []), builder, target, out], {
    windowsHide: true, cwd: TEST_TMP, encoding: 'utf8', env: { ...process.env, ...options.env },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, reason);
  assert.deepEqual(fs.readdirSync(out), []);
  assert.doesNotMatch(result.stdout, /[a-f0-9]{64}/);
}

test('rejects unknown targets before starting tools', () => fails('bogus', /unknown target.*bogus/i));
test('names the missing pack tool', () => fails(native, /npm.*ENOENT|npm.*not recognized/i, { env: { PATH: '' } }));

test('refuses incomplete npm payloads and reports compiler failures without checksums', () => {
  fs.writeFileSync(path.join(TEST_TMP, 'package.json'), JSON.stringify({
    ...manifest,
    scripts: { prepack: 'exit 9' },
  }));
  for (const entry of [...manifest.files, 'README.md', 'src/identity.mjs']) {
    const file = path.join(TEST_TMP, entry, fs.statSync(path.resolve(import.meta.dirname, '..', entry)).isDirectory() ? 'other.mjs' : '');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'export {}');
  }
  fails(native, /incomplete.*bin\/hb.mjs/i);
  fs.writeFileSync(path.join(TEST_TMP, 'bin/hb.mjs'), "import './hb-gates.mjs';");
  const stub = path.join(TEST_TMP, 'compiler.cjs');
  fs.writeFileSync(stub, `
    const cp = require('node:child_process');
    const run = cp.execFileSync;
    cp.execFileSync = function execFileSync(tool, args, options) {
      if (tool !== 'go') return run.call(this, tool, args, options);
      if (args[0] !== 'build' || !args.includes('-trimpath') || !args.includes('-buildvcs=false')
          || options.env.CGO_ENABLED !== '0' || options.env.GOPROXY !== 'off') throw Error('bad go invocation');
      throw Error('fixture compiler failed');
    };
    require('node:module').syncBuiltinESMExports();
  `);
  fails(native, /hb-gates\.mjs/, { args: ['--require', stub] });
  fs.writeFileSync(path.join(TEST_TMP, 'bin/hb-gates.mjs'), 'export {}');
  fails(native, /fixture compiler failed/, { args: ['--require', stub] });
});
