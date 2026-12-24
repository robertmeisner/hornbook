// DH-40: writes never silently move a task back, --dry-run previews every write, and backlog/ follows the ledger.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { syncCheckout } from '../components/backlog/lib/ledger.mjs';
import { clone, fixtures, git, ledgerTip, run, sameInClone, task } from './backlog-helpers.mjs';

const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const taskFile = (p, id) => path.join(p, 'backlog/tasks', fs.readdirSync(path.join(p, 'backlog/tasks')).find((f) => f.startsWith(`${id.toLowerCase()} - `)));
const branches = (p) => git(p, 'ls-remote', 'origin', 'refs/heads/hb/task/*');
const checkoutHead = (p) => git(path.join(p, 'backlog'), 'rev-parse', 'HEAD');
const verifyFields = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json']).history.filter((r) => r.type === 'verify').at(-1).receipt;

// The state a dry run must leave as it found it.
const snapshot = (p, remote) => ({ tip: ledgerTip(remote), branches: branches(p), head: checkoutHead(p),
  files: fs.readdirSync(path.join(p, 'backlog/tasks')).map((f) => fs.readFileSync(path.join(p, 'backlog/tasks', f), 'utf8')) });

function expectRefused(p, remote, args, as, pattern) {
  const tip = ledgerTip(remote);
  const res = run(p, args, { as });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, pattern);
  assert.match(res.stderr, /reopen it with reject or scope-change, or change the task/);
  assert.equal(ledgerTip(remote), tip);
  // A dry run of the same write is refused with the same message and prints nothing.
  const dry = run(p, [...args, '--dry-run', '--json'], { as });
  assert.equal(dry.status, 1);
  assert.equal(dry.stdout, '');
  assert.equal(dry.stderr, res.stderr);
  return res.stderr;
}

describe('checkout sync', () => {
  test('saving edited files one by one keeps the checkout at the tip and the other edits intact', () => {
    const { root, remote, project } = fixtures.tasks(3);
    const files = ['DH-1', 'DH-2', 'DH-3'].map((id) => taskFile(project, id));
    const typed = files.map((f, i) => fs.readFileSync(f, 'utf8').replace(`Do DH-${i + 1}.`, `Do DH-${i + 1} with care.\r\n`));
    files.forEach((f, i) => fs.writeFileSync(f, typed[i]));
    for (let i = 0; i < 3; i++) {
      task(project, ['save', `DH-${i + 1}`], { as: 'claude:coord' });
      assert.equal(checkoutHead(project), ledgerTip(remote));
      for (let j = i + 1; j < 3; j++) assert.equal(fs.readFileSync(files[j], 'utf8'), typed[j]);
    }
    fs.writeFileSync(files[0], fs.readFileSync(files[0], 'utf8').replace('with care', 'with more care'));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.equal(checkoutHead(project), ledgerTip(remote));
    assert.equal(git(path.join(project, 'backlog'), 'status', '--porcelain'), '');
    const [a, b] = sameInClone(root, remote, project);
    assert.deepEqual(b, a);
  });

  test('an unsaved edit of a file changed on the ledger keeps the checkout behind, with recovery steps', () => {
    const { root, remote, project } = fixtures.tasks(2);
    const other = clone(root, remote, 'other');
    task(other, ['init'], { as: 'claude:coord' });
    const theirs = taskFile(other, 'DH-2');
    fs.writeFileSync(theirs, fs.readFileSync(theirs, 'utf8').replace('Do DH-2.', 'Do DH-2 their way.'));
    task(other, ['save', 'DH-2'], { as: 'claude:other' });
    const [one, two] = ['DH-1', 'DH-2'].map((id) => taskFile(project, id));
    const before = fs.readFileSync(two, 'utf8');
    const mine = before.replace('Do DH-2.', 'Do DH-2 my way.');
    fs.writeFileSync(two, mine);
    fs.writeFileSync(one, fs.readFileSync(one, 'utf8').replace('Do DH-1.', 'Do DH-1 too.'));
    const head = checkoutHead(project);
    const res = run(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.equal(res.status, 0, res.stderr);
    const rel = `tasks/${path.basename(two)}`;
    assert.ok(res.stderr.includes(`because unsaved edits also changed on the ledger: ${rel}`), res.stderr);
    // The note names the save, which joins the edit with the ledger; only a refused save lists the steps by hand (DH-2679).
    assert.match(res.stderr, /To update: hb task save DH-2 --as /);
    assert.doesNotMatch(res.stderr, /git -C backlog/);
    assert.equal(checkoutHead(project), head);
    assert.equal(fs.readFileSync(two, 'utf8'), mine);
    // Saving a task whose Description both sides changed is refused with the steps, and the checkout command runs as printed (DH-2677).
    const refusal = task(project, ['save', 'DH-2'], { as: 'claude:coord', fail: true });
    const [command] = refusal.match(/git -C backlog checkout -- .*?\.md"?/);
    const copied = spawnSync(command, { cwd: project, shell: true, encoding: 'utf8', windowsHide: true });
    assert.equal(copied.status, 0, `${command}\n${copied.stderr}`);
    assert.equal(fs.readFileSync(two, 'utf8'), before);
    assert.ok(refusal.includes(`git -C backlog checkout -- "${rel}"`), refusal);
    assert.ok(refusal.includes('git -C backlog merge --ff-only refs/remotes/origin/hb/backlog'), refusal);
    assert.match(refusal, /do not copy the old file over it/);
  });

  test('a saved file edited again before the checkout moves counts as a conflict', () => {
    const { project } = fixtures.tasks(1);
    const file = taskFile(project, 'DH-1');
    const rel = `tasks/${path.basename(file)}`;
    const committed = fs.readFileSync(file, 'utf8').replace('Do DH-1.', 'Do DH-1 again.');
    fs.writeFileSync(file, committed);
    // Commit the edit on the ledger without moving the checkout, as a write does before it syncs.
    const other = clone(path.dirname(project), path.join(path.dirname(project), 'remote.git'), 'o2');
    task(other, ['init'], { as: 'claude:coord' });
    fs.writeFileSync(taskFile(other, 'DH-1'), committed);
    task(other, ['save', 'DH-1'], { as: 'claude:coord' });
    git(project, 'fetch', '-q', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
    fs.writeFileSync(file, `${committed}typed later\n`);
    assert.deepEqual(syncCheckout(project, new Map([[rel, committed]])), { state: 'behind', conflicts: [rel] });
    assert.equal(fs.readFileSync(file, 'utf8'), `${committed}typed later\n`);
    fs.writeFileSync(file, committed);
    assert.deepEqual(syncCheckout(project, new Map([[rel, committed]])), { state: 'current', conflicts: [] });
    assert.equal(checkoutHead(project), git(project, 'rev-parse', 'refs/remotes/origin/hb/backlog'));
  });
});
