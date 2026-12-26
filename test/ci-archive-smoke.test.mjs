import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import expected from '../package.json' with { type: 'json' };
import { archiveSmoke } from '../scripts/ci-archive-smoke.mjs';
import { removeFolder } from './remove-folder.mjs';

const root = path.dirname(import.meta.dirname);
const targets = {
  'linux-x64': ['linux', 'x64', '7f454c4602010100000000000000000002003e00'],
  'darwin-arm64': ['darwin', 'arm64', 'cffaedfe0c000001'],
  'windows-x64': ['win32', 'x64', '4d5a' + '00'.repeat(58) + '40000000504500006486'],
};

function exercise(target, fault, stage, count) {
  const [platform, arch, header] = targets[target];
  const name = 'hornbook-' + expected.version + '-' + target + '.tar.gz';
  const calls = [];
  let tmp, out, pkg;
  function spawn(cmd, args, options) {
    const { env, cwd } = options;
    calls.push([cmd, args, cwd, options.shell, env.HOME]);
    const ok = { status: 0 };
    if (args[0] === 'scripts/build-release-archive.mjs') {
      out = args[2];
      tmp = path.dirname(out);
      pkg = path.join(out, 'package');
      if (fault === 'tool') return { error: Error('private fixture path'), status: null };
      fs.mkdirSync(out);
      fs.writeFileSync(path.join(out, name), 'archive');
      const hash = createHash('sha256').update('archive').digest('hex');
      const entry = fault === 'version' ? 'hornbook-0.0.0-' + target + '.tar.gz' : name;
      fs.writeFileSync(path.join(out, 'SHA256SUMS'), fault === 'missing' ? '' :
        (fault === 'digest' ? '0'.repeat(64) : hash) + '  ' + entry + '\n');
      return ok;
    }
    if (cmd === 'tar') {
      if (fault === 'tar') return { status: 2, stderr: Buffer.from('private fixture path') };
      fs.mkdirSync(pkg);
      fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ ...expected,
        name: fault === 'identity' ? 'other' : expected.name }));
      const modules = ['bin', 'src'].flatMap(dir => fs.readdirSync(path.join(root, dir), { recursive: true })
        .filter(name => name.endsWith('.mjs')).map(name => dir + '/' + name));
      for (const file of [...expected.files, ...modules, 'README.md', 'GO-LICENSE', 'GO-PATENTS']) {
        if (fault === 'module' && file === 'bin/hb-main.mjs') continue;
        if (fault === 'dependency' && file === 'src/apply.mjs') continue;
        if (fault === 'cli' && file === 'bin/hb.mjs') continue;
        const directory = expected.files.includes(file) && fs.statSync(path.join(root, file)).isDirectory();
        const dest = path.join(pkg, file, directory ? 'sample' : '');
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, 'sample');
      }
      fs.writeFileSync(path.join(pkg, platform === 'win32' ? 'hb.exe' : 'hb'),
        Buffer.from(fault === 'target' ? targets['darwin-arm64'][2] : header, 'hex'), { mode: 0o755 });
      return ok;
    }
    const native = cmd !== process.execPath;
    const arg = args.at(-1);
    if (native && fault === 'launch') throw Error('private fixture path');
    return {
      status: arg.startsWith('--') ? 0 : native && fault === 'status' ? 2 : 1,
      stdout: Buffer.from(native && fault === 'stdout' && arg === '--help' ? 'private fixture path' : arg),
      stderr: Buffer.from(native && fault === 'stderr' ? 'private fixture path' : ''),
    };
  }
  assert.equal(archiveSmoke(spawn, platform, arch), stage);
  assert.equal(fs.existsSync(tmp), false);
  const project = path.join(tmp, 'sample project');
  const launcher = path.join(pkg, platform === 'win32' ? 'hb.exe' : 'hb');
  const expectedCalls = [
    [process.execPath, ['scripts/build-release-archive.mjs', target, out], root],
    ['tar', ['-xzf', name], out],
    ...['--version', '--help', 'unknown command & $literal!'].flatMap(arg => [
      [process.execPath, [path.join(pkg, 'bin/hb.mjs'), arg], project],
      [launcher, [arg], project],
    ]),
  ];
  assert.deepEqual(calls, expectedCalls.slice(0, count).map(call => [...call, undefined, tmp]));
  return path.dirname(tmp);
}

test('Windows archive probes use the filesystem case of the temporary base', t => {
  const parent = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hb-case-'));
  t.after(() => removeFolder(parent));
  const base = path.join(parent, 'Temp');
  const alias = path.join(parent, 'temp');
  fs.mkdirSync(base);
  t.mock.method(os, 'tmpdir', () => alias);
  if (process.platform !== 'win32') {
    // Model Windows case lookup even on a case-sensitive filesystem.
    fs.mkdirSync(alias, { recursive: true });
    t.mock.method(fs.realpathSync, 'native', input => {
      assert.equal(input, alias);
      return base;
    });
  }
  assert.equal(exercise('windows-x64', null, null, 8), base);
});

test('archive refuses a temporary base inside the checkout', t => {
  t.mock.method(os, 'tmpdir', () => import.meta.dirname);
  for (const platform of ['win32', 'linux']) {
    assert.equal(archiveSmoke(assert.fail, platform, 'x64'), 'workspace');
  }
});

for (const target of Object.keys(targets)) {
  test('native archive parity on ' + target, () => exercise(target, null, null, 8));
}
for (const [fault, stage, count] of [
  ['tool', 'build', 1], ['missing', 'checksum', 1], ['digest', 'checksum', 1],
  ['version', 'checksum', 1], ['tar', 'extract', 2], ['target', 'package', 2],
  ['module', 'package', 2], ['dependency', 'package', 2],
  ['identity', 'package', 2], ['cli', 'package', 2], ['launch', 'version', 4],
  ['stderr', 'version', 4], ['stdout', 'help', 6], ['status', 'rejection', 8],
]) {
  test('archive stops and cleans up on ' + fault, () => exercise('linux-x64', fault, stage, count));
}
