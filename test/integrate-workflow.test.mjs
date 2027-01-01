// hornbook-integrate's model-free workflow, its merge and candidate gates in a fixture repository, the integration.allow
// rules and the host's lock. No Archon and no backlog are involved.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gitStandIn } from './git-stand-in.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { checkGateRules } from '../src/build.mjs';
import { permission, withLock } from '../src/integrate.mjs';
import { hourAgo, playLaterProgram } from './later-program.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const YAML = fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-integrate/hornbook-integrate.yaml'), 'utf8');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true }).stdout.trim();
const gate = (cwd, ...a) => spawnSync(process.execPath, [GATE, ...a], { cwd, encoding: 'utf8', windowsHide: true });

test('the workflow has gate and script nodes only, no model, and only the provider token at the top', () => {
  assert.doesNotMatch(YAML, /^\s+(prompt|model|command|loop|output_format):/m);
  assert.deepEqual(YAML.match(/^[a-z_]+:.*$/gm), ['name: hornbook-integrate', YAML.match(/^description: .*$/m)[0], 'provider: {{provider}}', 'nodes:']);
  assert.deepEqual([...YAML.matchAll(/- id: ([\w-]+)( # hb:gate)?/g)].map((m) => [m[1], !!m[2]]), [['provenance', true], ['merge', false], ['candidate', true], ['final-gate', true]]);
  assert.doesNotThrow(() => checkGateRules('hornbook-integrate.yaml', YAML));
  assert.match(YAML, /gate\.mjs integrate-merge "\$ARGUMENTS"/);
  assert.match(YAML, /gate\.mjs integrate-candidate "\$ARGUMENTS"/);
  assert.match(YAML, /gate\.mjs untouched "\$ARTIFACTS_DIR"/);
  assert.doesNotMatch(YAML.slice(YAML.indexOf('nodes:')), /git push|task\.mjs|record/);
});

// target: main with a.txt; reviewed: a task branch that adds b.txt; other: a branch that conflicts on a.txt.
function repo() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-merge-'));
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'tester'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git(dir, 'config', k, v);
  const commit = (file, text, msg) => { fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg); return git(dir, 'rev-parse', 'HEAD'); };
  commit('a.txt', 'a\n', 'base');
  commit('backlog/tasks/t.md', 't\n', 'backlog');
  const base = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', '-b', 'task');
  const reviewed = commit('b.txt', 'b\n', 'task');
  git(dir, 'checkout', '-q', '-b', 'other', base);
  const other = commit('a.txt', 'other\n', 'other');
  git(dir, 'checkout', '-q', 'main');
  const target = commit('a.txt', 'main\n', 'main moves');
  return { dir, base, target, reviewed, other, commit };
}

const msg = (target, reviewed, suffix) => `DH-9 target=${target} reviewed=${reviewed} launch=abc-1${suffix ? ` suffix=${suffix}` : ''} actor=claude:coord`;

test('the merge node makes a two-parent merge with a fixed identity and message; the candidate gate accepts it', () => {
  const { dir, target, reviewed } = repo();
  const r = gate(dir, 'integrate-merge', msg(target, reviewed));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(dir, 'rev-list', '--parents', '-n', '1', 'HEAD'), `${git(dir, 'rev-parse', 'HEAD')} ${target} ${reviewed}`);
  assert.equal(git(dir, 'log', '-1', '--format=%an <%ae>|%cn <%ce>|%s'), `hb-integrate <hb-integrate@localhost>|hb-integrate <hb-integrate@localhost>|Integrate DH-9 (${reviewed.slice(0, 12)})`);
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.equal(git(dir, 'diff', '--name-only', target, 'HEAD', '--', 'backlog'), '');
  const c = gate(dir, 'integrate-candidate', msg(target, reviewed));
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stdout, new RegExp(`^candidate ${git(dir, 'rev-parse', 'HEAD')} tree `));
});

test('the merge node appends the decoded suffix to the subject; a bad encoding fails it with no commit', () => {
  let fx = repo();
  const encoded = '%5Bskip%20ci%5D';
  const r = gate(fx.dir, 'integrate-merge', msg(fx.target, fx.reviewed, encoded));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(fx.dir, 'log', '-1', '--format=%s'), `Integrate DH-9 (${fx.reviewed.slice(0, 12)}) [skip ci]`);
  const c = gate(fx.dir, 'integrate-candidate', msg(fx.target, fx.reviewed, encoded));
  assert.equal(c.status, 0, c.stderr);
  // A suffix= that decodeURIComponent cannot decode fails as a bad message, before any merge.
  fx = repo();
  const bad = gate(fx.dir, 'integrate-merge', msg(fx.target, fx.reviewed, '%E0%A4%A'));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /the run message is not/);
  assert.equal(git(fx.dir, 'rev-parse', 'HEAD'), fx.target);
  assert.equal(git(fx.dir, 'status', '--porcelain'), '');
});

