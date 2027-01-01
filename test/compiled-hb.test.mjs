// DH-1112: how hb starts its own scripts and itself under Node and under Bun. The start helper (startEnv) gives a started
// script the switch that makes a Bun binary run it (BUN_BE_BUN=1) and gives none to hb started as a command, and under
// Node it changes nothing; the step shim follows the same choice. A Bun runtime is simulated through the helper's option.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { compiled, isCompiledUrl, startEnv } from '../src/identity.mjs';
import { hbShimDir } from '../src/node-env.mjs';
import { startsScript } from '../src/bench.mjs';
import { checkExecution } from '../src/integrate.mjs';
import { releasePath } from '../src/project.mjs';
import { writeRelease } from './release-fixture.mjs';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'compiled-hb-'));
const hbFile = path.join(import.meta.dirname, '..', 'bin', 'hb.mjs');
const standIn = path.join(import.meta.dirname, 'hb-bin-stand-in.mjs');

test('under Node the helper adds nothing, so a start keeps its own options', () => {
  assert.equal(compiled, false);
  const env = { PATH: '/bin', BUN_BE_BUN: '1' };
  assert.deepEqual(startEnv(env, { bun: false }), {});
  assert.deepEqual(startEnv(env, { script: false, bun: false }), {});
  assert.deepEqual({ cwd: '.', env, ...startEnv(env, { bun: false }), windowsHide: true }, { cwd: '.', env, windowsHide: true });
  // Without the option the runtime decides: under Node nothing, under Bun the switch a started script needs.
  assert.deepEqual(startEnv(env), process.versions.bun ? { env: { PATH: '/bin', BUN_BE_BUN: '1' } } : {});
});

test('a Bun-compiled module URL is recognised on Linux and on Windows, the tilde encoded or not, and a source URL is not', () => {
  for (const url of ['file:///B:/%7EBUN/root/hb-windows-x64.exe', 'file:///B:/%7eBUN/root/hb-windows-x64.exe',
    'file:///B:/~BUN/root/hb-windows-x64.exe', 'file:///$bunfs/root/hb-linux-x64']) assert.equal(isCompiledUrl(url), true, url);
  for (const url of ['file:///C:/hb/src/identity.mjs', 'file:///home/user/src/identity.mjs', 'file:///tmp/%7EBUN/x.mjs'])
    assert.equal(isCompiledUrl(url), false, url);
});

test('under Bun a started script gets the switch, and hb started as a command never does', () => {
  const env = { PATH: '/bin', HB_PROJECT: '/p' };
  assert.deepEqual(startEnv(env, { bun: true }), { env: { PATH: '/bin', HB_PROJECT: '/p', BUN_BE_BUN: '1' } });
  assert.deepEqual(startEnv({ ...env, BUN_BE_BUN: '1' }, { script: false, bun: true }), { env });
  assert.deepEqual(startEnv(env, { script: false, bun: true }), { env });
  assert.deepEqual(env, { PATH: '/bin', HB_PROJECT: '/p' }, 'the given environment is not changed');
  // With no environment given, the start's environment is this process's, as a start without env would inherit.
  assert.deepEqual(startEnv(undefined, { bun: true }), { env: { ...process.env, BUN_BE_BUN: '1' } });
  // The supervisor of a protected launch starts with an empty environment; under Bun it holds only the switch.
  assert.deepEqual(startEnv({}, { bun: true }), { env: { BUN_BE_BUN: '1' } });
});

test('hb bench starts a JavaScript hb as a script and a compiled hb as a command, so only the script gets the switch', () => {
  assert.equal(startsScript([process.execPath, '/hb/bin/hb.mjs', 'run']), true);
  // Under a compiled hb, bench's default hb is process.execPath itself, started with hb's arguments.
  assert.equal(startsScript([process.execPath, '--version']), false);
  assert.equal(startsScript([process.execPath, 'init', '--local-remote']), false);
  assert.equal(startsScript(['git', 'status']), false);
  assert.deepEqual(startEnv({ BUN_BE_BUN: '1' }, { script: startsScript([process.execPath, '--version']), bun: true }), { env: {} });
});

