// hb report: the status panel from a fixture ledger with fixed times, a fixture run log, fixture Archon runs and a
// fixture DeepSeek balance. No test reaches the network; the Archon list and the balance are injected functions.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { advance, git, ledgerTip, makeReady, refine, snapshot, setup, task, taskPath, writeJsonFile } from './backlog-helpers.mjs';
import { report, render, statusOf } from '../src/report.mjs';
import { statePath } from '../src/names.mjs';
import { sealRelease } from './release-fixture.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const HOUR = 3600000;
const NOW = () => '2026-11-08T12:00:00.000Z';
const SINCE = () => '2026-11-07T12:00:00.000Z';
const BASE_MS = Date.parse(NOW());
const AT = (h, m = 0) => new Date(Date.parse(SINCE()) + h * HOUR + m * 60000).toISOString();
const freeze = (at) => mock.timers.enable({ apis: ['Date'], now: new Date(at) });
const ENV = { ...process.env, DEEPSEEK_API_KEY: '' };
const KEYED = { ...process.env, DEEPSEEK_API_KEY: 'sk-test-never-printed' };

const writeJson = (dir, name, data) => writeJsonFile(dir, name, data);
const read = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'));

// The fields of a task's latest receipt of one type, as the receipt file holds them.
function receiptOf(project, id, type) {
  const rows = task(project, ['history', '--task', id, '--json', '--no-fetch']).history.filter((r) => r.type === type);
  return read(project, 'backlog', rows.at(-1).receipt);
}

// Appends (or replaces) the Open Questions section of a task file and saves it.
function ask(project, id, text, as = 'claude:coord') {
  const file = taskPath(project, id);
  const marker = '<!-- SECTION:HB_QUESTIONS:BEGIN -->';
  const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const body = `${marker}\n- [ ] ${text}\n<!-- SECTION:HB_QUESTIONS:END -->`;
  fs.writeFileSync(file, raw.includes(marker) ? raw.replace(/<!-- SECTION:HB_QUESTIONS:BEGIN -->[\s\S]*?<!-- SECTION:HB_QUESTIONS:END -->/, body)
    : `${raw.trimEnd()}\n\n## Open Questions\n\n${body}\n`);
  return task(project, ['save', id, '--json'], { as });
}

// Sets a block-list dependency on a task file and saves it.
function dependOn(project, id, dep, as = 'claude:coord') {
  const file = taskPath(project, id);
  const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  fs.writeFileSync(file, raw.replace(/^dependencies:.*$/m, `dependencies:\n  - ${dep}`));
  return task(project, ['save', id, '--json'], { as });
}

// The elapsed format of AC #5, written out here so the test checks the panel's arithmetic, not that helper.
function elapsedFrom(from) {
  const minutes = Math.floor(Math.max(0, BASE_MS - Date.parse(from)) / 60000);
  return minutes < 1 ? '0m' : minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

function releaseFixture(project, id, models) {
  const dir = path.join(project, '.harness/releases', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, archon: { models } }));
  sealRelease(dir);
}

// Archon's run list for the fixture: two runs in flight for this checkout, one of them named by a task id; runs
// for another checkout, paused and completed ones; and the completed runs the run log joins for spend.
function archonRuns(project) {
  const run = (id, extra) => ({ id, workflow_name: 'hornbook-task', status: 'completed', started_at: AT(2), metadata: {}, ...extra });
  return {
    runs: [
      run('aaaaaaaa-1111-2222-3333-444444444444', { status: 'running', user_message: 'Backlog task DH-4 (version 8847127a7e77): build it', started_at: new Date(BASE_MS - 35 * 60000).toISOString(), current_step_name: 'implement', metadata: { workflow_source: { origin: project } } }),
      run('bbbbbbbb-1111-2222-3333-444444444444', { workflow_name: 'hornbook-groom', status: 'pending', user_message: 'DH-7 Task 7', started_at: new Date(BASE_MS - 5 * 60000).toISOString(), metadata: { workflow_source: { origin: project } } }),
      run('cccccccc-1111-2222-3333-444444444444', { status: 'running', user_message: 'DH-99: elsewhere', started_at: new Date(BASE_MS - 10 * 60000).toISOString(), metadata: { workflow_source: { origin: path.join(TEST_TMP, 'another-project') } } }),
      run('dddddddd-1111-2222-3333-444444444444', { status: 'paused', user_message: 'DH-98: paused', started_at: new Date(BASE_MS - 20 * 60000).toISOString(), metadata: { workflow_source: { origin: project } } }),
      run('eeeeeeee-1111-2222-3333-444444444444', { status: 'completed', user_message: 'DH-97: finished', started_at: new Date(BASE_MS - 30 * 60000).toISOString(), metadata: { workflow_source: { origin: project } } }),
      run('r-an1', { metadata: { total_cost_usd: 0.5 } }),
      run('r-an2', { metadata: { total_cost_usd: 0.25 } }),
      run('r-an3', { metadata: {} }),
      run('r-codex', { metadata: { total_tokens_in: 1000000, total_tokens_out: 400000 } }),
      run('r-codex2', { metadata: { total_tokens_in: 500000, total_tokens_out: 100000 } }),
      run('r-ds', { metadata: { total_tokens_in: 10, total_tokens_out: 5 } }),
      run('r-unknown', { metadata: { total_tokens_in: 100, total_tokens_out: 20 } }),
      // Keeps the list older than the window, so the joined totals are complete and carry no ', partial'.
      run('r-old', { started_at: AT(-3) }),
    ],
  };
}