test('the merge node refuses an integrated head, a conflict, a dirty tree, a moved HEAD and a bad message', () => {
  let fx = repo();
  // The reviewed head is already part of the target.
  assert.match(gate(fx.dir, 'integrate-merge', msg(fx.target, fx.base)).stderr, /the target already contains/);
  // A conflict is aborted and leaves the worktree clean at the target.
  const conflict = gate(fx.dir, 'integrate-merge', msg(fx.target, fx.other));
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /GATE FAILED: merging .* failed/);
  assert.equal(git(fx.dir, 'rev-parse', 'HEAD'), fx.target);
  assert.equal(git(fx.dir, 'status', '--porcelain'), '');
  fs.writeFileSync(path.join(fx.dir, 'loose.txt'), 'x\n');
  assert.match(gate(fx.dir, 'integrate-merge', msg(fx.target, fx.reviewed)).stderr, /not clean/);
  fx = repo();
  assert.match(gate(fx.dir, 'integrate-merge', msg(fx.base, fx.reviewed)).stderr, /HEAD is not the pinned target/);
  assert.match(gate(fx.dir, 'integrate-merge', 'DH-9 merge please').stderr, /the run message is not/);
  assert.equal(git(fx.dir, 'rev-parse', 'HEAD'), fx.target);
});

// DH-1572: a POSIX `git` stub first on PATH. `onMerge` is the shell body run for a `merge` call other than
// `merge --abort`; every other call, merge-base included, goes to the real git. 2 MB of output passes the default
// spawnSync maxBuffer (1 MiB), as the diffstat of an 11000-file merge did.
const FLOOD = `head -c 2000000 /dev/zero | tr '\\0' x`;
function gateWithGit(cwd, onMerge, ...a) {
  const PATH = gitStandIn(`case " $* " in *" --abort "*) ;; *" merge "*) ${onMerge} ;; esac`);
  return spawnSync(process.execPath, [GATE, ...a], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, PATH } });
}

