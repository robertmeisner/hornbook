// Other clones after hb task redact (DH-2192): a clone at or behind the replaced head reads the recorded rewrite as a
// note, a clean backlog/ checkout follows the new history before a write, and unsaved edits refuse the write unpushed.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { clone, git, ledgerTip, makeProject, run, snapshot, task, taskPath, tmp } from './backlog-helpers.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const S = 'Zebra-Quartz-7781';
const CO = 'claude:coord';
const FRESH = { HB_FETCH_WINDOW: '0' };

// The redacting project and two other clones: `behind` last saw the ledger one commit before the replaced head, `at`
// last saw the replaced head itself. S reached DH-1's card before both, so the rewrite replaces both clones' tips.
const fixture = () => snapshot('redact-clones', () => {
  const p = makeProject();
  const { root, remote, project } = p;
  task(project, ['init', '--prefix', 'DH'], { as: CO });
  task(project, ['role-default', 'coordinator=claude:coord', 'po=claude:coord', 'implementer=pool:agents'], { as: CO });
  task(project, ['new', 'Task 1'], { as: CO });
  task(project, ['lesson', `keep ${S} out of the log`, '--task', 'DH-1'], { as: CO });
  task(project, ['new', 'Task 2'], { as: CO });
  const behind = clone(root, remote, 'behind');
  task(behind, ['init'], { as: CO });
  task(behind, ['verify', '--json'], { anyExit: true, env: FRESH });
  task(project, ['lesson', 'a second note', '--task', 'DH-2'], { as: CO });
  const at = clone(root, remote, 'at');
  task(at, ['init'], { as: CO });
  task(at, ['verify', '--json'], { anyExit: true, env: FRESH });
  return p;
});

// Redacts S in the project and returns the replaced and the new head.
function redacted() {
  const p = fixture();
  const replaced = ledgerTip(p.remote);
  const f = path.join(tmp(), 'strings.txt');
  fs.writeFileSync(f, `${S}\n`);
  const res = run(p.project, ['redact', '--strings', f, '--yes'], { as: CO, env: FRESH });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  return { ...p, behind: path.join(p.root, 'behind'), at: path.join(p.root, 'at'), replaced, head: ledgerTip(p.remote) };
}

const verify = (project) => task(project, ['verify', '--json'], { anyExit: true, env: FRESH });
const lastSeen = (project) => fs.readFileSync(path.resolve(project, git(project, 'rev-parse', '--git-path', 'hb/ledger-tip')), 'utf8').trim();
// Every file of a backlog/ checkout but its .git link, as one text.
const checkoutText = (project) => fs.readdirSync(path.join(project, 'backlog'), { recursive: true })
  .map((f) => path.join(project, 'backlog', f)).filter((f) => !f.endsWith(`${path.sep}.git`) && fs.statSync(f).isFile())
  .map((f) => fs.readFileSync(f, 'utf8')).join('\n');

describe('other clones after a redaction', () => {
  test('1: a clone behind the replaced head reports the redaction as a note, and a history it does not record stays a problem', () => {
    const p = redacted();
    const old = lastSeen(p.behind);
    assert.equal(old, git(p.at, 'rev-parse', `${p.replaced}^`), 'the behind clone last saw the commit before the replaced head');
    const res = verify(p.behind);
    assert.deepEqual(res.problems, []);
    assert.equal(res.ok, true);
    assert.ok(res.notes.length >= 2 && res.notes.every((n) => /redaction receipts\/_global\/\S+-redaction-/.test(n)), JSON.stringify(res.notes));
    // A last-seen tip outside the replaced history, here a commit on top of the old tip that origin never had, is still a force push.
    const env = { ...process.env, GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' };
    const stray = execFileSync('git', ['commit-tree', `${old}^{tree}`, '-p', old, '-m', 'stray'], { cwd: p.behind, encoding: 'utf8', env, windowsHide: true }).trim();
    fs.writeFileSync(path.resolve(p.behind, git(p.behind, 'rev-parse', '--git-path', 'hb/ledger-tip')), `${stray}\n`);
    const forced = verify(p.behind);
    assert.equal(forced.ok, false);
    assert.ok(forced.problems.some((x) => x.startsWith(`ledger was force-pushed: last seen ${stray.slice(0, 12)}`)), JSON.stringify(forced.problems));
  });

  test('2: a clean backlog/ checkout at the replaced head moves to the new history before the next write', () => {
    const p = redacted();
    assert.ok(checkoutText(p.at).includes(S), 'the checkout holds the string before the write');
    const res = run(p.at, ['lesson', 'a later note', '--task', 'DH-2'], { as: CO, env: FRESH });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.ok(!checkoutText(p.at).includes(S), 'a file of backlog/ still holds the string');
    const tip = ledgerTip(p.remote);
    assert.equal(git(p.remote, 'rev-parse', `${tip}^`), p.head, 'the lesson lands on the redacted head');
    assert.equal(git(path.join(p.at, 'backlog'), 'rev-parse', 'HEAD'), tip);
    assert.deepEqual(verify(p.at).problems, []);
  });

  test('3 and 4: unsaved edits in a checkout at the replaced head refuse the save before any push, and stay', () => {
    const p = redacted();
    const edits = ['DH-1', 'DH-2'].map((id) => {
      const file = taskPath(p.at, id);
      fs.appendFileSync(file, `\nedited ${id}\n`);
      return [file, fs.readFileSync(file, 'utf8')];
    });
    const res = run(p.at, ['save', 'DH-2'], { as: CO, env: FRESH });
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, /redaction/);
    for (const [file] of edits) assert.ok(res.stderr.includes(`backlog/${path.relative(path.join(p.at, 'backlog'), file).replaceAll(path.sep, '/')}`), res.stderr);
    assert.match(res.stderr, /git -C backlog reset/);
    assert.equal(ledgerTip(p.remote), p.head, 'the remote branch moved');
    // 4: each edited card keeps its edit.
    for (const [file, text] of edits) assert.equal(fs.readFileSync(file, 'utf8'), text);
  });
});
