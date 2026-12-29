// DH-455: the CLI shows the builder revision it was built from, `hb version` keeps its JSON, and doctor's Windows
// resolution helpers choose and quote the command it runs. The identity rule is exercised on a copy, never this checkout.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { builderIdentity, versionLine } from '../src/build.mjs';
import { cliIdentity, cliInvocation, cliTarget } from '../src/doctor.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin/hb.mjs');
const NODE = process.execPath;

const cliRun = (...args) => spawnSync(NODE, [CLI, ...args], { encoding: 'utf8', windowsHide: true });

test('AC 1: hb --version prints exactly one line with the builder version and revision', () => {
  const identity = builderIdentity();
  const run = cliRun('--version');
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, run.stderr);
  const expected = `hb ${identity.version} revision ${identity.revision ?? 'unknown'}`;
  assert.equal(run.stdout.trim(), expected);
  assert.equal(run.stdout.trim().split('\n').length, 1);
  assert.match(run.stdout.trim(), /^hb \d+\.\d+\.\d+ revision ([0-9a-f]{40}|unknown)$/);
});

test('AC 1: versionLine renders a full revision and unknown for a missing one', () => {
  assert.equal(versionLine({ version: '1.2.3', revision: 'a'.repeat(40) }), `hb 1.2.3 revision ${'a'.repeat(40)}`);
  assert.equal(versionLine({ version: '1.2.3', revision: null }), 'hb 1.2.3 revision unknown');
});

test('AC 1: the identity has a revision only when its files are committed and HEAD is readable', async () => {
  const copy = path.join(TEST_TMP, 'builder');
  for (const dir of ['bin', 'src', 'components/backlog/lib']) fs.cpSync(path.join(ROOT, dir), path.join(copy, dir), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(copy, 'package.json'));
  const build = await import(pathToFileURL(path.join(copy, 'src/build.mjs')).href);
  // No repository: the HEAD read fails, so there is no revision.
  assert.equal(build.builderIdentity().revision, null);
  const git = (...args) => spawnSync('git', args, { cwd: copy, encoding: 'utf8', windowsHide: true });
  assert.equal(git('init', '-q', '-b', 'main').status, 0);
  assert.equal(git('add', '-A').status, 0);
  assert.equal(git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'one').status, 0);
  const clean = build.builderIdentity();
  assert.match(clean.revision, /^[0-9a-f]{40}$/);
  fs.appendFileSync(path.join(copy, 'bin/hb.mjs'), '\n// an identity file with an uncommitted change\n');
  const dirty = build.builderIdentity();
  assert.equal(dirty.revision, null);
  assert.notEqual(dirty.fingerprint, clean.fingerprint);
});

test('a copy of hb inside another project\'s checkout reports no revision, and a read starts no more Git processes', () => {
  const project = path.join(TEST_TMP, 'host-project');
  const copy = path.join(project, 'node_modules/hornbook');
  for (const dir of ['bin', 'src', 'components/backlog/lib']) fs.cpSync(path.join(ROOT, dir), path.join(copy, dir), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(copy, 'package.json'));
  fs.writeFileSync(path.join(project, '.gitignore'), 'node_modules/\n');
  const git = (cwd, ...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, windowsHide: true }).status, 0);
  const commitAll = (cwd) => { git(cwd, 'init', '-q', '-b', 'main'); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'one'); };
  commitAll(project);
  // Each read is a new process; Git's own trace names every Git process it starts.
  const read = (name) => {
    const trace = path.join(TEST_TMP, `${name}.trace`);
    const script = `import { builderIdentity } from ${JSON.stringify(pathToFileURL(path.join(copy, 'src/identity.mjs')).href)}; console.log(JSON.stringify(builderIdentity()));`;
    const r = spawnSync(NODE, ['--input-type=module', '-e', script], { cwd: project, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: path.join(TEST_TMP, name), GIT_TRACE2: trace } });
    assert.equal(r.status, 0, r.stderr);
    return { ...JSON.parse(r.stdout), started: fs.readFileSync(trace, 'utf8').split('\n').filter((l) => /\bstart\b.*\bgit/.test(l)).length };
  };
  const nested = read('nested');
  assert.equal(nested.revision, null);
  assert.match(nested.source, /^files:/);
  commitAll(copy);
  const own = read('own');
  assert.match(own.revision, /^[0-9a-f]{40}$/);
  assert.match(own.source, /^git:/);
  assert.equal(own.started, 4, 'HEAD, two statuses and the source ids');
  assert.ok(nested.started <= own.started, `${nested.started} Git processes`);
});

