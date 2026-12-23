// DH-1126: an hb started by path from a builder folder that is not the hb first on the PATH is that project's own
// clone; npm's link to this builder on the PATH stays shared; a project that pins hb in package.json is still warned;
// and the guide has the per-project clone route.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cliIdentity, cliInvocation, cliTarget, hbOrigin, originLine } from '../src/doctor.mjs';
import { builderIdentity, builderRoot } from '../src/build.mjs';
import { sha256 } from '../src/util.mjs';
import { noHbPath, nodeByPath } from './path-tools.mjs';
import { TEST_TMP } from './temp-root.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const CLI = path.join(REPO, 'bin/hb.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-1126-${name}-`));

// What npm install -g "<builder folder>" leaves on Windows: npm's own hb.cmd (cmd-shim) beside a junction to the builder.
const NPM_CMD = String.raw`@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\hornbook\bin\hb.mjs" %*
`.replace(/\r?\n/g, '\r\n');
function npmWindowsInstall(dir) {
  fs.mkdirSync(path.join(dir, 'node_modules'));
  fs.symlinkSync(REPO, path.join(dir, 'node_modules', 'hornbook'), 'junction');
  const shim = path.join(dir, 'hb.cmd');
  fs.writeFileSync(shim, NPM_CMD);
  return shim;
}
// A computer so busy that every program started runs out of time.
const outOfTime = () => ({ ok: false, status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }) });

test('Windows tools PATH keeps Git in place and fake commands in scratch', () => {
  const git = tmp('Git bin');
  const system = tmp('system');
  const scratch = tmp('tools');
  fs.writeFileSync(path.join(git, 'git.exe'), '');
  fs.writeFileSync(path.join(system, 'where.exe'), '');
  fs.writeFileSync(path.join(system, 'hb.cmd'), '');
  const options = { windows: true, search: [system, git] };
  assert.equal(noHbPath(scratch, options), scratch + ';' + git);
  assert.deepEqual(fs.readdirSync(scratch), ['where.exe']);
  fs.writeFileSync(path.join(scratch, 'hb.cmd'), '');
  assert.deepEqual(fs.readdirSync(git), ['git.exe']);
  const onlyGit = tmp('only-git');
  assert.equal(noHbPath(onlyGit, { ...options, resolver: false }), onlyGit + ';' + git);
  assert.deepEqual(fs.readdirSync(onlyGit), []);
  for (const name of ['HB.cmd', 'Claude.EXE', 'codex.bat', 'pi.ps1']) {
    const file = path.join(git, name);
    fs.writeFileSync(file, '');
    assert.throws(() => noHbPath(onlyGit, options), /exposes/);
    fs.unlinkSync(file);
  }
});

function shimInvocation(env, native = process.env) {
  const child = { ...env };
  for (const key of Object.keys(child)) {
    if (key.toUpperCase() === 'COMSPEC') delete child[key];
  }
  const command = native.ComSpec ?? path.win32.join(native.SystemRoot, 'System32', 'cmd.exe');
  assert.ok(path.win32.isAbsolute(command));
  return { command, env: { ...child, COMSPEC: command } };
}

test('npm shim uses the absolute interpreter with uppercase COMSPEC and isolated PATH', () => {
  const cmd = 'C:\\Windows\\System32\\cmd.exe';
  const invocation = shimInvocation({ PATH: 'tools;git', ComSpec: cmd }, { ComSpec: cmd });
  assert.deepEqual(invocation.env, { PATH: 'tools;git', COMSPEC: cmd });
  assert.equal(invocation.command, cmd);
  assert.equal(shimInvocation(invocation.env, { SystemRoot: 'C:\\Windows' }).command, cmd);
});

test("--version through npm's link to this builder, first on the PATH, stays shared with the central choice", () => {
  const dir = tmp('link');
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const env = { ...process.env, HB_HOME: path.join(dir, '.home'), PATH: [bin, noHbPath(path.join(dir, 'tools'))].join(path.delimiter) };
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project, windowsHide: true });
  const init = spawnSync(process.execPath, [CLI, 'init', '--local-remote', '--project', project], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(init.status, 0, init.stderr);
  let version;
  if (process.platform === 'win32') {
    const shim = npmWindowsInstall(bin);
    // npm's hb.cmd takes node from the PATH.
    env.PATH += path.delimiter + path.dirname(process.execPath);
    const invocation = shimInvocation(env);
    version = spawnSync(invocation.command, ['/d', '/s', '/c', `""${shim}" --version --project "${project}""`], { encoding: 'utf8', env: invocation.env, windowsHide: true, windowsVerbatimArguments: true });
  } else {
    fs.symlinkSync(CLI, path.join(bin, 'hb'));
    fs.symlinkSync(process.execPath, path.join(bin, 'node'));
    version = spawnSync(path.join(bin, 'hb'), ['--version', '--project', project], { encoding: 'utf8', env, windowsHide: true });
  }
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stderr, / \(shared: the hb on the PATH\); this project chose the central hb\n$/);
  // On POSIX this PATH has hb and node, with no external resolver such as which.
  const directEnv = process.platform === 'win32' ? env : { ...env, PATH: bin };
  const direct = spawnSync(process.execPath, [CLI, '--version', '--project', project], { encoding: 'utf8', env: directEnv, windowsHide: true });
  assert.equal(direct.status, 0, direct.stderr);
  assert.match(direct.stderr, / \(shared: the hb on the PATH\); this project chose the central hb\n$/);
});

test("npm's link to this builder is recognised without a start, and any other hb is still asked once", {
  skip: process.platform === 'win32' && 'POSIX PATH lookup',
}, () => {
  const dir = tmp('npm-link');
  const probe = (name, write) => {
    const bin = path.join(dir, name);
    fs.mkdirSync(bin);
    write(path.join(bin, 'hb'));
    const starts = [];
    const cli = cliIdentity({ PATH: bin }, 5000, { platform: 'linux', runCommand(file, args, options) { starts.push([file, args, options.timeout, options.env.HB_VERSION_PROBE]); return outOfTime(); } });
    return { cli, starts, command: `${bin}/hb` };
  };
  const link = probe('link', (hb) => fs.symlinkSync(CLI, hb));
  assert.deepEqual([link.cli.state, link.starts.length], ['same', 0]);
  const copy = path.join(dir, 'hb.mjs');
  fs.copyFileSync(CLI, copy);
  fs.chmodSync(copy, 0o755);
  const others = {
    copy: (hb) => fs.symlinkSync(copy, hb),
    wrapper: (hb) => fs.writeFileSync(hb, `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n`, { mode: 0o755 }),
  };
  for (const [name, write] of Object.entries(others)) {
    const { cli, starts, command } = probe(name, write);
    assert.deepEqual(cli, { state: 'unverified', command, timedOut: true }, name);
    assert.deepEqual(starts, [[command, ['version'], 5000, '1']], name);
  }
});

test("npm's hb.cmd for this builder is recognised without a start, and an hb.cmd that starts anything else is asked", () => {
  const dir = tmp('npm-cmd');
  const shim = npmWindowsInstall(dir);
  const probe = (text) => {
    fs.writeFileSync(shim, text);
    let starts = 0;
    const cli = cliIdentity({ PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' }, 5000, {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      runCommand(file) {
        if (file.endsWith('where.exe')) return { ok: true, stdout: shim };
        starts++;
        return outOfTime();
      },
    });
    return [cli.state, starts];
  };
  assert.deepEqual(probe(NPM_CMD), ['same', 0]);
  const other = {
    'another file': NPM_CMD.replace('bin\\hb.mjs', 'bin\\other.mjs'),
    'another package': NPM_CMD.replace('node_modules\\hornbook', 'node_modules\\other'),
    'an added option': NPM_CMD.replace('hb.mjs" %*', 'hb.mjs" --project C:\\x %*'),
    'an added setting': NPM_CMD.replace('SETLOCAL', 'SETLOCAL\r\nSET NODE_OPTIONS=--require x'),
    'a second command': `${NPM_CMD}hb-other\r\n`,
  };
  for (const [name, text] of Object.entries(other)) {
    assert.notEqual(text, NPM_CMD, name);
    assert.deepEqual(probe(text), ['unverified', 1], name);
  }
  // npm's own text, but its node_modules/hornbook is another copy.
  fs.unlinkSync(path.join(dir, 'node_modules', 'hornbook'));
  fs.mkdirSync(path.join(dir, 'node_modules', 'hornbook', 'bin'), { recursive: true });
  fs.copyFileSync(CLI, path.join(dir, 'node_modules', 'hornbook', 'bin', 'hb.mjs'));
  assert.deepEqual(probe(NPM_CMD), ['unverified', 1]);
});

test('a by-path version call on Windows ignores a shim in the working directory and accepts the entry point case', {
  skip: process.platform !== 'win32' && 'requires Windows command resolution',
}, () => {
  const project = tmp('cwd');
  const marker = path.join(project, 'shim-ran');
  fs.writeFileSync(path.join(project, 'hb.cmd'), '@echo ran>shim-ran\r\n');
  const env = { ...process.env, HB_HOME: path.join(project, '.home'), PATH: noHbPath(path.join(project, 'tools')) };
  // Node requires the lowercase .mjs extension even on a case-insensitive volume.
  const alternate = path.join(path.dirname(CLI), 'HB.mjs');
  for (const entry of fs.existsSync(alternate) ? [CLI, alternate] : [CLI]) {
    const result = spawnSync(process.execPath, [entry, '--version', '--project', project], { cwd: project, encoding: 'utf8', env, windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!fs.existsSync(marker), 'the shim outside PATH ran');
    assert.match(result.stderr, / \(this project's own clone, run by path\)\n$/);
  }
});

test('the Windows PATH probe does not let a shim find node in the working directory', {
  skip: process.platform !== 'win32' && 'requires Windows command resolution',
}, () => {
  const project = tmp('shim-cwd');
  const bin = path.join(project, 'tools');
  const tools = noHbPath(bin);
  fs.writeFileSync(path.join(bin, 'hb.cmd'), '@echo off\r\nnode "%~dp0node_modules\\hornbook\\bin\\hb.mjs" %*\r\n');
  fs.writeFileSync(path.join(project, 'node.cmd'), '@echo ran>node-ran\r\n');
  const env = { ...process.env, HB_HOME: path.join(project, '.home'), PATH: tools, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  delete env.NoDefaultCurrentDirectoryInExePath;
  const result = spawnSync(process.execPath, [CLI, '--version', '--project', project], { cwd: project, encoding: 'utf8', env, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!fs.existsSync(path.join(project, 'node-ran')), 'the node outside PATH ran');
  // On a busy computer the shim may also run out of time; both lines say the clone was run by path.
  assert.match(result.stderr, / \((this project's own clone, run by path|run by path; the hb on the PATH did not answer in time)\)\n$/);
});

test('the Windows probe passes the working-directory lookup restriction to the shim process', () => {
  const env = { PATH: 'C:\\tools' };
  const shim = 'C:\\tools\\hb.cmd';
  const calls = [];
  const cli = cliIdentity(env, 5000, {
    platform: 'win32',
    systemRoot: 'C:\\Windows',
    runCommand(file, args, options) {
      calls.push({ file, args, env: options.env, input: options.input });
      if (file.endsWith('where.exe')) return { ok: true, stdout: shim };
      return { ok: true, stdout: JSON.stringify({ builder: { version: '0.0.1', fingerprint: 'other' } }) };
    },
  });
  assert.deepEqual(calls.map(c => c.file), [
    'C:\\Windows\\System32\\where.exe',
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ]);
  assert.deepEqual(calls[0].args, ['$PATH:hb']);
  assert.equal(calls[1].env.ComSpec, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(JSON.parse(calls[1].input).args, ['/d', '/s', '/c', '""%HB_CLI%" version"']);
  assert.equal(calls[1].env.HB_CLI, shim);
  assert.equal(calls[1].env.NoDefaultCurrentDirectoryInExePath, '1');
  assert.equal(calls[1].env.PATH, env.PATH);
  assert.equal(cli.state, 'different');
});

test('the Windows invocation keeps the command out of the cmd.exe string, so a % in a PATH folder cannot expand', () => {
  const command = 'C:\\%TEMP%\\tools\\hb.cmd';
  const invocation = cliInvocation(command, { platform: 'win32', env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' } });
  assert.equal(invocation.env.HB_CLI, command);
  assert.deepEqual(invocation.args, ['/d', '/s', '/c', '""%HB_CLI%" version"']);
  assert.ok(!invocation.args.some((arg) => arg.includes(command)), 'the command is not in the cmd.exe string');
});

test('Windows picks the first executable in where order, a .com too when PATHEXT searches it', () => {
  const pathext = '.COM;.EXE;.BAT;.CMD';
  assert.equal(cliTarget(['C:\\one\\hb.com', 'C:\\two\\hb.cmd'], 'win32', pathext), 'C:\\one\\hb.com');
});

test('the PATH lookup keeps .. for the filesystem to resolve, as the shell does', {
  skip: process.platform === 'win32' && 'POSIX PATH lookup',
}, () => {
  const dir = tmp('dots');
  const deep = path.join(dir, 'deep');
  fs.mkdirSync(path.join(deep, 'actual'), { recursive: true });
  fs.symlinkSync(path.join(deep, 'actual'), path.join(dir, 'link'));
  // The entry is dir/deep through the link, so its kernel resolution is dir/deep/../hb = dir/deep/hb.
  const entry = `${path.join(dir, 'link')}${path.sep}..`;
  const runCommand = () => ({ ok: true, stdout: JSON.stringify({ builder: { version: '0.0.1', fingerprint: 'other' } }) });
  const probe = () => cliIdentity({ PATH: entry }, 5000, { platform: 'linux', runCommand });
  const executable = (file) => { fs.writeFileSync(file, '#!/bin/sh\n'); fs.chmodSync(file, 0o755); };
  // A valid executable where the entry resolves to is found, not missed where collapsing .. lexically would look.
  executable(path.join(deep, 'hb'));
  assert.equal(probe().state, 'different');
  fs.rmSync(path.join(deep, 'hb'));
  // An executable only where the entry does not resolve to is not the hb on the PATH.
  executable(path.join(dir, 'hb'));
  assert.equal(probe().state, 'absent');
});

test('a probe whose temporary output cannot be written is unverified, never fatal', {
  skip: process.platform === 'win32' && 'POSIX PATH lookup',
}, () => {
  const dir = tmp('probe-tmp');
  const file = path.join(dir, 'hb');
  fs.writeFileSync(file, '#!/bin/sh\n');
  fs.chmodSync(file, 0o755);
  const cli = cliIdentity({ PATH: dir }, 5000, {
    platform: 'linux',
    runCommand() { throw Object.assign(new Error("ENOTDIR: not a directory, open '/dev/null/out'"), { code: 'ENOTDIR' }); },
  });
  assert.equal(cli.state, 'unverified');
  assert.equal(cli.command, file);
});

test('the PATH hb is this builder only when its source matches, not only its code', () => {
  const mine = builderIdentity();
  const probe = (builder) => cliIdentity({ PATH: 'C:\\tools', PATHEXT: '.COM;.EXE;.BAT;.CMD' }, 5000, {
    platform: 'win32',
    systemRoot: 'C:\\Windows',
    runCommand: (file) => (file.endsWith('where.exe') ? { ok: true, stdout: 'C:\\tools\\hb.cmd' } : { ok: true, stdout: JSON.stringify({ builder }) }),
  });
  assert.equal(probe(mine).state, 'same');
  assert.equal(probe({ ...mine, sourceContent: 'f'.repeat(64) }).state, 'different');
  // A builder older than sourceContent: only its code fingerprint can be compared.
  const { sourceContent, ...legacy } = mine;
  assert.equal(probe(legacy).state, 'same');
});

test('the entry point spelled in another case is this builder on a case-insensitive volume', () => {
  const project = tmp('case');
  const alternate = path.join(builderRoot, 'bin', 'HB.mjs');
  const at = (platform) => hbOrigin(project, alternate, { cli: () => ({ state: 'absent' }), platform });
  assert.equal(at('darwin').kind, 'path');
  assert.equal(at('linux').kind, 'shared');
});

test('the origin rule: only a start as this builder\'s bin/hb.mjs reads the PATH, and only the same builder there is shared', () => {
  const project = tmp('rule');
  const by = (state) => hbOrigin(project, path.join(builderRoot, 'bin', 'hb.mjs'), { cli: () => ({ state }) });
  for (const state of ['absent', 'different', 'unverified']) assert.equal(by(state).kind, 'path', state);
  assert.equal(by('same').kind, 'shared');
  assert.equal(originLine(by('absent')), `hb from ${builderRoot} (this project's own clone, run by path)`);
  // A link or shim outside the builder keeps today's report and starts nothing.
  const link = hbOrigin(project, path.join(project, 'bin', 'hb'), { cli: () => { throw new Error('the PATH was read'); } });
  assert.equal(link.kind, 'shared');
});

