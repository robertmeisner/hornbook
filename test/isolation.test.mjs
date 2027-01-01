// DH-156: every test process runs with its own home, XDG and hb folders and a global Git config with only maintenance, gc and https off (run-suite.mjs, DH-2395, DH-2811), and
// the runner removes its folder. A probe project that never imports temp-root.mjs proves it through npm test.
// DH-1183: the launching shell's hb, Claude and provider variables do not reach a test; the suite's HB_TEST_* protocol does.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CLI_TIMEOUT_MS, cliIdentity } from '../src/cli-origin.mjs';
import { storeDir } from '../src/util.mjs';
import { copyRunnerImports } from './runner-copy.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { diskRoot, ramRoot } from './test-root.mjs';
import { clearOldScratch, TEST_GIT_CONFIG, isolatedEnv, scratchRoots, testRoot } from './run-suite.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const { test: testScript } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).scripts;

// A machine with no RAM-backed temporary folder, so these cases keep checking the disk root.
const NO_RAM = { platform: 'darwin' };

// The PATH isolatedEnv makes of `given`: this checkout's own hb comes first, except on Windows (DH-2841).
const ownFirst = (dir, given) => (process.platform === 'win32' ? given : `${path.join(dir, 'iso-bin')}${path.delimiter}${given}`);

test('testRoot uses HB_TEST_TMP when it is set, otherwise the test-tmp folder of the home', () => {
  assert.equal(testRoot({ HB_TEST_TMP: 'relative-root' }, '/home/x', NO_RAM), path.resolve('relative-root'));
  assert.equal(testRoot({}, '/home/x', NO_RAM), path.join('/home/x', '.dev-harness', 'test-tmp'));
});

test('DH-1726: on Linux the test root is /dev/shm/hb-test-tmp-<uid> when that is safe, and the disk root otherwise', () => {
  const safe = { platform: 'linux', uid: 1001, shmType: 0x01021994, shmFree: 16 * 1024 ** 3, shmNoexec: false, shmWritable: true, folder: null };
  const disk = path.join('/home/x', '.dev-harness', 'test-tmp');
  const own = { kind: 'directory', uid: 1001, mode: 0o700 };
  const cases = [
    ['safe, no folder yet', {}, safe, '/dev/shm/hb-test-tmp-1001'],
    ['safe, its own 0700 folder', {}, { ...safe, folder: own }, '/dev/shm/hb-test-tmp-1001'],
    ['HB_TEST_TMP empty', { HB_TEST_TMP: '' }, safe, '/dev/shm/hb-test-tmp-1001'],
    ['HB_TEST_TMP set', { HB_TEST_TMP: '/chosen' }, safe, path.resolve('/chosen')],
    ['not Linux', {}, { ...safe, platform: 'darwin' }, disk],
    ['/dev/shm missing', {}, { ...safe, shmType: null, shmFree: 0 }, disk],
    ['not tmpfs', {}, { ...safe, shmType: 0xef53 }, disk],
    ['noexec', {}, { ...safe, shmNoexec: true }, disk],
    ['not writable', {}, { ...safe, shmWritable: false }, disk],
    ['under 2 GB free', {}, { ...safe, shmFree: 2 * 1024 ** 3 - 1 }, disk],
    ['the folder is a symlink', {}, { ...safe, folder: { ...own, kind: 'symlink' } }, disk],
    ['the folder is another user\'s', {}, { ...safe, folder: { ...own, uid: 0 } }, disk],
    ['the folder has another mode', {}, { ...safe, folder: { ...own, mode: 0o755 } }, disk],
  ];
  for (const [name, env, facts, want] of cases) assert.equal(testRoot(env, '/home/x', facts), want, name);
});

