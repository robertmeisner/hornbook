import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const root = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const answers = JSON.parse(fs.readFileSync(new URL('./fixtures/hb-help-light.json', import.meta.url)));
// `hb task help new` forwards to the project's pinned script (.hornbook/bin), which a release activation moves; the frozen
// answer belongs to the source script, and the forwarded one is the pinned script's own (DH-2361).
const taskHelp = script => {
  const { stdout, stderr, status } = spawnSync(process.execPath, [script, 'help', 'new'], { windowsHide: true, cwd: root, encoding: 'utf8' });
  return { stdout, stderr, status };
};
const pinned = taskHelp(path.join(root, '.hornbook/bin/task.mjs'));
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version;
const git = (...args) => execFileSync('git', args, { windowsHide: true, cwd: root, encoding: 'utf8' }).trim();
const revision = git('status', '--porcelain', '--', 'bin', 'src', 'components/backlog/lib', 'package.json') ? 'unknown' : git('rev-parse', 'HEAD');

// Only the entry process gets --import. A forwarded task script has its own module graph.
const hook = path.join(TEST_TMP, 'trace.mjs');
const log = path.join(TEST_TMP, 'modules');
fs.writeFileSync(hook, `
  import fs from 'node:fs';
  export function load(url, context, next) {
    const result = next(url, context);
    if (url.startsWith('file:')) fs.appendFileSync(${JSON.stringify(log)}, url + '\\n');
    return result;
  }
`);
const preload = encodeURIComponent(`
  import Module from 'node:module';
  const hook = ${JSON.stringify(pathToFileURL(hook).href)};
  if (Module.registerHooks) Module.registerHooks(await import(hook));
  else Module.register(hook); // Early Node 22 only supports asynchronous hooks.
`);

// Catch use of the deprecated API even on runtimes that don't warn yet.
if (Module.registerHooks) test('the tracer prefers synchronous hooks', async t => {
  const hooks = t.mock.method(Module, 'registerHooks', () => {});
  const legacy = t.mock.method(Module, 'register', () => {});
  Module.syncBuiltinESMExports();
  try {
    await import('data:text/javascript,' + preload);
    assert.equal(legacy.mock.callCount(), 0, 'tracer used module.register');
    assert.equal(hooks.mock.callCount(), 1);
  } finally {
    t.mock.restoreAll();
    Module.syncBuiltinESMExports();
  }
});

function trace(cwd, args) {
  fs.writeFileSync(log, '');
  const { stdout, stderr, status, error } = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + preload, 'bin/hb.mjs', ...args], { windowsHide: true, cwd, encoding: 'utf8' });
  assert.ifError(error);
  const modules = new Set(fs.readFileSync(log, 'utf8').trim().split('\n').map(url => path.relative(cwd, fileURLToPath(url)).split(path.sep).join('/')).filter(p => !p.startsWith('..')));
  assert.ok(modules.has('bin/hb.mjs'));
  const count = prefix => [...modules].filter(p => p.startsWith(prefix)).length;
  const ui = count('src/ui'), bench = count('src/bench');
  return { stdout, stderr, status, modules, ui, bench };
}

test('the source task script keeps the frozen task help answer', () => {
  assert.deepEqual(taskHelp(path.join(root, 'components/backlog/task.mjs')), answers['help task new']);
});

// The dashboard, the health report, the metrics and the benchmark tools: only the commands that use them load them.
const onUse = modules => [...modules].filter(p => /^src\/(?:ui|doctor|metrics|bench[^/]*)\.mjs$/.test(p));