function buildReportFixture() {
  freeze(AT(5));
  try {
  const p = setup(10);
  const { project } = p;
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'report-json-'));

  // DH-1, DONE: the verify it is accepted on names 123 tests, 120 passing, and the release.
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(project, 'DH-1', 'ACCEPTANCE');
  const v1 = receiptOf(project, 'DH-1', 'verify');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJson(dir, 'v1.json', {
    integrated: v1.integrated, integration: v1.integration, range: v1.range, reviewedHead: v1.reviewedHead,
    checks: [{ name: 'test', exitCode: 0, source: '123 tests, 120 pass' }], harness: { release: 'rel-ds' },
  })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });
  // Keep the DONE claim to prove it is absent from Running without releasing its evidence.

  // DH-2, ACCEPTANCE, with a verify that names no test count.
  makeReady(project, 'DH-2');
  task(project, ['claim', 'DH-2'], { as: 'codex:w2' });
  advance(project, 'DH-2', 'ACCEPTANCE');
  // Retain the claim while acceptance is pending.

  // DH-3, REFINING and ready except for the PO's approval: an independent grill, no ready command.
  task(project, ['record', 'DH-3', 'grill', '--file', writeJson(dir, 'g3.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev-3' } });

  // DH-4, REFINING with a material question naming an owner.
  ask(project, 'DH-4', 'material: owner: Which path should ship first?');

  // DH-5 is claimed and holds src/dh-5; DH-6 wants the same path and cannot be picked beside it.
  refine(project, 'DH-6', 'claude:coord', { path: 'src/dh-5' });
  makeReady(project, 'DH-5');
  task(project, ['claim', 'DH-5'], { as: 'claude:w5' });
  makeReady(project, 'DH-6');
  makeReady(project, 'DH-7');
  makeReady(project, 'DH-8');
  // DH-9 is paused, DH-10 waits on DH-7.
  makeReady(project, 'DH-9');
  task(project, ['pause', 'DH-9', '--reason', 'owner asked'], { as: 'claude:coord' });
  makeReady(project, 'DH-10');
  dependOn(project, 'DH-10', 'DH-7');

  // The release each run log line names, so its provider group can be read from release.json.
  // release.json holds archon.models as { workflow: { node: pick } }; one pick per release unless it is mixed.
  releaseFixture(project, 'rel-an', { 'hornbook-task': { build: { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' } } });
  releaseFixture(project, 'rel-codex', { 'hornbook-task': { build: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' } } });
  releaseFixture(project, 'rel-ds', { 'hornbook-task': { build: { provider: 'claude', model: 'deepseek-flash', effort: 'high' } } });
  releaseFixture(project, 'rel-unknown', { 'hornbook-task': { build: { provider: 'claude', model: 'claude-opus-5-5' } }, 'harness-review': { review: { provider: 'codex', model: 'gpt-6.1-sol' } } });

  const line = (run, verdict, release, at) => ({ run, workflow: 'hornbook-task', verdict, release, at, tokens: { total: 100 }, usd: 0.1 });
  const lines = [
    line('r-an1', 'passed', 'rel-an', AT(1)), line('r-an2', 'passed', 'rel-an', AT(2)), line('r-an3', 'blocked', 'rel-an', AT(3)),
    line('r-codex', 'passed', 'rel-codex', AT(4)), line('r-codex2', 'paused', 'rel-codex', AT(5)),
    line('r-ds', 'passed', 'rel-ds', AT(6)), line('r-unknown', 'passed', 'rel-unknown', AT(7)),
    line('r-old', 'blocked', 'rel-an', AT(-2)), { run: 'r-noat', verdict: 'paused', release: 'rel-an' },
  ];
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  releaseFixture(project, 'rel-6', {});
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({
    release: 'rel-6',
    history: [
      { release: 'rel-3', action: 'activate', at: AT(8) },
      { release: 'rel-4', action: 'activate', at: AT(10) },
      { release: 'rel-5', action: 'rollback', at: AT(12) },
      { release: 'rel-6', action: 'activate', at: AT(11) },
      { release: 'rel-4', action: 'activate', at: AT(9) },
      { release: 'rel-2', action: 'sync', at: AT(13) },
      { release: 'rel-old', action: 'activate', at: AT(-3) },
    ],
  }));
  return p;
  } finally { mock.timers.reset(); }
}

// A project with a ledger and nothing else: the panel has every block but no item.
function buildQuietFixture() {
  const p = setup(0);
  fs.mkdirSync(path.join(p.project, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(p.project, '.harness/runs.jsonl'), '');
  fs.writeFileSync(path.join(p.project, '.harness/active.json'), JSON.stringify({ release: 'rel-1', history: [] }));
  return p;
}

// DH-1317: a CLOSED and a DONE task that still hold an open material question, and four open tasks with one each,
// whose owners are a person, an agent, a list of both and nobody. Every receipt is written at AT(6).
function buildWaitsFixture() {
  freeze(AT(6));
  try {
    const p = setup(6);
    const { project } = p;
    ask(project, 'DH-1', 'material: Question of the closed task?');
    task(project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'Not needed now.'], { as: 'human:robert' });
    // A DONE task with an open material question is a migrated one: its recorded stage stands over the READY gate.
    makeReady(project, 'DH-2');
    task(project, ['claim', 'DH-2'], { as: 'codex:w2' });
    advance(project, 'DH-2', 'DONE');
    const ledger = path.join(project, 'backlog');
    const acceptance = receiptOf(project, 'DH-2', 'owner-decision');
    const dir = path.dirname(path.join(ledger, task(project, ['history', '--task', 'DH-2', '--json', '--no-fetch']).history.find((r) => r.type === 'owner-decision').receipt));
    fs.writeFileSync(path.join(dir, '29990101T000000000Z-migrated-00000000.json'), JSON.stringify({ ...acceptance, type: 'migrated', legacyStage: 'DONE', history: 'historical migration', actor: { ...acceptance.actor, id: 'claude:coord', kind: 'agent', host: 'claude' }, role: 'coordinator' }));
    fs.appendFileSync(taskPath(project, 'DH-2'), '\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] material: Question of the done task?\n<!-- SECTION:HB_QUESTIONS:END -->\n');
    git(ledger, 'add', '-A');
    git(ledger, 'commit', '-qm', 'fixture: a migrated DONE task with an open question');
    git(ledger, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    refine(project, 'DH-4', 'human:robert', { owner: 'claude:coord' });
    refine(project, 'DH-5', 'human:robert', { owner: "'human:robert, claude:coord'" });
    refine(project, 'DH-6', 'human:robert', { owner: "''" });
    for (const id of ['DH-3', 'DH-4', 'DH-5', 'DH-6']) ask(project, id, `material: Question of ${id}?`);
    return p;
  } finally { mock.timers.reset(); }
}
let waitsProject;
const waits = () => (waitsProject ??= snapshot('report-waits', buildWaitsFixture));
const ledgerReport = (project) => task(project, ['report', '--json', '--no-fetch', '--now', NOW(), '--since', SINCE()]);

const fixture = () => snapshot('report', buildReportFixture);
const quiet = () => snapshot('report-quiet', buildQuietFixture);
let readOnlyProject;
const readOnlyFixture = () => (readOnlyProject ??= fixture());
// Build the fixture once per file and let each case copy it: the build records ten tasks and their receipts, and that
// time belongs to the fixture rather than to whichever case happens to run first (docs/testing.md, "The helpers").
fixture();

const panel = (project, opts = {}) => report(project, {
  now: NOW(), since: SINCE(), runs: async () => archonRuns(project), balance: async () => ({ total: '9.99', currency: 'USD' }), env: ENV, ...opts,
});

// The blocks of a rendered panel, in the order they appear.
const blocks = (text) => text.split('\n').filter((l) => l.startsWith('### ')).map((l) => l.slice(4));

test('panel: status line, blocks in order, empty blocks out, table and line forms', async () => {
  const { project } = readOnlyFixture();
  const data = await panel(project);
  const text = render(data);
  assert.match(text, /^\*\*\d+ running · 3 need you · 2 ready\*\*\n/);
  assert.deepEqual(blocks(text), ['Needs you', 'Done', 'Running', 'Next', 'Numbers']);
  assert.ok(text.endsWith('\n'));
  // Three Needs you items are a table; the two Next items are lines.
  assert.match(text, /### Needs you\n\| ID \| Outcome \| Result \|\n\|---\|---\|---\|\n/);
  assert.match(text, /### Next\n- DH-7 — /);
  assert.doesNotMatch(text, /### Next\n\| ID/);
  // Done has one item and is a line.
  assert.match(text, /### Done\n- DH-1 — accepted: Task 1 · 120\/123 tests\n/);
});

test('needs you: a material question and a PO approval, in ordinal order', async () => {
  const { project } = readOnlyFixture();
  const { needsYou } = await panel(project);
  assert.deepEqual(needsYou, [
    { id: 'DH-2', outcome: 'Acceptance', result: 'Task 2', waitsOn: 'human:robert', person: true, since: AT(5) },
    { id: 'DH-3', outcome: 'PO approval', result: 'Task 3', waitsOn: 'human:robert', person: true, since: AT(5) },
    { id: 'DH-4', outcome: 'Decision', result: "Which path should ship first? — write the decision on the question's line in the task file under backlog/tasks/ in the backlog checkout, tick it and run hb task save DH-4 --as the owner or PO; no new version is made", waitsOn: 'human:robert', person: true, since: AT(5) },
  ]);
});

test('needs you: a CLOSED or DONE task holds no item, an open task does (DH-1317)', () => {
  const { needsYou } = ledgerReport(waits().project);
  assert.deepEqual([...new Set(needsYou.map((i) => i.id))], ['DH-3', 'DH-4', 'DH-5', 'DH-6']);
});

test('needs you: each item names who it waits on, whether that is a person, and since when (DH-1317)', () => {
  const { needsYou } = ledgerReport(waits().project);
  assert.deepEqual(needsYou.map(({ id, outcome, waitsOn, person, since }) => ({ id, outcome, waitsOn, person, since })), [
    { id: 'DH-3', outcome: 'Decision', waitsOn: 'human:robert', person: true, since: AT(6) },
    { id: 'DH-4', outcome: 'Decision', waitsOn: 'claude:coord', person: false, since: AT(6) },
    { id: 'DH-5', outcome: 'Decision', waitsOn: 'human:robert, claude:coord', person: true, since: AT(6) },
    { id: 'DH-6', outcome: 'Decision', waitsOn: '', person: true, since: AT(6) },
  ]);
});

// The open lane at checks passed for 1h 05m, a refused landing of DH-6 for 30m, and one of DH-7 a later landing finished.
function laneFixture(project) {
  const write = (rel, data) => { fs.mkdirSync(path.dirname(statePath(project, rel)), { recursive: true }); fs.writeFileSync(statePath(project, rel), `${JSON.stringify(data)}\n`); };
  const ago = (minutes) => new Date(BASE_MS - minutes * 60000).toISOString();
  const merge = 'c'.repeat(40);
  write('integration/lane/current.json', { v: 1, id: 'lane-7', integration: 'main', base: 'a'.repeat(40), worktree: path.join(project, 'wt'), conflicts: [], pushed: null, at: ago(120),
    steps: [{ task: 'DH-5', base: 'a'.repeat(40), merge, how: 'merge', samePatch: true }],
    result: { head: merge, checks: { test: 'npm test' }, records: [{ name: 'test', exitCode: 0 }], at: ago(65) } });
  write('integration/run-6.json', { v: 1, task: 'DH-6', phase: 'refused', refusal: { code: 'check-failed', kind: 'retry', message: 'm', from: 'checks', at: ago(30) } });
  write('integration/run-7a.json', { v: 1, task: 'DH-7', phase: 'refused', refusal: { code: 'run-active', kind: 'retry', message: 'm', from: 'checks', at: ago(40) } });
  write('integration/run-7b.json', { v: 1, task: 'DH-7', phase: 'done' });
}
const LANE_ITEMS = [
  { id: 'lane-7', outcome: 'Lane', result: 'checks passed, waiting 1h 05m; next: hb lane land --as <coordinator>' },
  { id: 'DH-6', outcome: 'Landing refused', result: 'check-failed (retry), waiting 30m' },
];

test('only an open task counts for a refused landing unless the ledger is unreadable', async () => {
  const { project } = setup(2);
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(project, 'DH-1', 'DONE');
  const dir = statePath(project, 'integration');
  fs.mkdirSync(dir, { recursive: true });
  for (const id of ['DH-1', 'DH-2']) {
    writeJsonFile(dir, `${id}.json`, { v: 1, task: id, phase: 'refused', refusal: { code: 'check-failed', kind: 'retry', at: AT(6) } });
  }
  const ids = (data) => data.needsYou.filter((row) => row.outcome === 'Landing refused').map((row) => row.id).sort();
  const data = await panel(project);
  assert.match(data.status, / 1 needs you /);
  assert.deepEqual(ids(data), ['DH-2']);
  fs.rmSync(statePath(project, 'bin/task.mjs'));
  const bare = await panel(project);
  assert.deepEqual(ids(bare), ['DH-1', 'DH-2']);
  assert.match(bare.status, / 2 need you /);
});

test('render: a placeholder in any row stands in code, beside text already in code and a cut-off code mark', () => {
  const row = (result) => render({ status: 's', done: [{ id: 'DH-1', outcome: 'Title', result }] }).split('\n').find((l) => l.includes('DH-1')).split('Title: ')[1];
  assert.equal(row('hb run --wait r1 --as <you> --reason "<why>"'), 'hb run --wait r1 --as `<you>` --reason "`<why>`"');
  assert.equal(row('run `hb go --as <you>` or ``a ` <b>``, 1 < 2 and 3 > 2'), 'run `hb go --as <you>` or ``a ` <b>``, 1 < 2 and 3 > 2');
  assert.equal(row('refused: run `hb go; then --as <you>'), 'refused: run \\`hb go; then --as `<you>`');
});

test('needs you: the open lane and a refused landing with how long each has waited, counted by the status line', async () => {
  const { project } = fixture();
  laneFixture(project);
  const data = await panel(project);
  assert.deepEqual(data.needsYou.slice(3), LANE_ITEMS);
  assert.match(data.status, /^\d+ running · 5 need you · 2 ready$/);
  const text = render(data);
  assert.match(text, /\| lane-7 \| Lane \| checks passed, waiting 1h 05m; next: hb lane land --as `<coordinator>` \|\n\| DH-6 \| Landing refused \| check-failed \(retry\), waiting 30m \|\n/);
  // The ledger's items also carry waitsOn, person and since (DH-1317); the lane's items keep the three plain fields.
  for (const item of data.needsYou.slice(3)) assert.deepEqual(Object.keys(item).sort(), ['id', 'outcome', 'result']);
  // Read without the ledger: an unreadable ledger leaves both items and their count.
  fs.rmSync(statePath(project, 'bin/task.mjs'), { force: true });
  const bare = await panel(project);
  assert.deepEqual(bare.needsYou, [{ id: 'unavailable', outcome: 'Ledger', result: 'no backlog in this project' }, ...LANE_ITEMS]);
  assert.match(bare.status, / 2 need you · 0 ready$/);
});

test('done: the verify receipt the acceptance binds supplies the count after the title', async () => {
  const { project } = readOnlyFixture();
  const { done } = await panel(project);
  assert.equal(done.length, 1);
  assert.deepEqual(done[0], { id: 'DH-1', outcome: 'accepted', result: 'Task 1 · 120/123 tests' });
});

test('done: a missing bound verify does not borrow other evidence', async () => {
  const { project } = fixture();
  const acceptance = task(project, ['history', '--task', 'DH-1', '--json', '--no-fetch']).history.find((r) => r.type === 'owner-decision');
  const file = path.join(project, 'backlog', acceptance.receipt);
  const receipt = read(file);
  receipt.verify = 'receipts/DH-1/missing.json';
  receipt.channel = '123 tests, 120 pass';
  fs.writeFileSync(file, JSON.stringify(receipt));
  const migrated = path.join(path.dirname(file), '20261107T160000000Z-migrated-00000000.json');
  fs.writeFileSync(migrated, JSON.stringify({ ...receipt, type: 'migrated', legacyStage: 'DONE', history: 'historical migration', actor: { ...receipt.actor, id: 'claude:coord', kind: 'agent', host: 'claude' }, role: 'coordinator' }));
  git(path.join(project, 'backlog'), 'add', acceptance.receipt, path.relative(path.join(project, 'backlog'), migrated));
  git(path.join(project, 'backlog'), 'commit', '-qm', 'fixture with missing bound verify');
  git(path.join(project, 'backlog'), 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  const data = await panel(project);
  const result = 'Task 1';
  assert.deepEqual(data.done[0], { id: 'DH-1', outcome: 'accepted', result });
  assert.ok(render(data).includes(`DH-1 — accepted: ${result}`));
});

test('done: an acceptance whose verify names no count, newest acceptance first', async () => {
  const { project } = fixture();
  freeze(AT(6));
  try { task(project, ['accept', 'DH-2', '--channel', 'chat: accepted'], { as: 'human:robert' }); } finally { mock.timers.reset(); }
  const { done } = await panel(project);
  assert.deepEqual(done.map((d) => d.id), ['DH-2', 'DH-1']);
  assert.deepEqual(done[0], { id: 'DH-2', outcome: 'accepted', result: 'Task 2' });
});

test('done: a parsed count follows the title even without a release', async () => {
  const { project } = fixture();
  const v2 = receiptOf(project, 'DH-2', 'verify');
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'report-v2-'));
  freeze(AT(6));
  try {
  task(project, ['record', 'DH-2', 'verify', '--file', writeJson(dir, 'v2.json', {
    integrated: v2.integrated, integration: v2.integration, range: v2.range, reviewedHead: v2.reviewedHead,
    // A ledger receipt from before the harness field existed: the release is not recorded.
    checks: [{ name: 'test', exitCode: 0, source: '9 tests, 8 pass' }], harness: null,
  })], { as: 'claude:coord' });
  mock.timers.tick(1000);
  task(project, ['accept', 'DH-2', '--channel', 'chat: accepted'], { as: 'human:robert' });
  } finally { mock.timers.reset(); }
  const { done } = await panel(project);
  assert.deepEqual(done[0], { id: 'DH-2', outcome: 'accepted', result: 'Task 2 · 8/9 tests' });
});

test('running: runs in flight for this checkout newest first, then claims with elapsed time', async () => {
  const { project } = fixture();
  const { running } = await panel(project);
  assert.ok(task(project, ['status', 'DH-1', '--json']).claim);
  assert.deepEqual(task(project, ['report', '--json']).claims.map((c) => c.id), ['DH-5']);
  assert.doesNotMatch(task(project, ['report']), /claim DH-1 /);
  const claim = task(project, ['status', 'DH-5', '--json', '--no-fetch', '--now', NOW()]).claim;
  assert.deepEqual(running, [
    { id: 'DH-7', outcome: 'groom', result: 'pending, 5m' },
    { id: 'aaaaaaaa', outcome: 'task', result: 'implement, 35m' },
    { id: 'DH-5', outcome: 'claim claude:w5', result: `${elapsedFrom(claim.at)} since 2026-11-07 17:00` },
  ]);
});

test('running: claims remain through review and drop out at verification and acceptance', async () => {
  const { project } = fixture();
  const waiting = task(project, ['status', 'DH-2', '--json']);
  assert.equal(waiting.stage, 'ACCEPTANCE');
  assert.ok(waiting.claim);
  advance(project, 'DH-5', 'REVIEW');
  const claims = async () => (await panel(project, { now: AT(6), runs: async () => ({ runs: [] }) })).running;
  assert.deepEqual(await claims(), [{ id: 'DH-5', outcome: 'claim claude:w5', result: '1h 00m since 17:00' }]);
  advance(project, 'DH-5', 'VERIFY');
  assert.ok(task(project, ['status', 'DH-5', '--json']).claim);
  assert.deepEqual(await claims(), []);
});

test('running: a run launched from a per-run workflow source stays this checkout\'s run when its launch line names it', async () => {
  // DH-1032: a task card's effort makes hb read the workflow from a temporary source, so the origin is that folder.
  const { project } = fixture();
  const here = 'ffffffff-1111-2222-3333-444444444444', elsewhere = 'gggggggg-1111-2222-3333-444444444444';
  const runOf = (id, message) => ({ id, workflow_name: 'hornbook-task', status: 'running', user_message: message,
    started_at: new Date(BASE_MS - 5 * 60000).toISOString(), current_step_name: 'implement',
    metadata: { workflow_source: { origin: path.join(TEST_TMP, `hb-workflow-source-${id.slice(0, 6)}`) } } });
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run: here, workflow: 'hornbook-task', at: AT(2) })}\n`);
  const { running } = await panel(project, { runs: async () => ({ runs: [runOf(here, 'Backlog task DH-4 (version 8847127a7e77): build it'), runOf(elsewhere, 'DH-99: elsewhere')] }) });
  assert.deepEqual(running[0], { id: 'ffffffff', outcome: 'task', result: 'implement, 5m' });
  // A temporary source names no project by itself, so a run this project's launch log does not name stays out.
  assert.ok(!running.some((i) => i.id === 'DH-99'));
});

test('running: a run launched with a provider profile stays this checkout\'s run when its launch line names it', async () => {
  // DH-1642: `hb run --profile` reads the workflow from a hb-profile-source-* folder, so the origin is that folder.
  const { project } = fixture();
  const here = 'pppppppp-1111-2222-3333-444444444444', elsewhere = 'qqqqqqqq-1111-2222-3333-444444444444';
  const runOf = (id) => ({ id, workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-4 (version 8847127a7e77): build it',
    started_at: new Date(BASE_MS - 5 * 60000).toISOString(), current_step_name: 'implement',
    metadata: { workflow_source: { origin: path.join(TEST_TMP, `hb-profile-source-${id.slice(0, 6)}`) } } });
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run: here, workflow: 'hornbook-task', at: AT(2) })}\n`);
  const { running } = await panel(project, { runs: async () => ({ runs: [runOf(here), runOf(elsewhere)] }) });
  assert.deepEqual(running[0], { id: 'pppppppp', outcome: 'task', result: 'implement, 5m' });
  assert.ok(!running.some((i) => i.id === 'qqqqqqqq'));
});

test('running: an unreadable run list is an unavailable item and the claims still print', async () => {
  const { project } = readOnlyFixture();
  const { running } = await panel(project, { runs: async () => ({ error: 'archon unreachable' }) });
  assert.deepEqual(running[0], { id: 'unavailable', outcome: 'Runs', result: 'archon unreachable' });
  assert.ok(running.some((i) => i.id === 'DH-5'));
});

test('running: malformed run list entries are unavailable and claims still print', async () => {
  const { project } = readOnlyFixture();
  for (const entry of [null, 42, []]) {
    const { running, numbers } = await panel(project, { runs: async () => ({ runs: [entry] }) });
    assert.deepEqual(running[0], { id: 'unavailable', outcome: 'Runs', result: "Archon's run list is unreadable" });
    assert.ok(running.some((i) => i.id === 'DH-5'));
    assert.equal(numbers.find((i) => i.id === 'Anthropic').outcome, '$0.00 partial');
  }
});

test('next: every ready task in ordinal order, a claim and an earlier pick blocking their path', async () => {
  const { project } = readOnlyFixture();
  const { next } = await panel(project);
  assert.deepEqual(next, [
    { id: 'DH-7', outcome: 'Task 7', result: 'ordinal 7' },
    { id: 'DH-8', outcome: 'Task 8', result: 'ordinal 8' },
  ]);
});

test('numbers: the windowed runs and provider-native spend', async () => {
  const { project } = readOnlyFixture();
  const { numbers } = await panel(project);
  assert.deepEqual(numbers, [
    { id: 'Runs', outcome: '7', result: '5 passed, 1 blocked, 1 paused, 0 interrupted' },
    // DeepSeek runs happened but the key is not set: said as unavailable, with no request made.
    { id: 'unavailable', outcome: 'DeepSeek', result: 'DEEPSEEK_API_KEY is not set' },
    { id: 'Anthropic', outcome: '$0.75 partial', result: '3' },
    { id: 'Codex', outcome: '1.50M in / 500k out', result: '2' },
    { id: 'Unknown', outcome: '100 in / 20 out', result: '1' },
    // DH-2's verify is newer than DH-1's and holds a completed check but no count (DH-966).
    { id: 'Tests', outcome: 'count not recorded (test exit 0)', result: 'DH-2, unknown' },
    { id: 'Releases', outcome: '4', result: 'rel-5, rel-6, rel-4, +1 more' },
  ]);
});

// Records one more verify receipt on DH-2, which is still in ACCEPTANCE, at a frozen time with the given checks.
function verifyOn(project, at, checks) {
  const v = receiptOf(project, 'DH-2', 'verify');
  const file = writeJson(fs.mkdtempSync(path.join(TEST_TMP, 'report-verify-')), 'v.json', {
    integrated: v.integrated, integration: v.integration, range: v.range, reviewedHead: v.reviewedHead, checks, harness: { release: 'rel-new' },
  });
  freeze(at);
  try { task(project, ['record', 'DH-2', 'verify', '--file', file], { as: 'claude:coord' }); } finally { mock.timers.reset(); }
}
const testsRow = async (project) => (await panel(project)).numbers.find((i) => i.id === 'Tests');
const JSON_WINDOW = ['report', '--json', '--now', NOW(), '--since', SINCE()];

test('numbers: the Tests row follows the newest verify receipt that names a count or holds a completed check, never an older count', async () => {
  const { project } = fixture();
  assert.deepEqual(await testsRow(project), { id: 'Tests', outcome: 'count not recorded (test exit 0)', result: 'DH-2, unknown' });
  // A newer receipt that names a count shows it.
  verifyOn(project, AT(6), [{ name: 'test', exitCode: 0, source: '9 tests, 8 pass' }]);
  assert.deepEqual(await testsRow(project), { id: 'Tests', outcome: '8/9', result: 'DH-2, rel-new' });
  // A newer one with completed checks and no count replaces it: the count of an older receipt is not carried over.
  verifyOn(project, AT(7), [{ name: 'test', exitCode: 1 }, { name: 'lint', exitCode: 0 }]);
  assert.deepEqual(await testsRow(project), { id: 'Tests', outcome: 'count not recorded (test exit 1, lint exit 0)', result: 'DH-2, rel-new' });
  // A newer one with neither a count nor a completed check is skipped, so the row stays on the receipt before it.
  verifyOn(project, AT(8), [{ name: 'test', command: 'npm test' }]);
  assert.equal((await testsRow(project)).outcome, 'count not recorded (test exit 1, lint exit 0)');
});

test('report: the JSON and text forms of a receipt with no readable count, and of one with a count', async () => {
  const { project } = fixture();
  const none = task(project, JSON_WINDOW).tests;
  assert.deepEqual(none, { at: none.at, task: 'DH-2', pass: null, total: null, release: 'unknown', checks: [{ name: 'test', exitCode: 0 }] });
  assert.match(task(project, JSON_WINDOW.filter((a) => a !== '--json')), /^tests DH-2: count not recorded \(test exit 0\) unknown$/m);
  verifyOn(project, AT(6), [{ name: 'test', exitCode: 0, source: '9 tests, 8 pass' }]);
  const counted = task(project, JSON_WINDOW).tests;
  assert.deepEqual(counted, { at: counted.at, task: 'DH-2', pass: 8, total: 9, release: 'rel-new' });
  assert.match(task(project, JSON_WINDOW.filter((a) => a !== '--json')), /^tests DH-2: 8\/9 rel-new$/m);
});

test('numbers: mixed DeepSeek and other Claude models are Unknown', async () => {
  const { project } = quiet();
  releaseFixture(project, 'mixed', { flow: {
    first: { provider: 'claude', model: 'deepseek-chat' },
    second: { provider: 'claude', model: 'claude-opus-5-5' },
  } });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run: 'mixed-run', at: AT(1), verdict: 'passed', release: 'mixed' }));
  const runs = async () => ({ runs: [{ id: 'mixed-run', started_at: AT(-1), metadata: { total_cost_usd: 1, total_tokens_in: 100, total_tokens_out: 20 } }] });
  const { numbers } = await panel(project, { runs });
  assert.deepEqual(numbers.find((i) => i.id === 'Unknown'), { id: 'Unknown', outcome: '100 in / 20 out', result: '1' });
  assert.ok(!numbers.some((i) => i.id === 'Anthropic'));
});

test('numbers: malformed release model entries are Unknown', async () => {
  const { project } = fixture();
  releaseFixture(project, 'rel-an', { flow: { step: { provider: 'claude' } } });
  const { numbers } = await panel(project);
  assert.deepEqual(numbers.find((i) => i.id === 'Unknown'), { id: 'Unknown', outcome: '100 in / 20 out', result: '4' });
  assert.ok(!numbers.some((i) => i.id === 'Anthropic'));
});

test('numbers: --since includes and excludes a Done item and window runs', async () => {
  const { project } = readOnlyFixture();
  const included = await panel(project, { since: AT(4) });
  assert.equal(included.done.length, 1);
  assert.deepEqual(included.numbers[0], { id: 'Runs', outcome: '4', result: '3 passed, 0 blocked, 1 paused, 0 interrupted' });
  // A window that starts at --now holds neither the acceptance (before it) nor a run (all before it).
  const excluded = await panel(project, { since: NOW() });
  assert.deepEqual(excluded.done, []);
  assert.deepEqual(excluded.numbers[0], { id: 'Runs', outcome: '0', result: '0 passed, 0 blocked, 0 paused, 0 interrupted' });
});

test('numbers: a paused run-log line with no at is outside every window', async () => {
  const { project } = readOnlyFixture();
  // The fixture's r-noat line is paused without an at; even a window past every dated line leaves it out.
  const { numbers } = await panel(project, { since: AT(-100) });
  assert.deepEqual(numbers[0], { id: 'Runs', outcome: '8', result: '5 passed, 2 blocked, 1 paused, 0 interrupted' });
});

// DH-1201 A6: a run stopped from outside is counted apart in the Runs line.
test('numbers: an interrupted run in the window is counted in the Runs line', async () => {
  const { project } = fixture();
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run: 'r-int', workflow: 'hornbook-task', verdict: 'interrupted', release: 'rel-an', at: AT(5) })}\n`);
  const { numbers } = await panel(project);
  assert.deepEqual(numbers[0], { id: 'Runs', outcome: '8', result: '5 passed, 1 blocked, 1 paused, 1 interrupted' });
});

test('numbers: a run list that may be short marks the joined spend partial', async () => {
  const { project } = readOnlyFixture();
  const list = archonRuns(project);
  // The oldest listed run is inside the window, so nothing older is on the list.
  const { numbers } = await panel(project, { runs: async () => ({ runs: list.runs.filter((r) => Date.parse(r.started_at) >= Date.parse(AT(1))) }) });
  const row = numbers.find((i) => i.id === 'Anthropic');
  assert.equal(row.result, '3, partial');
});

test('numbers: a window run absent from the run list adds no cost and marks its group', async () => {
  const { project } = readOnlyFixture();
  const list = archonRuns(project);
  const without = (ids) => async () => ({ runs: list.runs.filter((r) => !ids.includes(r.id)) });
  let { numbers } = await panel(project, { runs: without(['r-codex', 'r-codex2']) });
  assert.deepEqual(numbers.find((i) => i.id === 'Codex'), { id: 'Codex', outcome: '0 in / 0 out', result: '2' });
  ({ numbers } = await panel(project, { runs: without(['r-an2']) }));
  assert.deepEqual(numbers.find((i) => i.id === 'Anthropic'), { id: 'Anthropic', outcome: '$0.50 partial', result: '3' });
});

test('numbers: an unreadable run log and an absent active record are unavailable items', async () => {
  const { project } = fixture();
  fs.rmSync(path.join(project, '.harness/runs.jsonl'));
  fs.rmSync(path.join(project, '.harness/active.json'));
  const { numbers } = await panel(project);
  assert.deepEqual(numbers[0], { id: 'unavailable', outcome: 'Runs', result: 'no run log in this project' });
  assert.deepEqual(numbers.at(-1), { id: 'unavailable', outcome: 'Releases', result: 'no active release record' });
  // A malformed active record is unavailable too, not an exit.
  fs.writeFileSync(path.join(project, '.harness/active.json'), '{not json');
  const again = await panel(project);
  assert.equal(again.numbers.at(-1).id, 'unavailable');
  assert.equal(again.numbers.at(-1).outcome, 'Releases');
  assert.ok(again.numbers.at(-1).result.length > 0);
});

test('numbers: a non-object run log entry makes Runs unavailable', async () => {
  const { project } = quiet();
  for (const entry of ['null', '42', '[]']) {
    fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), `${entry}\n`);
    const { numbers } = await panel(project);
    assert.deepEqual(numbers[0], { id: 'unavailable', outcome: 'Runs', result: 'run log is unreadable' });
  }
});

test('numbers: malformed JSON makes the run log unavailable', async () => {
  const { project } = quiet();
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ at: AT(1), verdict: 'passed' })}\n{broken json\n`);
  const { numbers } = await panel(project);
  assert.deepEqual(numbers[0], { id: 'unavailable', outcome: 'Runs', result: 'run log is unreadable' });
  assert.deepEqual(numbers.at(-1), { id: 'Releases', outcome: '0', result: '' });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), '{broken json\n');
  const onlyMalformed = await panel(project);
  assert.deepEqual(onlyMalformed.numbers[0], { id: 'unavailable', outcome: 'Runs', result: 'run log is unreadable' });
});

