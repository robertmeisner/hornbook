// hb promote: the pull request that carries accepted tasks from their integration branch to another branch. It reads
// origin and the ledger and prints; it creates no branch, ledger entry or file and starts no hosting program. Everything
// runs offline against a local bare remote that has a `main` and a `staging` branch, with a `gh` on PATH that would
// leave a mark if anything ran it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promote } from '../src/promote.mjs';
import { readsOnly } from '../src/session.mjs';
import { advance, git, importCommits, makeReady, receiptFile, setup, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { statePath } from '../src/names.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const COORD = 'claude:coord';
const OWNER = 'human:robert';
const HEADING = 'Also on staging, not covered by a named task';

// Squash-merges a task's reviewed branch onto origin's `branch` (made from main when it does not exist yet), records the
// verify for it and returns the integrated commit. The task is then at ACCEPTANCE.
function integrate(p, id, branch) {
  git(p.project, 'fetch', '-q', 'origin');
  if (!git(p.project, 'ls-remote', 'origin', `refs/heads/${branch}`)) git(p.project, 'push', '-q', 'origin', `origin/main:refs/heads/${branch}`);
  git(p.project, 'fetch', '-q', 'origin');
  const reviewedHead = git(p.project, 'rev-parse', `origin/hb/task/${id}`);
  git(p.project, 'checkout', '-q', '-B', `tmp-${branch}`, `origin/${branch}`);
  const before = git(p.project, 'rev-parse', 'HEAD');
  git(p.project, 'merge', '-q', '--squash', `origin/hb/task/${id}`);
  git(p.project, 'commit', '-qm', `integrate ${id}`);
  git(p.project, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
  const integrated = git(p.project, 'rev-parse', 'HEAD');
  const verify = { integrated, integration: branch, range: { base: before, head: integrated }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] };
  task(p.project, ['record', id, 'verify', '--file', writeJsonFile(tmp(), 'v.json', verify)], { as: COORD });
  return integrated;
}
const accept = (p, id) => task(p.project, ['accept', id, '--channel', 'chat: accepted'], { as: OWNER });

// Pushes one commit with `subject` to origin's `branch`, the way an activation or another merge would.
function pushCommit(p, branch, subject) {
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', `tmp-${branch}`, `origin/${branch}`);
  fs.writeFileSync(path.join(p.project, `${branch}-extra.txt`), `${subject}\n`);
  git(p.project, 'add', '-A');
  git(p.project, 'commit', '-qm', subject);
  git(p.project, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
  return git(p.project, 'rev-parse', 'HEAD');
}

// DH-1 and DH-2 are DONE, accepted on `staging`, which origin's `main` does not hold. DH-3 is reviewed and waits for its
// integration.
const built = () => snapshot('promote', () => {

  const p = setup(3);
  for (const id of ['DH-1', 'DH-2', 'DH-3']) {
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: 'codex:w1' });
    advance(p.project, id, 'VERIFY');
  }
  const integrated = { 'DH-1': integrate(p, 'DH-1', 'staging'), 'DH-2': integrate(p, 'DH-2', 'staging') };
  accept(p, 'DH-1');
  accept(p, 'DH-2');
  return { ...p, integrated };
});

// Build the fixture once per file and let each case copy it: the build makes repositories and records, and that time
// belongs to the fixture rather than to whichever case happens to run first (docs/testing.md, "The helpers").
built();

const stub = () => {
  const dir = tmp();
  const mark = path.join(dir, 'ran');
  const win = process.platform === 'win32';
  fs.writeFileSync(path.join(dir, win ? 'gh.cmd' : 'gh'), win ? `@echo ran> "${mark}"\r\n@exit /b 1\r\n` : `#!/bin/sh\necho ran > '${mark}'\nexit 1\n`, { mode: 0o755 });
  return { dir, mark };
};
const lines = (p, ids, to = 'main') => { const r = promote(p.project, { tasks: ids, to }); assert.ok(r.ok, JSON.stringify(r)); return r.lines.join('\n').split('\n'); };
const causes = (p, ids, to = 'main') => { const r = promote(p.project, { tasks: ids, to }); assert.equal(r.ok, false, JSON.stringify(r)); return r.causes; };
const after = (out, marker) => out.slice(out.indexOf(marker) + marker.length);
// The arguments a POSIX shell reads from the printed `gh pr create` command, which runs over several lines when the body does.
const words = (out) => {
  const text = out.join('\n');
  const command = text.slice(text.indexOf('gh pr create'), text.indexOf('\n\nonce it has merged'));
  return execFileSync('sh', ['-c', 'eval "set -- $1"; for a in "$@"; do printf "%s\\0" "$a"; done', 'sh', after(command, 'gh pr create')], { encoding: 'utf8', windowsHide: true }).split('\0').slice(0, -1);
};

