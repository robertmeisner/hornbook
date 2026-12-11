// DH-1892: when origin's hb/backlog moves between the listing and the removal, hb clean --yes reads again only the
// ledger facts the move can change, keeps the items whose answer changed with a reason ending "since the listing",
// removes the rest under the lock, and gives up after 3 lock attempts on a ledger that keeps moving.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, importCommits, makeProject, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanRemove } from '../src/clean.mjs';
import { statePath } from '../src/names.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The fake Archon: a link to node under tools/archon that prints this test's run list.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8')); process.exit(0); }\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

// One project for the file, its origin a local bare repository: DH-1 CLOSED and DH-2 IDEA on the fetched ledger.
const PO = 'human:robert';
const { project, remote } = makeProject();
task(project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
const md = path.join(TEST_TMP, 'backlog.md');
fs.writeFileSync(md, '## DH-1: Closed\n\n- **Outcome:** dropped.\n\n## DH-2: Open\n\n- **Outcome:** later.\n');
task(project, ['migrate', md, '--stage', 'DH-1=IDEA', '--stage', 'DH-2=IDEA', '--po', PO, '--coordinator', 'claude:coord'], { as: 'claude:coord' });
task(project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'Not needed.'], { as: PO });
fs.mkdirSync(statePath(project, 'releases/test'), { recursive: true });
fs.writeFileSync(statePath(project, 'active.json'), JSON.stringify({ release: 'test' }));
fs.writeFileSync(statePath(project, 'releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
fs.writeFileSync(RUNS, JSON.stringify({ runs: [], total: 0, scopeFallback: false }));

// Commits files (path -> text) on origin's hb/backlog, as another ledger writer would.
const pushLedger = (files) => importCommits(remote, 'refs/heads/hb/backlog', [{ files, message: 'ledger update' }]);
const branches = () => new Set(git(project, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads').split('\n'));
const named = (items, name) => items.find((i) => i.name === name || i.branch === name);

test('a receipt naming a listed run branch, added after the listing, keeps that branch; the other listed items go', () => {
  for (const b of ['hb/hornbook-task-4001', 'hb/hornbook-task-4002']) git(project, 'branch', b, 'main');
  const receipt = 'receipts/DH-77/20260101T000000000Z-claim-aaaaaaaa.json';
  const r = cleanRemove(project, { beforeRemove: ({ remove }) => {
    assert.ok(named(remove, 'hb/hornbook-task-4001') && named(remove, 'hb/hornbook-task-4002'), 'both branches are listed for removal');
    pushLedger({ [receipt]: JSON.stringify({ type: 'claim', task: 'DH-77', branch: 'hb/hornbook-task-4001', baseline: 'main' }) });
  } });
  assert.equal(named(r.failed, 'hb/hornbook-task-4001')?.reason, `named by receipt ${receipt} since the listing`);
  assert.ok(named(r.removed, 'hb/hornbook-task-4002'), JSON.stringify(r.failed));
  assert.ok(branches().has('hb/hornbook-task-4001'));
  assert.ok(!branches().has('hb/hornbook-task-4002'));
});

test('under --archive, a CLOSED task\'s worktree is kept with the task\'s new stage when the task is reopened after the listing', () => {
  const dir = path.join(TEST_TMP, 'wt', 'closed');
  git(project, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-4101', dir, 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'stray work');
  const listed = git(project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).find((l) => fs.realpathSync(l) === fs.realpathSync(dir));
  fs.writeFileSync(RUNS, JSON.stringify({ runs: [{ id: id(1), workflow_name: 'hornbook-task', status: 'completed', working_path: listed, user_message: 'Backlog task DH-1 (version 0a147b3a180d): a task' }], total: 1, scopeFallback: false }));
  fs.writeFileSync(statePath(project, 'runs.jsonl'), `${JSON.stringify({ run: id(1), verdict: 'passed' })}\n`);
  git(project, 'branch', 'hb/hornbook-task-4102', 'main');
  const r = cleanRemove(project, { archive: true, now: new Date('2026-01-02T12:00:00Z'), beforeRemove: ({ remove }) => {
    assert.match(remove.find((i) => i.kind === 'worktree' && i.path === listed)?.reason ?? '', /task DH-1 is CLOSED/);
    task(project, ['reopen', 'DH-1', '--channel', 'chat: "we want it after all"'], { as: PO });
  } });
  const kept = r.failed.find((i) => i.kind === 'worktree' && i.path === listed);
  const stage = task(project, ['status', 'DH-1', '--json']).stage;
  assert.notEqual(stage, 'CLOSED');
  assert.equal(kept?.reason, `task DH-1 is ${stage} since the listing`, JSON.stringify(r.failed));
  assert.ok(fs.existsSync(dir));
  assert.ok(!fs.existsSync(statePath(project, 'archive')), 'nothing is archived');
  assert.ok(named(r.removed, 'hb/hornbook-task-4102'), JSON.stringify(r.failed));
});

test('a ledger that moves again before every lock attempt stops every removal after 3 attempts', () => {
  git(project, 'branch', 'hb/hornbook-task-4201', 'main');
  const attempts = [];
  const r = cleanRemove(project, { beforeLock: (n) => { attempts.push(n); pushLedger({ 'note.txt': `move ${n}\n` }); } });
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.deepEqual(r.removed, []);
  assert.ok(named(r.failed, 'hb/hornbook-task-4201'));
  assert.equal(r.failed.length, r.remove.length);
  for (const i of r.failed) assert.match(i.reason, /^origin's hb\/backlog moved before each of 3 lock attempts \(last expected [0-9a-f]{40}, found [0-9a-f]{40}\)$/, i.reason);
  assert.ok(branches().has('hb/hornbook-task-4201'));
});