test('numbers: an invalid release history makes Releases unavailable', async () => {
  const { project } = quiet();
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'r', history: [null] }));
  const { numbers } = await panel(project);
  assert.deepEqual(numbers.at(-1), { id: 'unavailable', outcome: 'Releases', result: 'active release history is unreadable' });
});

test('deepseek: the balance, its change since the snapshot, and the snapshot written after the read', async () => {
  const { project } = fixture();
  const file = path.join(project, '.git/hb/report-balance.json');
  const balance = async () => ({ total: '9.99', currency: 'USD' });
  // First report: nothing to compare with.
  let data = await panel(project, { env: KEYED, balance });
  assert.deepEqual(data.numbers.find((i) => i.id === 'DeepSeek'), { id: 'DeepSeek', outcome: '9.99 USD', result: 'first report, 1 run(s)' });
  assert.deepEqual(read(file), { at: NOW(), total: '9.99', currency: 'USD' });
  // Spend: previous minus current.
  fs.writeFileSync(file, JSON.stringify({ at: AT(1), total: '10.41', currency: 'USD' }));
  data = await panel(project, { env: KEYED, balance });
  assert.equal(data.numbers.find((i) => i.id === 'DeepSeek').result, '+0.42 USD, 1 run(s)');
  // A top-up is negative, and an unchanged balance is 0.00.
  fs.writeFileSync(file, JSON.stringify({ at: AT(1), total: '9.00', currency: 'USD' }));
  data = await panel(project, { env: KEYED, balance });
  assert.equal(data.numbers.find((i) => i.id === 'DeepSeek').result, '-0.99 USD, 1 run(s)');
  fs.writeFileSync(file, JSON.stringify({ at: AT(1), total: '9.99', currency: 'USD' }));
  data = await panel(project, { env: KEYED, balance });
  assert.equal(data.numbers.find((i) => i.id === 'DeepSeek').result, '0.00 USD, 1 run(s)');
  // A different currency says so instead of subtracting.
  fs.writeFileSync(file, JSON.stringify({ at: AT(1), total: '9.99', currency: 'EUR' }));
  data = await panel(project, { env: KEYED, balance });
  assert.equal(data.numbers.find((i) => i.id === 'DeepSeek').result, 'currency changed, 1 run(s)');
  // A malformed previous snapshot is no previous snapshot.
  fs.writeFileSync(file, '{not json');
  data = await panel(project, { env: KEYED, balance });
  assert.equal(data.numbers.find((i) => i.id === 'DeepSeek').result, 'first report, 1 run(s)');
  assert.deepEqual(read(file), { at: NOW(), total: '9.99', currency: 'USD' });
});

