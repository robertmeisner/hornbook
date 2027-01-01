// hb task direct: a task delivered outside the workflows is recorded with its own range on the integration branch, an
// approving review of that head already on the ledger by someone else, and passed checks; it skips the groom, the
// separate READY approval, the claim and the run, and nothing else. Every gap is named and nothing is written.
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runSync } from '../components/backlog/task.mjs';
import { ensureCheckout } from '../components/backlog/lib/ledger.mjs';
import { normativeValues, parseTask, renderTask, taskFileName, taskVersion } from '../components/backlog/lib/format.mjs';
import { buildModel, countedReceipts, directGaps } from '../components/backlog/lib/state.mjs';
import { commitOnTaskBranch, fixtures, git, importCommits, link, makeReady, receiptFile, refine, run, stageOf, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const OWNER = 'human:robert';
const PO = 'claude:po';
const REVIEWER = 'claude:reviewer';
const ENV = { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0' };
// Reads reuse the clone's latest fetch: writes always fetch, so the origin refs are current without one per read.
const WINDOW = { HB_FETCH_WINDOW: '30' };
const read = (p, args, opts = {}) => task(p.project, args, { ...opts, env: { ...WINDOW, ...(opts.env ?? {}) } });

// n refined tasks written straight into the ledger with one fast-import (REFINING, as `new` and `refine` write them), a
// ledger-wide PO delegate, and commit i (work-i.txt) integrated on main for task DH-i.
const SECTIONS = { description: 'Do it.', scope: 'The change.', excluded: 'Everything else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: '' };
const taskMeta = (id) => ({ id, title: `Task ${id.slice(3)}`, status: 'REFINING', created_date: '2026-01-01', labels: [], dependencies: [], ordinal: Number(id.slice(3)),
  po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths: [`src/${id.toLowerCase()}`] });
function writtenTasks(n) {
  const p = fixtures.tasks(0);
  const at = new Date().toISOString();
  const files = {};
  for (let i = 1; i <= n; i++) {
    const id = `DH-${i}`;
    const text = renderTask(taskMeta(id), SECTIONS);
    const V = taskVersion(parseTask(text));
    files[`tasks/${taskFileName(id, `Task ${i}`)}`] = text;
    files[`versions/${V}.json`] = JSON.stringify({ version: V, values: normativeValues(parseTask(text)) });
    files[`receipts/${id}/00-draft.json`] = JSON.stringify({ task: id, type: 'draft', at, actor: { kind: 'agent', id: 'claude:coord', host: 'claude', model: 'unknown', session: 'unknown' }, role: 'drafter', harness: { release: 'unknown', scriptHash: 'test' }, taskVersion: V });
  }
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files, message: 'direct fixture' }]);
  git(p.project, 'fetch', '-q', 'origin');
  ensureCheckout(p.project);
  return p;
}
function project(n) {
  const p = writtenTasks(n);
  task(p.project, ['delegate', '*', '--role', 'po', '--delegate', PO, '--channel', 'chat: "you decide READY"'], { as: OWNER });
  const commits = [git(p.project, 'rev-parse', 'HEAD')];
  for (let i = 1; i <= n; i++) {
    fs.writeFileSync(path.join(p.project, `work-${i}.txt`), `done ${i}\n`);
    git(p.project, 'add', `work-${i}.txt`);
    git(p.project, 'commit', '-qm', `work ${i}`);
    commits.push(git(p.project, 'rev-parse', 'HEAD'));
  }
  git(p.project, 'push', '-q', 'origin', 'HEAD:main');
  const dir = tmp();
  const json = (name, data) => writeJsonFile(dir, name, data);
  const checks = json('checks.json', { commit: commits[n], checks: [{ name: 'unit tests', command: 'npm test', exitCode: 0 }] });
  const review = (id, i, as = REVIEWER, extra = {}) => task(p.project, ['record', id, 'review', '--file', json(`r-${id}-${as.replace(':', '-')}.json`, { base: commits[i - 1], head: commits[i], verdict: 'approve', findings: [], ...extra })], { as });
  const from = (lines) => { fs.writeFileSync(path.join(dir, 'from.txt'), `${lines.join('\n')}\n`); return path.join(dir, 'from.txt'); };
  return { ...p, commits, dir, json, checks, review, from };
}
// Through runSync, as hb task direct runs it in its own process: `live` is the tasks of the runs that have not ended.
const direct = (p, args, { as = PO, live = [], env = {} } = {}) => runSync(['direct', '--checks', p.checks, '--channel', 'chat 2026-11-11: "implement these directly"', ...args, '--as', as],
  { project: p.project, cwd: p.project, env: { ...ENV, ...env }, live });
const BUILDER = 'claude:builder';
const range = (p, i, j = i - 1) => ['--range', `${p.commits[j]}..${p.commits[i]}`, '--implementer', BUILDER];
const line = (p, i) => `DH-${i} ${p.commits[i - 1]} ${p.commits[i]} ${BUILDER}`;
const ledgerCommits = (p) => { git(p.project, 'fetch', '-q', 'origin'); return Number(git(p.project, 'rev-list', '--count', 'origin/hb/backlog')); };


test('uppercase immutable review counts normally and delivers directly without replay', () => {
  const p = project(1);
  makeReady(p.project, 'DH-1');
  task(p.project, ['claim', 'DH-1'], { as: PO });
  const base = read(p, ['status', 'DH-1', '--json']).batchBaseline;
  const head = commitOnTaskBranch(p.project, 'DH-1');
  task(p.project, ['record', 'DH-1', 'review', '--file', p.json('uppercase.json', { base, head, verdict: 'APPROVE', findings: [] })], { as: REVIEWER });
  const before = read(p, ['status', 'DH-1', '--json']);
  assert.equal(before.stage, 'VERIFY');
  assert.equal(before.reviewedHead, head);
  const receipt = read(p, ['history', 'DH-1', '--json']).history.findLast((r) => r.type === 'review').receipt;
  const blob = git(p.project, 'rev-parse', 'origin/hb/backlog:' + receipt);
  git(p.project, 'push', '-q', 'origin', 'HEAD:main');
  p.checks = p.json('uppercase-checks.json', { commit: head, checks: [{ name: 'unit tests', command: 'npm test', exitCode: 0 }] });
  const result = direct(p, ['DH-1', '--range', base + '..' + head, '--implementer', PO]);
  assert.equal(result.status, 0, result.stderr);
  const status = read(p, ['status', 'DH-1', '--json']);
  assert.equal(status.stage, 'ACCEPTANCE');
  assert.ok(status.gates.slice(0, 5).every((g) => g.ok && g.direct));
  const delivery = read(p, ['history', 'DH-1', '--json']).history.findLast((r) => r.type === 'direct').receipt;
  assert.equal(JSON.parse(git(p.project, 'show', 'origin/hb/backlog:' + delivery)).review.receipt, receipt);
  assert.equal(git(p.project, 'rev-parse', 'origin/hb/backlog:' + receipt), blob);
});

