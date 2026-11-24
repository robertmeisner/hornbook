// DH-886: hb uninstall --all lists what hb keeps outside the project folder, and with --yes removes it: hb's branches on
// origin, then the local remote hb init --local-remote made and the project's origin setting, then the project's files.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { initProject, localRemotePath } from '../src/edit.mjs';
import { statePath } from '../src/names.mjs';
import { apply, format, plan, tail } from '../src/uninstall-all.mjs';
import { hashFile, storeDir, walk, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

// A run of the workflow-run suite has it set; only the refusal cases set it, on purpose.
delete process.env.HB_READONLY;

// DH-987: a push makes the receiving side start `git maintenance run --auto --detach` in the origin, and that run's
// objects/maintenance.lock lands in whatever snap() hashes then, which failed a deepEqual now and then. The receiving side
// gets no GIT_CONFIG_COUNT settings (receive-pack runs with them unset); a global config file named by GIT_CONFIG_GLOBAL
// does reach it, the first push inside initProject, the clones and every hb child too. Only this file's process changes:
// the runner's own empty global config (run-suite.mjs) stays as it is for the other test files.
const MAINTENANCE_OFF = path.join(TEST_TMP, 'maintenance-off.gitconfig');
fs.writeFileSync(MAINTENANCE_OFF, '[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n[receive]\n\tautoGc = false\n');
process.env.GIT_CONFIG_GLOBAL = MAINTENANCE_OFF;

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const hb = (p, args, env = {}) => spawnSync(process.execPath, [HB, ...args, '--project', p], { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });
const OWNED = '.claude/skills/hb-x/SKILL.md';
const HB_BRANCHES = ['hb/backlog', 'hb/hornbook-task-1001', 'hb/task/DH-1'];
let n = 0;
const folder = (name) => {
  const d = path.join(TEST_TMP, `${name}${++n}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const snap = (dir) => Object.fromEntries(walk(dir, new Set()).map((f) => [f, hashFile(path.join(dir, f))]));
const heads = (bare) => git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean).sort();
const clean = (stdout) => stdout.replace(/\r/g, '');

// An owned file, a ledger naming it and two records: 1 file and 3 records for hb uninstall --remove-records.
function addHarness(p) {
  writeFile(path.join(p, OWNED), 'skill\n');
  writeJson(statePath(p, 'ledger.json'), { files: { [OWNED]: hashFile(path.join(p, OWNED)) }, preexisting: {}, reused: {} });
  writeFile(statePath(p, 'runs.jsonl'), '{"run":"a"}\n');
  writeFile(statePath(p, 'last-run-1.log'), 'the last run\n');
}

const identify = (p) => { git(p, 'config', 'user.name', 'tester'); git(p, 'config', 'user.email', 'tester@example.com'); };

// A project with one commit and that harness, and no origin.
function bareProject() {
  const p = path.join(folder('p'), 'proj');
  fs.mkdirSync(p);
  git(p, 'init', '-q', '-b', 'main');
  identify(p);
  fs.writeFileSync(path.join(p, 'app.txt'), 'v1\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'app');
  addHarness(p);
  return p;
}

// A tag in the project for each of hb's commits: a holder the uninstall leaves in place (an unreferenced commit, a local hb/
// branch it deletes and origin's tracking refs do not count). The tag is local; it is not pushed.
const holdHb = (p, name, sha) => git(p, 'tag', `held/${name}`, sha);

// hb's branches, made in the project so it holds their commits, pushed to origin.
function pushHbBranches(p, names = HB_BRANCHES) {
  const tree = git(p, 'rev-parse', 'HEAD^{tree}');
  for (const name of names) {
    const sha = git(p, 'commit-tree', tree, '-p', 'HEAD', '-m', name);
    holdHb(p, name, sha);
    git(p, 'push', '-q', 'origin', `${sha}:refs/heads/${name}`);
  }
}

// A branch another checkout pushed: the project has not fetched it, so its repository lacks that commit. With move, a
// branch origin already has gets one more commit on top of it. With tag, the name is a tag (annotated with annotated).
// Returns the new commit.
function pushFromElsewhere(url, branch, { move = false, tag = false, annotated = false } = {}) {
  const c = path.join(folder('c'), 'clone');
  git(TEST_TMP, 'clone', '-q', url, c);
  if (move) git(c, 'checkout', '-q', '-B', branch, `origin/${branch}`);
  const who = ['-c', 'user.name=other', '-c', 'user.email=other@example.com'];
  git(c, ...who, 'commit', '-q', '--allow-empty', '-m', branch);
  if (annotated) git(c, ...who, 'tag', '-a', '-m', branch, branch);
  git(c, 'push', '-q', 'origin', annotated ? `refs/tags/${branch}` : `HEAD:refs/${tag ? 'tags' : 'heads'}/${branch}`);
  return git(c, 'rev-parse', 'HEAD');
}

const initBare = (dir) => { git(path.dirname(dir), 'init', '-q', '--bare', '-b', 'main', dir); return dir; };

// The project's origin is: own (the folder hb init --local-remote makes), clone (another project's local remote under
// remotes/, cloned from it), elsewhere (a bare folder outside the store) or url (a file:// URL of one). Every origin holds
// hb's branches and main; one of hb's branches (hb/task/DH-9) is a commit the project lacks.
function fixture(kind = 'own', { outside = false, lacking = true } = {}) {
  let p;
  let bare;
  let url;
  if (kind === 'own') {
    p = bareProject();
    bare = initProject(p, { localRemote: true, probe: () => ({}) }).remote;
    pushHbBranches(p);
    url = bare;
  } else if (kind === 'clone') {
    bare = fixture('own', { lacking: false }).bare;
    p = path.join(folder('p'), 'second');
    git(TEST_TMP, 'clone', '-q', bare, p);
    identify(p);
    addHarness(p);
    for (const name of HB_BRANCHES) holdHb(p, name, git(p, 'rev-parse', `origin/${name}`));
    url = bare;
  } else {
    p = bareProject();
    bare = initBare(path.join(folder('o'), 'origin.git'));
    url = kind === 'url' ? pathToFileURL(bare).href : bare;
    git(p, 'remote', 'add', 'origin', url);
    git(p, 'push', '-q', 'origin', 'main');
    pushHbBranches(p);
  }
  if (lacking) pushFromElsewhere(url, 'hb/task/DH-9');
  if (outside) pushFromElsewhere(url, 'feature/x');
  return { p, bare, url };
}

const state = (p) => fs.existsSync(statePath(p));
const lines = (text) => clean(text).split('\n');

test('plan lists the project count, each hb/ branch with its short commit and whether the project holds it, and the folder with its size', () => {
  const { p, bare } = fixture('own');
  assert.equal(bare, localRemotePath(p));
  const out = format(plan(p));
  assert.match(out, /^project: 1 files and 3 records /m);
  for (const b of [...HB_BRANCHES, 'hb/task/DH-9']) {
    const sha = git(bare, 'rev-parse', `refs/heads/${b}`);
    assert.match(out, new RegExp(`^  ${b} ${sha.slice(0, 8)} this project ${b === 'hb/task/DH-9' ? 'lacks' : 'holds'} the commit$`, 'm'), b);
  }
  assert.match(out, new RegExp(`^--yes deletes these branches, then the local remote's folder ${bare.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')} \\(\\d+ KB\\), then the project's origin setting$`, 'm'));
  assert.match(out, /^stays: the backlog\/ worktree and its local hb\/backlog branch$/m);
});