test('deepseek: a failed read leaves the snapshot and no key reaches the output', async () => {
  const { project } = fixture();
  const file = path.join(project, '.git/hb/report-balance.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ at: AT(1), total: '10.41', currency: 'USD' }));
  const before = fs.readFileSync(file, 'utf8');
  const data = await panel(project, { env: KEYED, balance: async () => ({ error: 'balance answered HTTP 500' }) });
  assert.deepEqual(data.numbers.find((i) => i.id === 'unavailable' && i.outcome === 'DeepSeek'), { id: 'unavailable', outcome: 'DeepSeek', result: 'balance answered HTTP 500' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.ok(!JSON.stringify(data).includes('sk-test-never-printed'));
  assert.ok(!render(data).includes('sk-test-never-printed'));
});

// DH-2650: a project whose active release, rel-1, has the given steps, with these run log lines.
function runsFixture(steps, lines = []) {
  const { project } = quiet();
  releaseFixture(project, 'rel-1', { 'hornbook-task': steps });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  return project;
}
const CODEX = { provider: 'codex', model: 'gpt-6.3-astra' };
const CLAUDE = { provider: 'claude', model: 'opus' };
const DEEPSEEK = { provider: 'claude', model: 'deepseek-flash' };
const SCRIPT = { provider: null, model: null };
// Writes a run's own record and gives the artifacts folder its result line names.
function recordFixture(run, steps) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'report-run-'));
  writeJson(dir, 'run-record.json', { run, steps });
  return dir;
}
const result = (run, verdict, at, artifacts = null) => ({ run, workflow: 'hornbook-task', verdict, release: 'rel-1', artifacts, at });

