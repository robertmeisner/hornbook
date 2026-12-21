import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import expected from '../package.json' with { type: 'json' };

const root = path.dirname(import.meta.dirname);

function nativeHeader(bytes, target) {
  if (target === 'linux-x64') {
    return bytes.toString('hex', 0, 6) === '7f454c460201' && bytes.readUInt16LE(18) === 62;
  }
  if (target === 'darwin-arm64') return bytes.toString('hex', 0, 8) === 'cffaedfe0c000001';
  const pe = bytes.readUInt32LE(60);
  return bytes.toString('hex', 0, 2) === '4d5a' && bytes.toString('hex', pe, pe + 6) === '504500006486';
}

function environment(tmp) {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'GOROOT']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return {
    ...env, HOME: tmp, USERPROFILE: tmp, TMP: tmp, TEMP: tmp, TMPDIR: tmp,
    APPDATA: tmp, LOCALAPPDATA: tmp, HB_HOME: path.join(tmp, 'hb'), ARCHON_HOME: path.join(tmp, 'archon'),
    GOTOOLCHAIN: 'local', GOPROXY: 'off', GOWORK: 'off', npm_config_offline: 'true',
  };
}

export function archiveSmoke(spawn = spawnSync, platform = process.platform, arch = process.arch) {
  const target = (platform === 'win32' ? 'windows' : platform) + '-' + arch;
  let stage = 'target';
  let tmp;
  try {
    if (!['linux-x64', 'windows-x64', 'darwin-arm64'].includes(target)) return stage;
    stage = 'workspace';
    const base = platform === 'win32' ? fs.realpathSync.native(os.tmpdir()) : fs.realpathSync(os.tmpdir());
    const relative = path.relative(root, base);
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) return stage;
    tmp = fs.mkdtempSync(path.join(base, 'hb-archive-'));
    const project = path.join(tmp, 'sample project');
    fs.mkdirSync(project);
    const env = environment(tmp);
    function run(cmd, args, cwd, timeout = 30000) {
      const result = spawn(cmd, args, { cwd, env, timeout, maxBuffer: 1024 * 1024,
        killSignal: 'SIGKILL', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      if (result.error || result.signal || !Number.isInteger(result.status)) throw Error();
      return result;
    }

    stage = 'build';
    const out = path.join(tmp, 'out');
    if (run(process.execPath, ['scripts/build-release-archive.mjs', target, out], root, 180000).status) return stage;
    stage = 'checksum';
    const name = 'hornbook-' + expected.version + '-' + target + '.tar.gz';
    const digest = createHash('sha256').update(fs.readFileSync(path.join(out, name))).digest('hex');
    if (fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8') !== digest + '  ' + name + '\n') return stage;
    stage = 'extract';
    if (run('tar', ['-xzf', name], out).status) return stage;

    stage = 'package';
    const pkg = path.join(out, 'package');
    const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json')));
    if (manifest.name !== expected.name || manifest.version !== expected.version ||
        JSON.stringify(manifest.files) !== JSON.stringify(expected.files)) return stage;
    // Both rejection probes can fail identically when a lazy import is missing.
    const required = [...expected.files, 'README.md', 'GO-LICENSE', 'GO-PATENTS'];
    for (const dir of ['bin', 'src']) {
      for (const name of fs.readdirSync(path.join(root, dir), { recursive: true })) {
        if (name.endsWith('.mjs')) required.push(path.join(dir, name));
      }
    }
    for (const file of required) {
      const stat = fs.lstatSync(path.join(pkg, file));
      if (expected.files.includes(file) && fs.statSync(path.join(root, file)).isDirectory()) {
        if (!stat.isDirectory() || !fs.readdirSync(path.join(pkg, file)).length) return stage;
        continue;
      }
      if (!stat.isFile() || !stat.size) return stage;
    }
    const cli = path.join(pkg, 'bin/hb.mjs');
    const launcher = path.join(pkg, platform === 'win32' ? 'hb.exe' : 'hb');
    const binary = fs.lstatSync(launcher);
    if (!binary.isFile() || (platform !== 'win32' && !(binary.mode & 0o111) && process.platform !== 'win32')) return stage;
    if (!nativeHeader(fs.readFileSync(launcher), target)) return stage;
    for (const arg of ['--version', '--help', 'unknown command & $literal!']) {
      stage = arg === '--version' ? 'version' : arg === '--help' ? 'help' : 'rejection';
      const node = run(process.execPath, [cli, arg], project);
      if ((node.status === 0) !== (stage !== 'rejection')) return stage;
      const native = run(launcher, [arg], project);
      if (native.status !== node.status || !native.stdout.equals(node.stdout) || !native.stderr.equals(node.stderr)) return stage;
    }
    return null;
  } catch {
    return stage;
  } finally {
    if (tmp) {
      try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); }
      catch { return 'cleanup'; }
    }
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  const failure = archiveSmoke();
  if (failure) {
    console.error('archive smoke failed at ' + failure);
    process.exitCode = 1;
  } else console.log('archive smoke: ok');
}