test('an hb on the PATH that ran out of time is named as such, not taken for proof of a clone of the project', () => {
  const project = tmp('late');
  const by = (cli) => hbOrigin(project, path.join(builderRoot, 'bin', 'hb.mjs'), { cli: () => cli });
  const late = by({ state: 'unverified', command: '/elsewhere/hb', timedOut: true });
  assert.equal(late.kind, 'path');
  assert.equal(originLine(late), `hb from ${builderRoot} (run by path; the hb on the PATH did not answer in time)`);
  for (const state of ['absent', 'different', 'unverified']) {
    assert.equal(originLine(by({ state })), `hb from ${builderRoot} (this project's own clone, run by path)`, state);
  }
});

test('a project that pins hb in package.json warns an hb run by path to run its own', () => {
  const project = tmp('pinned');
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ devDependencies: { hornbook: 'file:../hornbook' } }));
  const origin = hbOrigin(project, path.join(builderRoot, 'bin', 'hb.mjs'), { cli: () => ({ state: 'absent' }) });
  assert.ok(origin.warning?.startsWith('this project keeps its own hb (package.json: hornbook file:../hornbook)'), origin.warning);
  assert.ok(origin.warning.includes(builderRoot), 'it names the hb that ran');
  assert.ok(origin.warning.includes('npx hb <command>'), origin.warning);
});