test('numbers: a finished run counts once, under the provider its own record names (DH-2650)', async () => {
  const codex = recordFixture('r-1', { gate: SCRIPT, build: CODEX });
  const project = runsFixture({ build: CODEX }, [
    { launchPending: 'l-1', workflow: 'hornbook-task', at: AT(1) },
    { launch: 'l-1', run: 'r-1', workflow: 'hornbook-task', at: AT(1, 1) },
    result('r-1', 'paused', AT(2), codex), result('r-1', 'passed', AT(3), codex),
    result('r-2', 'blocked', AT(4), recordFixture('r-2', { gate: SCRIPT, build: CLAUDE })),
  ]);
  const { numbers } = await panel(project, { runs: async () => ({ runs: [
    { id: 'r-1', started_at: AT(1), metadata: { total_tokens_in: 1000, total_tokens_out: 200 } },
    { id: 'r-2', started_at: AT(-1), metadata: { total_cost_usd: 0.5 } },
  ] }) });
  assert.deepEqual(numbers.slice(0, -1), [
    { id: 'Runs', outcome: '2', result: '1 passed, 1 blocked, 0 paused, 0 interrupted' },
    { id: 'Anthropic', outcome: '$0.50', result: '1' },
    { id: 'Codex', outcome: '1k in / 200 out', result: '1' },
  ]);
});