test('direct preserves case-compatible review and code-recheck receipts and missing/null defaults', () => {
  const cases = [
    ['review', 'approve'], ['review', 'Approve'],
    ['recheck', 'approve'], ['recheck', 'APPROVE'], ['recheck', 'aPpRoVe'],
    ['review', undefined], ['review', null],
  ];
  const p = project(cases.length);
  for (const [index, [type, verdict]] of cases.entries()) {
    const i = index + 1, id = 'DH-' + i;
    const payload = { base: p.commits[i - 1], head: p.commits[i], findings: [], verdict, ...(type === 'recheck' ? { subject: 'code' } : {}) };
    task(p.project, ['record', id, type, '--file', p.json('case-' + i + '.json', payload)], { as: REVIEWER });
    const receipt = read(p, ['history', id, '--json']).history.findLast((r) => r.type === type).receipt;
    const blob = git(p.project, 'rev-parse', 'origin/hb/backlog:' + receipt);
    const result = direct(p, [id, ...range(p, i)]);
    assert.equal(result.status, 0, type + ' ' + String(verdict) + ': ' + result.stderr);
    assert.equal(read(p, ['status', id, '--json']).stage, 'ACCEPTANCE');
    const delivery = read(p, ['history', id, '--json']).history.findLast((r) => r.type === 'direct').receipt;
    assert.equal(JSON.parse(git(p.project, 'show', 'origin/hb/backlog:' + delivery)).review.receipt, receipt);
    assert.equal(git(p.project, 'rev-parse', 'origin/hb/backlog:' + receipt), blob);
  }
});

test('explicit nonapproving review and code-recheck verdicts refuse direct without a write', () => {
  const p = project(1);
  let n = 0;
  for (const type of ['review', 'recheck']) {
    for (const verdict of ['reject', 'unknown', '', ' approve ', false, true, 0, ['approve'], { toLowerCase: 'approve' }]) {
      const payload = { base: p.commits[0], head: p.commits[1], findings: [], verdict, ...(type === 'recheck' ? { subject: 'code' } : {}) };
      // Put straight on the ledger, as an older release recorded it: hb task record refuses it now (DH-2701).
      const [file, text] = receiptFile('DH-1', type, REVIEWER, n++, payload, 'reviewer');
      importCommits(p.remote, 'refs/heads/hb/backlog', [{ files: { [file]: text } }]);
      const before = ledgerCommits(p);
      const result = direct(p, ['DH-1', ...range(p, 1)]);
      assert.equal(result.status, 1, type + ' ' + JSON.stringify(verdict) + ': ' + result.stdout);
      assert.match(result.stderr, /no approving review of/);
      assert.equal(ledgerCommits(p), before);
      assert.equal(stageOf(p.project, 'DH-1'), 'REFINING');
    }
  }
});

// DH-711: a direct record and a resume by the owner the project default names are judged by that owner, so they still
// count after the default changes hands (the owner in force goes into each receipt).
test('a direct record and a resume by the default owner stand after the owner default changes hands', () => {
  const p = project(1);
  refine(p.project, 'DH-1', OWNER, { owner: '' });
  task(p.project, ['role-default', 'owner=human:ann'], { as: 'human:ann' });
  p.review('DH-1', 1);
  const r = direct(p, ['DH-1', ...range(p, 1)], { as: 'human:ann' });
  assert.equal(r.status, 0, r.stderr);
  task(p.project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'human:ann' });
  assert.equal(read(p, ['status', 'DH-1', '--json']).condition, 'PAUSED');
  task(p.project, ['resume', 'DH-1', '--channel', 'chat: go on'], { as: 'human:ann' });
  task(p.project, ['role-default', 'owner=human:bob', '--channel', 'chat: "bob accepts from now on"'], { as: 'human:ann' });
  const s = read(p, ['status', 'DH-1', '--json']);
  assert.equal(s.stage, 'ACCEPTANCE');
  assert.notEqual(s.condition, 'PAUSED');
  const history = read(p, ['history', 'DH-1', '--json']).history;
  for (const type of ['direct', 'resume']) assert.equal(JSON.parse(git(p.project, 'show', `origin/hb/backlog:${history.find((x) => x.type === type).receipt}`)).owner, 'human:ann', type);
});

test('direct records each task with its range, ledger review and checks in one write, marked direct; its recorder accepts only as the owner or the owner\'s delegate', () => {
  const p = project(2);
  p.review('DH-1', 1);
  p.review('DH-2', 2);
  const before = ledgerCommits(p);
  const r = direct(p, ['--from', p.from([line(p, 1), line(p, 2)])]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^recorded DH-1, DH-2 as delivered directly, outside the workflows; each is at ACCEPTANCE/);
  assert.equal(ledgerCommits(p), before + 1);

  const status = read(p, ['status', 'DH-1', '--json']);
  assert.deepEqual([status.stage, status.route, status.direct.range, status.direct.files], ['ACCEPTANCE', 'direct', { base: p.commits[0], head: p.commits[1] }, ['work-1.txt']]);
  assert.ok(status.gates.slice(0, 5).every((g) => g.ok && g.direct));
  assert.match(read(p, ['show', 'DH-1']), new RegExp(`^delivered directly, outside the workflows: receipts/DH-1/\\S+-direct-\\S+\\.json; range ${p.commits[0]}\\.\\.${p.commits[1]}; implementers claude:builder; review receipts/DH-1/\\S+-review-\\S+\\.json; checks on ${p.commits[2]}: unit tests \\(npm test\\) exit 0; files: work-1\\.txt$`, 'm'));
  assert.match(read(p, ['list']), /^DH-1 +ACCEPTANCE .*Task 1 \(direct\)$/m);
  const brief = read(p, ['brief', '--json']);
  assert.deepEqual(brief.direct, ['DH-1', 'DH-2']);
  assert.match(brief.text, /^direct 2, delivered outside the workflows; still open: DH-1, DH-2$/m);
  const receipt = read(p, ['history', 'DH-1', '--json']).history.find((x) => x.type === 'direct').receipt;
  const stored = JSON.parse(git(p.project, 'show', `origin/hb/backlog:${receipt}`));
  assert.deepEqual([stored.actor.id, stored.role, stored.integration, stored.implementers, stored.review.reviewer, stored.checksCommit, stored.checks],
    [PO, 'po', 'main', [BUILDER], REVIEWER, p.commits[2], [{ name: 'unit tests', command: 'npm test', exitCode: 0 }]]);

  // The recorder is neither the owner nor the owner's delegate for every task: someone else accepts.
  assert.match(task(p.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: PO, fail: true }), /claude:po recorded DH-1 as delivered directly and may not also accept it; the owner \(human:robert\)/);
  task(p.project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: OWNER });
  assert.equal(stageOf(p.project, 'DH-1'), 'DONE');
  // The brief counts both and names only the one still open; its JSON holds both (DH-2870).
  const half = read(p, ['brief', '--json']);
  assert.deepEqual(half.direct, ['DH-1', 'DH-2']);
  assert.match(half.text, /^direct 2, delivered outside the workflows; still open: DH-2$/m);
  assert.match(half.short, /^direct: 2 — DH-2$/m);
  assert.match(fs.readFileSync(taskPath(p.project, 'DH-1'), 'utf8'), new RegExp(`^direct: receipt: .*range: ${p.commits[0]}\\.\\.${p.commits[1]}; integration: main; by: claude:po;`, 'm'));
  // With the owner's delegation for every task it may, and the acceptance says the record and it are by one delegate.
  task(p.project, ['delegate', '*', '--role', 'owner', '--delegate', PO, '--channel', 'chat: "accept for me"'], { as: OWNER });
  const accepted = run(p.project, ['accept', 'DH-2', '--channel', 'chat: accepted'], { as: PO });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stderr, /note: the direct record receipts\/DH-2\/\S+ and this acceptance are by the same ledger-wide delegate of the owner, claude:po/);
  assert.equal(stageOf(p.project, 'DH-2'), 'DONE');
  const none = read(p, ['brief', '--json']);
  assert.match(none.text, /^direct 2, delivered outside the workflows; still open: none$/m);
  assert.match(none.short, /^direct: 2$/m);

  // history <id> shows that task only; two ids or an unknown id are refused (DH-440).
  assert.ok(read(p, ['history', 'DH-1', '--json']).history.every((x) => x.task === 'DH-1'));
  assert.match(read(p, ['history', 'DH-1', 'DH-2'], { fail: true }), /usage: history \[<id> \| --task <id>\]/);
  assert.match(read(p, ['history', 'DH-99'], { fail: true }), /no task DH-99/);
});