test('DH-1726: the backlog fixture cache stays on disk when a test process has its scratch root in memory', () => {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'fixtures-home-'));
  const caller = path.join(TEST_TMP, 'fixtures-caller-root');
  const script = `const t = await import(${JSON.stringify(new URL('./temp-root.mjs', import.meta.url).href)});
import assert from 'node:assert/strict';
assert.equal(process.env.CODEX_SQLITE_HOME, undefined);
assert.equal(process.env.CODEX_HOME, undefined);
const b = await import(${JSON.stringify(new URL('./backlog-helpers.mjs', import.meta.url).href)});
console.log(JSON.stringify({ root: path.dirname(t.TEST_TMP), fixtures: b.fixturesRoot() }));`;
  const probe = (extra) => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, 'codex'), CODEX_SQLITE_HOME: path.join(home, 'state') };
    for (const k of ['NODE_TEST_CONTEXT', 'HB_TEST_FIXTURES', 'HB_TEST_TMP']) delete env[k];
    Object.assign(env, extra);
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import path from 'node:path';\n${script}`], { env, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `status ${r.status}\n${r.stdout}\n${r.stderr}`);
    return JSON.parse(r.stdout.trim().split('\n').pop());
  };
  const unset = probe({});
  const ramSafe = testRoot({}, home) !== path.join(home, '.dev-harness', 'test-tmp');
  if (process.platform === 'linux' && ramSafe) assert.match(unset.root, /^\/dev\/shm\/hb-test-tmp-\d+$/);
  assert.equal(unset.fixtures, path.join(home, '.dev-harness', 'test-tmp', 'backlog-fixtures'));
  assert.deepEqual(probe({ HB_TEST_TMP: caller }), { root: caller, fixtures: path.join(caller, 'backlog-fixtures') });
});

test('DH-1726: the start of a run on the RAM root removes day-old scratch and stand-in leftovers, and keeps the rest', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'ram-clear-'));
  const now = Date.parse('2026-12-10T12:00:00Z');
  const old = new Date(now - 25 * 3600000);
  const fresh = new Date(now - 3600000);
  const make = (rel, time, file = false) => {
    const p = path.join(root, rel);
    fs.mkdirSync(file ? path.dirname(p) : p, { recursive: true });
    if (file) fs.writeFileSync(p, '');
    fs.utimesSync(p, time, time);
  };
  make('stand-ins/current-key', old, true);
  make('stand-ins/other-key', old, true);
  make('stand-ins/current-key.123.tmp', old, true);
  make('stand-ins/fresh-key', fresh, true);
  make('run-old', old);
  make('isolation-old', old);
  make('run-fresh', fresh);
  for (const kept of ['stall-dumps', 'test-durations', 'stand-ins']) make(kept, old);
  // DH-3156: a folder goes with the process that made it, whatever its age. The one of a test file that was stopped is fresh
  // and goes, although the file never removed it; this file's own name is of a process that lives, so it stays at any age.
  const stopped = spawnSync(process.execPath, ['--input-type=module', '-e', `import { writeSync } from 'node:fs';
