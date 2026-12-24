import { extractGitTree } from './archive-fixture.mjs';
// DH-2140: an all-task handover stores its frozen list of task ids once, as handover-selections/<sha256>.json, and each
// receipt names it, so a handover adds a small, fixed amount per task instead of the whole list per task.
import { historicalRevision, handover } from './historical-revision.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtures, task, run, tmp, writeJsonFile, git, importCommits, taskFile } from './backlog-helpers.mjs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { effectiveRoles } from '../components/backlog/lib/state.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREVIOUS = historicalRevision(REPO, handover); // release 0.12.503, the claim baseline and rollback target
const N = 300, old = 'claude:coord', next = 'codex:new', ref = 'refs/heads/hb/backlog';
const roles = ['po', 'owner', 'coordinator', 'implementer'];
const authorization = (words) => ({ owner: 'human:robert', delegate: next, roles, tasks: ['*'], words, source: 'owner chat 2026-12-14' });
const handoverAll = (p, words) => {
  const res = run(p.project, ['handover', '*', '--authorization', writeJsonFile(tmp(), 'authorization.json', authorization(words)), '--json'], { as: next, cli: true });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
};
// The files a ledger commit added, with their text.
const added = (repo, commit) => git(repo, 'diff-tree', '--no-commit-id', '--name-only', '-r', '--diff-filter=A', commit).split('\n').filter(Boolean)
  .map((file) => [file, git(repo, 'show', `${commit}:${file}`)]);
const show = (p, id) => task(p.project, ['show', id, '--json']);

// A ledger of N (or `count`) tasks owned by human:robert, DH-1 claimed (so path-ownership has a claim to answer for) and DH-2 to the last
// written in one imported commit that carries the task script's trailers, as hb task verify requires.
function ledger(count = N) {
  const p = fixtures.claimed();
  importCommits(p.remote, ref, [{ message: 'tasks\n\nHb-Actor: claude:coord\nHb-Release: test\nHb-Script: test',
    files: Object.fromEntries(Array.from({ length: count - 1 }, (_, i) => taskFile(`DH-${i + 2}`))) }]);
  return p;
}

let shared = null;
const first = () => (shared ??= (() => {
  const p = ledger();
  const result = handoverAll(p, 'Appoint codex:new to all four roles for every current task.');
  return { p, result, files: added(p.remote, result.ledger) };
})());

test('AC1: a handover of every task writes receipts under 2 KB each', () => {
  const { result, files } = first();
  assert.equal(result.selection.tasks.length, N);
  const receipts = files.filter(([f]) => f.startsWith('receipts/'));
  assert.equal(receipts.length, N);
  for (const [f, text] of receipts) assert.ok(Buffer.byteLength(text) < 2048, `${f} is ${Buffer.byteLength(text)} bytes`);
});

const recordOf = (files) => {
  const records = files.filter(([f]) => f.startsWith('handover-selections/'));
  assert.equal(records.length, 1);
  const [[name, text]] = records;
  const hash = name.match(/^handover-selections\/([0-9a-f]{64})\.json$/)?.[1];
  assert.ok(hash, name);
  return { hash, text };
};

test('AC2: the first handover stores its list once and every receipt names it', () => {
  const { p, result, files } = first();
  const { hash, text } = recordOf(files);
  assert.deepEqual(JSON.parse(text).tasks, result.selection.tasks);
  for (const [f, t] of files.filter(([file]) => file.startsWith('receipts/'))) {
    const r = JSON.parse(t);
    assert.equal(r.selection.list, hash, f);
    assert.deepEqual(r.selection.tasks, [r.task], f);
    assert.deepEqual(r.selection.requested, ['*'], f);
  }
  for (const role of roles) assert.equal(show(p, 'DH-1').roles[role].holder, next);
});

test('AC4: the previous release reads the new receipts and counts them', () => {
  const { p } = first();
  const dir = path.join(tmp(), 'release $1');
  fs.mkdirSync(dir);
  extractGitTree(REPO, PREVIOUS, 'components/backlog', dir);
  const script = path.join(dir, 'components/backlog/task.mjs');
  const env = { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_PROJECT: p.project };
  const call = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: p.project, encoding: 'utf8', env, windowsHide: true });
  const verify = call('verify');
  assert.equal(verify.status, 0, `previous verify: ${verify.stderr}${verify.stdout}`);
  const owners = call('path-ownership', 'DH-1', 'docs/x.md', '--json');
  assert.equal(owners.status, 0, `previous path-ownership: ${owners.stderr}${owners.stdout}`);
  const shown = call('show', 'DH-1', '--json');
  assert.equal(shown.status, 0, shown.stderr);
  assert.equal(JSON.parse(shown.stdout).roles.coordinator.holder, next);
});

// The metrics replay's tip model gives every task its four roles through the receipt this handover wrote for it, and
// for the first, the second and the last task exactly the roles the live backlog shows.
function replayMatches(p, files, label) {
  const receipts = new Map(files.filter(([f]) => f.startsWith('receipts/')).map(([f]) => [f.split('/')[1], f]));
  const { tipModel } = readLedgerHistory(p.project);
  assert.equal(tipModel.tasks.size, N, label);
  for (const [id, replayed] of tipModel.tasks) {
    const held = effectiveRoles(tipModel, replayed);
    for (const role of roles) {
      assert.equal(held[role].holder, next, `${label} replay ${role} of ${id}`);
      assert.equal(held[role].via[next], receipts.get(id), `${label} replay receipt behind the ${role} of ${id}`);
    }
  }
  // Nothing changes the remote between these reads, so they reuse the handover's own fetch.
  const tip = git(p.project, 'rev-parse', 'refs/remotes/origin/hb/backlog');
  for (const id of ['DH-1', 'DH-2', `DH-${N}`]) {
    const live = task(p.project, ['show', id, '--json'], { env: { HB_FETCH_WINDOW: '3600' } });
    assert.equal(live.ledger, tip, 'the live read is of the replayed tip');
    assert.deepEqual(effectiveRoles(tipModel, tipModel.tasks.get(id)), live.roles, `${label} replay roles of ${id}`);
  }
}