test('the accept line next-step prints for a direct task names its direct record and is accepted as printed', () => {
  const p = project(1);
  p.review('DH-1', 1);
  const r = direct(p, ['DH-1', ...range(p, 1)]);
  assert.equal(r.status, 0, r.stderr);
  const { steps: [step] } = read(p, ['next-step', 'DH-1', '--json'], { as: OWNER });
  const line = step.lines.find((l) => l.startsWith('hb task accept DH-1 '));
  assert.match(line ?? '', /--expect-verify receipts\/DH-1\/\S+-direct-\S+\.json --expect-integrated [0-9a-f]{40} /, step.lines.join('\n'));
  // The line as printed, with only the decision's words filled in.
  const args = line.replace('<the decision and where it was said>', 'chat: accepted as printed').match(/"[^"]*"|\S+/g).slice(2).map((a) => a.replace(/^"|"$/g, ''));
  const accepted = run(p.project, args);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(stageOf(p.project, 'DH-1'), 'DONE');
});

test('direct refuses, naming each gap, a task with no Description, an unadjudicated finding, paused, a parent, closed, claimed, in a run or past VERIFY', () => {
  const p = project(9);
  const dir = p.dir;
  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'wrong' }] })], { as: REVIEWER, env: { HB_SESSION: 's-rev' } });
  p.review('DH-2', 2, REVIEWER, { verdict: 'APPROVE', findings: [{ id: 'B1', severity: 'blocker', text: 'breaks' }] });
  task(p.project, ['pause', 'DH-3', '--reason', 'waiting'], { as: OWNER });
  refine(p.project, 'DH-4', 'claude:coord', { description: '' });
  link(p.project, 'DH-6', 'DH-5');
  task(p.project, ['close', 'DH-7', '--kind', 'obsolete', '--reason', 'Gone.'], { as: OWNER });
  makeReady(p.project, 'DH-8');
  task(p.project, ['claim', 'DH-8'], { as: 'codex:w1' });
  const before = ledgerCommits(p);
  const all = p.from([1, 2, 3, 4, 5, 7, 8].map((i) => line(p, i)));
  const r = direct(p, ['--from', all], { live: ['DH-1'] });
  assert.equal(r.status, 1);
  for (const gap of [
    /DH-1: unadjudicated material findings receipts\/DH-1\/\S+#F1; adjudicate them/, /DH-1: it is in a run that has not ended/,
    /DH-2: unadjudicated material findings receipts\/DH-2\/\S+#B1/, /DH-2: no approving review of [0-9a-f]{12}/,
    /DH-3: it is paused/, /DH-4: its Description is empty/, /DH-5: it is a parent with children not done \(DH-6\)/,
    /DH-7: it is CLOSED/, /DH-8: it is claimed by codex:w1/,
  ]) assert.match(r.stderr, gap);
  assert.match(r.stderr, /nothing recorded/);
  assert.equal(ledgerCommits(p), before);

  // The tasks of unfinished runs come only from hb itself, in its own process: the script alone refuses.
  p.review('DH-9', 9);
  const alone = runSync(['direct', '--checks', p.checks, '--channel', 'c', ...range(p, 9), 'DH-9', '--as', PO], { project: p.project, cwd: p.project, env: ENV });
  assert.match(alone.stderr, /run it as hb task direct, not through the script alone/);
  assert.equal(direct(p, ['DH-9', ...range(p, 9)]).status, 0);
  assert.match(direct(p, ['DH-9', ...range(p, 9)]).stderr, /DH-9: it is already ACCEPTANCE/);
});