test('a by-path clone older than the release builder is refused with the tag-based update in that clone, and writes nothing', () => {
  const dir = tmp('activate');
  const project = path.join(dir, 'project');
  const releaseDir = path.join(project, '.harness/releases/x-2.0.0');
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(releaseDir, 'release.json'), JSON.stringify({ id: 'x-2.0.0', content: sha256(''), builder: { version: '99.0.0', fingerprint: 'c'.repeat(64) } }));
  // The refused attempt must leave the activation records exactly as it found them (DH-1126 AC 4).
  const activationState = () => Object.fromEntries(['active.json', 'pending.json'].map((file) => {
    const at = path.join(project, '.harness', file);
    return [file, fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : null];
  }));
  const before = activationState();
  const env = { ...process.env, HB_HOME: path.join(dir, '.home'), PATH: noHbPath(path.join(dir, 'tools')) };
  const run = spawnSync(nodeByPath(dir), [CLI, 'activate', 'x-2.0.0', '--project', project], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /which is newer than this hb/);
  // The running clone updates itself: fetch its tags, move to the builder's tag or a newer one, then check its own version.
  assert.match(run.stderr, /git -C .* fetch --tags/);
  assert.match(run.stderr, /checkout .*99\.0\.0.*or a newer version tag/);
  assert.match(run.stderr, /node .*bin[\\/]hb\.mjs.*--version/);
  assert.doesNotMatch(run.stderr, /npm install -g/);
  assert.doesNotMatch(run.stderr, /git -C \S+ pull/);
  assert.deepEqual(activationState(), before);
});

test('the guide has a section on a clone of hb for one project, and its index links it', () => {
  const text = fs.readFileSync(path.join(REPO, 'docs/guide/getting-started.md'), 'utf8');
  const start = text.search(/^### A clone of hb for one project$/m);
  assert.ok(start >= 0, 'no section "A clone of hb for one project" in docs/guide/getting-started.md');
  const rest = text.slice(text.indexOf('\n', start));
  const end = rest.search(/^#{2,3} /m);
  const section = end < 0 ? rest : rest.slice(0, end);
  for (const needed of ['git clone --branch <version tag>', 'node <folder>/bin/hb.mjs', 'alias hb=', 'function hb', 'git -C "<folder>" fetch --tags', 'git -C "<folder>" checkout <newer tag>', 'node "<folder>/bin/hb.mjs" --version']) {
    assert.ok(section.includes(needed), `the section names ${needed}`);
  }
  assert.match(section, /The example tag `0\.12\.262` predates by-path reporting/);
  assert.ok(fs.readFileSync(path.join(REPO, 'docs/guide.md'), 'utf8').includes('(guide/getting-started.md#a-clone-of-hb-for-one-project)'), 'docs/guide.md links the section');
});