// The shim a run's steps find as `hb`, written for the runtime and form of the hb that started the run.
const shim = (name, opts) => fs.readFileSync(path.join(hbShimDir({ HB_HOME: path.join(root, name) }, { cli: '/hb/bin/hb.mjs', node: '/rt/runtime', ...opts }), 'hb'), 'utf8');

test('the step shim runs hb as Node does, as a script under Bun, and a compiled hb as a command without the switch', () => {
  assert.equal(shim('node', { bun: false, compiled: false }), "#!/bin/sh\nexec '/rt/runtime' '/hb/bin/hb.mjs' \"$@\"\n");
  assert.equal(shim('source', { bun: true, compiled: false }), "#!/bin/sh\nexport BUN_BE_BUN=1\nexec '/rt/runtime' '/hb/bin/hb.mjs' \"$@\"\n");
  assert.equal(shim('binary', { bun: true, compiled: true }), "#!/bin/sh\nunset BUN_BE_BUN\nexec '/rt/runtime' \"$@\"\n");
});

test('a compiled hb started through the shim gets its arguments and no switch, whatever the step shell holds', { skip: process.platform === 'win32' && 'the shim is a POSIX shell script' }, () => {
  // A stand-in for the binary that prints what it was started with.
  const binary = path.join(root, 'hb-bin');
  fs.writeFileSync(binary, '#!/bin/sh\necho "switch=${BUN_BE_BUN-none} args=$*"\n', { mode: 0o755 });
  const dir = hbShimDir({ HB_HOME: path.join(root, 'run') }, { cli: '/hb/bin/hb.mjs', node: binary, bun: true, compiled: true });
  const r = spawnSync(path.join(dir, 'hb'), ['task', 'show', 'DH-1'], { env: { ...process.env, BUN_BE_BUN: '1' }, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'switch=none args=task show DH-1\n');
});

test('the build step refuses an unknown target before it downloads anything', () => {
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'scripts', 'build-hb-binary.mjs'), '--target', 'darwin-arm64'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'build-hb-binary: --target must be one of linux-x64, windows-x64\n');
});