// Issue #461: who may record a direct delivery is asked before a range, a review or checks exist.
test('direct --preflight names, for each task, whether the actor may record it and what is open, and writes nothing', () => {
  const p = project(5);
  task(p.project, ['role-default', 'po=claude:other', '--channel', 'chat: "other decides"'], { as: OWNER });
  refine(p.project, 'DH-1', OWNER, { po: 'codex:coord' });
  task(p.project, ['delegate', 'DH-2', '--role', 'owner', '--delegate', 'codex:coord', '--channel', 'chat: "record this one"'], { as: OWNER });
  refine(p.project, 'DH-4', 'claude:coord', { description: '', dependencies: '[DH-3]' });
  task(p.project, ['pause', 'DH-4', '--reason', 'waiting'], { as: OWNER });
  link(p.project, 'DH-5', 'DH-3');
  // The script alone answers: no list of runs, checks file, range or channel is asked for.
  const ask = (args, as = 'codex:coord') => runSync(['direct', '--preflight', ...args, '--as', as], { project: p.project, cwd: p.project, env: ENV });
  const before = ledgerCommits(p);
  const mixed = ask(['DH-1', 'DH-2', 'DH-4', '--json']);
  assert.equal(mixed.status, 1, mixed.stderr);
  const { actor, eligible, tasks } = JSON.parse(mixed.stdout);
  assert.deepEqual([actor, eligible], ['codex:coord', false]);
  assert.deepEqual(tasks.map((t) => [t.id, t.eligible, t.role, t.po, t.owner]), [
    ['DH-1', true, 'po', 'codex:coord', OWNER], ['DH-2', true, 'owner', OWNER, OWNER], ['DH-4', false, null, OWNER, OWNER]]);
  assert.deepEqual([tasks[0].gaps, tasks[1].gaps], [[], []]);
  for (const gap of [/codex:coord may not record it; only its PO \(human:robert\)/, /it is paused/, /its Description is empty/, /dependency DH-3 is REFINING/]) assert.ok(tasks[2].gaps.some((g) => gap.test(g)), JSON.stringify(tasks[2].gaps));

  const allowed = ask(['DH-1', 'DH-2']);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.stdout, /^DH-1: codex:coord may record it as po$/m);
  // Being allowed is not being finished: a PO's paused task still exits 0, with the gap named.
  const open = ask(['DH-4'], PO);
  assert.equal(open.status, 0, open.stderr);
  assert.match(open.stdout, /^ {2}open: it is paused/m);
  assert.equal(ledgerCommits(p), before);
  // A parent is never recorded itself, and neither is a task that does not exist.
  assert.match(ask(['DH-3']).stdout, /it is a parent with children not done \(DH-5\)/);
  assert.match(ask(['DH-99']).stdout, /DH-99: .*there is no such task/);
  assert.doesNotMatch(ask(['DH-3']).stdout, /Ask a holder named above/, 'no holder can record a parent');
  // One record covers a whole batch, so a dependency inside it is not open.
  refine(p.project, 'DH-2', OWNER, { dependencies: '[DH-1]' });
  assert.match(ask(['DH-2']).stdout, /open: dependency DH-1 is REFINING/);
  assert.doesNotMatch(ask(['DH-1', 'DH-2']).stdout, /dependency/);
  assert.match(ask(['DH-1', 'DH-2'], PO).stdout, /open: dependency DH-1 is REFINING/, 'this actor may not record DH-1');
  // The delegates are named beside the holders, so the asker knows everybody who may.
  assert.match(ask(['DH-2'], 'human:nobody').stdout, /its PO \(human:robert\), its owner \(human:robert\) or a delegate either recorded \(claude:po, codex:coord\) may/);
  // It stays open when the batch cannot deliver it: the two wait for each other, or it is closed.
  refine(p.project, 'DH-1', OWNER, { po: 'codex:coord', dependencies: '[DH-2]' });
  const waiting = ask(['DH-1', 'DH-2']);
  const loop = waiting.stdout;
  assert.equal(waiting.status, 0, 'both may be recorded by this actor, so only the loop is in the way');
  assert.match(loop, /open: dependency DH-2 is/);
  assert.match(loop, /open: dependency DH-1 is/);
  refine(p.project, 'DH-1', OWNER, { po: 'codex:coord', dependencies: '[]' });
  // A task nobody can record any more is refused to its PO too.
  task(p.project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'Gone.'], { as: 'codex:coord' });
  const closed = ask(['DH-1', '--json']);
  assert.deepEqual([closed.status, JSON.parse(closed.stdout).tasks[0].eligible], [1, false]);
  assert.match(ask(['DH-1']).stdout, /^DH-1: it is CLOSED$/m);
  assert.match(ask(['DH-1', 'DH-2']).stdout, /open: dependency DH-1 is CLOSED/);
  // Evidence is not judged here, so none is taken: no one reads a preflight as a record.
  assert.match(ask(['DH-1', '--checks', p.checks]).stderr, /usage: direct --preflight <id>\.\.\./);
  assert.match(ask([]).stderr, /usage: direct --preflight <id>\.\.\./);

  // The record of the same tasks agrees: what preflight calls open is what it refuses, and it takes the rest.
  const q = project(15);
  const agree = (ids, gaps, ranges = {}) => {
    const asked = JSON.parse(runSync(['direct', '--preflight', ...ids, '--json', '--as', PO], { project: q.project, cwd: q.project, env: ENV }).stdout).tasks;
    const recorded = direct(q, ['--from', q.from(ids.map((id) => ranges[id] ?? line(q, Number(id.slice(3)))))]);
    assert.equal(recorded.status, gaps ? 1 : 0, recorded.stderr);
    if (!gaps) assert.deepEqual(asked.map((t) => t.gaps), ids.map(() => []));
    for (const [id, gap] of Object.entries(gaps ?? {})) {
      const open = asked.find((t) => t.id === id).gaps;
      assert.ok(open.length === 1 && gap.test(open[0]), `${id}: ${JSON.stringify(open)}`);
      assert.match(recorded.stderr.split('\n').find((l) => l.startsWith(`  ${id}: `)) ?? '', gap);
    }
  };
  const needs = (id, dep) => refine(q.project, id, OWNER, { dependencies: `[${dep}]` });
  const skip = (id, dependency) => task(q.project, ['override', id, '--dependency', dependency, '--reason', 'it can land first'], { as: 'claude:coord' });
  const found = (id) => read(q, ['history', id, '--json']).history.findLast((r) => r.type === 'review').receipt;
  for (const i of [1, 2, 3, 4, 5, 6, 8, 9, 11, 12]) q.review(`DH-${i}`, i);
  // Two tasks that wait for each other, one of them released from it by a recorded override.
  needs('DH-1', 'DH-2');
  needs('DH-2', 'DH-1');
  skip('DH-2', 'DH-1');
  agree(['DH-1', 'DH-2']);
  // A loop through a task that has landed.
  needs('DH-5', 'DH-3');
  skip('DH-5', 'DH-3');
  agree(['DH-5']);
  needs('DH-3', 'DH-4');
  needs('DH-4', 'DH-5');
  agree(['DH-3', 'DH-4']);
  // A loop through a parent stays closed; a parent whose children are all named is delivered with them.
  link(q.project, 'DH-8', 'DH-7');
  needs('DH-6', 'DH-7');
  needs('DH-8', 'DH-6');
  agree(['DH-6', 'DH-8'], { 'DH-6': /dependency DH-7 is in a cycle/, 'DH-8': /dependency DH-6 is in a cycle/ });
  // A parent whose children are all closed delivered nothing, so whoever waits for it still waits.
  needs('DH-8', '');
  task(q.project, ['close', 'DH-8', '--kind', 'obsolete', '--reason', 'not needed'], { as: PO });
  agree(['DH-6'], { 'DH-6': /dependency DH-7 is CLOSED/ });
  link(q.project, 'DH-11', 'DH-10');
  link(q.project, 'DH-12', 'DH-10');
  needs('DH-9', 'DH-10');
  agree(['DH-9', 'DH-11', 'DH-12']);
  // A finding a later review of the delivered range calls repaired, once somebody the record accepts wrote that review.
  const blocker = { verdict: 'request changes', findings: [{ id: 'B1', severity: 'blocker', text: 'breaks' }] };
  q.review('DH-13', 13, REVIEWER, blocker);
  const settles = { base: q.commits[12], coverage: [{ receipt: found('DH-13'), finding: 'B1', result: 'resolved' }] };
  const delivered = { 'DH-13': `DH-13 ${q.commits[12]} ${q.commits[14]} ${BUILDER}` };
  q.review('DH-13', 14, PO, settles);
  assert.match(runSync(['direct', '--preflight', 'DH-13', '--as', PO], { project: q.project, cwd: q.project, env: ENV }).stdout, /open: unadjudicated material findings \S+#B1/);
  q.review('DH-13', 14, 'claude:second', settles);
  // It names the range it judged the findings for, since the record may be given another one.
  const judged = (...more) => runSync(['direct', '--preflight', 'DH-13', 'DH-15', ...more, '--as', PO], { project: q.project, cwd: q.project, env: ENV }).stdout;
  assert.deepEqual(JSON.parse(judged('--json')).tasks.map((t) => t.judged), [{ base: q.commits[12], head: q.commits[14] }, null], 'nobody reviewed DH-15');
  assert.deepEqual([...judged().matchAll(/code findings judged for (\w+)\.\.(\w+)/g)].map((m) => [m[1], m[2]]), [[q.commits[12].slice(0, 12), q.commits[14].slice(0, 12)]]);
  agree(['DH-13'], null, delivered);
  // A defect accepted under a claim that was given back unfinished, which no review has called repaired.
  makeReady(q.project, 'DH-14');
  task(q.project, ['claim', 'DH-14'], { as: 'codex:w1' });
  q.review('DH-14', 14, REVIEWER, blocker);
  const kept = found('DH-14');
  task(q.project, ['record', 'DH-14', 'adjudication', '--file', q.json('accept.json', { subject: 'code', dispositions: [{ receipt: kept, finding: 'B1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  task(q.project, ['release', 'DH-14', '--reason', 'reassigned'], { as: 'claude:coord' });
  q.review('DH-14', 14, 'claude:second');
  agree(['DH-14'], { 'DH-14': new RegExp(`accepted findings need independent repair evidence: ${kept}#B1`) });
  // Once an independent review of the delivered range confirms the repair, the record is taken and nobody is told it waits.
  q.review('DH-14', 15, 'claude:third', { base: q.commits[13], coverage: [{ receipt: kept, finding: 'B1', result: 'resolved' }] });
  agree(['DH-14'], null, { 'DH-14': `DH-14 ${q.commits[13]} ${q.commits[15]} ${BUILDER}` });
  const after = read(q, ['status', 'DH-14', '--json']);
  assert.deepEqual([after.stage, after.open.owed, after.actionable.blockers.filter((b) => b.message.includes(kept))], ['ACCEPTANCE', [], []]);
  assert.ok(!read(q, ['status', 'DH-14']).includes(`${kept}#B1`));
  // With no PO and no owner recorded, nobody is named and nobody can be asked.
  refine(q.project, 'DH-6', OWNER, { po: '', owner: '' });
  const nobody = runSync(['direct', '--preflight', 'DH-6', '--as', 'human:nobody'], { project: q.project, cwd: q.project, env: ENV }).stdout;
  assert.match(nobody, /^DH-6: human:nobody may not record it/m);
  assert.doesNotMatch(nobody, /\bnone\b|Ask a holder/);
});

test('direct refuses a range off the integration branch, empty or reversed, a review that is missing, the actor\'s or an implementer\'s, and checks that failed or ran elsewhere', () => {
  const p = project(2);
  const refused = (args, re, opts) => { const r = direct(p, args, opts); assert.equal(r.status, 1, r.stdout); assert.match(r.stderr, re); };
  const missing = /DH-1: no approving review of [0-9a-f]{12}\.\.[0-9a-f]{12} on the ledger by anyone but claude:po and its implementers \([^)]*\); the reviewer records one with: hb task record DH-1 review --file <file holding \{"base": "[0-9a-f]{40}", "head": "[0-9a-f]{40}", "verdict": "approve", "findings": \[\]\}> --as <reviewer>/;
  refused(['DH-1', ...range(p, 1)], missing);
  // Every task names whoever built it, as an option or the fourth field of a --from line.
  refused(['DH-1', '--range', `${p.commits[0]}..${p.commits[1]}`], /DH-1: no implementer named; give --implementer <actor>/);
  refused(['--from', p.from([`DH-1 ${p.commits[0]} ${p.commits[1]}`])], /each --from line is "<id> <base> <head> <implementer>\[,<implementer>\]"/);
  // A review by the actor itself, by the implementer it names, or by an implementer the ledger names, does not count.
  p.review('DH-1', 1, PO, { verdict: 'APPROVE' });
  p.review('DH-1', 1, BUILDER, { verdict: 'APPROVE' });
  task(p.project, ['record', 'DH-1', 'run', '--file', p.json('run.json', { run: 'run-1', head: p.commits[1], verdict: 'pass', implementers: ['claude:impl'] })], { as: 'claude:coord' });
  p.review('DH-1', 1, 'claude:impl', { verdict: 'APPROVE' });
  refused(['DH-1', ...range(p, 1)], missing);
  // Nor does a review of the same head from another base: it covers less than the range.
  p.review('DH-1', 2);
  refused(['DH-1', ...range(p, 2, 0)], missing);
  p.review('DH-1', 1);

  git(p.project, 'checkout', '-q', '-b', 'side');
  git(p.project, 'commit', '-q', '--allow-empty', '-m', 'side work');
  git(p.project, 'push', '-q', 'origin', 'side');
  const side = git(p.project, 'rev-parse', 'HEAD');
  const named = ['--implementer', BUILDER];
  refused(['DH-1', '--range', `${p.commits[1]}..${side}`, ...named], new RegExp(`DH-1: its head ${side.slice(0, 12)} is not on origin/main, its integration branch`));
  refused(['DH-1', '--range', `${p.commits[1]}..${p.commits[1]}`, ...named], /DH-1: its range [0-9a-f]{12}\.\.[0-9a-f]{12} is empty, or its base is not an ancestor of its head/);
  refused(['DH-1', ...range(p, 0, 1)], /DH-1: its range [0-9a-f]{12}\.\.[0-9a-f]{12} is empty, or its base is not an ancestor of its head/);
  refused(['DH-1', '--range', `nope..${p.commits[1]}`, ...named], /DH-1: nope is not a commit in this repository/);
  refused(['DH-1', ...range(p, 1), '--checks', p.json('c0.json', { commit: p.commits[0], checks: [{ name: 'unit tests', command: 'npm test', exitCode: 0 }] })], /DH-1: the checks ran on [0-9a-f]{40}, which is neither its head nor a commit on origin\/main that contains it/);
  refused(['DH-1', ...range(p, 1), '--checks', p.json('red.json', { commit: p.commits[1], checks: [{ name: 'unit tests', command: 'npm test', exitCode: 1 }] })], /checks unit tests \(exit 1\) did not pass/);
  refused(['DH-1', ...range(p, 1), '--checks', p.json('bad.json', { checks: [] })], /the checks file .+ is JSON \{"commit"/);
  refused(['DH-1', ...range(p, 1), '--review', 'r.md'], /usage: direct <id> --range <base>\.\.<head>/);
  refused(['DH-1', 'DH-2', ...range(p, 1)], /usage: direct <id> --range <base>\.\.<head>/);
  assert.equal(stageOf(p.project, 'DH-1'), 'REFINING');

  const ok = direct(p, ['DH-1', ...range(p, 1)]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(stageOf(p.project, 'DH-1'), 'ACCEPTANCE');
});

test('direct refuses an accepted code finding with no repair evidence and a dependency that is not DONE, as the gates do', () => {
  const p = project(2);
  p.review('DH-1', 1);
  // A second reviewer's blocker, accepted by the coordinator: a repair is owed.
  p.review('DH-1', 1, 'claude:second', { verdict: 'request changes', findings: [{ id: 'B1', severity: 'blocker', text: 'breaks' }] });
  const blocker = read(p, ['history', 'DH-1', '--json']).history.filter((x) => x.type === 'review' && x.actor.id === 'claude:second')[0].receipt;
  task(p.project, ['record', 'DH-1', 'adjudication', '--file', p.json('code.json', { subject: 'code', dispositions: [{ receipt: blocker, finding: 'B1', disposition: 'accepted', note: 'fix it' }] })], { as: 'claude:coord' });
  const r = direct(p, ['DH-1', ...range(p, 1)]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, new RegExp(`DH-1: accepted findings need independent repair evidence: ${blocker.replace(/[.]/g, '\\.')}#B1`));
  // The repair build is named before the adjudication route for a repair that is not code (DH-1705).
  assert.match(r.stderr, /DH-1: accepted findings need independent repair evidence: \S+#B1; repair them with hb run hornbook-task --task DH-1 --as <claimant>, [^;]*; if the repair is not code, run hb run hornbook-adjudicate --task DH-1 --subject code/);

  refine(p.project, 'DH-2', 'claude:coord', { dependencies: '[DH-1]' });
  p.review('DH-2', 2);
  const before = ledgerCommits(p);
  const d = direct(p, ['DH-2', ...range(p, 2)]);
  assert.equal(d.status, 1, d.stdout);
  assert.match(d.stderr, /nothing recorded:\n {2}DH-2: dependency DH-1 is REFINING/);
  assert.equal(ledgerCommits(p), before);
  assert.equal(stageOf(p.project, 'DH-2'), 'REFINING');
});

test('a task delivered directly keeps its stage when the owner sends its dependency back', () => {
  const p = project(2);
  refine(p.project, 'DH-2', 'claude:coord', { dependencies: '[DH-1]' });
  for (const i of [1, 2]) {
    p.review(`DH-${i}`, i);
    const r = direct(p, [`DH-${i}`, ...range(p, i)]);
    assert.equal(r.status, 0, r.stderr);
  }
  task(p.project, ['reject', 'DH-1', '--to', 'REFINING', '--reason', 'broken', '--channel', 'chat: no'], { as: OWNER });
  assert.equal(stageOf(p.project, 'DH-1'), 'REFINING');
  const s = read(p, ['status', 'DH-2', '--json']);
  assert.equal(s.stage, 'ACCEPTANCE');
  assert.deepEqual(s.gates.find((g) => g.into === 'DONE').reasons, ['no owner acceptance', 'dependency DH-1 is REFINING']);
});

function twoHeadFinding(p, severity, modern = {}) {
  p.review('DH-1', 1, REVIEWER, { verdict: severity === 'blocker' ? 'request changes' : 'approve', findings: [{ id: 'F1', severity, text: 'breaks' }], ...modern });
  return read(p, ['history', 'DH-1', '--json']).history.findLast((r) => r.type === 'review').receipt;
}

test('direct records exact-range review coverage of an unadjudicated legacy should', () => {
  const p = project(2);
  const receipt = twoHeadFinding(p, 'should');
  p.review('DH-1', 2, REVIEWER, { base: p.commits[0], coverage: [{ receipt, finding: 'F1', result: 'resolved' }] });
  const result = direct(p, ['DH-1', ...range(p, 2, 0)]);
  assert.equal(result.status, 0, result.stderr);
  const status = read(p, ['status', 'DH-1', '--json']);
  assert.deepEqual([status.stage, status.direct.range], ['ACCEPTANCE', { base: p.commits[0], head: p.commits[2] }]);
});

test('direct counts reviewedRange coverage from a confirmed code recheck of an unadjudicated blocker', () => {
  const p = project(2);
  const [base, , head] = p.commits;
  const receipt = twoHeadFinding(p, 'blocker', { policy: 'defects-only-v1', advice: [] });
  const source = git(p.project, 'show', 'origin/hb/backlog:' + receipt);
  const run = 'recheck-run', node = 'review';
  // Replay a confirmed receipt on the fixture ledger. The live recheck selector only offers accepted findings.
  const recheck = {
    type: 'recheck', task: 'DH-1', role: 'reviewer', run, node, subject: 'code', head, findings: [],
    actor: { kind: 'workflow-node', id: `archon:${run}:${node}`, host: 'codex', model: 'test', session: `${run}:${node}` },
    reviewedRange: { base, head, merges: [] }, proposalDigest: 'a'.repeat(64), confirmedBy: 'claude:coord',
    sources: [{ receipt, hash: createHash('sha256').update(source + '\n').digest('hex') }],
    coverage: [{ receipt, finding: 'F1', result: 'resolved' }],
  };
  task(p.project, ['record-batch', '--file', p.json('recheck-batch.json', { receipts: [recheck] })], { as: 'claude:coord' });
  p.review('DH-1', 2, REVIEWER, { base });
  const result = direct(p, ['DH-1', ...range(p, 2, 0)]);
  assert.equal(result.status, 0, result.stderr);
  const status = read(p, ['status', 'DH-1', '--json']);
  assert.deepEqual([status.stage, status.direct.range], ['ACCEPTANCE', { base, head }]);
});

test('direct refuses open or deferred code findings despite an exact-range approval', () => {
  const p = project(3);
  const [base, , head] = p.commits;
  const receipt = twoHeadFinding(p, 'blocker', { policy: 'defects-only-v1', advice: [] });
  const coverage = (result = 'resolved') => [{ receipt, finding: 'F1', result }];
  const review = (options, as = REVIEWER, i = 2) => p.review('DH-1', i, as, { base, ...options });
  const refused = (reason, deferred = false) => {
    const before = git(p.project, 'rev-parse', 'origin/hb/backlog');
    const result = direct(p, ['DH-1', ...range(p, 2, 0)]);
    assert.equal(result.status, 1, reason);
    assert.ok(result.stderr.includes(`unadjudicated material findings ${receipt}#F1${deferred ? ' (deferred)' : ''}`), result.stderr);
    assert.doesNotMatch(result.stderr, /no approving review/);
    git(p.project, 'fetch', '-q', 'origin');
    assert.equal(git(p.project, 'rev-parse', 'origin/hb/backlog'), before, reason);
  };
  review({});
  refused('no coverage');
  review({ base: p.commits[1], coverage: coverage() });
  refused('wrong base');
  review({ coverage: coverage() }, REVIEWER, 3);
  refused('wrong head');
  task(p.project, ['record', 'DH-1', 'recheck', '--file', p.json('head-only.json', { subject: 'code', head, findings: [], coverage: coverage() })], { as: REVIEWER });
  refused('head-only recheck');
  task(p.project, ['record', 'DH-1', 'recheck', '--file', p.json('mismatched-range.json', {
    subject: 'code', head, reviewedRange: { base, head: p.commits[1], merges: [] }, findings: [], coverage: coverage(),
  })], { as: REVIEWER });
  refused('recheck reviewedRange has a different head');
  review({ coverage: coverage() }, BUILDER);
  refused('named implementer');
  review({ coverage: coverage() }, 'claude:impl');
  task(p.project, ['record', 'DH-1', 'run', '--file', p.json('implementer.json', { run: 'build-run', head, verdict: 'pass', implementers: ['claude:impl'] })], { as: 'claude:coord' });
  refused('ledger-recorded implementer');
  review({ coverage: coverage() });
  review({ coverage: coverage('unresolved') });
  refused('latest coverage is unresolved');
  review({ coverage: coverage() });
  task(p.project, ['record', 'DH-1', 'adjudication', '--file', p.json('deferred.json', {
    subject: 'code', dispositions: [{ receipt, finding: 'F1', disposition: 'deferred', note: 'wait' }],
  })], { as: 'claude:coord' });
  refused('deferred despite coverage', true);
});

test('direct honors the answer to an old task finding through approval, review and finished release', () => {
  const p = project(1);
  const oldVersion = read(p, ['status', 'DH-1', '--json']).version;
  task(p.project, ['record', 'DH-1', 'grill', '--file', p.json('task-finding.json', { findings: [{ id: 'Q1', severity: 'blocker', text: 'Which store?' }] })], { as: REVIEWER });
  const receipt = read(p, ['history', 'DH-1', '--json']).history.filter((r) => r.type === 'grill').at(-1).receipt;
  const ref = `${receipt}#Q1`;
  refine(p.project, 'DH-1', OWNER, { description: 'Use the file store for this work.' });
  const repairedVersion = read(p, ['status', 'DH-1', '--json']).version;
  assert.notEqual(repairedVersion, oldVersion);

  // The otherwise independently reviewed range is refused without the old finding's answer.
  p.review('DH-1', 1);
  const before = ledgerCommits(p);
  const missing = direct(p, ['DH-1', ...range(p, 1)]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /unadjudicated material findings.*#Q1/);
  assert.equal(ledgerCommits(p), before);
  assert.notEqual(run(p.project, ['lesson', 'Use the file store', '--task', 'DH-1', '--answers', ref], { as: 'codex:stranger' }).status, 0);
  assert.notEqual(run(p.project, ['lesson', 'Use the file store', '--task', 'DH-1', '--answers', `${receipt}#other`], { as: OWNER }).status, 0);
  assert.equal(ledgerCommits(p), before);
  const answer = run(p.project, ['lesson', 'Use the file store', '--task', 'DH-1', '--answers', ref], { as: OWNER });
  assert.equal(answer.status, 0, answer.stderr);
  task(p.project, ['ready', 'DH-1', '--channel', 'chat: independently reviewed task is ready'], { as: OWNER });
  task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });

  const lagging = git(p.project, 'rev-parse', 'origin/hb/task/DH-1');
  fs.writeFileSync(path.join(p.project, 'repair.txt'), 'repaired\n');
  git(p.project, 'add', 'repair.txt');
  git(p.project, 'commit', '-qm', 'repair task');
  git(p.project, 'push', '-q', 'origin', 'HEAD:main');
  const head = git(p.project, 'rev-parse', 'HEAD');
  assert.notEqual(lagging, head);
  task(p.project, ['record', 'DH-1', 'run', '--file', p.json('native-run.json', { run: 'native', head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  task(p.project, ['record', 'DH-1', 'review', '--file', p.json('native-review.json', { base: p.commits[1], head, verdict: 'approve', findings: [] })], { as: REVIEWER });
  assert.equal(task(p.project, ['release', 'DH-1', '--reason', 'finished', '--json'], { as: 'claude:coord' }).finished, true);
  const state = read(p, ['status', 'DH-1', '--json']);
  assert.deepEqual(state.open.task, []);
  const history = read(p, ['history', 'DH-1', '--json']).history;
  const answerReceipt = history.find((r) => r.type === 'answer');
  const names = git(p.project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(p.project, 'show', `origin/hb/backlog:${name}`)]));
  const allHistory = read(p, ['history', '--json']).history;
  const order = new Map(allHistory.map((r, index) => [r.receipt, { index }]));
  const counted = countedReceipts(buildModel(files, order), 'DH-1');
  assert.ok(counted.valid.some((r) => r.file === answerReceipt.receipt));
  const savedAnswer = JSON.parse(git(p.project, 'show', `origin/hb/backlog:${answerReceipt.receipt}`));
  assert.deepEqual([savedAnswer.receipt, savedAnswer.finding], [receipt, 'Q1']);
  assert.ok(history.findIndex((r) => r.type === 'answer') < history.findLastIndex((r) => r.type === 'review'));
  assert.ok(history.findLastIndex((r) => r.type === 'review') < history.findLastIndex((r) => r.type === 'release'));

  const args = ['DH-1', '--range', `${p.commits[1]}..${head}`, '--implementer', 'codex:w1', '--checks', p.json('native-checks.json', { commit: head, checks: [{ name: 'unit tests', command: 'npm test', exitCode: 0 }] })];
  const answered = direct(p, args);
  assert.equal(answered.status, 0, answered.stderr);
  assert.equal(stageOf(p.project, 'DH-1'), 'ACCEPTANCE');
});

test('direct task answers preserve chronology and never settle code findings or repair evidence', () => {
  const task = { id: 'DH-1', sections: { description: 'Work' } };
  const finding = { type: 'grill', file: 'task-review', order: 1, findings: [{ id: 'F', severity: 'blocker' }] };
  const answer = { type: 'answer', order: 2, receipt: 'task-review', finding: 'F' };
  const deferred = { type: 'adjudication', subject: 'task', order: 3, dispositions: [{ receipt: 'task-review', finding: 'F', disposition: 'deferred' }] };
  assert.equal(directGaps(task, [finding, answer]).length, 0);
  assert.match(directGaps(task, [finding, answer, deferred]).join(' '), /task-review#F \(deferred\)/);
  assert.equal(directGaps(task, [finding, answer, deferred, { ...answer, order: 4 }]).length, 0);
  assert.match(directGaps(task, [finding, { ...answer, finding: 'other' }]).join(' '), /task-review#F/);

  const code = { type: 'review', file: 'code-review', order: 1, head: 'a', findings: [{ id: 'F', severity: 'blocker' }] };
  const codeAnswer = { ...answer, receipt: 'code-review' };
  assert.match(directGaps(task, [code, codeAnswer]).join(' '), /code-review#F/);
  const accepted = { type: 'adjudication', subject: 'code', order: 3, repairEvidenceRule: 1, dispositions: [{ receipt: 'code-review', finding: 'F', disposition: 'accepted' }] };
  assert.match(directGaps(task, [code, codeAnswer, accepted]).join(' '), /accepted findings need independent repair evidence.*code-review#F/);
});

// DH-1129: direct counts a groom finding settled as the READY gate does, when a later round's reviewer of the current
// version names it in `rechecked` by its full reference and does not report its id again; the others still refuse.
test('direct leaves out groom findings a later round settled and refuses on the ones still open', () => {
  const p = project(1);
  const RUN = 'run-1129';
  const taskVersion = read(p, ['status', 'DH-1', '--json']).version;
  // A groom run's receipt for one reviewer and round, as the host records it from the round files.
  const groomReceipt = (reviewer, round, findings, extra = {}) => ({
    type: round === 1 ? 'grill' : 'recheck', ...(round > 1 && { subject: 'task' }), task: 'DH-1', run: RUN, node: `${reviewer}-r${round}`, role: 'reviewer',
    actor: { kind: 'agent', id: `archon:${RUN}:${reviewer}-r${round}`, host: 'archon', model: 'unknown', session: RUN }, taskVersion, findings, round, ...extra,
  });
  const batch = (receipts) => task(p.project, ['record-batch', '--file', p.json(`batch-${receipts[0].node}.json`, { receipts })], { as: 'claude:coord' });
  const blocker = (id) => ({ id, severity: 'blocker', text: `${id} is open` });
  batch([groomReceipt('grill-structure', 1, [blocker('S1')]), groomReceipt('grill-risk', 1, [blocker('R1')])]);
  batch([groomReceipt('grill-structure', 2, [], { rechecked: [`run:${RUN}:grill-structure-r1#S1`] })]);
  p.review('DH-1', 1);
  const before = ledgerCommits(p);
  const open = direct(p, ['DH-1', ...range(p, 1)]);
  assert.equal(open.status, 1, open.stdout);
  assert.match(open.stderr, /DH-1: unadjudicated material findings [^\n]*#R1/);
  assert.doesNotMatch(open.stderr, /#S1/);
  assert.equal(ledgerCommits(p), before);

  batch([groomReceipt('grill-risk', 2, [], { rechecked: [`run:${RUN}:grill-risk-r1#R1`] })]);
  const settled = direct(p, ['DH-1', ...range(p, 1)]);
  assert.equal(settled.status, 0, settled.stderr);
  assert.equal(read(p, ['status', 'DH-1', '--json']).stage, 'ACCEPTANCE');
});

// DH-1550 (issue #145): direct fetches origin's integration branch, so a checkout whose own origin/main and main are
// older than origin's still records a range origin holds, and judges its stage on that same fetched tip.
test('direct records a range another clone pushed while this checkout\'s origin/main and main stay stale', () => {
  const p = project(1);
  const other = path.join(tmp(), 'other');
  git(p.dir, 'clone', '-q', '-b', 'main', p.remote, other);
  fs.writeFileSync(path.join(other, 'pushed.txt'), 'pushed elsewhere\n');
  git(other, 'add', 'pushed.txt');
  git(other, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'pushed elsewhere');
  git(other, 'push', '-q', 'origin', 'HEAD:main');
  const head = git(other, 'rev-parse', 'HEAD');
  // The review names the commits, so their objects come in under a ref outside origin's and the local branches; a fetch
  // by URL, not by the remote's name, leaves origin/main where it was.
  git(p.project, 'fetch', '-q', p.remote, '+refs/heads/main:refs/hb-test/pushed');
  const stale = [git(p.project, 'rev-parse', 'refs/remotes/origin/main'), git(p.project, 'rev-parse', 'refs/heads/main')];
  for (const sha of stale) assert.notEqual(git(p.project, 'rev-list', '--count', `${sha}..${head}`), '0', `${sha} already holds ${head}`);
  task(p.project, ['record', 'DH-1', 'review', '--file', p.json('stale-review.json', { base: p.commits[1], head, verdict: 'approve', findings: [] })], { as: REVIEWER });
  p.checks = p.json('stale-checks.json', { commit: head, checks: [{ name: 'unit tests', command: 'npm test', exitCode: 0 }] });
  const result = direct(p, ['DH-1', '--range', `${p.commits[1]}..${head}`, '--implementer', BUILDER]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read(p, ['status', 'DH-1', '--json']).stage, 'ACCEPTANCE');
  assert.equal(git(p.project, 'rev-parse', 'refs/heads/main'), stale[1]);
});

test('a direct delivery ends the time its owner sent the task back, as an approval does, also after a later scope change', () => {
  const p = project(1);
  const sentBack = () => { const { stage, sentBack: at } = read(p, ['status', 'DH-1', '--json']); return [stage, typeof at]; };
  const deliver = () => { p.review('DH-1', 1); const r = direct(p, ['DH-1', ...range(p, 1)]); assert.equal(r.status, 0, r.stderr); };
  deliver();
  task(p.project, ['reject', 'DH-1', '--to', 'REFINING', '--reason', 'the text must change', '--channel', 'chat: no'], { as: OWNER });
  assert.deepEqual(sentBack(), ['REFINING', 'string']);
  deliver();
  task(p.project, ['scope-change', 'DH-1', '--reason', 'more to do'], { as: PO });
  assert.deepEqual(sentBack(), ['REFINING', 'undefined']);
});

test('direct refuses a range whose head was committed only in this checkout and never pushed', () => {
  const p = project(1);
  fs.writeFileSync(path.join(p.project, 'local.txt'), 'local only\n');
  git(p.project, 'add', 'local.txt');
  git(p.project, 'commit', '-qm', 'local only');
  const head = git(p.project, 'rev-parse', 'HEAD');
  task(p.project, ['record', 'DH-1', 'review', '--file', p.json('local-review.json', { base: p.commits[1], head, verdict: 'approve', findings: [] })], { as: REVIEWER });
  p.checks = p.json('local-checks.json', { commit: head, checks: [{ name: 'unit tests', command: 'npm test', exitCode: 0 }] });
  const before = ledgerCommits(p);
  const result = direct(p, ['DH-1', '--range', `${p.commits[1]}..${head}`, '--implementer', BUILDER]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, new RegExp(`DH-1: its head ${head.slice(0, 12)} is not on origin/main, its integration branch`));
  assert.equal(ledgerCommits(p), before);
  assert.equal(stageOf(p.project, 'DH-1'), 'REFINING');
});