const { TEST_TMP } = await import(${JSON.stringify(new URL('./temp-root.mjs', import.meta.url).href)});
writeSync(1, TEST_TMP);
process.kill(process.pid, 'SIGKILL');`], { env: { ...process.env, HB_TEST_TMP: root, NODE_OPTIONS: '' }, encoding: 'utf8', windowsHide: true });
  assert.equal(path.dirname(stopped.stdout), root, stopped.stderr);
  assert.ok(fs.existsSync(stopped.stdout), 'the stopped test file left its folder');
  const living = path.basename(TEST_TMP);
  make(living, old);
  clearOldScratch(root, now, 'current-key');
  assert.ok(!fs.existsSync(stopped.stdout), `the folder of an ended process stays: ${stopped.stdout}`);
  assert.deepEqual(fs.readdirSync(root).sort(), [living, 'run-fresh', 'stall-dumps', 'stand-ins', 'test-durations'].sort());
  assert.deepEqual(fs.readdirSync(path.join(root, 'stand-ins')).sort(), ['current-key', 'fresh-key']);
});

test('DH-2318: a run clears the memory and disk roots it uses, and never a root the caller names', () => {
  const home = '/home/person';
  const disk = diskRoot(home);
  assert.deepEqual(scratchRoots({}, ramRoot(1000), home), [ramRoot(1000), disk]);
  assert.deepEqual(scratchRoots({}, disk, home), [disk]);
  assert.deepEqual(scratchRoots({ HB_TEST_TMP: '/scratch' }, '/scratch', home), []);
});

test('DH-2318: clearing day-old scratch keeps the reusable backlog fixture cache, and fresh folders whose process is not known to have ended', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'disk-clear-'));
  const now = Date.parse('2026-12-17T12:00:00Z');
  const old = new Date(now - 25 * 3600000);
  // DH-3156: the number of a process says nothing in another process table, here the made-up table 1, so age decides.
  const { pid: ended } = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  const stay = ['run-fresh', `run-p${ended}-1.fresh1`, path.basename(TEST_TMP)];
  for (const [names, time] of [[stay, new Date(now)], [['backlog-fixtures', 'run-old', `run-p${ended}-1.dayold`], old]]) for (const name of names) {
    fs.mkdirSync(path.join(root, name));
    fs.utimesSync(path.join(root, name), time, time);
  }
  clearOldScratch(root, now, 'current-key');
  assert.deepEqual(fs.readdirSync(root).sort(), ['backlog-fixtures', ...stay].sort());
});

test('isolatedEnv puts the home, XDG and hb folders and a global Git config with maintenance, gc and https off under the folder it is given', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'iso-'));
  const env = isolatedEnv({ PATH: 'kept', HB_TEST_REAL_HOME: 'C:/account', GIT_AUTHOR_NAME: 'person' }, dir);
  assert.equal(env.PATH, ownFirst(dir, 'kept'));
  assert.equal(env.GIT_AUTHOR_NAME, 'hb tests', 'commits take the test identity, not the person\'s');
  assert.equal(env.HOME, path.join(dir, 'iso-home'));
  assert.equal(env.USERPROFILE, env.HOME);
  assert.equal(env.XDG_CONFIG_HOME, path.join(dir, 'iso-xdg'));
  assert.equal(env.HB_HOME, path.join(dir, 'iso-hb-home'));
  assert.equal(fs.readFileSync(env.GIT_CONFIG_GLOBAL, 'utf8'), TEST_GIT_CONFIG);
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(env.HB_TEST_TMP, path.dirname(dir));
  assert.equal(env.HB_TEST_REAL_HOME, 'C:/account', 'a value the environment already sets is kept');
  assert.equal(env.HB_TEST_IN_SUITE, '1', 'a wrapper a test starts is not taken for a model step\'s own run (DH-902)');
  assert.equal(env.HB_OLD_NAMES_NOTICED, '1', 'a plain shell gives tests the same hb stderr as a workflow gate, which holds the mark (DH-913)');
  assert.equal(env.HB_STILL_WORKING_MS, '86400000', 'a loaded machine cannot add a still-working line to a test that compares hb\'s stderr (DH-995)');
  for (const d of [env.HOME, env.XDG_CONFIG_HOME, env.HB_HOME]) assert.deepEqual(fs.readdirSync(d), []);
  assert.ok(isolatedEnv({}, dir).HB_TEST_REAL_HOME, 'the account profile is used when nothing is set');
});

test('isolatedEnv points TMPDIR, TMP and TEMP at a folder under the folder it is given, so os.tmpdir() goes with it (DH-1254)', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'iso-tmp-'));
  const env = isolatedEnv({ TMPDIR: '/tmp', TMP: '/tmp', TEMP: '/tmp' }, dir);
  const tmp = path.join(dir, 'iso-tmp');
  assert.deepEqual([env.TMPDIR, env.TMP, env.TEMP], [tmp, tmp, tmp]);
  assert.equal(env.HB_TEST_BROWSER_TMP_ROOT, tmp, "no test's hb clean looks for browser folders in the person's /tmp (DH-3183)");
  assert.ok(fs.statSync(tmp).isDirectory());
});

// Windows keeps the person's PATH: a link there needs a right that not every person has.
test("a test never starts the hb the person has installed: this checkout's own comes first", { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'iso-path-'));
  const mark = path.join(dir, 'started');
  const installed = path.join(dir, 'installed');
  fs.mkdirSync(installed);
  fs.writeFileSync(path.join(installed, 'hb'), `#!/bin/sh\necho started > '${mark}'\n`, { mode: 0o755 });
  const env = isolatedEnv({ ...process.env, PATH: `${installed}${path.delimiter}${process.env.PATH}` }, dir);
  assert.equal(cliIdentity(env, CLI_TIMEOUT_MS).state, 'same', "the hb a test finds on its PATH is the person's, not this checkout's");
  assert.equal(fs.existsSync(mark), false, "the person's hb was started");
});