test('the merge node delivers a merge whose diffstat would pass the output buffer', { skip: process.platform === 'win32' }, () => {
  const { dir, target, reviewed } = repo();
  // A merge without --no-stat really merges, then prints 2 MB as git's diffstat would.
  const r = gateWithGit(dir, `case " $* " in *" --no-stat "*) ;; *) "$REAL" "$@"; s=$?; ${FLOOD}; exit $s ;; esac`, 'integrate-merge', msg(target, reviewed));
  assert.equal(r.status, 0, r.stderr.slice(0, 500));
  assert.equal(git(dir, 'rev-list', '--parents', '-n', '1', 'HEAD'), `${git(dir, 'rev-parse', 'HEAD')} ${target} ${reviewed}`);
  assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('a merge git refuses names git\'s reason and leaves the worktree clean', { skip: process.platform === 'win32' }, () => {
  const fx = repo();
  const failed = gateWithGit(fx.dir, 'echo "stub: merge refused for the test" >&2; exit 1', 'integrate-merge', msg(fx.target, fx.reviewed));
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, new RegExp(`GATE FAILED: merging ${fx.reviewed} into ${fx.target} failed: .*stub: merge refused for the test`));
  assert.equal(git(fx.dir, 'rev-parse', 'HEAD'), fx.target);
  assert.equal(git(fx.dir, 'status', '--porcelain'), '');
});

test('a merge whose output passes the buffer names the spawn error', { skip: process.platform === 'win32' }, () => {
  const fx = repo();
  const flooded = gateWithGit(fx.dir, `echo "stub: words before the flood" >&2; ${FLOOD}; exit 0`, 'integrate-merge', msg(fx.target, fx.reviewed));
  // The length first (DH-2771): a message near this call's own output limit ends the gate, and its status is then null.
  assert.ok(flooded.stderr.length < 2000, `the message has ${flooded.stderr.length} characters`);
  assert.equal(flooded.status, 1);
  assert.match(flooded.stderr, new RegExp(`GATE FAILED: merging ${fx.reviewed} into ${fx.target} failed: .*ENOBUFS.*stub: words before the flood`));
  assert.equal(git(fx.dir, 'rev-parse', 'HEAD'), fx.target);
  assert.equal(git(fx.dir, 'status', '--porcelain'), '');
});

test('the candidate gate refuses a fast-forward, an extra commit and an altered tree', () => {
  let fx = repo();
  git(fx.dir, 'merge', '-q', '--ff-only', fx.reviewed);
  assert.match(gate(fx.dir, 'integrate-candidate', msg(fx.target, fx.reviewed)).stderr, /has parents/);
  fx = repo();
  assert.equal(gate(fx.dir, 'integrate-merge', msg(fx.target, fx.reviewed)).status, 0);
  fx.commit('c.txt', 'c\n', 'extra');
  assert.match(gate(fx.dir, 'integrate-candidate', msg(fx.target, fx.reviewed)).stderr, /has parents/);
  fx = repo();
  assert.equal(gate(fx.dir, 'integrate-merge', msg(fx.target, fx.reviewed)).status, 0);
  fs.writeFileSync(path.join(fx.dir, 'c.txt'), 'c\n');
  git(fx.dir, 'add', 'c.txt');
  git(fx.dir, 'commit', '-q', '--amend', '--no-edit');
  assert.match(gate(fx.dir, 'integrate-candidate', msg(fx.target, fx.reviewed)).stderr, /is not the merge tree/);
});

test('integration.allow needs one exact entry for the branch that names the actor', () => {
  const { dir, commit } = repo();
  const initial = git(dir, 'rev-parse', 'HEAD');
  const at = (manifest) => commit('harness.json', typeof manifest === 'string' ? manifest : JSON.stringify(manifest), 'manifest');
  const allow = (list) => at({ name: 'x', integration: { allow: list } });
  const ok = (sha, actor = 'claude:coord') => permission(dir, sha, 'main', actor);
  assert.deepEqual(ok(allow([{ target: 'refs/heads/main', actors: ['claude:coord'] }])), { ok: true, reason: 'integration.allow names claude:coord for main' });
  assert.deepEqual(ok(allow([{ target: 'main', actors: ['claude:coord'] }])), { ok: true, reason: 'integration.allow names claude:coord for main' });
  const cases = [
    [initial, /harness\.json is missing|has no integration\.allow/],
    [at({ name: 'x' }), /has no integration\.allow/],
    [at('{ not json'), /is not valid JSON/],
    [allow({ target: 'main' }), /malformed/],
    [allow([{ target: 'main', actors: 'claude:coord' }]), /malformed/],
    [allow([{ target: 'main', actors: [''] }]), /malformed/],
    [allow([{ target: 'release', actors: ['claude:coord'] }]), /no entry for main/],
    [allow([{ target: 'main', actors: ['claude:other'] }]), /does not name claude:coord/],
    [allow([{ target: 'main', actors: ['claude:coord'] }, { target: 'main', actors: ['claude:coord'] }]), /2 entries for main/],
    [allow([{ target: 'ma*', actors: ['claude:coord'] }]), /pattern/],
    [allow([{ target: 'main', actors: ['claude:*'] }]), /pattern/],
  ];
  for (const [sha, why] of cases) {
    const r = ok(sha);
    assert.equal(r.ok, false, String(why));
    assert.match(r.reason, why);
  }
});

test('the lock is exclusive, released on a throw, and taken over only from a process that has gone', async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'hb-lock-')), 'locks/x.lock');
  assert.throws(() => withLock(file, () => { throw new Error('boom'); }), /boom/);
  assert.equal(fs.existsSync(file), false);
  // A live holder (this process) keeps the lock.
  assert.equal(withLock(file, () => { assert.throws(() => withLock(file, () => 1), (e) => e.code === 'lock-held'); return 2; }), 2);
  // A holder on another machine is never taken over.
  fs.writeFileSync(file, JSON.stringify({ pid: 1, host: 'elsewhere', at: 'x' }));
  assert.throws(() => withLock(file, () => 1), (e) => e.code === 'lock-held' && /elsewhere/.test(e.message));
  // A holder process that was killed is taken over.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true });
  await new Promise((r) => child.on('spawn', r));
  fs.writeFileSync(file, JSON.stringify({ pid: child.pid, host: os.hostname(), at: 'x' }));
  assert.throws(() => withLock(file, () => 1), (e) => e.code === 'lock-held');
  child.kill('SIGKILL');
  await new Promise((r) => child.on('exit', r));
  assert.equal(withLock(file, () => 3), 3);
  assert.equal(fs.existsSync(file), false);
  // DH-3205: so is one whose number a later program has on Windows, told by the time in the lock.
  playLaterProgram(t);
  const held = (at) => fs.writeFileSync(file, JSON.stringify({ pid: process.pid, host: os.hostname(), at }));
  held('x');
  assert.throws(() => withLock(file, () => 1), (e) => e.code === 'lock-held', 'a time that cannot be read proves nothing');
  held(hourAgo().toISOString());
  assert.equal(withLock(file, () => 5), 5);
  // A full disk makes the file and then cannot write into it. Neither the lock nor the file that takes one over stays so,
  // and a lock that is there already is left alone.
  const gonePid = JSON.stringify({ pid: child.pid, host: os.hostname(), at: 'x' }), write = fs.writeFileSync;
  for (const [what, held] of [['the lock', null], ['the file that takes a lock over', gonePid]]) {
    if (held) fs.writeFileSync(file, held);
    const full = t.mock.method(fs, 'writeFileSync', (to, text, options) => {
      if (typeof to === 'string') write(to, '', options);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    });
    assert.throws(() => withLock(file, () => 1), /ENOSPC/, what);
    full.mock.restore();
    assert.deepEqual([fs.existsSync(`${file}.recover`), fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null], [false, held], what);
    assert.equal(withLock(file, () => 4), 4, what);
  }
});