test('numbers: a run with no model step has no provider, one with no readable record has its release\'s (DH-2650)', async () => {
  const project = runsFixture({ build: CODEX }, [
    result('r-1', 'passed', AT(1), recordFixture('r-1', { gate: SCRIPT })),
    result('r-2', 'passed', AT(2), path.join(TEST_TMP, 'report-run-gone')),
  ]);
  const { numbers } = await panel(project);
  assert.deepEqual(numbers.slice(0, -1).map((i) => [i.id, i.id === 'Runs' ? i.outcome : i.result]), [['Runs', '2'], ['Codex', '1']]);
});

// The balance through the real request code, with a stand-in for the network: the requests made, the row and the snapshot.
async function balanceOf(project) {
  const asked = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { asked.push(url); return { ok: true, json: async () => ({ balance_infos: [{ total_balance: '9.99', currency: 'USD' }] }) }; };
  try {
    const { numbers } = await report(project, { now: NOW(), since: SINCE(), runs: async () => ({ runs: [] }), env: KEYED });
    return { asked, row: numbers.find((i) => [i.id, i.outcome].includes('DeepSeek')), saved: fs.existsSync(path.join(project, '.git/hb/report-balance.json')) };
  } finally { globalThis.fetch = originalFetch; }
}

test('deepseek: a project that does not use it asks nothing, shows no row and saves nothing (DH-2650)', async () => {
  const project = runsFixture({ build: CODEX, review: CLAUDE }, [
    result('r-1', 'passed', AT(1), recordFixture('r-1', { build: CLAUDE })),
    result('r-old', 'passed', AT(-1), recordFixture('r-old', { build: DEEPSEEK })),
  ]);
  assert.deepEqual(await balanceOf(project), { asked: [], row: undefined, saved: false });
});

test('deepseek: one step of the active release or of a run in the window is enough for the balance (DH-2650)', async () => {
  for (const [name, project, runs] of [
    ['a step of the active release', runsFixture({ build: CODEX, review: DEEPSEEK }), 0],
    ['a finished run', runsFixture({ build: CODEX }, [result('r-1', 'passed', AT(1), recordFixture('r-1', { build: DEEPSEEK }))]), 1],
    ['one step of a finished run', runsFixture({ build: CODEX }, [result('r-1', 'passed', AT(1), recordFixture('r-1', { build: CODEX, review: DEEPSEEK }))]), 0],
    ['a run still going', runsFixture({ build: CODEX }, [{ launch: 'l-1', run: 'r-1', workflow: 'hornbook-task', deepseek: true, at: AT(1) }]), 0],
  ]) {
    assert.deepEqual(await balanceOf(project), {
      asked: ['https://api.deepseek.com/user/balance'], row: { id: 'DeepSeek', outcome: '9.99 USD', result: `first report, ${runs} run(s)` }, saved: true,
    }, name);
  }
});