test('the check and setup supervisors start the project command without the switch they were started with', { skip: process.platform === 'win32' && 'the command is a POSIX shell line' }, () => {
  const env = { ...process.env, BUN_BE_BUN: '1' };
  const src = path.join(import.meta.dirname, '..');
  const check = spawnSync(process.execPath, [path.join(src, 'components/backlog/lib/heavy-check-run.mjs'), '', '', path.join(root, 'handoff.json'), 'echo switch=${BUN_BE_BUN-none}'], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout, 'switch=none\n');
  const result = path.join(root, 'setup.json');
  const setup = spawnSync(process.execPath, [path.join(src, 'src/setup-supervisor.mjs'), result, '60000', 'sh', '-c', 'echo switch=${BUN_BE_BUN-none}'], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(setup.status, 0, setup.stderr);
  assert.equal(setup.stdout, 'switch=none\n');
  assert.equal(JSON.parse(fs.readFileSync(result, 'utf8')).status, 0);
});

test('the stand-in runs the binary for an hb start with a proxy that keeps it off the network', { skip: process.platform === 'win32' && 'the stand-in binary is a POSIX shell script' }, () => {
  const binary = path.join(root, 'net-bin');
  fs.writeFileSync(binary, '#!/bin/sh\necho "$* proxy=${HTTPS_PROXY-none} ${http_proxy-none} no=${NO_PROXY-none} keep=${KEEP-none}"\n', { mode: 0o755 });
  const script = `import cp from 'node:child_process';
const hbFile = ${JSON.stringify(hbFile)};
process.stdout.write(cp.spawnSync(process.execPath, [hbFile, '--version'], { env: { ...process.env, KEEP: '1' }, encoding: 'utf8', windowsHide: true }).stdout);
process.stdout.write(cp.execFileSync(process.execPath, [hbFile, 'brief'], { encoding: 'utf8', windowsHide: true }));`;
  const r = spawnSync(process.execPath, ['--import', standIn, '--input-type=module', '-e', script], { env: { ...process.env, HB_TEST_BIN: binary }, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '--version proxy=http://127.0.0.1:9 http://127.0.0.1:9 no=localhost,127.0.0.1,::1 keep=1\nbrief proxy=http://127.0.0.1:9 http://127.0.0.1:9 no=localhost,127.0.0.1,::1 keep=none\n');
});

test('the stand-in hands Node the callback of exec, of execFile with options and of an hb execFile', async () => {
  const { execFileArgs } = await import('./hb-bin-stand-in.mjs');
  const cb = () => {};
  const options = { cwd: root };
  // Node's exec(cmd, cb) calls execFile(shell, options, cb): the stand-in forwards that and every other non-hb form as it came.
  assert.deepEqual(execFileArgs('/bin/sh', options, cb, undefined), ['/bin/sh', options, cb, undefined]);
  assert.deepEqual(execFileArgs('git', ['status'], options, cb), ['git', ['status'], options, cb]);
  assert.deepEqual(execFileArgs('git', cb, undefined, undefined), ['git', cb, undefined, undefined]);
  const [, args, hbOptions, callback] = execFileArgs(process.execPath, [hbFile, 'brief'], cb, undefined);
  assert.deepEqual(args, ['brief']);
  assert.equal(callback, cb);
  assert.equal(hbOptions.env.HTTPS_PROXY, 'http://127.0.0.1:9');
});

test('the stand-in runs the binary only for this checkout\'s bin/hb.mjs and leaves another folder\'s to Node', { skip: process.platform === 'win32' && 'the stand-in binary is a POSIX shell script' }, () => {
  const binary = path.join(root, 'own-bin');
  fs.writeFileSync(binary, '#!/bin/sh\necho "binary $*"\n', { mode: 0o755 });
  const copy = path.join(root, 'copy');
  fs.mkdirSync(path.join(copy, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(copy, 'bin', 'hb.mjs'), "console.log('node ' + process.argv.slice(2).join(' '));\n");
  const log = path.join(root, 'own-bin.log');
  const script = `import cp from 'node:child_process';
const run = (args, cwd) => process.stdout.write(cp.spawnSync(process.execPath, args, { cwd, encoding: 'utf8', windowsHide: true }).stdout);
run([${JSON.stringify(hbFile)}, 'absolute']);
run(['bin/hb.mjs', 'relative'], ${JSON.stringify(path.dirname(import.meta.dirname))});
run([${JSON.stringify(path.join(copy, 'bin', 'hb.mjs'))}, 'copy']);
run(['bin/hb.mjs', 'clone'], ${JSON.stringify(copy)});`;
  const r = spawnSync(process.execPath, ['--import', standIn, '--input-type=module', '-e', script], { env: { ...process.env, HB_TEST_BIN: binary, HB_TEST_BIN_LOG: log }, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'binary absolute\nbinary relative\nnode copy\nnode clone\n');
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.filter((l) => l.node).map((l) => l.args), [`${path.join(copy, 'bin', 'hb.mjs')} copy`, 'bin/hb.mjs clone']);
  assert.deepEqual(lines.filter((l) => !l.node).map((l) => l.args), ['absolute', 'relative']);
});

test('the execution contract names the node on PATH, which runs the gate and the checks, under Node and under Bun', { skip: process.platform === 'win32' && 'the fake node is a POSIX shell script' }, () => {
  const bin = path.join(root, 'fake-node');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\necho v99.1.2\n', { mode: 0o755 });
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  writeRelease(releasePath(project, 'r1'));
  const contract = { node: 'v99.1.2', platform: process.platform, arch: process.arch, limitSeconds: 3600 };
  const saved = process.env.PATH, versions = Object.getOwnPropertyDescriptor(process, 'versions');
  const { bun, ...node } = process.versions;
  const under = (value) => Object.defineProperty(process, 'versions', { ...versions, value });
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  try {
    under(node);
    assert.deepEqual(checkExecution(project, 'r1'), contract, 'under Node');
    under({ ...node, bun: bun ?? '1.4.5' });
    assert.deepEqual(checkExecution(project, 'r1'), contract, 'under Bun');
  } finally {
    process.env.PATH = saved;
    Object.defineProperty(process, 'versions', versions);
  }
  // Read once per process: the gate's node does not change under a running hb.
  assert.equal(checkExecution(project, 'r1').node, 'v99.1.2');
});