test('AC 2: the usage text lists --version, and hb version keeps its JSON fields', () => {
  const usage = cliRun('--help');
  assert.equal(usage.status, 0);
  assert.match(usage.stdout, /^ {2}version, --version\b/m);
  const commands = [...usage.stdout.matchAll(/^ {2}([a-z]+)\b/gm)].map((m) => m[1]);
  assert.ok(commands.includes('version'));
  assert.ok(commands.includes('doctor'));

  const project = path.join(TEST_TMP, 'version-project');
  fs.mkdirSync(project, { recursive: true });
  const run = cliRun('version', '--project', project);
  assert.equal(run.status, 0, run.stderr);
  const json = JSON.parse(run.stdout);
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(json.builder.version, version);
  assert.match(json.builder.fingerprint, /^[0-9a-f]{64}$/);
  assert.ok(Object.hasOwn(json.builder, 'revision'));
});

test('AC 5: the Windows resolution picks the .cmd shim and quotes an absolute path through cmd.exe', () => {
  assert.equal(cliTarget(['C:\\Users\\me\\npm\\hb', 'C:\\Users\\me\\npm\\hb.cmd'], 'win32'), 'C:\\Users\\me\\npm\\hb.cmd');
  assert.equal(cliTarget(['C:\\npm\\hb.EXE', 'C:\\npm\\hb.cmd'], 'win32'), 'C:\\npm\\hb.EXE');
  assert.equal(cliTarget(['C:\\npm\\hb', 'C:\\npm\\hb.bat'], 'win32'), 'C:\\npm\\hb.bat');
  assert.equal(cliTarget(['C:\\npm\\hb'], 'win32'), 'C:\\npm\\hb');
  assert.equal(cliTarget(['/usr/local/bin/hb', '/bin/hb'], 'linux'), '/usr/local/bin/hb');
  assert.equal(cliTarget(['', '  '], 'win32'), null);

  const invocation = cliInvocation('C:\\Program Files\\nodejs\\hb.cmd', { platform: 'win32', env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } });
  assert.deepEqual(invocation, {
    file: 'C:\\Windows\\system32\\cmd.exe',
    args: ['/d', '/s', '/c', '""%HB_CLI%" version"'],
    windowsVerbatimArguments: true,
    env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe', HB_CLI: 'C:\\Program Files\\nodejs\\hb.cmd' },
  });
  assert.deepEqual(cliInvocation('/usr/local/bin/hb', { platform: 'linux' }), { file: '/usr/local/bin/hb', args: ['version'] });
});