test('deepseek: an invalid response leaves the previous snapshot unchanged', async () => {
  const project = runsFixture({ build: DEEPSEEK });
  const file = path.join(project, '.git/hb/report-balance.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = JSON.stringify({ at: AT(1), total: '10.41', currency: 'USD' });
  fs.writeFileSync(file, before);
  const originalFetch = globalThis.fetch;
  try {
    for (const entry of [{ total_balance: 'bad', currency: 'USD' }, { total_balance: '9.99', currency: '' }]) {
      globalThis.fetch = async () => ({ ok: true, json: async () => ({ balance_infos: [entry] }) });
      const data = await report(project, { now: NOW(), since: SINCE(), runs: async () => ({ runs: [] }), env: KEYED });
      assert.deepEqual(data.numbers.find((i) => i.outcome === 'DeepSeek'), { id: 'unavailable', outcome: 'DeepSeek', result: 'DeepSeek balance is unreadable' });
      assert.equal(fs.readFileSync(file, 'utf8'), before);
    }
  } finally { globalThis.fetch = originalFetch; }
});

// DH-2984: two delivered tasks whose checks come after the landing: DH-1's a week later, DH-2's without a time.
function buildAfterLandingFixture(lines = ['after-landing: after seven days compare the two weeks', 'after-landing: walk the export page on staging']) {
  freeze(AT(6));
  try {
    const p = setup(lines.length);
    for (const [id, line] of lines.map((text, i) => [`DH-${i + 1}`, text])) {
      const file = taskPath(p.project, id);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('- [ ] #1 It works', `- [ ] #1 It works\n- [ ] #2 ${line}`));
      task(p.project, ['save', id, '--json'], { as: 'claude:coord' });
      makeReady(p.project, id);
      task(p.project, ['claim', id], { as: `codex:w-${id}` });
      advance(p.project, id, 'ACCEPTANCE');
    }
    return p;
  } finally { mock.timers.reset(); }
}

test('waiting: a check whose time still runs is named under Waiting and asks nobody; one without a time, or whose time has passed, names itself (DH-2984, DH-2991)', async () => {
  const { project } = snapshot('report-after-landing', buildAfterLandingFixture);
  const at = (days) => new Date(Date.parse(AT(6)) + days * 24 * HOUR).toISOString();
  const read = (days) => panel(project, { now: at(days), since: at(days - 1), runs: async () => ({ runs: [] }) });
  // `since` is left out: the shared fixture's first receipts carry the real clock.
  const plain = (items) => items.map(({ since, ...item }) => { assert.ok(Date.parse(since)); return item; });
  const walk = { id: 'DH-2', outcome: 'Acceptance', result: 'Task 2', waitsOn: 'human:robert', person: true, check: { line: '#2', text: 'walk the export page on staging' } };
  const early = await read(1);
  assert.match(early.status, / · 1 needs you · /, early.status);
  assert.deepEqual(plain(early.needsYou), [walk]);
  assert.deepEqual(plain(early.waiting), [{ id: 'DH-1', outcome: 'Acceptance', result: 'Task 1', line: '#2', until: at(7) }]);
  assert.deepEqual(blocks(render(early)).slice(0, 2), ['Needs you', 'Waiting']);
  assert.ok(render(early).includes([
    '### Needs you', '- DH-2 — Acceptance: Task 2 (waits for its check after landing (#2): walk the export page on staging)',
    '### Waiting', '- DH-1 — Acceptance: Task 1 (waits until 2026-11-14 18:00 UTC for its check after landing (#2))',
  ].join('\n')), render(early));
  const late = await read(8);
  assert.match(late.status, / · 2 need you · /, late.status);
  assert.deepEqual(plain(late.needsYou)[0], { id: 'DH-1', outcome: 'Acceptance', result: 'Task 1', waitsOn: 'human:robert', person: true, check: { line: '#2', text: 'after seven days compare the two weeks' } });
  assert.equal(Object.hasOwn(late, 'waiting'), false, 'a report without a running wait reads as before');
  assert.ok(!blocks(render(late)).includes('Waiting'));
});

test('a long check after the landing is cut to 100 characters in the text and whole in the data (DH-2990)', async () => {
  // The code marks and the bar stand inside the first 100 characters: the limit counts the words before Markdown escaping.
  const check = 'open `a|b` on staging, <name> the export and walk every page of it with a person who has never seen the product before';
  const { project } = snapshot('report-long-check', () => buildAfterLandingFixture([`The export opens. Check: after-landing: ${check}`]));
  const data = await panel(project, { now: AT(7), since: AT(6), runs: async () => ({ runs: [] }) });
  assert.deepEqual(data.needsYou.map((i) => i.check), [{ line: '#2', text: check }]);
  const sentence = render(data).match(/ \((waits for its check after landing .*)\)$/m)[1].replaceAll('\\|', '|').replaceAll('`<name>`', '<name>');
  assert.ok(sentence.length <= 100, `${sentence.length}: ${sentence}`);
  assert.match(sentence, /^waits for its check after landing \(#2\): open `a\|b` on staging, <name> the export .*…$/);
});

test('json: the same object keys and item shapes as the panel, status without Markdown', async () => {
  const { project } = readOnlyFixture();
  const data = await panel(project);
  assert.deepEqual(Object.keys(data), ['ledger', 'now', 'since', 'status', 'needsYou', 'done', 'running', 'next', 'numbers', 'uiState']);
  assert.match(data.ledger, /^[0-9a-f]{40}$/);
  assert.equal(data.now, NOW());
  assert.equal(data.since, SINCE());
  assert.doesNotMatch(data.status, /\*\*/);
  for (const block of ['needsYou', 'done', 'running', 'next', 'numbers']) {
    assert.ok(Array.isArray(data[block]));
    // A Needs you item also names who it waits on, whether that is a person and since when (DH-1317).
    for (const item of data[block]) assert.deepEqual(Object.keys(item).sort(), block === 'needsYou' ? ['id', 'outcome', 'person', 'result', 'since', 'waitsOn'] : ['id', 'outcome', 'result']);
  }
  // The text form is the same items in the same order, wrapped in the panel's Markdown.
  const text = render(data);
  assert.ok(text.startsWith(`**${data.status}**\n`));
  for (const id of data.next.map((i) => i.id)) assert.ok(text.includes(id));
});

test('status: all quiet, the zero line beside an unavailable part, and the counts', () => {
  assert.equal(statusOf({}), 'All quiet — nothing needs you');
  // At most twelve words between the markers.
  assert.ok(statusOf({ running: [{ id: 'DH-1', outcome: 'task', result: 'x' }], needsYou: [{ id: 'DH-2', outcome: 'Acceptance', result: 'y' }], next: [{ id: 'DH-3', outcome: 'Task 3', result: 'ordinal 3' }] }).split(/\s+/).length <= 12);
  assert.equal(statusOf({ numbers: [{ id: 'unavailable', outcome: 'Runs', result: 'x' }] }), '0 running · 0 need you · 0 ready');
  assert.equal(statusOf({ running: [{ id: 'DH-1', outcome: 'task', result: 'x' }], needsYou: [{ id: 'DH-2', outcome: 'Acceptance', result: 'y' }], next: [] }), '1 running · 1 needs you · 0 ready');
});

test('json: no arguments still uses the default 24-hour window', async () => {
  const { project } = readOnlyFixture();
  const data = await report(project, { now: NOW(), runs: async () => archonRuns(project), env: ENV });
  assert.equal(data.now, NOW());
  assert.equal(data.since, SINCE());
});

test('render: a cell escapes a pipe and folds a newline', () => {
  const text = render({ status: 'x', needsYou: [
    { id: 'A-1', outcome: 'a|b', result: 'one\ntwo' }, { id: 'A-2', outcome: 'c', result: 'two' }, { id: 'A-3', outcome: 'd', result: 'three' },
  ], done: [], running: [], next: [], numbers: [] });
  assert.ok(text.includes('| A-1 | a\\|b | one two |'));
});

const agentItem = (id, since) => ({ id, outcome: 'Decision', result: `question of ${id}`, waitsOn: 'claude:coord', person: false, since });

test('status: items waiting on agents are not counted as needing you (DH-1317)', () => {
  assert.equal(statusOf({ needsYou: [agentItem('DH-1', AT(0)), agentItem('DH-2', AT(1))], running: [], next: [] }), '0 running · 0 need you · 0 ready · 2 with agents');
  // An item without a person flag counts as needing you.
  assert.equal(statusOf({ needsYou: [{ id: 'DH-3', outcome: 'Acceptance', result: 'y' }], running: [], next: [] }), '0 running · 1 needs you · 0 ready');
});

test('render: person items under Needs you, agent items under With agents with the oldest age (DH-1317)', () => {
  const text = render({ status: 'x', now: NOW(), needsYou: [
    { id: 'A-1', outcome: 'Acceptance', result: 'one', waitsOn: 'human:robert', person: true, since: AT(20) },
    agentItem('A-2', AT(-24)), agentItem('A-3', AT(0)),
  ], done: [], running: [], next: [], numbers: [] });
  assert.deepEqual(blocks(text), ['Needs you', 'With agents']);
  assert.ok(text.includes([
    '### Needs you', '- A-1 — Acceptance: one (waits on human:robert)',
    '### With agents', 'Oldest wait: 48h 00m (A-2)',
    '- A-2 — Decision: question of A-2 (waits on claude:coord)', '- A-3 — Decision: question of A-3 (waits on claude:coord)',
  ].join('\n')), text);
});

test('read only: the report leaves the ledger tip, the working tree and the cache alone', async () => {
  const p = fixture();
  const cache = path.join(p.project, '.git/hb/cache');
  const snapshots = () => (fs.existsSync(cache) ? fs.readdirSync(cache, { recursive: true }).sort() : null);
  const lastFetch = path.join(p.project, '.git/hb/last-fetch');
  const fetched = fs.existsSync(lastFetch) ? fs.readFileSync(lastFetch, 'utf8') : null;
  const before = { tip: ledgerTip(p.remote), status: git(p.project, 'status', '--porcelain'), cache: snapshots() };
  await panel(p.project);
  assert.equal(ledgerTip(p.remote), before.tip);
  assert.equal(git(p.project, 'status', '--porcelain'), before.status);
  assert.deepEqual(snapshots(), before.cache);
  assert.equal(fs.existsSync(lastFetch) ? fs.readFileSync(lastFetch, 'utf8') : null, fetched);
});

test('quiet: a project with no items says so, and the Releases row is 0', async () => {
  const { project } = quiet();
  const data = await report(project, { now: NOW(), since: SINCE(), runs: async () => ({ runs: [] }), env: ENV });
  assert.equal(data.status, 'All quiet — nothing needs you');
  assert.deepEqual(data.numbers.find((i) => i.id === 'Releases'), { id: 'Releases', outcome: '0', result: '' });
  // Every empty block keeps its heading out of the text, and the JSON lists are empty arrays.
  assert.deepEqual(blocks(render(data)), ['Numbers']);
  assert.deepEqual([data.needsYou, data.done, data.running, data.next], [[], [], [], []]);
});

// --- the command line ---

const hb = (args, env = ENV) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args], { encoding: 'utf8', env, windowsHide: true });

