import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { madeHere } from './test-root.mjs';
import { OFFLINE_COMPONENTS } from './offline-components.mjs';
import { buildRelease } from '../src/build.mjs';
import { setComponent } from '../src/edit.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const GUARD = path.join(repoRoot, 'components/hb-shell-guard/hooks/guard.mjs');
const WINDOWS = process.platform === 'win32';
// The system temporary folder of this file has no space, unlike TEST_TMP: an unquoted path with a space is two paths, and
// the cases below would be refused for that and no longer for the rule they name.
const plainTmp = fs.mkdtempSync(path.join(process.env.HB_TEST_TMP, madeHere('shell-guard-tmp-')));
for (const key of ['TMPDIR', 'TMP', 'TEMP']) process.env[key] = plainTmp;
process.on('exit', () => removeFolder(plainTmp));
const realTmp = fs.realpathSync.native(os.tmpdir());
const END = 'If the person asked for this exact command, they run it in their own shell.';
const PROCESS = /pid you got when you started it/;
const GIT = /git branch -d/;
const DELETE = /Remove the exact files you created one at a time/;

let scratch;
let target;
let link;
let insideLink;

// Windows needs rmdir for a junction, POSIX needs unlink; either removes only the link.
const removeLink = (p) => {
  try {
    fs.unlinkSync(p);
  } catch {
    try {
      fs.rmdirSync(p);
    } catch {}
  }
};

// One scratch folder and one junction for the location cases, made once and removed at the end.
before(() => {
  scratch = fs.mkdtempSync(path.join(realTmp, 'hb-guard-'));
  fs.mkdirSync(path.join(scratch, 'sub'));
  fs.mkdirSync(path.join(scratch, 'my sub'));
  target = fs.mkdtempSync(path.join(TEST_TMP, 'guard-target-')); // outside the system temporary folder
  link = path.join(realTmp, `hb-guard-link-${process.pid}`);
  removeLink(link);
  fs.symlinkSync(target, link, 'junction');
  insideLink = path.join(scratch, 'link');
  fs.symlinkSync(target, insideLink, 'junction');
});
after(() => {
  removeLink(insideLink); // each link goes before anything under it
  removeLink(link);
  if (target) removeFolder(target);
  if (scratch) removeFolder(scratch);
});

const hook = (command, guard = GUARD) => spawnSync(process.execPath, [guard], {
  input: JSON.stringify({ tool_input: { command } }),
  encoding: 'utf8',
  windowsHide: true,
});

function denied(command, reason) {
  const out = hook(command);
  assert.equal(out.status, 0, command);
  assert.match(out.stdout, /"permissionDecision":"deny"/, command);
  assert.ok(out.stdout.includes(END), command);
  if (reason) assert.match(out.stdout, reason, command);
}

function allowed(command) {
  const out = hook(command);
  assert.equal(out.status, 0, command);
  assert.equal(out.stdout, '', command);
}

test('refuses ending processes by name or pattern and names the safer call', () => {
  for (const command of [
    'pkill node',
    'killall node',
    'taskkill /F /IM node.exe',
    'TASKKILL /f /fi "PID eq 1"',
    'taskkill.exe -IM node.exe',
    'Stop-Process -Name node',
    'stop-process.exe -name node',
  ]) denied(command, PROCESS);
  // The whole text is searched, so a quoted mention is refused too.
  denied('echo "pkill node"', PROCESS);
  denied('rg "pkill"', PROCESS);
});

test('refuses git state changes and names the safer calls', () => {
  for (const command of [
    'git worktree prune',
    'git push --force',
    'git push --force-with-lease',
    'git push --force-if-includes',
    'git push -fu origin main',
    'git push --mirror',
    'git push --delete origin topic',
    'git push -d origin topic',
    'git push origin +main',
    'git push origin :topic',
    'git -C dir push --force',
    'git branch -D topic',
    'git branch --delete --force topic',
    'git branch -df topic',
  ]) denied(command, GIT);
});