// DH-987: the push's receiving side starts no Git maintenance (its objects/maintenance.lock would show in snap) and no gc --auto.
for (const kind of ['own', 'elsewhere']) {
  test(`a push to the ${kind} origin starts no git maintenance run and no gc --auto`, () => {
    const { p, url } = fixture(kind);
    const trace = path.join(folder('t'), 'trace.txt');
    git(p, 'commit', '-q', '--allow-empty', '-m', 'probe');
    execFileSync('git', ['push', '-q', url, 'HEAD:refs/heads/probe'], { cwd: p, env: { ...process.env, GIT_TRACE: trace }, stdio: 'pipe', windowsHide: true });
    const text = fs.readFileSync(trace, 'utf8');
    assert.match(text, /git-receive-pack/, 'the trace holds the receiving side of the push');
    assert.doesNotMatch(text, /maintenance run/);
    assert.doesNotMatch(text, /gc --auto/);
  });
}

// Criterion 1: it changes nothing, whichever origin there is, and says why an origin is not this project's.
for (const [kind, why] of [['own', null], ['clone', /^origin .* is not .*, the folder hb init --local-remote makes for this project; hb deletes nothing there/m], ['elsewhere', /is not .*, the folder hb init --local-remote makes/], ['url', /^origin file:\/\/.* is a URL, not a folder; hb deletes nothing there/m]]) {
  test(`hb uninstall --all changes nothing and lists the plan for ${kind} origin`, () => {
    const { p, bare, url } = fixture(kind);
    const before = [snap(p), snap(bare), snap(path.join(storeDir(), 'remotes'))];
    const out = format(plan(p));
    assert.deepEqual([snap(p), snap(bare), snap(path.join(storeDir(), 'remotes'))], before);
    assert.match(out, /^project: 1 files and 3 records /m);
    assert.match(out, new RegExp(`^origin: ${url.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`, 'm'));
    for (const b of HB_BRANCHES) assert.match(out, new RegExp(`^  ${b} [0-9a-f]{8} this project holds the commit$`, 'm'));
    assert.match(out, /^  hb\/task\/DH-9 [0-9a-f]{8} this project lacks the commit$/m);
    if (why) {
      assert.match(out, why);
      assert.equal(lines(out).filter((l) => /^  git push origin --delete hb\//.test(l)).length, 4);
    } else {
      assert.match(out, /^--yes deletes these branches, then the local remote's folder .* \(\d+ KB\), then the project's origin setting$/m);
      assert.doesNotMatch(out, /git push origin --delete/);
    }
  });
}

test('the command prints that plan and changes nothing', () => {
  const { p, bare } = fixture('own');
  const before = [snap(p), snap(bare), snap(path.join(storeDir(), 'remotes'))];
  const r = hb(p, ['uninstall', '--all']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(clean(r.stdout).trimEnd(), format(plan(p)));
  assert.deepEqual([snap(p), snap(bare), snap(path.join(storeDir(), 'remotes'))], before);
});

// Criterion 2: the local remote made by hb init --local-remote goes with its branches, and so do the origin setting and the project's records.
test('--yes on the local remote hb made removes its branches, its folder, the origin setting and the records, and keeps the project', () => {
  const { p, bare } = fixture('own');
  const branchesBefore = git(p, 'branch', '--format=%(refname:short)');
  const filesBefore = git(p, 'ls-files');
  const manifest = fs.readdirSync(p).filter((f) => /^(hornbook|harness)\.json$/.test(f));
  assert.equal(manifest.length, 1, 'hb init wrote the manifest');
  const r = hb(p, ['uninstall', '--all', '--yes']);
  assert.equal(r.status, 0, r.stderr);
  const out = clean(r.stdout);
  for (const b of [...HB_BRANCHES, 'hb/task/DH-9']) assert.match(out, new RegExp(`^deleted origin branch ${b}$`, 'm'));
  assert.match(out, /^deleted .*\.git$/m);
  assert.equal(fs.existsSync(bare), false, 'the folder is gone');
  assert.throws(() => git(p, 'remote', 'get-url', 'origin'));
  assert.equal(git(p, 'remote'), '');
  assert.equal(state(p), false, 'no records');
  assert.equal(fs.existsSync(path.join(p, OWNED)), false);
  assert.equal(git(p, 'branch', '--format=%(refname:short)'), branchesBefore);
  assert.equal(git(p, 'ls-files'), filesBefore);
  assert.equal(fs.readFileSync(path.join(p, 'app.txt'), 'utf8'), 'v1\n');
  assert.equal(fs.existsSync(path.join(p, manifest[0])), true, 'the manifest stays');
});

// Criterion 3: no other origin is changed; the delete commands are printed and the project's own removal runs.
for (const kind of ['clone', 'elsewhere', 'url']) {
  test(`--yes on ${kind} origin deletes nothing on it, prints one delete command per hb/ branch and removes the project's files`, () => {
    const { p, bare, url } = fixture(kind);
    const remoteBefore = snap(bare);
    const storeBefore = snap(path.join(storeDir(), 'remotes'));
    const heads0 = heads(bare);
    // One case runs the command itself; the others run the same plan and steps in this process.
    let out;
    if (kind === 'url') {
      const r = hb(p, ['uninstall', '--all', '--yes']);
      assert.equal(r.status, 0, r.stderr);
      out = lines(r.stdout);
    } else {
      const first = plan(p);
      out = format(first).split('\n');
      assert.equal(apply(p, first, { print: (l) => out.push(l) }).failed, null);
    }
    const commands = out.filter((l) => /^  git push origin --delete /.test(l));
    assert.deepEqual(commands.sort(), [...HB_BRANCHES, 'hb/task/DH-9'].sort().map((b) => `  git push origin --delete ${b}`));
    assert.deepEqual(heads(bare), heads0);
    assert.deepEqual(snap(bare), remoteBefore);
    assert.deepEqual(snap(path.join(storeDir(), 'remotes')), storeBefore);
    assert.equal(git(p, 'remote', 'get-url', 'origin'), url);
    assert.equal(state(p), false, 'the project-folder removal ran');
    assert.equal(fs.existsSync(path.join(p, OWNED)), false);
    assert.ok(out.some((l) => /^skipped delete the hb\/ branches on origin: origin is not this project's local remote$/.test(l)));
  });
}

// Criterion 4: a branch of the person's own that this repository lacks keeps the folder and the origin setting; hb's branches still go.
test('a branch outside hb/ whose commit the project lacks keeps the remote folder and the origin setting, with the reason', () => {
  const { p, bare } = fixture('own', { outside: true });
  const r = hb(p, ['uninstall', '--all', '--yes']);
  assert.equal(r.status, 0, r.stderr);
  const out = clean(r.stdout);
  assert.match(out, /^--yes deletes these branches, but the local remote's folder and the project's origin setting stay: the remote holds feature\/x outside hb\/, and this project's repository lacks that commit$/m);
  assert.match(out, /^skipped delete the local remote's folder: the remote holds feature\/x/m);
  assert.match(out, /^skipped remove the project's origin setting: the remote holds feature\/x/m);
  assert.deepEqual(heads(bare), ['feature/x', 'main']);
  assert.equal(git(p, 'remote', 'get-url', 'origin'), bare);
  assert.equal(state(p), false, 'the project files and records still go');
});

test('a branch outside hb/ whose commit the project holds does not keep the folder', () => {
  const { p, bare } = fixture('own');
  git(p, 'checkout', '-q', '-b', 'side');
  git(p, 'commit', '-q', '--allow-empty', '-m', 'side');
  git(p, 'push', '-q', 'origin', 'side');
  assert.equal(plan(p).stay, null);
  assert.equal(apply(p, plan(p)).failed, null);
  assert.equal(fs.existsSync(bare), false);
});

// DH-940: a commit is held only while a tag, a local branch that stays or a remote-tracking ref of a remote other than origin
// reaches it. One project and one origin: each holder below gets a commit of its own, and origin has that commit as an hb/
// branch, as a branch outside hb/ and as a tag.
const HOLDERS = [
  ['a local branch', true, (p, c) => git(p, 'branch', 'side', c)],
  ['a tag', true, (p, c) => git(p, 'tag', 'mine', c)],
  ['a remote-tracking ref of another remote', true, (p, c) => git(p, 'update-ref', 'refs/remotes/other/main', c)],
  ['hb/backlog', true, (p, c) => git(p, 'branch', 'hb/backlog', c)],
  ['a local hb/ branch checked out where it stays', true, (p, c) => git(p, 'checkout', '-q', '-b', 'hb/work', c)],
  // The push left origin's remote-tracking refs for its two branches in the project; drop them (the remote keeps its refs) so no ref reaches the commit.
  ['an unreferenced commit', false, (p, c) => git(p, 'for-each-ref', '--contains', c, '--format=%(refname)').split('\n').filter(Boolean).forEach((ref) => git(p, 'update-ref', '-d', ref))],
  ['refs/remotes/origin/', false, (p, c) => git(p, 'update-ref', 'refs/remotes/origin/elsewhere', c)],
  ['a local hb/ branch that --yes deletes', false, (p, c) => git(p, 'branch', 'hb/gone', c)],
  ['refs/hb/integrate/x', false, (p, c) => git(p, 'update-ref', 'refs/hb/integrate/x', c)],
  ['refs/stash', false, (p, c) => git(p, 'update-ref', 'refs/stash', c)],
  ['a commit the repository does not have', false, null],
];

test('a commit counts as held for an hb/ branch, a branch outside hb/ and a tag only while a ref that outlives the uninstall reaches it', () => {
  const { p, url } = fixture('own', { lacking: false });
  const tree = git(p, 'rev-parse', 'HEAD^{tree}');
  const id = (i) => `h${String(i).padStart(2, '0')}`;
  const commits = HOLDERS.map(([name, , hold], i) => {
    if (!hold) {
      for (const [ref, opts] of [[`hb/${id(i)}`, {}], [`feature/${id(i)}`, {}], [id(i), { tag: true }]]) pushFromElsewhere(url, ref, opts);
      return null;
    }
    const c = git(p, 'commit-tree', tree, '-p', 'HEAD', '-m', name);
    git(p, 'push', '-q', 'origin', `${c}:refs/heads/hb/${id(i)}`, `${c}:refs/heads/feature/${id(i)}`, `${c}:refs/tags/${id(i)}`);
    return c;
  });
  // Checking out a branch moves HEAD, so each holder is set up after the commits are made.
  HOLDERS.forEach(([, , hold], i) => hold?.(p, commits[i]));
  // DH-956: the unreferenced row is what it says: the project has the commit, and no ref of the project reaches it.
  const loose = commits[HOLDERS.findIndex(([name]) => name === 'an unreferenced commit')];
  git(p, 'cat-file', '-e', loose);
  assert.equal(git(p, 'for-each-ref', '--contains', loose), '', 'no ref of the project contains the unreferenced commit');
  const first = plan(p);
  const held = HOLDERS.map(([name, want], i) => [name, first.branches.find((b) => b.name === `hb/${id(i)}`).held, want]);
  assert.deepEqual(held.map(([name, got]) => [name, got]), held.map(([name, , want]) => [name, want]));
  const lacked = HOLDERS.flatMap(([, want], i) => (want ? [] : [id(i)]));
  assert.equal(first.stay, `the remote holds ${lacked.map((l) => `feature/${l}`).join(', ')} outside hb/ and ${lacked.map((l) => `tag ${l}`).join(', ')}, and this project's repository lacks those commits`);
});

// The local hb/ branch is deleted by --yes before the origin steps, so the plan and the re-read agree and the run goes on.
test('a commit only a local hb/ branch holds is lacked: --yes deletes the branch, keeps the folder for a branch outside hb/ and a tag, and deletes the hb/ branch', () => {
  const { p, bare } = fixture('own', { lacking: false });
  const c = git(p, 'commit-tree', git(p, 'rev-parse', 'HEAD^{tree}'), '-p', 'HEAD', '-m', 'only');
  git(p, 'branch', 'hb/gone', c);
  git(p, 'push', '-q', 'origin', `${c}:refs/heads/hb/only`, `${c}:refs/heads/feature/only`, `${c}:refs/tags/only`);
  const first = plan(p);
  assert.equal(first.branches.find((b) => b.name === 'hb/only').held, false);
  assert.equal(first.stay, "the remote holds feature/only outside hb/ and tag only, and this project's repository lacks those commits");
  const r = apply(p, first);
  assert.equal(r.failed, null, r.failed?.reason);
  assert.equal(git(p, 'branch', '--list', 'hb/gone'), '', 'the local hb/ branch is deleted');
  assert.deepEqual(heads(bare), ['feature/only', 'main'], 'the hb/ branch of the remote is deleted, the other branch stays');
  assert.equal(git(p, 'remote', 'get-url', 'origin'), bare);
  assert.equal(state(p), false, 'the project files and records still go');
});

// R1 of the grill: the re-read takes the plan's local hb/ branches that are deleted, so a branch git could not delete does not change the answer.
test('a local hb/ branch whose worktree cannot be removed does not hold the commit at the re-read either, so the run does not stop', () => {
  const { p, bare } = fixture('own', { lacking: false });
  const c = git(p, 'commit-tree', git(p, 'rev-parse', 'HEAD^{tree}'), '-p', 'HEAD', '-m', 'only');
  git(p, 'push', '-q', 'origin', `${c}:refs/heads/feature/only`);
  const wt = path.join(folder('a'), 'workspaces', 'acme', 'proj', 'worktrees', 'w1');
  git(p, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-2001', wt, c);
  git(p, 'worktree', 'lock', wt);
  const first = plan(p);
  assert.equal(first.localBranches.find((b) => b.name === 'hb/hornbook-task-2001').keep, null);
  assert.match(first.stay, /^the remote holds feature\/only outside hb\//);
  const out = [];
  const r = apply(p, first, { print: (l) => out.push(l) });
  assert.equal(r.failed, null, r.failed?.reason);
  assert.match(out.join('\n'), /^kept worktree .*w1: .*locked/m);
  assert.equal(git(p, 'branch', '--list', 'hb/hornbook-task-2001').length > 0, true, 'git kept the branch with its worktree');
  assert.equal(fs.existsSync(bare), true);
});

// A tag is read from origin beside the branches; an annotated one is listed twice by ls-remote and named once.
// DH-956: a lightweight tag lacks its commit, an annotated tag whose object the project does not have lacks that object.
test('a tag whose commit the project lacks keeps the remote folder and the origin setting and is named, an annotated one once as a tag object', () => {
  const { p, bare, url } = fixture('own', { lacking: false });
  pushFromElsewhere(url, 'v1', { tag: true });
  pushFromElsewhere(url, 'v2', { annotated: true });
  const reason = "the remote holds tag v1, and this project's repository lacks that commit; the remote holds annotated tag v2, and this project's repository lacks that tag object";
  assert.equal(plan(p).stay, reason);
  const r = hb(p, ['uninstall', '--all', '--yes']);
  assert.equal(r.status, 0, r.stderr);
  const out = clean(r.stdout);
  assert.match(out, new RegExp(`^--yes deletes these branches, but the local remote's folder and the project's origin setting stay: ${reason.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}$`, 'm'));
  assert.deepEqual(heads(bare), ['main']);
  assert.deepEqual(git(bare, 'tag', '--list').split('\n'), ['v1', 'v2'], 'the tags stay on the remote');
  assert.equal(git(p, 'remote', 'get-url', 'origin'), bare);
  assert.equal(state(p), false, 'the project files and records still go');
});

test('a tag next to a branch outside hb/ joins its reason with tag before it, and one tag alone says that commit', () => {
  const { p, url } = fixture('own', { lacking: false });
  pushFromElsewhere(url, 'v1', { tag: true });
  assert.equal(plan(p).stay, "the remote holds tag v1, and this project's repository lacks that commit");
  pushFromElsewhere(url, 'feature/x');
  assert.equal(plan(p).stay, "the remote holds feature/x outside hb/ and tag v1, and this project's repository lacks those commits");
});

test('a lightweight tag and an annotated tag whose commit the project holds keep nothing', () => {
  const { p, bare } = fixture('own', { lacking: false });
  git(p, 'tag', 'v1');
  git(p, 'tag', '-a', '-m', 'v2', 'v2');
  git(p, 'push', '-q', 'origin', 'refs/tags/v1', 'refs/tags/v2');
  assert.equal(git(bare, 'tag', '--list').split('\n').length, 2);
  assert.equal(plan(p).stay, null);
  assert.equal(apply(p, plan(p)).failed, null);
  assert.equal(fs.existsSync(bare), false, 'the folder goes');
});

// DH-956: an annotated tag made in the remote only, on the commit of its main branch. The project holds that commit (its own
// main branch reaches it) but has never had the tag object.
function annotateOnRemote(p, bare, name) {
  git(bare, '-c', 'user.name=other', '-c', 'user.email=other@example.com', 'tag', '-a', '-m', name, name, 'main');
  git(p, 'cat-file', '-e', git(bare, 'rev-parse', 'main'));
  assert.throws(() => git(p, 'cat-file', '-e', git(bare, 'rev-parse', `refs/tags/${name}`)), 'the project lacks the tag object');
}

test('an annotated tag object the project lacks, though it holds its commit, is named as a lacked tag object, and --yes keeps the remote folder and the origin setting', () => {
  const { p, bare } = fixture('own', { lacking: false });
  annotateOnRemote(p, bare, 'v5');
  const first = plan(p);
  const reason = "the remote holds annotated tag v5, and this project's repository lacks that tag object";
  assert.equal(first.stay, reason);
  assert.match(format(first), new RegExp(`^--yes deletes these branches, but the local remote's folder and the project's origin setting stay: ${reason}$`, 'm'));
  const r = apply(p, first);
  assert.equal(r.failed, null, r.failed?.reason);
  assert.equal(fs.existsSync(bare), true, 'the remote folder stays');
  assert.equal(git(p, 'remote', 'get-url', 'origin'), bare);
  assert.deepEqual(heads(bare), ['main']);
  assert.equal(git(bare, 'tag', '--list'), 'v5', 'the tag stays on the remote');
  assert.equal(state(p), false, 'the project files and records still go');
});

test('a lacked annotated tag object next to a lacked branch outside hb/ and a lightweight tag is named with its own kind of lack', () => {
  const { p, bare, url } = fixture('own', { lacking: false });
  pushFromElsewhere(url, 'feature/x');
  pushFromElsewhere(url, 'v1', { tag: true });
  annotateOnRemote(p, bare, 'v5');
  const commits = "the remote holds feature/x outside hb/ and tag v1, and this project's repository lacks those commits";
  assert.equal(plan(p).stay, `${commits}; the remote holds annotated tag v5, and this project's repository lacks that tag object`);
  pushFromElsewhere(url, 'v6', { annotated: true });
  assert.equal(plan(p).stay, `${commits}; the remote holds annotated tag v5, annotated tag v6, and this project's repository lacks those tag objects`);
});

// R2 of the grill: having the tag object is not enough, a ref that outlives the uninstall must reach the commit it tags.
test('an annotated tag object the project has, whose commit no ref reaches, is lacked as a commit and keeps the remote folder', () => {
  const { p, bare } = fixture('own', { lacking: false });
  const c = git(p, 'commit-tree', git(p, 'rev-parse', 'HEAD^{tree}'), '-p', 'HEAD', '-m', 'unreferenced');
  git(p, 'tag', '-a', '-m', 'v7', 'v7', c);
  const tagObject = git(p, 'rev-parse', 'refs/tags/v7');
  git(p, 'push', '-q', 'origin', `${tagObject}:refs/tags/v7`);
  git(p, 'tag', '-d', 'v7');
  git(p, 'cat-file', '-e', tagObject);
  assert.equal(git(p, 'for-each-ref', '--contains', c), '', 'no ref of the project reaches the tagged commit');
  const first = plan(p);
  assert.equal(first.stay, "the remote holds tag v7, and this project's repository lacks that commit");
  assert.equal(apply(p, first).failed, null);
  assert.equal(fs.existsSync(bare), true, 'the remote folder stays');
  assert.equal(git(p, 'remote', 'get-url', 'origin'), bare);
});

// R1 of the grill: a git error is lacked, so the remote stays, but it is no proof that the tag object is absent.
test('a git error while looking for an annotated tag object keeps the remote folder and does not call the tag object missing', () => {
  const { p, bare } = fixture('own', { lacking: false });
  annotateOnRemote(p, bare, 'v5');
  // An object folder git cannot read makes every git call warn on stderr, and then an absent object proves nothing.
  fs.writeFileSync(path.join(p, '.git', 'objects', 'info', 'alternates'), `${path.join(TEST_TMP, 'no-such-objects')}\n`);
  const { stay } = plan(p);
  assert.match(stay, /^the remote holds tag v5, /);
  assert.doesNotMatch(stay, /tag object/);
});

// git push origin --delete pushes to every URL origin has, so a second fetch or push URL makes it another origin (B1).
for (const flags of [['--add'], ['--add', '--push']]) {
  test(`origin with a second URL set by set-url ${flags.join(' ')} is another origin: nothing is deleted on either`, () => {
    const { p, bare } = fixture('own');
    const mirror = initBare(path.join(folder('o'), 'mirror.git'));
    git(p, 'push', '-q', mirror, 'HEAD:refs/heads/hb/backlog');
    git(p, 'remote', 'set-url', ...flags, 'origin', mirror);
    const first = plan(p);
    assert.equal(first.own, false);
    assert.equal(first.folder, null);
    const out = [];
    const heads0 = heads(bare);
    assert.equal(apply(p, first, { print: (l) => out.push(l) }).failed, null);
    assert.match(format(first), /^origin also has .*mirror\.git, not only .*, the folder hb init --local-remote makes for this project; hb deletes nothing there/m);
    assert.match(format(first), /^  git push origin --delete hb\/backlog$/m);
    assert.deepEqual(heads(mirror), ['hb/backlog']);
    assert.deepEqual(heads(bare), heads0);
    assert.equal(fs.existsSync(bare), true);
    assert.equal(git(p, 'remote', 'get-url', '--all', 'origin').includes(bare), true, 'the origin setting stays');
    assert.equal(state(p), false, 'the project-folder removal still ran');
  });
}

// A branch name is the remote's to choose; the line a person copies into a shell must not run it.
test('a printed delete command quotes a branch name the shell would read as more than a name', () => {
  const out = format({ counts: { files: 0, records: 0 }, url: 'https://example.com/x.git', own: false, reason: 'origin is a URL', branches: [{ name: "hb/it's;rm", sha: 'a'.repeat(40), held: true }, { name: 'hb/task/DH-1', sha: 'b'.repeat(40), held: false }] });
  assert.match(out, /^  git push origin --delete 'hb\/it'\\''s;rm'$/m);
  assert.match(out, /^  git push origin --delete hb\/task\/DH-1$/m);
});

// Criterion 5.
test('--yes without --all is refused with a message and writes nothing', () => {
  const { p, bare } = fixture('own');
  const before = [snap(p), snap(bare)];
  const r = hb(p, ['uninstall', '--yes']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--yes goes with --all/);
  assert.equal(r.stdout, '');
  assert.deepEqual([snap(p), snap(bare)], before);
});

test('--all --yes refuses inside a workflow run before it removes anything', () => {
  const { p, bare } = fixture('own');
  const before = [snap(p), snap(bare)];
  const r = hb(p, ['uninstall', '--all', '--yes'], { HB_READONLY: '1' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /HB_READONLY/);
  assert.deepEqual([snap(p), snap(bare)], before);
  process.env.HB_READONLY = '1';
  try { assert.throws(() => apply(p, plan(p)), /HB_READONLY/); } finally { delete process.env.HB_READONLY; }
  assert.deepEqual([snap(p), snap(bare)], before);
});

// A step that fails stops the run, names itself and leaves the later steps undone; a rerun carries on.
test('a failing step stops the run with its name, leaves the later steps undone, and a rerun finishes', () => {
  const { p, bare } = fixture('own');
  git(bare, 'config', 'receive.denyDeletes', 'true');
  const out = [];
  const cli = hb(p, ['uninstall', '--all', '--yes']);
  assert.equal(cli.status, 1);
  const first = apply(p, plan(p), { print: (l) => out.push(l) });
  assert.equal(first.failed.name, 'delete the hb/ branches on origin');
  assert.deepEqual(first.undone, ["delete the local remote's folder", "remove the project's origin setting", 'remove the project files and records']);
  assert.match(out.join('\n'), /^failed delete the hb\/ branches on origin: .+\nnot run: delete the local remote's folder; remove the project's origin setting; remove the project files and records$/);
  assert.match(first.failed.reason, /deletion prohibited/, "git's cause, not only its last line");
  assert.match(clean(cli.stdout), /^failed delete the hb\/ branches on origin: /m);
  assert.equal(fs.existsSync(bare), true);
  assert.equal(git(p, 'remote', 'get-url', 'origin'), bare);
  assert.equal(state(p), true, 'the later steps did not run');
  assert.deepEqual(heads(bare), ['hb/backlog', 'hb/hornbook-task-1001', 'hb/task/DH-1', 'hb/task/DH-9', 'main']);

  git(bare, 'config', '--unset', 'receive.denyDeletes');
  const second = apply(p, plan(p));
  assert.equal(second.failed, null);
  assert.equal(fs.existsSync(bare), false);
  assert.equal(state(p), false);
});

test('a step whose work is already done is skipped, so a second run reaches the records', () => {
  const { p, bare } = fixture('own');
  // An earlier run stopped after deleting the folder, before removing the origin setting.
  fs.rmSync(bare, { recursive: true });
  const first = plan(p);
  assert.deepEqual([first.branches, first.folder], [[], null]);
  const done = [];
  const r = apply(p, first, { print: (l) => done.push(l) });
  assert.equal(r.failed, null);
  assert.deepEqual(r.skipped, ['delete the hb/ branches on origin', "delete the local remote's folder"]);
  assert.deepEqual(r.done, ["remove the project's origin setting", 'remove the project files and records']);
  assert.equal(git(p, 'remote'), '');
  assert.equal(state(p), false);

  // Nothing is left: no origin remote, no branch, no folder. Every origin step is skipped and the records step still runs.
  const again = apply(p, plan(p));
  assert.equal(again.failed, null);
  assert.deepEqual(again.skipped, ['delete the hb/ branches on origin', "delete the local remote's folder", "remove the project's origin setting"]);
  assert.deepEqual(again.done, ['remove the project files and records']);
});

// DH-939: origin is read again right before the branch step and the folder step, and a change stops that step.
const REMOTE_HEADS = ['hb/backlog', 'hb/hornbook-task-1001', 'hb/task/DH-1', 'hb/task/DH-9', 'main'];
// A failed step left everything in place: the folder, the origin setting and the project's records.
const assertStays = (p, bare) => {
  assert.equal(fs.existsSync(bare), true, 'the folder stays');
  assert.equal(git(p, 'remote', 'get-url', 'origin'), bare);
  assert.equal(state(p), true, "the project's records stay");
};

// Criterion 1.
test('a branch outside hb/ and a moved hb/ branch after the plan stop the branch step, which names both and deletes nothing', () => {
  const { p, bare, url } = fixture('own');
  const first = plan(p);
  const planned = first.branches.find((b) => b.name === 'hb/task/DH-1').sha;
  pushFromElsewhere(url, 'their-work');
  const moved = pushFromElsewhere(url, 'hb/task/DH-1', { move: true });
  const out = [];
  const r = apply(p, first, { print: (l) => out.push(l) });
  assert.equal(r.failed.name, 'delete the hb/ branches on origin');
  assert.match(r.failed.reason, /^origin changed since the list: /);
  assert.ok(r.failed.reason.includes(`hb/task/DH-1 moved ${planned.slice(0, 8)} -> ${moved.slice(0, 8)}`), r.failed.reason);
  assert.match(r.failed.reason, /the folder now stays: the remote holds their-work outside hb\/, and this project's repository lacks that commit/);
  assert.match(r.failed.reason, /; nothing more was removed in this step$/);
  assert.deepEqual(r.undone, ["delete the local remote's folder", "remove the project's origin setting", 'remove the project files and records']);
  assert.deepEqual(heads(bare), [...REMOTE_HEADS, 'their-work'].sort());
  assert.equal(git(bare, 'rev-parse', 'refs/heads/hb/task/DH-1'), moved);
  assertStays(p, bare);
});

// Criterion 2: after the branch step, before the folder step.
test('a branch outside hb/ pushed after the branch step stops the folder step, which names it', () => {
  const { p, bare, url } = fixture('own');
  const first = plan(p);
  let pushed = false;
  const out = [];
  const r = apply(p, first, { print: (l) => {
    out.push(l);
    if (!pushed && /^deleted origin branch /.test(l)) { pushed = true; pushFromElsewhere(url, 'their-work'); }
  } });
  assert.equal(pushed, true);
  assert.equal(r.failed.name, "delete the local remote's folder");
  assert.match(r.failed.reason, /^origin changed since the list: the folder now stays: the remote holds their-work outside hb\//);
  assert.deepEqual(r.done, ['delete the hb/ branches on origin']);
  assert.deepEqual(heads(bare), ['main', 'their-work']);
  assertStays(p, bare);
});

// Criterion 3: the re-read can miss a push that lands after it; the lease catches it.
test('a hb/ branch that moves after the re-read is not deleted, and neither is any other, by a stale lease', () => {
  const { p, bare, url } = fixture('own');
  const first = plan(p);
  const moved = pushFromElsewhere(url, 'hb/task/DH-1', { move: true });
  const r = apply(p, first, { recheck: () => first });
  assert.equal(r.failed.name, 'delete the hb/ branches on origin');
  assert.match(r.failed.reason, /\(stale info\)/);
  assert.match(r.failed.reason, /; deleted 0 of 4 hb\/ branches on origin; left: hb\/backlog, hb\/hornbook-task-1001, hb\/task\/DH-1, hb\/task\/DH-9$/);
  assert.deepEqual(heads(bare), REMOTE_HEADS);
  assert.equal(git(bare, 'rev-parse', 'refs/heads/hb/task/DH-1'), moved);
  assertStays(p, bare);
});

// Criterion 5.
test('an origin that cannot be read again stops the step with git\'s cause and does not say nothing was changed', () => {
  const { p, bare } = fixture('own');
  const first = plan(p);
  fs.writeFileSync(path.join(bare, 'HEAD'), 'not a ref\n');
  const r = apply(p, first);
  assert.equal(r.failed.name, 'delete the hb/ branches on origin');
  assert.match(r.failed.reason, /^origin could not be read again: .*does not appear to be a git repository/);
  assert.doesNotMatch(r.failed.reason, /nothing was changed/);
  assert.match(r.failed.reason, /; nothing more was removed in this step$/);
  assert.doesNotMatch(r.failed.reason, /\n/);
  fs.writeFileSync(path.join(bare, 'HEAD'), 'ref: refs/heads/main\n');
  assert.deepEqual(heads(bare), REMOTE_HEADS, 'nothing was deleted');
  assertStays(p, bare);
});

// Criterion 6: a budget that holds two of the four branches in each push. The folder stays (feature/x), so the remote can be read after.
const commandLine = (branches) => ['git push --atomic origin', ...branches.map((b) => `--force-with-lease=refs/heads/${b.name}:${b.sha}`), '--delete', ...branches.map((b) => b.name)].join(' ');
const countPushes = (bare) => {
  const log = path.join(bare, 'pushes');
  fs.writeFileSync(path.join(bare, 'hooks', 'post-receive'), '#!/bin/sh\necho push >> "$GIT_DIR/pushes"\n', { mode: 0o755 });
  return () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').length : 0);
};

test('a budget that holds two hb/ branches per push deletes every planned branch in two pushes', () => {
  const { p, bare } = fixture('own', { outside: true });
  const first = plan(p);
  const budget = commandLine(first.branches.slice(0, 2)).length;
  assert.ok(commandLine(first.branches.slice(0, 3)).length > budget);
  const pushes = countPushes(bare);
  const out = [];
  const r = apply(p, first, { budget, print: (l) => out.push(l) });
  assert.equal(r.done[0], 'delete the hb/ branches on origin', r.failed?.reason);
  assert.deepEqual(out.slice(0, 4), first.branches.map((b) => `deleted origin branch ${b.name}`));
  assert.equal(pushes(), 2);
  assert.deepEqual(heads(bare), ['feature/x', 'main']);
});

test('a branch of the second push that moved after the re-read stays, with every branch of that push, and the message names them', () => {
  const { p, bare, url } = fixture('own');
  const first = plan(p);
  const budget = commandLine(first.branches.slice(0, 2)).length;
  const dh9 = git(bare, 'rev-parse', 'refs/heads/hb/task/DH-9');
  const moved = pushFromElsewhere(url, 'hb/task/DH-1', { move: true });
  const pushes = countPushes(bare);
  const r = apply(p, first, { budget, recheck: () => first });
  assert.equal(r.failed.name, 'delete the hb/ branches on origin');
  assert.match(r.failed.reason, /; deleted 2 of 4 hb\/ branches on origin; left: hb\/task\/DH-1, hb\/task\/DH-9$/);
  assert.equal(pushes(), 1, 'the second push was not accepted');
  assert.deepEqual(heads(bare), ['hb/task/DH-1', 'hb/task/DH-9', 'main']);
  assert.equal(git(bare, 'rev-parse', 'refs/heads/hb/task/DH-1'), moved);
  assert.equal(git(bare, 'rev-parse', 'refs/heads/hb/task/DH-9'), dh9);
  assertStays(p, bare);
});

test('tail gives git\'s cause on one line, the error when git could not be started, and else the last line', () => {
  assert.equal(tail({ status: null, stdout: '', stderr: '', error: new Error('spawnSync git E2BIG') }), 'spawnSync git E2BIG');
  assert.equal(tail({ status: 1, stdout: '', stderr: "remote: error: denying ref deletion\nTo /x\n ! [remote rejected] hb/a (deletion prohibited)\nerror: failed to push some refs to '/x'\nhint: use --force\n" }),
    "remote: error: denying ref deletion; ! [remote rejected] hb/a (deletion prohibited); error: failed to push some refs to '/x'");
  assert.equal(tail({ status: 1, stdout: '', stderr: 'first\r\nlast line\r\n' }), 'last line');
  assert.equal(tail({ status: 3, stdout: '', stderr: '' }), 'exited 3');
});

test('origin that cannot be read refuses the plan and changes nothing', () => {
  const p = bareProject();
  git(p, 'remote', 'add', 'origin', path.join(folder('o'), 'gone.git'));
  const before = snap(p);
  assert.throws(() => plan(p), /cannot read origin .*nothing was changed/);
  const r = hb(p, ['uninstall', '--all', '--yes']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot read origin/);
  assert.deepEqual(snap(p), before);
});