test('DH-2556: Windows bounds the owned version job including shutdown, with no later PID cleanup', () => {
  const command = 'C:\\tools %TEMP%\\hb.cmd';
  const env = { PATH: path.win32.dirname(command) };
  let calls;
  const probe = (ended) => {
    calls = [];
    return cliIdentity(env, 300, {
      platform: 'win32', systemRoot: 'C:\\Windows', now: () => 1000,
      runCommand(file, args, options) {
        calls.push({ file, args, options });
        if (file.endsWith('where.exe')) return { ok: true, stdout: command };
        return { ok: false, stdout: '', ...ended };
      },
    });
  };
  // The helper's own exit code says that the time ran out; 1 stays a command that failed.
  assert.deepEqual(probe({ status: 1 }), { state: 'unverified', command });
  assert.deepEqual(probe({ status: 124 }), { state: 'unverified', command, timedOut: true });
  assert.deepEqual(probe({ status: null, error: Object.assign(new Error(), { code: 'ETIMEDOUT' }) }), { state: 'unverified', command, timedOut: true });
  assert.deepEqual(calls.map(c => path.win32.basename(c.file)), ['where.exe', 'powershell.exe'],
    'timeout must close the owned job instead of killing cmd alone');
  const { args, options } = calls[1];
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  assert.equal(options.timeout, 300);
  assert.equal(options.env.HB_VERSION_PROBE, '1');
  assert.equal(options.env.HB_CLI, command);
  assert.deepEqual(JSON.parse(options.input), { args: ['/d', '/s', '/c', '""%HB_CLI%" version"'], deadline: 1300 });
  const script = Buffer.from(args[3], 'base64').toString('utf16le');
  assert.match(script, /if \(\$request.deadline\)\s*\{\s*\$result = \[ReleaseJob\]::Run\(.*\$request.deadline/);
  assert.match(script, /if \(\$result -in 'timeout', 'unresolved'\) \{ exit 124 \}\s*exit 1\s*\}/);
  assert.match(script, /AssignProcessToJobObject\(guard, Process.GetCurrentProcess\(\).Handle\)/);
  assert.match(script, /0x2000[\s\S]*AssignProcessToJobObject\(job, child.process\)[\s\S]*ResumeThread\(child.thread\)/);
  assert.match(script, /if \(deadline != 0\) return Probe\(job, line, deadline, ready, limits\);/);

  // Execute the shipped decision body unchanged, substituting only the Windows operations.
  const body = script.match(/static string Probe\(.*\) \{([\s\S]*?)\n    \}/)[1];
  const { deadline } = JSON.parse(options.input);
  function exercise(wait, now = 1020) {
    const operations = [];
    const result = runInNewContext(`(() => {${body}})()`, {
      Math: { Max: Math.max }, deadline, job: 'owned', line: 'cmd', ready: null, limits: 'kill-on-close',
      Guard(limits) { operations.push(['guard', limits]); },
      Remaining(end) { return end - now; },
      Start(job, line) { operations.push(['start', job, line]); return { process: 'shell' }; },
      WaitForProbe(handle, ms, ready) { operations.push(['wait', handle, ms, ready]); now += ms; return wait; },
      ExitStatus(handle) { operations.push(['exit', handle]); return '0'; },
      TerminateJobObject(job, code) { operations.push(['terminate', job, code]); now += 5; return true; },
      Drain(job, status, ms) { operations.push(['drain', job, ms]); return status; },
    });
    return { result, operations };
  }
  const launched = [['guard', 'kill-on-close'], ['start', 'owned', 'cmd'], ['wait', 'shell', 30, null]];
  assert.deepEqual(exercise(258), { result: 'timeout', operations: [...launched, ['terminate', 'owned', 1], ['drain', 'owned', 245]] });
  assert.deepEqual(exercise(0), { result: '0', operations: [...launched, ['exit', 'shell']] });
  assert.deepEqual(exercise(0xffffffff), { result: 'unknown', operations: launched });
  assert.deepEqual(exercise(258, deadline), { result: 'timeout', operations: [['guard', 'kill-on-close']] });
});

test('DH-2556: a cold Windows version worker reads the source tree once and returns the full identity', () => {
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'cold-'));
  const trace = `
    import fs from 'node:fs';
    import path from 'node:path';
    const src = path.resolve(process.argv[1], '../../src');
    for (const method of ['readdirSync', 'statSync']) {
      const original = fs[method];
      fs[method] = function (file, ...args) {
        if (file === src && method === 'readdirSync') console.error('walk-src');
        if (file === path.join(src, 'identity.mjs') && method === 'statSync') console.error('stamp-file');
        return original(file, ...args);
      };
    }
  `;
  for (const activeHarness of [null, 'hornbook-0.0.1']) {
    if (activeHarness) {
      fs.mkdirSync(path.join(cwd, '.hornbook'));
      fs.writeFileSync(path.join(cwd, '.hornbook/active.json'), JSON.stringify({ release: activeHarness }));
    }
    const run = spawnSync(NODE, ['--import', 'data:text/javascript,' + encodeURIComponent(trace), CLI, 'version'], {
      cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: path.join(TEST_TMP, 'probe-home'), HB_VERSION_PROBE: '1' },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), { builder: builderIdentity(), activeHarness });
    assert.deepEqual(run.stderr.match(/walk-src|stamp-file/g), ['walk-src']);
  }
});

test('DH-2603: Windows reports absent when the absolute resolver cannot launch', () => {
  const env = { PATH: 'D:\\tools' };
  const calls = [];
  const result = cliIdentity(env, 300, {
    platform: 'win32', systemRoot: 'D:\\ProbeOS',
    runCommand(file, args, options) {
      calls.push({ file, args, options });
      const error = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
      return { ok: false, status: null, stdout: '', stderr: '', error };
    },
  });
  assert.deepEqual(result, { state: 'absent' });
  assert.deepEqual(calls, [
    { file: 'D:\\ProbeOS\\System32\\where.exe', args: ['$PATH:hb'], options: { allowFail: true, env } },
  ]);
});