test('under WSL a test gets a PATH without the Windows folders, and elsewhere the PATH as it is', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'iso-wsl-'));
  const joined = (...dirs) => dirs.join(path.delimiter);
  const given = joined('/usr/local/bin', '/mnt/c/Windows/System32', '/mnt/data/bin', '/mnt/d/tools/', '/usr/bin');
  const PATH = (kernel) => isolatedEnv({ PATH: given }, dir, kernel).PATH;
  assert.equal(PATH('6.18.58.1-microsoft-standard-WSL2'), ownFirst(dir, joined('/usr/local/bin', '/mnt/data/bin', '/usr/bin')));
  assert.equal(PATH('4.4.0-19041-Microsoft'), ownFirst(dir, joined('/usr/local/bin', '/mnt/data/bin', '/usr/bin')));
  assert.equal(PATH('6.8.0-45-generic'), ownFirst(dir, given));
});

test('isolatedEnv gives a new repository the hooks and info folders and none of the sample hooks', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'iso-template-'));
  const env = isolatedEnv({ PATH: process.env.PATH }, dir);
  const repo = path.join(dir, 'repo');
  const init = spawnSync('git', ['init', '-q', repo], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(init.status, 0, init.stderr);
  assert.ok(fs.statSync(path.join(repo, '.git/info')).isDirectory());
  assert.deepEqual(fs.readdirSync(path.join(repo, '.git/hooks')).filter((f) => f.endsWith('.sample')), []);
  assert.deepEqual(fs.readdirSync(env.GIT_TEMPLATE_DIR).sort(), ['hooks', 'info']);
  for (const d of ['hooks', 'info']) assert.deepEqual(fs.readdirSync(path.join(env.GIT_TEMPLATE_DIR, d)), []);
});

test('git in a test refuses an https address at once', () => {
  const env = { ...isolatedEnv(process.env, fs.mkdtempSync(path.join(TEST_TMP, 'iso-https-'))), LC_ALL: 'C' };
  const res = spawnSync('git', ['ls-remote', 'https://example.invalid/x.git'], { env, encoding: 'utf8', windowsHide: true });
  assert.match(res.stderr, /transport 'https' not allowed/);
  assert.equal(res.status, 128);
});

test('isolatedEnv removes the launching shell\'s hb, Claude and provider variables and keeps the suite\'s HB_TEST_* protocol (DH-1183)', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'iso-launcher-'));
  const env = isolatedEnv({
    PATH: 'kept', HB_TEST_RESULTS: 'results.json', HB_TEST_REAL_HOME: 'C:/account',
    HB_CLAUDE_CONFIG_DIR: 'C:/claude-work', HB_ACTOR: 'claude:someone', HB_READONLY: '1', HB_HOME: 'C:/hb-home', HB_DH1131_REAL_ARCHON_TEST: '1',
    CLAUDE_CONFIG_DIR: 'C:/claude', ANTHROPIC_API_KEY: 'made-up', ANTHROPIC_BASE_URL: 'https://example.invalid',
    CLAUDE_API_KEY: 'made-up', CLAUDE_CODE_OAUTH_TOKEN: 'made-up', DEEPSEEK_API_KEY: 'made-up', OPENAI_API_KEY: 'made-up', GEMINI_API_KEY: 'made-up',
    CODEX_HOME: 'C:/codex', CODEX_SQLITE_HOME: 'C:/state', NODE_COMPILE_CACHE: 'C:/compiled',
  }, dir);
  for (const k of ['HB_CLAUDE_CONFIG_DIR', 'HB_ACTOR', 'HB_READONLY', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL',
    'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'CODEX_HOME', 'CODEX_SQLITE_HOME', 'NODE_COMPILE_CACHE']) {
    assert.equal(env[k], undefined, k);
  }
  assert.equal(env.HB_HOME, path.join(dir, 'iso-hb-home'), 'the launcher HB_HOME is replaced by the isolated one');
  assert.equal(env.PATH, ownFirst(dir, 'kept'));
  assert.equal(env.HB_TEST_RESULTS, 'results.json');
  assert.equal(env.HB_TEST_REAL_HOME, 'C:/account');
  assert.equal(env.HB_DH1131_REAL_ARCHON_TEST, '1', 'a documented test opt-in flag passes through (DH-1152)');
  assert.equal(env.HB_TEST_SOURCE_STORE, storeDir({ HB_HOME: 'C:/hb-home' }), 'the store is still derived from the launching HB_HOME');
});