test('refuses recursive deletes that fail the location rule', () => {
  for (const command of [
    `rm -rf ${path.join(realTmp, 'victim')}`,
    `rm -rf "${path.join(realTmp, 'my victim')}"`,
    `rm -rf ${path.join(scratch, 'my sub')}`, // without quotes this also names the folder `sub`
    `rm -rf ${realTmp}`,
    'rm -rf folder',
    `rm -rf ${realTmp}${path.sep}hb-*`,
    'rm -rf $HOME/victim',
    `rm -rf ${realTmp}${path.sep}$victim`,
    'rm -rf',
    `rm -rf ${realTmp}${path.sep}hb-x${path.sep}.${path.sep}victim`,
    `rm -rf ${realTmp}${path.sep}hb-x${path.sep}..${path.sep}victim`,
    `rm -rf ${link}${path.sep}..${path.sep}victim`,
    `rm -rf ${link}${path.sep}victim`,
    `rm -rf ${link}`,
    `rm -rf ${insideLink}${path.sep}..${path.sep}victim`,
    `rm -rf ${insideLink}${path.sep}victim`, // a deep path through a junction inside an hb- folder
    `rd /s /q ${path.join(realTmp, 'victim')}`,
    `del /s ${path.join(realTmp, 'victim')}`,
    `rm -rv ${path.join(realTmp, 'victim')}`,
    `rm -rd ${path.join(realTmp, 'victim')}`,
    `rm -rdf ${path.join(realTmp, 'victim')}`,
    `rm -Rdf ${path.join(realTmp, 'victim')}`,
    `rm -vrd ${path.join(realTmp, 'victim')}`,
    `Remove-Item -Recurse -Force 'C:\\Windows'`,
    `Remove-Item -Rec 'C:\\Windows'`,
    `rmdir -R ${path.join(realTmp, 'victim')}`,
    `rm -rf "${realTmp}${path.sep}hb-safe; ${path.sep}..${path.sep}..${path.sep}victim"`,
    `rm -rf '${realTmp}${path.sep}hb-safe;${path.sep}..${path.sep}victim'`,
    'rm -rf "/tmp/hb-safe; /../../victim"',
    "rm -rf '/tmp/hb-safe;/../victim'",
  ]) denied(command, DELETE);
});

test('allows the safer forms and every other command', () => {
  for (const command of [
    'taskkill /PID 1234 /T /F',
    'Stop-Process -Id 1234',
    'stop-process -Id:12 -Force',
    'git worktree add ../side',
    'git worktree add prune',
    'git worktree remove ../side',
    'git push origin main',
    'git push -u origin main',
    'git branch -d topic',
    'git status',
    'kill 1234',
    'spps 1',
    'git clean -fd',
    'git reset --hard',
    'rm file.txt',
    'rm -f file.txt',
    'rm -d file.txt', // --dir alone is not recursive
    'Remove-Item file.txt',
    'Remove-Item -Force file.txt',
    'del file.txt',
    'del /q file.txt',
    'rd tempfile',
    'echo hello',
    `rm -rf ${scratch}`,
    `rm -rf "${scratch}"`,
    `rm -rf ${path.join(scratch, 'sub')}`,
    `rm -rf "${path.join(scratch, 'my sub')}"`,
  ]) allowed(command);
});

test('sees chained, wrapped, quoted and RTK-prefixed commands', () => {
  denied('git status && pkill node', PROCESS);
  denied('powershell -Command "Stop-Process -Name node"', PROCESS);
  denied('rtk pkill node', PROCESS);
  denied('rtk powershell -Command "Stop-Process -Name node"', PROCESS);
  denied('rtk git push --force', GIT);
  denied('git status; rm -rf /victim', DELETE);
});

test('fails open on input that is not JSON or has no command', () => {
  for (const input of ['not json', '[]', 'null', JSON.stringify({ tool_input: {} }), JSON.stringify({ tool_input: { command: 42 } })]) {
    const out = spawnSync(process.execPath, [GUARD], { input, encoding: 'utf8', windowsHide: true });
    assert.equal(out.status, 0, input);
    assert.equal(out.stdout, '', input);
  }
});