test('AC5: the metrics replay counts the handover as the live backlog does', () => {
  const { p, files } = first();
  replayMatches(p, files, 'whole');
});

test('AC2: a second handover of the same tasks reuses the record, and an incremental replay still counts it (AC5)', () => {
  const { p, result, files } = first();
  const { hash } = recordOf(files);
  const again = handoverAll(p, 'Appoint codex:new again to all four roles for every current task.');
  assert.notEqual(again.ledger, result.ledger);
  assert.deepEqual(again.selection.tasks, result.selection.tasks);
  const later = added(p.remote, again.ledger);
  assert.equal(later.filter(([f]) => f.startsWith('handover-selections/')).length, 0, 'the record is reused');
  const receipts = later.filter(([f]) => f.startsWith('receipts/'));
  assert.equal(receipts.length, N);
  for (const [f, t] of receipts) assert.equal(JSON.parse(t).selection.list, hash, f);
  replayMatches(p, later, 'incremental');
});

// AC3: a receipt whose shared list is missing, altered or does not name its task gives nobody a role.
test('AC3: a receipt whose shared list is missing, altered or lacks its task is ignored', () => {
  const handed = () => {
    const p = fixtures.tasks(2);
    const files = added(p.remote, handoverAll(p, 'Appoint codex:new to all four roles for every current task.').ledger);
    const [record] = files.filter(([f]) => f.startsWith('handover-selections/'));
    assert.ok(record, 'the handover wrote its shared list');
    const [receipt, text] = files.find(([f]) => f.startsWith('receipts/DH-1/'));
    return { p, record: record[0], receipt, text };
  };
  const ignored = (p, id, receipt) => {
    const shown = show(p, id);
    for (const role of roles) assert.notEqual(shown.roles[role].holder, next, `${id} ${role}`);
    assert.ok(shown.derived.ignored.some((r) => r.receipt === receipt && /selection|snapshot/.test(r.reason)), JSON.stringify(shown.derived.ignored));
  };
  const deleted = handed();
  importCommits(deleted.p.remote, ref, [{ files: { [deleted.record]: null } }]);
  ignored(deleted.p, 'DH-1', deleted.receipt);
  const altered = handed();
  importCommits(altered.p.remote, ref, [{ files: { [altered.record]: JSON.stringify({ tasks: ['DH-1'] }) } }]);
  ignored(altered.p, 'DH-1', altered.receipt);
  const absent = handed();
  const file = git(absent.p.remote, 'ls-tree', '-r', '--name-only', ref).split('\n').find((f) => /^tasks\/dh-2 - /.test(f));
  const r = JSON.parse(absent.text);
  const copied = { ...r, task: 'DH-3', scope: 'DH-3', selection: { ...r.selection, tasks: ['DH-3'] } };
  importCommits(absent.p.remote, ref, [{ files: {
    'tasks/dh-3 - Later.md': git(absent.p.remote, 'show', `${ref}:${file}`).replaceAll('DH-2', 'DH-3').replaceAll('dh-2', 'dh-3') + '\n',
    'receipts/DH-3/copied-handover.json': JSON.stringify(copied),
  } }]);
  ignored(absent.p, 'DH-3', 'receipts/DH-3/copied-handover.json');
});

// DH-2885: a named handover keeps its task list in each receipt; a replay works that list out once per receipt.
test('DH-2885: a replay writes out the task list of a named handover once per receipt, however often the configuration changes', (t) => {
  const p = ledger(20);
  const ids = Array.from({ length: 20 }, (_, i) => `DH-${i + 1}`);
  const words = { ...authorization('Appoint codex:new to all four roles for these twenty tasks.'), tasks: ids };
  const handed = run(p.project, ['handover', ...ids, '--authorization', writeJsonFile(tmp(), 'authorization.json', words), '--json'], { as: next, cli: true });
  assert.equal(handed.status, 0, handed.stderr);
  importCommits(p.remote, ref, [1, 2, 3].map((n) => ({ files: { 'hb.json': JSON.stringify({ integration: `main-${n}` }) } })));
  git(p.project, 'fetch', '-q', 'origin', `+${ref}:refs/remotes/origin/hb/backlog`);
  const stringify = JSON.stringify;
  let written = 0;
  t.mock.method(JSON, 'stringify', (value, ...rest) => {
    if (value && typeof value === 'object' && Array.isArray(value.requested) && Array.isArray(value.tasks) && value.ledger) written += 1;
    return stringify(value, ...rest);
  });
  const { tipModel } = readLedgerHistory(p.project);
  t.mock.restoreAll();
  for (const id of ids) assert.equal(effectiveRoles(tipModel, tipModel.tasks.get(id)).coordinator.holder, next, id);
  assert.equal(written, 20, 'once per receipt');
});