test('forwarded task help and ordinary task commands stay light', () => {
  for (const args of [['help', 'new'], ['new', '--help']]) {
    const { stdout, stderr, status, ui, bench } = trace(root, ['task', ...args]);
    assert.deepEqual({ stdout, stderr, status }, pinned);
    assert.equal(ui + bench, 0);
  }
  // An empty project exercises startup without depending on the checkout's live backlog.
  const { status, stderr, modules } = trace(root, ['task', 'list', '--no-fetch', '--project', TEST_TMP]);
  assert.equal(status, 1, stderr);
  assert.match(stderr, /this project has no harness yet/);
  console.log(`hb task list: ${modules.size} modules`);
  assert.deepEqual([...onUse(modules), ...modules.has('bin/hb-main.mjs') ? ['bin/hb-main.mjs'] : []], []);
  assert.ok(modules.size <= 150, `hb task list loaded ${modules.size} modules`);
});

test('everyday commands start without the dashboard, the health report and the benchmarks', () => {
  for (const args of [['brief'], ['run', 'hornbook-task'], ['lane', 'status']]) {
    const command = `hb ${args.join(' ')}`;
    const { modules } = trace(root, [...args, '--project', TEST_TMP]);
    console.log(`${command}: ${modules.size} modules`);
    assert.ok(modules.has('bin/hb-main.mjs'), command);
    assert.deepEqual(onUse(modules), [], command);
    assert.ok(modules.size <= 200, `${command} loaded ${modules.size} modules`);
  }
});

test('every part a command loads on use exists and has the names taken from it', async () => {
  const missing = [];
  let found = 0;
  for (const file of ['bin/hb-main.mjs', 'bin/hb-project.mjs']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    // Both forms in use: `const { a, b: c } = await import('x')` and `(await import('x')).a`.
    for (const [, taken, target, member] of source.matchAll(/(?:\{([^{}]*)\}\s*=\s*)?await import\('([^']+)'\)(?:\)\.(\w+))?/g)) {
      found++;
      const names = member ? [member] : (taken ?? '').split(',').map(name => name.split(':')[0].trim()).filter(Boolean);
      if (!names.length) missing.push(`${file}: no name read from the import of ${target}`);
      const part = await import(new URL(target, pathToFileURL(path.join(root, file)))).catch(e => { missing.push(`${file}: ${target}: ${e.message}`); });
      if (part) for (const name of names) if (!(name in part)) missing.push(`${file}: ${target} has no ${name}`);
    }
  }
  assert.ok(found >= 25, `found ${found} imports on use`);
  assert.deepEqual(missing, []);
});

test('help and version keep their answers without loading dashboard or benchmarks', () => {
  const pack = ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', TEST_TMP];
  const [{ filename }] = JSON.parse(process.platform === 'win32'
    ? execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd pack --offline --ignore-scripts --json --pack-destination "%PACK_DIR%"'], { windowsHide: true, windowsVerbatimArguments: true, cwd: root, env: { ...process.env, PACK_DIR: TEST_TMP } })
    : execFileSync('npm', pack, { windowsHide: true, cwd: root }));
  execFileSync('tar', ['-xzf', filename], { windowsHide: true, cwd: TEST_TMP });
  const packed = fs.realpathSync(path.join(TEST_TMP, 'package'));
  const failures = [];
  for (const cwd of [root, packed]) {
    const commands = ['--help', '--version'];
    if (cwd === root) commands.push('', 'help', 'help run', 'run --help', 'help task new', 'help nosuch');
    for (const command of commands) {
      const { stdout, stderr, status, modules, ui, bench } = trace(cwd, command ? command.split(' ') : []);
      const expected = command === 'help task new' ? pinned : answers[command === 'run --help' ? 'help run' : command === 'help' || !command ? '--help' : command];
      const expand = s => s.replaceAll('{root}', cwd).replaceAll('{version}', version).replaceAll('{revision}', cwd === root ? revision : 'unknown');
      assert.deepEqual({ status, stdout, stderr }, { status: expected.status, stdout: expand(expected.stdout), stderr: expand(expected.stderr) }, command);
      const summary = `${cwd === root ? 'checkout' : 'packed'} hb ${command}: ${modules.size} modules, ${ui} UI, ${bench} benchmark`;
      console.log(summary);
      if (ui || bench || (command.startsWith('--') && modules.size > 25)) failures.push(summary);
    }
  }
  assert.deepEqual(failures, []);
});