test('imports only Node built-ins and starts no program', () => {
  const source = fs.readFileSync(GUARD, 'utf8');
  for (const [, specifier] of source.matchAll(/from '([^']+)'/g)) assert.match(specifier, /^node:/);
  assert.doesNotMatch(source, /child_process|\bspawn\b/);
});

function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'guard-build-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'guard-fixture',
    version: '1.0.0',
    agents: ['claude'],
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(repoRoot, 'components/policy') } },
      'shell-guard': { kind: 'plugin', source: { type: 'local', path: path.join(repoRoot, 'components/hb-shell-guard') } },
    },
  });
  return dir;
}

test('a build carries the Bash hook and its guard denies a refused command', async () => {
  const { dir } = await buildRelease(project());
  const built = path.join(dir, 'claude/hb-shell-guard');
  const hooks = readJson(path.join(built, 'hooks/hooks.json'));
  assert.equal(hooks.hooks.PreToolUse.length, 1);
  assert.equal(hooks.hooks.PreToolUse[0].matcher, 'Bash');
  const [entry] = hooks.hooks.PreToolUse[0].hooks;
  assert.equal(entry.command, 'node');
  assert.deepEqual(entry.args, ['${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs']);
  assert.equal(readJson(path.join(dir, 'release.json')).components['shell-guard'].enabled, true);
  const out = hook('pkill node', path.join(built, 'hooks/guard.mjs'));
  assert.match(out.stdout, /"permissionDecision":"deny"/);
  assert.ok(out.stdout.includes(END));
});

test('disabling shell-guard removes it from the next build', async () => {
  const dir = project();
  await buildRelease(dir);
  setComponent(dir, 'shell-guard', { enabled: false });
  const { dir: next } = await buildRelease(dir, { bump: 'patch' });
  assert.equal(fs.existsSync(path.join(next, 'claude/hb-shell-guard')), false);
  assert.equal(readJson(path.join(next, 'release.json')).components['shell-guard'].enabled, false);
});

test('the default profile ships shell-guard disabled, and an explicit enable builds it', async () => {
  const shipped = readJson(path.join(repoRoot, 'profiles/default/hornbook.json')).components['shell-guard'];
  assert.equal(shipped.kind, 'plugin');
  assert.deepEqual(shipped.source, { type: 'local', path: '../../components/hb-shell-guard' });
  assert.equal(shipped.enabled, false);
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'guard-default-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'guard-default',
    version: '1.0.0',
    extends: 'hb:default',
    agents: ['claude'],
    // Every other profile component is left out so the fixture builds offline; shell-guard stays inherited.
    components: {
      ...OFFLINE_COMPONENTS, core: null,
      'read-guard': null, backlog: null, delivery: null, workflows: null,
    },
  });
  const { dir: first } = await buildRelease(dir);
  assert.equal(fs.existsSync(path.join(first, 'claude/hb-shell-guard')), false);
  assert.equal(readJson(path.join(first, 'release.json')).components['shell-guard'].enabled, false);
  setComponent(dir, 'shell-guard', { enabled: true });
  const { dir: second } = await buildRelease(dir, { bump: 'patch' });
  const built = path.join(second, 'claude/hb-shell-guard');
  assert.equal(fs.existsSync(path.join(built, 'hooks/hooks.json')), true);
  assert.equal(readJson(path.join(second, 'release.json')).components['shell-guard'].enabled, true);
  const hooks = readJson(path.join(built, 'hooks/hooks.json'));
  assert.equal(hooks.hooks.PreToolUse.length, 1);
  assert.equal(hooks.hooks.PreToolUse[0].matcher, 'Bash');
  const [entry] = hooks.hooks.PreToolUse[0].hooks;
  assert.equal(entry.command, 'node');
  assert.deepEqual(entry.args, ['${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs']);
});

test('a Git Bash drive path inside an hb- folder is allowed, while another leading slash is refused', { skip: !WINDOWS }, () => {
  const gitBash = `/${realTmp[0].toLowerCase()}${realTmp.slice(2).replace(/\\/g, '/')}`;
  allowed(`rm -rf ${gitBash}/${path.basename(scratch)}`);
  denied(`rm -rf /tmp/${path.basename(scratch)}`, DELETE);
});