test('cli: no command lists report', () => {
  const res = hb(['help']);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /\n  report \[--since/);
});

test('cli: no backlog and no active harness exits 1 with the exact message', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'report-bare-'));
  const res = hb(['report', '--project', dir, '--json']);
  assert.equal(res.status, 1);
  assert.equal(res.stderr.trim(), 'hb: no backlog and no active harness in this project');
});

test('cli: malformed active record without a backlog reports no active harness', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'report-bad-active-'));
  fs.mkdirSync(path.join(dir, '.harness'));
  fs.writeFileSync(path.join(dir, '.harness/active.json'), '{broken');
  const res = hb(['report', '--project', dir, '--json']);
  assert.equal(res.status, 1);
  assert.equal(res.stdout, '');
  assert.equal(res.stderr.trim(), 'hb: no backlog and no active harness in this project');
});

for (const flag of ['--since', '--now']) {
  test(`cli: an invalid ${flag} exits 1 with the exact message`, () => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'report-time-'));
    for (const bad of ['yesterday', '2026-02-30T00:00:00Z', '2026-11-08T25:00:00Z']) {
      const res = hb(['report', '--project', dir, flag, bad, '--json']);
      assert.equal(res.status, 1, `${flag} ${bad}`);
      assert.equal(res.stderr.trim(), `hb: ${flag} must be an ISO 8601 time`);
    }
  });
}

test('cli: a zoned ISO time is accepted and echoed', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'report-zone-'));
  fs.cpSync(path.join(ROOT, 'components/backlog'), path.join(dir, '.harness/bin'), { recursive: true });
  const now = '2026-11-08T12:00:00+02:00';
  const since = '2026-11-07T12:00:00Z';
  const res = hb(['report', '--project', dir, '--json', '--now', now, '--since', since]);
  assert.equal(res.status, 0);
  const data = JSON.parse(res.stdout);
  assert.equal(data.now, now);
  assert.equal(data.since, since);
});

test('cli: a script without an active release exits 0 and marks Releases unavailable', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'report-norelease-'));
  fs.cpSync(path.join(ROOT, 'components/backlog'), path.join(dir, '.harness/bin'), { recursive: true });
  const res = hb(['report', '--project', dir, '--json', '--now', NOW(), '--since', SINCE()]);
  assert.equal(res.status, 0);
  const data = JSON.parse(res.stdout);
  assert.deepEqual(data.numbers.find((i) => i.outcome === 'Releases'), { id: 'unavailable', outcome: 'Releases', result: 'no active release record' });
});

test('policy: the Reporting line is present exactly once', () => {
  const lines = fs.readFileSync(path.join(ROOT, 'components/policy/policy.md'), 'utf8').split('\n');
  const line = '- Reporting: a report to a person uses the hb-report skill and `hb report`, in the status-panel shape, not free chat.';
  assert.equal(lines.filter((l) => l === line).length, 1);
});

test('skill and manifest: hb-report defines the four reports and Codex installs it', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'components/delivery/skills/hb-report/SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: hb-report\ndescription: .*\n---/);
  for (const type of ['Progress update', 'Session summary', 'Decision request', 'Failure report']) assert.ok(skill.includes(type), type);
  // A decision request carries the decision, about three lines of context, the options and a recommendation.
  assert.match(skill, /Decision request.*decision alone.*three lines of context.*options.*recommendation/s);
  for (const rule of ['Essence first', 'units', 'ids where the host supports links', 'No narration of tools or steps', 'No hedging', 'Do not repeat']) assert.ok(skill.includes(rule), rule);
  assert.match(skill, /Always link ids where the host supports links; otherwise give the plain task id, run id or release id\./);
  assert.match(skill, /backlog script and active harness are both absent.*exits 1 without a panel/s);
  assert.match(skill, /status-panel shape.*0 running · 0 need you · 0 ready.*### Numbers.*unavailable — Report: no backlog and no active harness in this project/s);
  assert.match(skill, /zero counts are placeholders, not observed state/);
  assert.match(skill, /\*\*0 running · 0 need you · 0 ready \(counts unknown\)\*\*/);
  // DH-1317: Needs you holds open tasks only, names who each item waits on, and the agents' queue stays apart.
  assert.match(skill, /Needs you lists open tasks only and names who each item waits on.*With agents block with its oldest wait/s);
  assert.ok(skill.includes('hb report'));
  const profile = JSON.parse(fs.readFileSync(path.join(ROOT, 'profiles/default/hornbook.json'), 'utf8'));
  assert.ok(profile.components.delivery.codexSkills.includes('hb-report'));
});

test('a task in refinement and a recent block are visible without becoming a decision or a ready task', async () => {
  const { project } = quiet();
  task(project, ['new', 'Show an estimate'], { as: 'claude:coord' });
  refine(project, 'DH-1', 'claude:coord');
  task(project, ['goal-fit', 'DH-1', 'yes', 'G1'], { as: 'claude:coord' });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ at: AT(6), run: 'demo-1', verdict: 'blocked' }) + '\n');
  const data = await panel(project, { runs: async () => ({ runs: [] }) });
  assert.match(data.status, /1 in refinement/);
  assert.match(data.status, /1 recent block/);
  assert.match(render(data), /DH-1.*claude:coord.*hb task status DH-1/);
  assert.deepEqual([data.needsYou, data.next], [[], []]);
  assert.ok(!('refining' in task(project, JSON_WINDOW)));
});
