// DH-2418: hb doctor names the projects behind the stale Archon worktree entries in a person's own Git settings and
// prints one command, for POSIX shells or PowerShell, that backs the file up and removes exactly those entries. hb itself
// never writes the file. Real Git config files under the test temporary folder; the POSIX command runs with sh.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { personalFiles, staleSafeDirectories, valuesOf } from '../src/archon-gitconfig.mjs';
import { gitConfigWarnings } from '../src/doctor.mjs';

const ROOT_TMP = fs.mkdtempSync(path.join(TEST_TMP, 'gitconfig-cleanup-'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const slash = (p) => p.replaceAll('\\', '/');
const git = (env, ...args) => execFileSync('git', args, { cwd: ROOT_TMP, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

// A personal .gitconfig with stale and live entries of two projects, a stale value written twice, a stale path that is
// not an Archon worktree entry, and another setting. The stale values hold a space, a single quote, a `$` and a backtick.
let cases = 0;
function fixture() {
  const dir = path.join(ROOT_TMP, `case-${cases++}`);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(dir, 'xdg') };
  delete env.GIT_CONFIG_GLOBAL;
  const wt = (project, name) => `${slash(dir)}/workspaces/${project}/worktrees/hb/${name}`;
  const live = [wt('acme/app', 'live'), wt('Acme/Web', 'live')];
  for (const v of live) fs.mkdirSync(v, { recursive: true });
  const stale = { quote: wt('acme/app', "it's here"), dollar: wt('acme/app', '$HOME`id`'), web: wt('Acme/Web', 'gone') };
  const other = `${slash(dir)}/elsewhere/gone`;
  const gitconfig = path.join(home, '.gitconfig');
  fs.writeFileSync(gitconfig, '[user]\n\tname = Someone\n');
  for (const v of [stale.quote, live[0], stale.dollar, stale.quote, stale.web, live[1], other]) git(env, 'config', '--file', gitconfig, '--add', 'safe.directory', v);
  return { dir, home, env, gitconfig, origin: slash(gitconfig), live, stale, other };
}
const rowsOf = (c) => staleSafeDirectories(personalFiles(c.env));
const commandOf = (line) => line.slice(line.indexOf('run: ') + 'run: '.length);

describe('the doctor warning for stale entries in a personal file', () => {
  test('names each project with its stale count, sorted by name, and leaves live entries out', () => {
    const c = fixture();
    const [line, ...more] = gitConfigWarnings(rowsOf(c), 'linux');
    assert.equal(more.length, 0);
    assert.ok(line.startsWith(`4 stale Archon worktree entries in ${c.origin} (Acme/Web: 1, acme/app: 3); hb never edits this file; `), line);
    assert.match(line, /; to back it up and remove just those, run: /);
  });

  test('the POSIX command backs the file up, then removes exactly the stale entries and keeps everything else', () => {
    const c = fixture();
    const before = fs.readFileSync(c.gitconfig);
    const [line] = gitConfigWarnings(rowsOf(c), 'linux');
    assert.match(line, /run: /);
    execFileSync('sh', ['-c', commandOf(line)], { cwd: c.dir, env: c.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    assert.deepEqual(valuesOf(c.gitconfig, { includes: false }).map((e) => e.value), [...c.live, c.other]);
    assert.equal(git(c.env, 'config', '--file', c.gitconfig, 'user.name'), 'Someone');
    const backups = fs.readdirSync(c.home).filter((f) => f !== '.gitconfig');
    assert.equal(backups.length, 1, String(backups));
    assert.ok(backups[0].startsWith('.gitconfig'), backups[0]);
    assert.deepEqual(fs.readFileSync(path.join(c.home, backups[0])), before);
    assert.deepEqual(rowsOf(c).map((r) => r.count), [0]);
  });

  test('the POSIX command removes nothing when the backup cannot be made', () => {
    const c = fixture();
    const [line] = gitConfigWarnings(rowsOf(c), 'linux');
    const before = hash(c.gitconfig);
    // A cp that always fails stands in for a full disk or a read-only folder, also when the tests run as root.
    const bin = path.join(c.dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'cp'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const env = { ...c.env, PATH: `${bin}${path.delimiter}${c.env.PATH}` };
    assert.throws(() => execFileSync('sh', ['-c', commandOf(line)], { cwd: c.dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
    assert.equal(hash(c.gitconfig), before);
    assert.deepEqual(fs.readdirSync(c.home), ['.gitconfig']);
  });

  test('on Windows the command is PowerShell: backup first, then the if ($?) guard and one removal per distinct stale value', () => {
    const c = fixture();
    const [line] = gitConfigWarnings(rowsOf(c), 'win32');
    const f = `'${c.origin}'`;
    const rm = (v) => `git config --file ${f} --fixed-value --unset-all safe.directory '${v.replaceAll("'", "''")}'`;
    assert.equal(commandOf(line), `Copy-Item -LiteralPath ${f} -Destination (${f} + '.hb-backup-' + (Get-Date -Format yyyyMMddHHmmss)); if ($?) { ${[c.stale.quote, c.stale.dollar, c.stale.web].map(rm).join('; ')} }`);
    assert.ok(commandOf(line).includes("it''s here"));
  });

  test('building the warning leaves the personal file unchanged', () => {
    const c = fixture();
    const before = hash(c.gitconfig);
    gitConfigWarnings(rowsOf(c), 'linux');
    gitConfigWarnings(rowsOf(c), 'win32');
    assert.equal(hash(c.gitconfig), before);
  });
});