test('npm test gives a test process that never imports temp-root an isolated environment, and removes its run folder', () => {
  const probeRoot = fs.mkdtempSync(path.join(TEST_TMP, 'probe-root-'));
  const project = path.join(TEST_TMP, 'isolation-probe');
  fs.mkdirSync(path.join(project, 'test'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), `${JSON.stringify({ name: 'isolation-probe', version: '0.0.0', type: 'module', scripts: { test: testScript } }, null, 2)}\n`);
  // The runner and the module it imports, at the paths the repository uses (as npm-test-script.test.mjs copies them).
  fs.copyFileSync(path.join(repoRoot, 'test', 'run-suite.mjs'), path.join(project, 'test', 'run-suite.mjs'));
  fs.copyFileSync(path.join(repoRoot, 'test', 'test-root.mjs'), path.join(project, 'test', 'test-root.mjs'));
  fs.copyFileSync(path.join(repoRoot, 'test', 'process-leaks.mjs'), path.join(project, 'test', 'process-leaks.mjs'));
  copyRunnerImports(project);
  // The probe imports only Node built-ins: it is isolated by the runner, not by temp-root.
  fs.writeFileSync(path.join(project, 'test', 'env.test.mjs'), `import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('the process runs isolated', () => {
  assert.equal(process.env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(process.env.HB_OLD_NAMES_NOTICED, '1');
  assert.equal(process.env.HB_STILL_WORKING_MS, '86400000');
  const global = spawnSync('git', ['config', '--global', '--includes', '--list'], { encoding: 'utf8', windowsHide: true });
  assert.equal(global.stdout, 'maintenance.auto=false\\ngc.auto=0\\nprotocol.https.allow=never\\n', 'only maintenance, gc and https are off (DH-2395, DH-2811)');
  for (const k of ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'HB_HOME']) assert.deepEqual(fs.readdirSync(process.env[k]), [], k);
  assert.equal(path.dirname(process.env.HOME), path.dirname(process.env.GIT_CONFIG_GLOBAL));
  assert.equal(path.dirname(path.dirname(process.env.HOME)), process.env.HB_TEST_TMP);
  assert.match(path.basename(path.dirname(process.env.HOME)), /^run-p\\d+(-\\d+)?\\.\\w{6}$/, 'the run folder names its process (DH-3156)');
  // DH-1183: the launcher's hb, Claude and provider settings do not reach this test; the suite protocol does.
  for (const k of ['HB_CLAUDE_CONFIG_DIR', 'HB_ACTOR', 'HB_READONLY', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL',
    'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY']) assert.equal(process.env[k], undefined, k);
  assert.equal(process.env.HB_TEST_IN_SUITE, '1');
  assert.ok(process.env.HB_TEST_REAL_HOME);
});
`);
  const env = { ...process.env, npm_config_update_notifier: 'false', HB_TEST_TMP: probeRoot, HB_TEST_RESULTS: path.join(probeRoot, 'results.json') };
  for (const k of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'HB_ACTIVE_BUILDS', 'GIT_CONFIG_GLOBAL', 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'HB_HOME', 'HB_OLD_NAMES_NOTICED', 'HB_STILL_WORKING_MS']) delete env[k];
  env.HB_TEST_REAL_HOME = process.env.HB_TEST_REAL_HOME;
  // The launching shell's hb, Claude and provider variables, as a build's own shell may hold them (DH-1183).
  Object.assign(env, {
    HB_CLAUDE_CONFIG_DIR: path.join(probeRoot, 'claude-work'), HB_ACTOR: 'claude:probe', HB_READONLY: '1', HB_HOME: path.join(probeRoot, 'hb-home'),
    CLAUDE_CONFIG_DIR: path.join(probeRoot, 'claude'), ANTHROPIC_API_KEY: 'made-up', ANTHROPIC_BASE_URL: 'https://example.invalid',
    CLAUDE_API_KEY: 'made-up', CLAUDE_CODE_OAUTH_TOKEN: 'made-up', DEEPSEEK_API_KEY: 'made-up', OPENAI_API_KEY: 'made-up', GEMINI_API_KEY: 'made-up',
  });
  const run = spawnSync('npm test', { cwd: project, encoding: 'utf8', shell: true, env, timeout: 120000, windowsHide: true });
  const out = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, out);
  assert.match(out, /^(?:ℹ|#) pass 1\s*$/m);
  assert.deepEqual(fs.readdirSync(probeRoot).filter((n) => n.startsWith('run-')), []);
});
