import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import expected from '../package.json' with { type: 'json' };

const targets = new Map([
  ['linux-x64', 'amd64'],
  ['windows-x64', 'amd64'],
  ['darwin-arm64', 'arm64'],
]);

function pack(stage) {
  // npm.cmd needs a shell on Windows. Keep all paths out of its command line.
  const json = execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--json'], {
    shell: process.platform === 'win32',
    env: { ...process.env, npm_config_pack_destination: stage, npm_config_update_notifier: 'false' },
    encoding: 'utf8',
  });
  const [{ filename, files, version }] = JSON.parse(json);
  const pkg = path.join(stage, 'package');
  execFileSync('tar', ['-xzf', filename], { cwd: stage });
  const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json')));
  if (manifest.name !== expected.name || version !== expected.version ||
      JSON.stringify(manifest.files) !== JSON.stringify(expected.files)) throw Error('unexpected npm package');
  for (const required of ['bin/hb.mjs', 'src/identity.mjs', 'README.md', ...expected.files]) {
    if (!files.some(f => f.path === required || f.path.startsWith(required + '/'))) {
      throw Error('incomplete npm payload, missing ' + required);
    }
  }
  for (const file of files) {
    if (fs.statSync(path.join(pkg, file.path)).size !== file.size) throw Error('incomplete file ' + file.path);
  }
  execFileSync(process.execPath, ['bin/hb.mjs', '--help'], { cwd: pkg, windowsHide: true });
  return version;
}

function compile(stage, target) {
  const os = target.split('-')[0];
  const env = {
    ...process.env, GOOS: os, GOARCH: targets.get(target), CGO_ENABLED: '0',
    GOTOOLCHAIN: 'local', GOPROXY: 'off', GOWORK: 'off', GO111MODULE: 'off', GOFLAGS: '', GOENV: 'off',
  };
  const binary = path.join(stage, 'package', os === 'windows' ? 'hb.exe' : 'hb');
  execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-o', binary, 'main.go'], {
    cwd: path.join(import.meta.dirname, 'launcher'), env,
  });
  fs.chmodSync(binary, 0o755);
  const root = execFileSync('go', ['env', 'GOROOT'], { env, encoding: 'utf8' }).trim();
  for (const file of ['LICENSE', 'PATENTS']) {
    fs.copyFileSync(path.join(root, file), path.join(stage, 'package', 'GO-' + file));
  }
  return binary;
}

function build(target, directory) {
  const requested = target === 'all' ? [...targets.keys()] : [target];
  if (!targets.has(target) && target !== 'all') throw Error('unknown target ' + target);
  const native = (process.platform === 'win32' ? 'windows' : process.platform) + '-' + process.arch;
  if (process.platform !== 'linux' && target !== native) throw Error('cross-builds require Linux');
  if (!directory) throw Error('provide an empty output directory');
  const out = path.resolve(directory);
  fs.mkdirSync(out, { recursive: true });
  if (fs.readdirSync(out).length) throw Error('output directory must be empty');
  const stage = fs.mkdtempSync(path.join(out, '.stage-'));
  try {
    const version = pack(stage);
    const sums = new Map();
    for (const name of requested) {
      const binary = compile(stage, name);
      const archive = 'hornbook-' + version + '-' + name + '.tar.gz';
      execFileSync('tar', ['-czf', archive, 'package'], { cwd: stage });
      fs.unlinkSync(binary);
      const file = path.join(stage, archive);
      const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      sums.set(archive, digest);
    }
    for (const archive of sums.keys()) {
      fs.renameSync(path.join(stage, archive), path.join(out, archive));
    }
    fs.writeFileSync(path.join(stage, 'SHA256SUMS'), Array.from(sums, ([file, hash]) => hash + '  ' + file).join('\n') + '\n');
    fs.renameSync(path.join(stage, 'SHA256SUMS'), path.join(out, 'SHA256SUMS'));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

try {
  build(...process.argv.slice(2));
} catch (error) {
  console.error('release archive:', error.message);
  process.exitCode = 1;
}