describe('hb promote', () => {
  test('prints the title, a body with each task and its integrated commit, the gh command and the landed line, and writes nothing', () => {
    const p = built();
    const g = stub();
    const snap = () => ({
      refs: git(p.remote, 'for-each-ref', '--format=%(refname) %(objectname)'),
      local: git(p.project, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/', 'refs/tags/', 'refs/stash'),
      head: git(p.project, 'rev-parse', 'HEAD', 'HEAD^{tree}'),
      index: git(p.project, 'ls-files', '-s'),
      tree: git(p.project, 'status', '--porcelain=v1', '--ignored', '-uall'),
    });
    const before = snap();
    const res = spawnSync(process.execPath, [CLI, 'promote', 'DH-1', 'DH-2', '--to', 'main', '--project', p.project], { cwd: p.project, encoding: 'utf8', env: { ...process.env, PATH: `${g.dir}${path.delimiter}${process.env.PATH}` }, windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    const out = res.stdout.split(/\r?\n/);
    const title = 'Promote DH-1, DH-2 from staging to main';
    assert.equal(out[out.indexOf('title:') + 1], title);
    const body = out.slice(out.indexOf('body:') + 1, out.indexOf('open the pull request with:')).join('\n').trim();
    for (const id of ['DH-1', 'DH-2']) assert.match(body, new RegExp(`^- ${id} Task ${id.at(-1)} \\(integrated ${p.integrated[id]}\\)$`, 'm'));
    assert.doesNotMatch(res.stdout, /Also on|warning/);
    const gh = out.find((l) => l.startsWith('gh pr create'));
    assert.ok(gh.startsWith('gh pr create --base main --head staging --title '), gh);
    if (process.platform !== 'win32') assert.deepEqual(words(out), ['--base', 'main', '--head', 'staging', '--title', title, '--body', body.trim()]);
    assert.ok(out.includes('hb task landed DH-1 DH-2 --on main --commit <merge-commit> --channel "<words>" --as <actor>'), res.stdout);
    // Nothing was created or changed: only origin's remote-tracking refs may have moved, and no hosting program ran.
    assert.deepEqual(snap(), before);
    assert.equal(fs.existsSync(g.mark), false);
  });

  test('a task named once is promoted alone, the other accepted task on staging is listed as not covered, and a stale local copy of staging does not make a DONE task look unfinished', () => {
    const p = built();
    git(p.project, 'update-ref', '-d', 'refs/remotes/origin/staging');
    const out = lines(p, ['DH-2', 'DH-2']);
    assert.ok(out.includes('Promote DH-2 from staging to main'));
    assert.ok(out.includes(`- DH-2 Task 2 (integrated ${p.integrated['DH-2']})`));
    assert.deepEqual(after(out.join('\n'), `${HEADING}:`).split('\n\n')[1].split('\n'), [`- ${p.integrated['DH-1'].slice(0, 12)} integrate DH-1`]);
  });

  test('lists each first-parent commit of staging outside the named ranges, warns that the pull request carries them, and quotes them for a shell', () => {
    const p = built();
    const merge = integrate(p, 'DH-3', 'staging');
    const subject = 'release 1.2: don\'t "break" $HOME `x` & y; \\n';
    const activation = pushCommit(p, 'staging', subject);
    const out = lines(p, ['DH-1', 'DH-2']);
    const text = out.join('\n');
    const section = after(text, `${HEADING}:`).split('\n\n')[1].split('\n');
    assert.deepEqual(section, [`- ${merge.slice(0, 12)} integrate DH-3`, `- ${activation.slice(0, 12)} ${subject}`]);
    assert.ok(!section.some((l) => l.includes(p.integrated['DH-1'].slice(0, 12)) || l.includes(p.integrated['DH-2'].slice(0, 12))));
    assert.ok(out.some((l) => l.startsWith('warning: ') && l.includes('carries 2 commits of staging') && l.includes(HEADING)), text);
    if (process.platform !== 'win32') {
      const [, , , , , title, , body] = words(out);
      assert.equal(title, 'Promote DH-1, DH-2 from staging to main');
      assert.match(body, /^- DH-1 Task 1 \(integrated /m);
      assert.ok(body.endsWith(`- ${activation.slice(0, 12)} ${subject}`), body);
    }
    // The task whose merge is on staging is the one named: its own commit is then covered, the other is not.
    accept(p, 'DH-3');
    const only = lines(p, ['DH-3']).join('\n');
    assert.match(only, new RegExp(`- ${activation.slice(0, 12)} release 1.2`));
    assert.doesNotMatch(only, /integrate DH-3\n/);
    assert.match(only, /carries 3 commits/);
  });

  test('refuses with every cause when a task is not DONE, whether it waits for its integration or for its acceptance, or does not exist', () => {
    const p = built();
    assert.deepEqual(causes(p, ['DH-1', 'DH-3', 'DH-9']), ['DH-9: no task DH-9', 'DH-3: it is VERIFY, not DONE; a task is promoted after its owner accepted it']);
    integrate(p, 'DH-3', 'staging');
    assert.deepEqual(causes(p, ['DH-3', 'DH-1']), ['DH-3: it is ACCEPTANCE, not DONE; a task is promoted after its owner accepted it']);
  });

  test('refuses when the accepted verifies name different integration branches or one equal to --to', () => {
    const p = built();
    integrate(p, 'DH-3', 'release');
    accept(p, 'DH-3');
    const mixed = causes(p, ['DH-1', 'DH-3']);
    assert.deepEqual(mixed, ['the accepted verifies name different integration branches (DH-1 staging, DH-3 release); promote the tasks of one branch at a time']);
    const same = causes(p, ['DH-1', 'DH-2'], 'staging');
    assert.equal(same.length, 2);
    assert.match(same[0], /^DH-1: its accepted verify names staging as its integration branch, the same as --to/);
    assert.match(same[1], /^DH-2: /);
  });

  test('refuses when a commit is already on origin\'s to branch or a landing on it is recorded, naming each task', () => {
    const p = built();
    // DH-1's commit reaches main by a fast-forward.
    git(p.project, 'push', '-q', 'origin', `${p.integrated['DH-1']}:refs/heads/main`);
    const onMain = causes(p, ['DH-1', 'DH-2']);
    assert.deepEqual(onMain, [`DH-1: its integrated commit ${p.integrated['DH-1']} is already on origin/main`]);
    // DH-2 is recorded as landed on main by a commit there; the record is DH-917's landing receipt.
    const merged = pushCommit(p, 'main', 'merged by pull request');
    task(p.project, ['landed', 'DH-2', '--on', 'main', '--commit', merged, '--channel', 'chat: merged'], { as: COORD });
    const landed = causes(p, ['DH-2']);
    assert.equal(landed.length, 1);
    assert.match(landed[0], new RegExp(`^DH-2: a landing on main is recorded for it already \\(commit ${merged.slice(0, 12)}, receipt `));
  });

  test('refuses when origin has no from branch or no to branch', () => {
    const p = built();
    assert.deepEqual(causes(p, ['DH-1', 'DH-2'], 'nowhere'), ['origin has no branch nowhere']);
    git(p.project, 'push', '-q', 'origin', ':refs/heads/staging');
    assert.ok(causes(p, ['DH-1'], 'main').includes('origin has no branch staging'));
    assert.deepEqual(causes(p, ['DH-1'], 'nowhere').filter((c) => c.startsWith('origin has no')), ['origin has no branch nowhere', 'origin has no branch staging']);
  });

  test('reads the verify the owner accepted, not a later direct receipt the ledger does not count', () => {
    const p = built();
    // A direct receipt by a stranger that is valid but for its actor, which names another integrated commit and a branch origin lacks.
    // hb task record refuses the type, so it is added to origin's ledger by hand, on top of what is there.
    const ref = 'refs/remotes/origin/hb/backlog';
    git(p.project, 'fetch', '-q', 'origin', `+refs/heads/hb/backlog:${ref}`);
    const [file, text] = receiptFile('DH-1', 'direct', 'claude:stranger', 900, {
      route: 'direct', taskVersion: task(p.project, ['show', 'DH-1', '--json']).version, integrated: p.integrated['DH-2'], integration: 'elsewhere',
      range: { base: git(p.project, 'rev-parse', 'origin/main'), head: p.integrated['DH-2'] }, files: ['a.txt'], implementers: ['codex:w1'],
      review: { receipt: 'receipts/DH-1/none.json', reviewer: 'claude:reviewer' }, checksCommit: p.integrated['DH-2'], checks: [{ name: 'test', command: 'npm test', exitCode: 0 }], channel: 'chat: stray',
    }, 'owner');
    importCommits(p.project, ref, [{ files: { [file]: text }, message: 'a stray direct record' }]);
    git(p.project, 'push', '-q', 'origin', `${ref}:refs/heads/hb/backlog`);
    // The premise: it is the last verify or direct row of the history, and `show` still names the accepted verify.
    const history = task(p.project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'verify' || r.type === 'direct');
    assert.deepEqual(history.map((r) => r.type), ['verify', 'direct']);
    assert.equal(task(p.project, ['show', 'DH-1', '--json']).accepted, history[0].receipt);

    const out = lines(p, ['DH-1']);
    assert.ok(out.includes(`- DH-1 Task 1 (integrated ${p.integrated['DH-1']})`), out.join('\n'));
    assert.ok(!out.join('\n').includes('elsewhere'));
  });

  test('hb task show --json has `accepted`: the path of the owner\'s verify receipt once accepted, null before', () => {
    const p = built();
    const accepted = (id) => task(p.project, ['show', id, '--json']).accepted;
    const verify = (id) => task(p.project, ['history', '--task', id, '--json']).history.findLast((r) => r.type === 'verify').receipt;
    assert.equal(accepted('DH-3'), null);
    integrate(p, 'DH-3', 'staging');
    assert.equal(accepted('DH-3'), null);
    accept(p, 'DH-3');
    assert.equal(accepted('DH-3'), verify('DH-3'));
    assert.equal(accepted('DH-1'), verify('DH-1'));
  });

  test('refuses, naming no commit, when the installed task script does not report `accepted`', () => {
    const p = built();
    const script = statePath(p.project, 'bin/commands/reading.mjs');
    const source = fs.readFileSync(script, 'utf8');
    assert.ok(source.includes('accepted: accepted ?? null, '));
    fs.writeFileSync(script, source.replace('accepted: accepted ?? null, ', ''));
    assert.deepEqual(causes(p, ['DH-1']), ['DH-1: the task script installed here does not report the receipt its owner accepted; run hb apply']);
  });

  test('rejects arguments that are not task ids or branch names before reading anything', () => {
    const p = built();
    assert.throws(() => promote(p.project, { tasks: ['DH-1', '--x'], to: 'main' }), /--x is not a task id/);
    assert.throws(() => promote(p.project, { tasks: ['DH-1'], to: 'a..b' }), /--to is a branch name, not a\.\.b/);
  });
});

describe('hb promote on the command line', () => {
  const hb = (args, cwd, env = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });

  test('a refusal exits 1 with every cause on stderr, and prints no command line to run', () => {
    const p = built();
    const g = stub();
    const res = hb(['promote', 'DH-1', 'DH-3', '--to', 'main', '--project', p.project], p.project, { PATH: `${g.dir}${path.delimiter}${process.env.PATH}` });
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /^hb: cannot promote DH-1 DH-3 to main; nothing to run:\n {2}DH-3: it is VERIFY, not DONE; a task is promoted after its owner accepted it\n$/);
    assert.doesNotMatch(res.stderr, /gh pr create|hb task landed/);
    assert.equal(fs.existsSync(g.mark), false);
  });

  test('without a task or --to it exits 2 with the usage; it is in hb --help and has its own help', () => {
    for (const args of [['promote', '--to', 'main'], ['promote', 'DH-1']]) {
      const res = hb(args, tmp());
      assert.equal(res.status, 2, args.join(' '));
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, 'hb: usage: hb promote <task>... --to <branch>\n');
    }
    const all = hb(['--help'], tmp());
    assert.equal(all.status, 0);
    assert.match(all.stdout, /^ {2}promote <task>\.\.\. --to <branch> /m);
    const one = hb(['promote', '--help'], tmp());
    assert.equal(one.status, 0);
    assert.match(one.stdout, /^usage: hb promote <task>\.\.\. --to <branch>$/m);
    assert.match(one.stdout, /^example: hb promote APP-3 APP-4 --to main$/m);
  });

  test('counts as a read in the agent-session gate', () => {
    assert.equal(readsOnly('promote', [], {}), true);
    assert.equal(readsOnly('promote', ['DH-1'], { to: 'main' }), true);
  });
});
