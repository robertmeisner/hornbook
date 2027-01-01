// DH-51: hb brief, the read-only state and next steps a session reads first. The backlog part is the task script's;
// src/brief.mjs adds release, Archon, git and cost facts. Each test works in its own disposable project (or a copy of a
// named fixture), and the Archon client is a plain fixture object, so no Archon process runs.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATUSES } from '../components/backlog/lib/format.mjs';
import { briefOf } from '../components/backlog/task.mjs';
import { placeFolder } from './place-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { brief, briefText, toRecordOf } from '../src/brief.mjs';
import {
  advance, clone, commitOnTaskBranch, git, importCommits, ledgerTip, link, makeProject, makeReady, refine, run, setup, snapshot,
  task, taskPath, tmp, writeJsonFile,
} from './backlog-helpers.mjs';
import { statePath } from '../src/names.mjs';

// The task script reads the ledger on every call unless told otherwise; every backlog read here says --no-fetch, and the
// fetch tests need a fetch to happen when one is asked for.
process.env.HB_FETCH_WINDOW = '0';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = '2000-01-01T00:00:00.000Z';
const LATER = new Date(Date.parse(NOW) + 5 * 60000).toISOString();
const KEYS = ['ledger', 'now', 'settings', 'stages', 'closed', 'claims', 'next', 'plan', 'decisions', 'waiting', 'delegations', 'runs', 'text', 'short'];
const PART_KEYS = ['appWorktrees', 'nextMoves', 'release', 'runs', 'lane', 'staleBranches', 'backlog', 'flow', 'changed', 'implementGuidance', 'spend', 'quota', 'rules', 'goals'];
const POINTER = 'task: hb brief shows the current claims, runs and next steps';
const CAP = 'Backlog summary only; run hb brief for runs, releases and changes, and hb start --as <host>:<name> for your role and your next command.';

const briefJson = (project, { now = NOW, fetch = false } = {}) => task(project, ['brief', '--json', ...(fetch ? [] : ['--no-fetch']), '--now', now]);
const archon = (rows) => ({ runs: () => (Array.isArray(rows) ? { runs: rows } : rows), get: () => ({}) });
const emptyArchon = archon([]);
const projectFixture = () => snapshot('brief project', makeProject);
const actions = (b) => new Map(b.next.map((n) => [n.id, n.action]));
// Main lets the coordinator land, so the brief has no landing gap to name (DH-2564).
const letLand = (project) => {
  writeJsonFile(project, 'hornbook.json', { integration: { allow: [{ target: 'main', actors: ['claude:coord'] }] } });
  git(project, 'add', 'hornbook.json');
  git(project, 'commit', '-qm', 'manifest');
  git(project, 'push', '-q', 'origin', 'main');
};
const runRow = (id, fields = {}) => ({ id, workflow_name: 'hornbook-task', user_message: '', status: 'completed', ...fields });

// --- named fixtures: each returns a fresh copy, built once per file ---

const fixtures = {
  empty: () => snapshot('brief empty', () => setup(0)),
  ready: () => snapshot('brief ready', () => {
    const p = setup(1);
    makeReady(p.project, 'DH-1');
    return p;
  }),
  claimed: () => snapshot('brief claimed', () => {
    const p = fixtures.ready();
    task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
    return p;
  }),
  at: (stage) => snapshot(`brief at ${stage}`, () => {
    const previous = { REVIEW: 'claimed', VERIFY: 'REVIEW', ACCEPTANCE: 'VERIFY', DONE: 'ACCEPTANCE' }[stage];
    const p = previous === 'claimed' ? fixtures.claimed() : fixtures.at(previous);
    advance(p.project, 'DH-1', stage);
    return p;
  }),
  refining: () => snapshot('brief refining', () => setup(6)),
  plan: () => snapshot('brief plan', buildPlan),
  parent: () => snapshot('brief parent', () => {
    const p = setup(2);
    link(p.project, 'DH-2', 'DH-1');
    makeReady(p.project, 'DH-2');
    return p;
  }),
  decisions: () => snapshot('brief decisions', buildDecisions),
};

// Ten tasks: ready 1-7, 9 and 10, with 2 paused, 4 waiting for the refining 8, 9 claimed, 5 on the path 9 holds and
// 10 on the path of 1. It is one fixture for the plan, the next actions and the ordinal order.
function buildPlan() {
  const p = setup(0);
  const { project } = p;
  const paths = { 'DH-5': 'src/dh-9', 'DH-10': 'src/dh-1' };
  for (let i = 1; i <= 10; i++) {
    const id = `DH-${i}`;
    task(project, ['new', `Task ${i}`], { as: 'claude:coord' });
    refine(project, id, 'claude:coord', paths[id] ? { path: paths[id] } : {});
  }
  const file = taskPath(project, 'DH-4');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('dependencies: []', 'dependencies:\n  - DH-8'));
  task(project, ['save', 'DH-4', '--json'], { as: 'claude:coord' });
  for (const id of ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7', 'DH-9', 'DH-10']) makeReady(project, id);
  task(project, ['pause', 'DH-2', '--reason', 'hold'], { as: 'claude:coord' });
  task(project, ['claim', 'DH-9'], { as: 'codex:w1' });
  return p;
}

// Three refining tasks: an unapproved one, one with an owner question, one IDEA task; plus a delegation and a run receipt.
function buildDecisions() {
  const p = setup(3);
  const { project } = p;
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  const file = taskPath(project, 'DH-2');
  fs.appendFileSync(file, '\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] material: owner: pick the approach\n<!-- SECTION:HB_QUESTIONS:END -->\n');
  task(project, ['save', 'DH-2', '--json'], { as: 'claude:coord' });
  task(project, ['delegate', '*', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: you may approve'], { as: 'human:robert' });
  const head = git(project, 'rev-parse', 'origin/main');
  task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'run-1', head, verdict: 'passed' })], { as: 'codex:w1' });
  return p;
}

// Build every named fixture once before the tests, so the first test that uses one does not pay for its build; each test
// still copies from its snapshot (DH-1213).
before(() => {
  fixtures.empty(); fixtures.ready(); fixtures.claimed();
  for (const stage of ['REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE']) fixtures.at(stage);
  fixtures.refining(); fixtures.plan(); fixtures.parent(); fixtures.decisions(); projectFixture();
});

// --- the backlog part (acceptance points 1-4, 10 and 12) ---

describe('hb task brief: the backlog part', () => {
  test('is read only, has the exact JSON keys, and prints every part in order with none where empty', () => {
    const { project, remote } = fixtures.empty();
    const tip = ledgerTip(remote);
    const head = git(project, 'rev-parse', 'HEAD');
    const b = briefJson(project);
    assert.deepEqual(Object.keys(b), KEYS);
    assert.equal(b.now, NOW);
    assert.equal(b.ledger, tip);
    assert.deepEqual(Object.keys(b.stages), STATUSES);
    for (const stage of STATUSES) assert.equal(b.stages[stage], 0, stage);
    for (const key of ['claims', 'next', 'decisions', 'waiting', 'delegations', 'runs']) assert.deepEqual(b[key], [], key);
    const headings = b.text.split('\n').filter((line) => !line.startsWith(' '));
    assert.deepEqual(headings, ['backlog', 'stages', 'claims', 'next', 'plan', 'decisions', 'delegations']);
    // The exact list of the settings is checked in test/brief-settings.test.mjs.
    assert.match(b.text, /^ {2}admission: auto \(default\)\n {2}pumpConfirm: true \(default\)$/m);
    for (const part of ['stages', 'claims', 'next', 'decisions', 'delegations']) {
      assert.match(b.text, new RegExp(`(?:^|\\n)${part}\\n  none(?:\\n|$)`), part);
    }
    assert.match(b.text, /(?:^|\n)plan\n {2}claim none\n {2}parallel none\n {2}refine none(?:\n|$)/);
    // --short is exactly the command's own output.
    assert.equal(task(project, ['brief', '--short', '--no-fetch', '--now', NOW]), `${b.short}\n`);
    assert.deepEqual(b.short.split('\n'), ['backlog', 'stages: 0', 'next: 0', 'plan: 0', 'decisions: 0', 'claims: 0', 'delegations: 0']);
    // Nothing in the repository moved.
    assert.equal(ledgerTip(remote), tip);
    assert.equal(git(project, 'rev-parse', 'HEAD'), head);
  });

  test('counts every stage and gives each claim a who --json shaped entry', () => {
    const { project } = fixtures.plan();
    const b = briefJson(project);
    const expected = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    for (const id of ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7', 'DH-10']) expected.READY += 1;
    expected.REFINING = 1;
    expected.IMPLEMENTING = 1;   // DH-9 is claimed
    assert.deepEqual(b.stages, expected);
    assert.equal(b.claims.length, 1);
    const [claim] = b.claims;
    assert.equal(claim.task, 'DH-9');
    assert.equal(claim.actor.id, 'codex:w1');
    assert.equal(claim.branch, 'hb/task/DH-9');
    assert.deepEqual(claim.paths, ['src/dh-9']);
    for (const key of ['task', 'actor', 'branch', 'paths', 'since', 'lastActivity', 'expires', 'expired', 'legacy', 'paused']) assert.ok(key in claim, key);
    assert.equal(claim.paused, false);
    assert.match(b.text, /(?:^|\n)claims\n {2}DH-9 codex:w1 since /);
    assert.equal(claim.expired, false);
    assert.doesNotMatch(b.text, /EXPIRED/);
    const afterExpiry = new Date(Date.parse(claim.expires) + 1).toISOString();
    const expired = briefJson(project, { now: afterExpiry });
    assert.equal(expired.claims[0].expired, true);
    assert.match(expired.text, /(?:^|\n)claims\n {2}DH-9 codex:w1 since [^\n]* EXPIRED /);
    assert.match(expired.short, /(?:^|\n)claims: 1 — DH-9 codex:w1 EXPIRED(?:\n|$)/);
    // A paused claimed task stays claimed and says it is paused, so hb release leaves its branch as it is (DH-1639).
    task(project, ['pause', 'DH-9', '--reason', 'hold'], { as: 'claude:coord' });
    assert.deepEqual(briefJson(project).claims.map((c) => [c.task, c.paused]), [['DH-9', true]]);
  });

  test('next lists every unfinished task in ordinal order with its one action', () => {
    const { project } = fixtures.plan();
    const b = briefJson(project);
    assert.deepEqual(b.next.map((n) => n.id), ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5', 'DH-6', 'DH-7', 'DH-9', 'DH-10']);
    const a = actions(b);
    assert.equal(a.get('DH-1'), 'claim: hb task claim DH-1 --as <you>');
    assert.equal(a.get('DH-2'), 'paused: resume needs the PO, owner or a delegated human');
    assert.equal(a.get('DH-4'), 'waits: dependency DH-8 is REFINING');
    assert.equal(a.get('DH-9'), 'run: hb run hornbook-task --task DH-9 --as codex:w1');
    assert.match(b.text, /(?:^|\n)next\n {2}DH-1 READY claim: hb task claim DH-1 --as <you>/);
  });

  test('the plan claims at most five, and walks the parallel picks past a held path and an earlier pick', () => {
    const { project } = fixtures.plan();
    const b = briefJson(project);
    assert.deepEqual(b.plan, { claim: ['DH-1', 'DH-3', 'DH-5', 'DH-6', 'DH-7'], parallel: ['DH-1', 'DH-3', 'DH-6', 'DH-7'], refine: ['DH-8'] });
    assert.match(b.text, /(?:^|\n)plan\n {2}claim DH-1, DH-3, DH-5, DH-6, DH-7\n {2}parallel DH-1, DH-3, DH-6, DH-7\n {2}refine DH-8/);
    assert.ok(b.short.includes('plan: 6 — claim DH-1, DH-3, DH-5, DH-6, DH-7; parallel DH-1, DH-3, DH-6, DH-7; refine DH-8'));
  });

  test('the plan refines the first five refining tasks and stops there', () => {
    const { project } = fixtures.refining();
    letLand(project);
    const b = briefJson(project);
    assert.deepEqual(b.plan, { claim: [], parallel: [], refine: ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5'] });
    assert.deepEqual(b.short.split('\n'), [
      'backlog',
      'stages: 1 — REFINING 6',
      'next: 0',
      'plan: 5 — claim none; parallel none; refine DH-1, DH-2, DH-3, DH-4, DH-5',
      'decisions: 0',
      'claims: 0',
      'delegations: 0',
    ]);
  });

  test('the short form of a ready task has one counted line per part', () => {
    const { project } = fixtures.ready();
    letLand(project);
    const b = briefJson(project);
    assert.deepEqual(b.short.split('\n'), [
      'backlog',
      'stages: 1 — READY 1',
      'next: 1 — DH-1 claim: hb task claim DH-1 --as <you>',
      'plan: 1 — claim DH-1; parallel DH-1; refine none',
      'decisions: 0',
      'claims: 0',
      'delegations: 0',
    ]);
    // Each further line is <part>: <count>, and a non-zero part shows at most three entries.
    for (const line of b.short.split('\n').slice(1)) {
      const [, count] = line.match(/^[a-z]+: (\d+)/) ?? [];
      assert.ok(count !== undefined, line);
      if (Number(count)) assert.ok(line.split(' — ')[1].split('; ').length <= 3, line);
    }
  });

  test('an IMPLEMENTING task with no active claim is claimed again, keeping the finished work', () => {
    // A finished release leaves the claim gone but the work held; that state cannot be built through claim and release,
    // which reset an unfinished task to READY, so the derived model is given here.
    const task1 = { id: 'DH-1', meta: { ordinal: 1, integration: 'main', owner: 'human:robert', paths: [] }, sections: { questions: '' } };
    const model = {
      now: NOW, commit: 'f'.repeat(40), hb: {}, receipts: new Map(), tasks: new Map([['DH-1', task1]]), children: new Map(),
      derived: (id) => ({ id, stage: 'IMPLEMENTING', condition: null, claim: null, released: { actor: { id: 'codex:w1' } }, gates: [], open: { code: [], task: [] }, children: [] }),
      lease: () => null,
    };
    assert.equal(actions(briefOf(model)).get('DH-1'), 'claim: hb task claim DH-1 --as <you> (finished work kept)');
  });

  test('a parent follows its children and is not in the plan', () => {
    const { project } = fixtures.parent();
    const b = briefJson(project);
    assert.deepEqual(b.next.map((n) => n.id), ['DH-1', 'DH-2']);
    assert.equal(actions(b).get('DH-1'), 'parent: follow DH-2');
    assert.deepEqual(b.plan.claim, ['DH-2']);
    assert.deepEqual(b.plan.parallel, ['DH-2']);
  });

  test('a REVIEW task asks for a review, or for adjudication when a review left a material finding', () => {
    const p = fixtures.at('REVIEW');
    const first = briefJson(p.project);
    assert.match(actions(first).get('DH-1'), /^review: no review covering the batch from [0-9a-f]{40}$/);
    const s = task(p.project, ['status', 'DH-1', '--json', '--no-fetch']);
    task(p.project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r2.json', {
      base: s.batchBaseline, head: s.inputs.taskBranch, findings: [{ id: 'F1', severity: 'blocker', text: 'fix it' }],
    })], { as: 'claude:rev2' });
    const second = briefJson(p.project);
    assert.equal(actions(second).get('DH-1'), 'adjudicate: hb run hornbook-adjudicate --task DH-1 --subject code --as <coordinator>');
  });

  test('a VERIFY task names the integration and an ACCEPTANCE task its owner; finished work has no claim', () => {
    const v = briefJson(fixtures.at('VERIFY').project);
    assert.equal(actions(v).get('DH-1'), 'verify: integrate into main and record verify');
    const p = fixtures.at('ACCEPTANCE');
    const a = briefJson(p.project);
    assert.equal(actions(a).get('DH-1'), 'accept: human:robert runs hb task accept DH-1 or reject');
    assert.deepEqual(a.claims, []);
    assert.deepEqual(a.decisions, [{ task: 'DH-1', kind: 'acceptance', text: 'human:robert accepts or rejects' }]);
  });

  test('decisions name an owner question, a missing PO approval and an acceptance; the delegations and runs receipts are listed', () => {
    const { project } = fixtures.decisions();
    const b = briefJson(project);
    const settle = "write the decision on the question's line in the task file under backlog/tasks/ in the backlog checkout, tick it and run hb task save DH-2 --as the owner or PO; no new version is made";
    assert.deepEqual(b.decisions, [
      { task: 'DH-1', kind: 'po-approval', text: 'no PO approval for the current version' },
      { task: 'DH-2', kind: 'owner-question', text: 'material: owner: pick the approach', settle },
    ]);
    assert.equal(b.delegations.length, 1);
    assert.deepEqual(Object.keys(b.delegations[0]), ['role', 'delegate', 'scope', 'actor', 'at']);
    assert.equal(b.delegations[0].role, 'po');
    assert.equal(b.delegations[0].delegate, 'claude:deputy');
    assert.equal(b.delegations[0].scope, '*');
    assert.equal(b.delegations[0].actor, 'human:robert');
    assert.deepEqual(b.runs, [{ run: 'run-1', task: 'DH-1', type: 'run', verdict: 'passed', head: git(project, 'rev-parse', 'origin/main') }]);
    assert.match(b.text, /(?:^|\n)decisions\n {2}DH-1 po-approval: no PO approval for the current version\n {2}DH-2 owner-question: material: owner: pick the approach\n {4}settle: write the decision on the question's line in the task file under backlog\/tasks\/ in the backlog checkout, tick it and run hb task save DH-2 --as the owner or PO; no new version is made/);
  });

  test('the text and the short form show the delegations of open tasks and the whole backlog, and count the others (DH-2870)', () => {
    const { project } = fixtures.at('DONE'); // DH-1 is DONE
    const as = 'human:robert';
    for (const id of ['DH-2', 'DH-3']) {
      task(project, ['new', `Task ${id}`], { as: 'claude:coord' });
      refine(project, id, 'claude:coord');
    }
    for (const scope of ['DH-1', 'DH-2', 'DH-3', '*']) task(project, ['delegate', scope, '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: you may approve'], { as });
    task(project, ['close', 'DH-2', '--kind', 'obsolete', '--reason', 'Not needed.'], { as });
    task(project, ['pause', 'DH-3', '--reason', 'hold'], { as });
    const shown = (b) => b.text.split('\ndelegations\n')[1].split('\n');
    const scopes = (b) => shown(b).flatMap((l) => l.match(/^ {2}po claude:deputy scope (\S+) by human:robert at \S+$/)?.[1] ?? []);
    const others = (b) => shown(b).filter((l) => l.includes('hb task history <id>'));

    const b = briefJson(project);
    assert.deepEqual(scopes(b), ['DH-3', '*']);
    assert.equal(shown(b).length, 3);
    assert.match(others(b).join('\n'), /^ {2}2 delegations .*Setup page of hb ui/);
    assert.match(b.short, /^delegations: 2 — claude:deputy DH-3; claude:deputy \*$/m);
    // Programs still read every entry.
    assert.deepEqual(b.delegations.map((d) => d.scope), ['DH-1', 'DH-2', 'DH-3', '*']);
    for (const d of b.delegations) assert.deepEqual(Object.keys(d), ['role', 'delegate', 'scope', 'actor', 'at']);

    task(project, ['reopen', 'DH-2', '--channel', 'chat: "we want it after all"'], { as });
    const again = briefJson(project);
    assert.deepEqual(scopes(again), ['DH-2', 'DH-3', '*']);
    assert.match(others(again).join('\n'), /^ {2}1 delegation /);
    assert.match(again.short, /^delegations: 3 — /m);
  });

  test('a paused task is not listed for READY approval; the owner question stays (DH-1773)', () => {
    const { project } = fixtures.decisions();
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    const b = briefJson(project);
    assert.deepEqual(b.decisions.map((d) => [d.task, d.kind]), [['DH-2', 'owner-question']]);
  });

  test('ticking an owner question removes it from the brief decisions and saves without a new task version', () => {
    const { project } = fixtures.decisions();
    const versionOf = () => task(project, ['show', 'DH-2', '--json']).version;
    const before = versionOf();
    assert.ok(briefJson(project).decisions.some((d) => d.task === 'DH-2' && d.kind === 'owner-question'));
    const file = taskPath(project, 'DH-2');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
      .replace('- [ ] material: owner: pick the approach', '- [x] material: owner: pick the approach Decided: take the first approach'));
    task(project, ['save', 'DH-2', '--json'], { as: 'claude:coord' });
    const after = briefJson(project);
    assert.ok(!after.decisions.some((d) => d.task === 'DH-2' && d.kind === 'owner-question'));
    assert.equal(versionOf(), before);
  });

  test('a DONE task has no decision and no next action', () => {
    const { project } = setup(0);
    const md = path.join(tmp(), 'b.md');
    fs.writeFileSync(md, '# B\n\n## DH-1: Old\n\n- **Outcome:** x.\n');
    task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
    const b = briefJson(project);
    assert.equal(b.stages.DONE, 1);
    assert.deepEqual(b.next, []);
    assert.deepEqual(b.decisions, []);
  });
});

// --- the whole project (acceptance points 5-9) ---

describe('hb brief: the whole project', () => {
  test('has its exact parts, says which are unavailable, and keeps the backlog text unchanged in its section order', () => {
    const { project } = fixtures.ready();
    const result = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.deepEqual(Object.keys(result), PART_KEYS);
    assert.deepEqual(result.release, { unavailable: 'no active harness in this project' });
    assert.deepEqual(result.runs, { active: [], toRecord: [] });
    assert.deepEqual(result.lane, { lane: null, refused: [] });
    assert.deepEqual(result.staleBranches, []);
    assert.equal(result.backlog.text, briefJson(project).text);
    assert.deepEqual(result.changed, { first: true });
    assert.deepEqual(result.spend, { unavailable: 'no docs/costs.md' });
    assert.deepEqual(result.rules, { agents: false, claude: false, policyAppend: 0, delegations: 0, where: 'hb task history', pointerMissing: [{ file: 'AGENTS.md', committed: false }] });
    const text = briefText(result);
    const heads = ['release', 'implement guidance', 'runs in progress', 'runs to record', 'lane:', 'task branches on another release', 'backlog', 'changed', 'spend', 'rules'];
    const positions = heads.map((h) => text.split('\n').indexOf(h));
    for (const [i, at] of positions.entries()) {
      assert.ok(at >= 0, heads[i]);
      if (i) assert.ok(at > positions[i - 1], `${heads[i]} after ${heads[i - 1]}`);
    }
    assert.ok(text.includes(result.backlog.text));
    assert.match(text, /^release\nunavailable: no active harness in this project\nimplement guidance\nunavailable: no active release\nruns in progress\nnone\nruns to record\nnone$/m);
    assert.match(text, /^runs to record\nnone\nlane:\n {2}no lane\n {2}no refused landing\ntask branches on another release$/m);
    assert.match(text, /changed\n {2}first brief in this checkout/);
    assert.match(text, /spend\nunavailable: no docs\/costs\.md/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(project, '.git', 'hb', 'brief.json'), 'utf8')).at, NOW);
  });

  test('rules report committed files despite staged additions and deletions', () => {
    const { project } = fixtures.empty();
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), 'committed\n');
    git(project, 'add', 'CLAUDE.md');
    git(project, 'commit', '-qm', 'Add rules');
    fs.writeFileSync(path.join(project, 'AGENTS.md'), 'staged\n');
    git(project, 'add', 'AGENTS.md');
    git(project, 'rm', '-q', 'CLAUDE.md');
    const result = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.equal(result.rules.agents, false);
    assert.equal(result.rules.claude, true);
    assert.match(briefText(result), /CLAUDE\.md committed/);
    fs.writeFileSync(path.join(project, 'harness.json'), '{invalid');
    assert.match(briefText(brief(project, { fetch: false, now: NOW, archon: emptyArchon })), /rules\nunavailable: harness\.json:/);
  });

  test('a project with no backlog reports that part unavailable and still reads the rest', () => {
    const { project } = projectFixture();
    // A manifest keeps this on the per-part path; without all three signals it is the no-harness state (DH-506).
    fs.writeFileSync(path.join(project, 'harness.json'), '{}\n');
    fs.rmSync(path.join(project, '.harness/bin'), { recursive: true, force: true });
    const result = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.deepEqual(result.backlog, { unavailable: 'no backlog in this project' });
    assert.deepEqual(result.staleBranches, { unavailable: 'no backlog in this project' });
    assert.match(briefText(result), /unavailable: no backlog in this project/);
  });

  // DH-2848: what the script says before its error is no reason.
  test('a backlog that cannot be read gives the error, not a notice printed before it', () => {
    const { project } = projectFixture();
    fs.writeFileSync(path.join(project, 'harness.json'), '{}\n');
    const reasonOf = (lines) => {
      fs.writeFileSync(statePath(project, 'bin/task.mjs'), `process.stderr.write(${JSON.stringify(lines.map((l) => `${l}\n`).join(''))});\nprocess.exitCode = 1;\n`);
      return brief(project, { fetch: false, now: NOW, archon: emptyArchon }).backlog.unavailable;
    };
    const reading = 'task: still reading the backlog from Git; the first time in a copy this can take minutes';
    const broken = 'task: the ledger is broken';
    assert.equal(reasonOf([reading, broken]), broken);
    assert.equal(reasonOf(['note: another write goes on', 'hb: removed refs/heads/hb/hornbook-x: an empty ref', reading, broken]), broken);
    assert.equal(reasonOf([broken, 'more']), broken);
    assert.equal(reasonOf([reading]), 'the backlog script exited 1');
  });

  test('runs to record preserves available facts and reports each missing source', () => {
    const { project } = fixtures.claimed();
    const head = git(project, 'rev-parse', 'origin/main');
    task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'partial.json', { run: 'run-missing', head, verdict: 'passed' })], { as: 'codex:w1' });
    git(project, 'update-ref', '-d', 'refs/remotes/origin/hb/task/DH-1');
    const broken = brief(project, { fetch: false, now: NOW, archon: { runs: () => { throw new Error('offline'); } } });
    assert.deepEqual(broken.runs.toRecord, { entries: [{ kind: 'task-run', task: 'DH-1', run: 'run-missing', head, note: 'hb/task/DH-1 missing on origin' }], unavailable: ['Archon runs: offline'] });
    assert.match(briefText(broken), /runs to record\nunavailable: Archon runs: offline\n  DH-1 hb\/task\/DH-1 missing on origin/);

    const other = projectFixture().project;
    // A manifest keeps this on the per-part path; without all three signals it is the no-harness state (DH-506).
    fs.writeFileSync(path.join(other, 'harness.json'), '{}\n');
    fs.rmSync(path.join(other, '.harness/bin'), { recursive: true, force: true });
    const missing = brief(other, { fetch: false, now: NOW, archon: archon([runRow('run-new')]) });
    assert.equal(missing.runs.toRecord.entries[0].run, 'run-new');
    assert.deepEqual(missing.runs.toRecord.unavailable, ['backlog receipts: no backlog in this project']);
    assert.match(briefText(missing), /runs to record\nunavailable: backlog receipts: no backlog in this project\n  run-new hornbook-task/);
  });

  test('the next brief reports the ledger commits, new tasks, and the runs that started and ended since the last one', () => {
    const { project } = fixtures.ready();
    const first = brief(project, { fetch: false, now: NOW, archon: archon([
      runRow('run-a1', { user_message: 'Backlog task DH-1', status: 'running', current_step_name: 'step', started_at: NOW }),
    ]) });
    assert.deepEqual(first.changed, { first: true });
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    task(project, ['new', 'Second task'], { as: 'claude:coord' });
    const second = brief(project, { fetch: false, now: LATER, archon: archon([
      runRow('run-a1', { user_message: 'Backlog task DH-1', status: 'completed' }),
      runRow('run-b2', { user_message: 'Backlog task DH-2', status: 'pending', started_at: LATER }),
    ]) });
    assert.equal(second.changed.commits.length, 2);
    assert.match(second.changed.commits[0], /^[0-9a-f]+ New DH-2$/);
    assert.deepEqual(second.changed.stages, [{ task: 'DH-1', from: 'READY', to: 'IMPLEMENTING' }, { task: 'DH-2', from: null, to: 'IDEA' }]);
    assert.match(briefText(second), /DH-1 READY → IMPLEMENTING/);
    assert.deepEqual(second.changed.started, [{ run: 'run-b2', status: 'pending' }]);
    assert.deepEqual(second.changed.ended, [{ run: 'run-a1', status: 'completed' }]);
    const text = briefText(second);
    assert.match(text, /new DH-2 IDEA\n {2}run run-b2 started\n {2}run run-a1 ended completed/);
  });

  test('a run completed between briefs is reported as both started and ended', () => {
    const { project } = fixtures.empty();
    brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    const middle = new Date(Date.parse(NOW) + 60000).toISOString();
    const result = brief(project, { fetch: false, now: LATER, archon: archon([
      runRow('run-fast', { started_at: middle, completed_at: LATER }),
      runRow('run-old', { started_at: '1999-01-01T00:00:00Z', completed_at: NOW }),
      runRow('run-late-end', { started_at: '1999-01-01T00:00:00Z', completed_at: middle }),
    ]) });
    assert.deepEqual(result.changed.started, [{ run: 'run-fast', status: 'completed' }]);
    assert.deepEqual(result.changed.ended, [{ run: 'run-fast', status: 'completed' }, { run: 'run-late-end', status: 'completed' }]);
    assert.match(briefText(result), /run run-fast started[\s\S]*run run-fast ended completed/);
  });

  test('without fetching, the backlog part reads the ledger ref already known; fetching reads origin', () => {
    const { project, root, remote } = fixtures.empty();
    const writer = clone(root, remote, 'brief-writer');
    const before = brief(project, { fetch: false, now: NOW, archon: emptyArchon }).backlog.ledger;
    task(writer, ['new', 'Remote task'], { as: 'claude:coord' });
    const after = ledgerTip(remote);
    assert.notEqual(after, before);
    assert.equal(brief(project, { fetch: false, now: NOW, archon: emptyArchon }).backlog.ledger, before);
    assert.equal(brief(project, { fetch: true, now: NOW, archon: emptyArchon }).backlog.ledger, after);
  });

  test('the release part reads the id, the activation commit, the upstream and the drift count', () => {
    const { project, root } = releaseProject();
    const target = 'refs/remotes/origin/hb/integration';
    const ledger = 'refs/remotes/origin/hb/backlog';
    importCommits(project, ledger, [{ files: { 'hb.json': '{"integration":"hb/integration"}' } }]);
    const activate = (release) => {
      setActive(project, release);
      writeJsonFile(project, '.harness/ledger.json', { release, files: {}, preexisting: {}, reused: {} });
      return commitAll(project, `activate ${release}`);
    };
    const a = activate('rel-A');
    git(project, 'push', '-q', 'origin', 'main', 'main:refs/heads/hb/integration');
    git(project, 'remote', 'set-head', 'origin', 'main');
    git(project, 'checkout', '-qb', 'work');
    const b = activate('rel-B');
    git(project, 'push', '-qu', 'origin', 'work');
    const snapshot = () => ['rev-parse HEAD', 'symbolic-ref HEAD', 'show-ref', 'status --porcelain'].map((args) => git(project, ...args.split(' ')));
    const before = snapshot();
    const trace = path.join(root, 'git.trace');
    const previous = process.env.GIT_TRACE;
    process.env.GIT_TRACE = trace;
    let result;
    try { result = brief(project, { fetch: false, now: NOW, archon: emptyArchon }); }
    finally { if (previous === undefined) delete process.env.GIT_TRACE; else process.env.GIT_TRACE = previous; }
    assert.deepEqual(snapshot(), before);
    const calls = fs.readFileSync(trace, 'utf8');
    assert.match(calls, /git (?:log|merge-base)/);
    assert.doesNotMatch(calls, /git (?:fetch|push|ls-remote|checkout|update-ref|receive-pack|upload-pack)\b/);
    const { id, committed, pushed, drift, bases, branch, upstream, activation, target: observed } = result.release;
    assert.deepEqual({ id, committed, pushed, drift, bases }, { id: 'rel-B', committed: true, pushed: 'pushed', drift: 0, bases: { unavailable: 'release rel-B is not installed here; run hb apply' } });
    assert.match(briefText(result), /work.*rel-B.*pushed.*origin\/work.*origin\/hb\/integration.*rel-A/);
    assert.deepEqual([branch, upstream, activation], ['work', 'origin/work', b]);
    assert.deepEqual([observed.remote, observed.branch, observed.defaultBranch, observed.tip, observed.release, observed.containsActivation],
      ['origin', 'hb/integration', 'main', a, 'rel-A', false]);
    const [other] = importCommits(project, target, [{ files: { '.harness/active.json': '{"release":"rel-B"}', '.harness/ledger.json': '{"release":"rel-B"}' } }]);
    const same = releaseOf(project).target;
    assert.deepEqual([same.release, same.tip, same.containsActivation], ['rel-B', other, false]);
    importCommits(project, target, [{ files: { '.harness/active.json': '{"release":"rel-C"}' } }]);
    assert.match(releaseOf(project).target.unavailable, /disagree/);
    git(project, 'update-ref', target, b);
    const caughtUp = releaseOf(project);
    assert.deepEqual([caughtUp.target.release, caughtUp.target.containsActivation, caughtUp.next], ['rel-B', true, null]);
    git(project, 'commit', '-qm', 'unrelated work', '--allow-empty');
    git(project, 'update-ref', target, 'HEAD');
    git(project, 'update-ref', 'refs/remotes/origin/work', 'HEAD');
    const shallow = path.join(project, '.git', 'shallow');
    fs.writeFileSync(shallow, git(project, 'rev-parse', 'HEAD') + '\n');
    const cut = releaseOf(project);
    assert.deepEqual([cut.target.release, cut.activation, cut.pushed, cut.target.containsActivation], ['rel-B', null, 'unknown', null]);
    fs.writeFileSync(shallow, a + '\n');
    const visible = releaseOf(project);
    assert.deepEqual([visible.activation, visible.pushed, visible.target.containsActivation], [b, 'pushed', true]);
    fs.unlinkSync(shallow);
    git(project, 'branch', 'local-base', b);
    git(project, 'branch', '--set-upstream-to=local-base');
    const local = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.deepEqual([local.release.upstream, local.release.pushed, local.release.pushTip, local.release.target.containsActivation],
      ['local-base', 'unknown', null, true]);
    assert.match(briefText(local), /local upstream local-base.*push unknown/);
    git(project, 'branch', '--set-upstream-to=origin/work');
    writeJsonFile(project, 'harness.json', { workflowRemote: 'missing-private' });
    const unknown = releaseOf(project);
    assert.match(unknown.target.unavailable, /workflow route/);
    assert.equal(unknown.pushed, 'unknown');
    assert.equal(unknown.target.release, undefined);
    writeJsonFile(project, 'harness.json', {});
    fs.appendFileSync(activeFile(project), ' ');
    assert.equal(releaseOf(project).committed, false);
    setActive(project, 'rel-C');
    assert.match(briefText(brief(project, { fetch: false, now: NOW, archon: emptyArchon })), /rel-C.*uncommitted.*rel-B.*pushed/);
    assert.equal(releaseOf(project).committed, false);
    commitAll(project, 'touch the activation');
    assert.equal(releaseOf(project).pushed, 'not pushed');
    git(project, 'branch', '--unset-upstream');
    assert.equal(releaseOf(project).pushed, 'no upstream');
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ files: { 'missing.txt': 'abc' }, preexisting: {}, reused: {} }));
    assert.equal(releaseOf(project).drift, 1);
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), '{');
    const unreadable = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.ok(unreadable.release.drift.unavailable);
    assert.match(briefText(unreadable), /drift: unavailable: .+/);
    fs.rmSync(activeFile(project));
    assert.deepEqual(releaseOf(project), { unavailable: 'no active harness in this project' });
  });

  test('DH-1091 AC 3: the release part names the git bases the active release pins, or none pinned', () => {
    const { project } = releaseProject();
    setActive(project);
    const releaseRowsOf = () => {
      const lines = briefText(brief(project, { fetch: false, now: NOW, archon: emptyArchon })).split('\n');
      const start = lines.indexOf('release');
      return lines.slice(start + 1, lines.findIndex((line, i) => i > start && !line.startsWith('  ')));
    };
    // A release folder not installed here cannot say what it pins; an installed one without bases.json pins none.
    assert.ok(releaseRowsOf().includes('  bases: unavailable: release rel-A is not installed here; run hb apply'));
    const file = path.join(project, '.harness/releases/rel-A/bases.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    assert.ok(releaseRowsOf().includes('  bases: none pinned'));
    fs.writeFileSync(file, JSON.stringify({ 'git:fake/domain@0.1': { version: '0.1.0', tag: 'v0.1.0', commit: 'd'.repeat(40) } }));
    assert.ok(releaseRowsOf().includes('  bases: git:fake/domain@0.1 0.1.0'));
    assert.deepEqual(releaseOf(project).bases, [{ id: 'git:fake/domain@0.1', version: '0.1.0' }]);
    fs.writeFileSync(file, '{');
    assert.match(releaseRowsOf().find((line) => line.startsWith('  bases:')), /^ {2}bases: unavailable: .+/);
  });

  test('runs in progress give the short id, workflow, task, status, step and elapsed time, and an unreadable list says so', () => {
    const { project } = fixtures.empty();
    const ago = (minutes) => new Date(Date.parse(NOW) - minutes * 60000).toISOString();
    const result = brief(project, { fetch: false, now: NOW, archon: archon([
      runRow('11111111-aaaa', { user_message: 'Backlog task DH-7 - do it', status: 'running', current_step_name: 'implement', started_at: ago(90) }),
      { id: '22222222-bbbb', workflow_name: 'hornbook-adjudicate', user_message: 'Look at this', status: 'pending', current_step_name: null, started_at: ago(5) },
      { id: '33333333-cccc', workflow_name: 'hornbook-task', user_message: '', status: 'paused', current_step_name: null, started_at: null },
      runRow('44444444-dddd', { user_message: 'Backlog task DH-9', status: 'completed', started_at: ago(1) }),
    ]) });
    assert.deepEqual(result.runs.active, [
      { id: '11111111', workflow: 'hornbook-task', task: 'DH-7', status: 'running', currentStep: 'implement', elapsed: '1h 30m' },
      { id: '22222222', workflow: 'hornbook-adjudicate', task: null, status: 'pending', currentStep: null, elapsed: '5m' },
      { id: '33333333', workflow: 'hornbook-task', task: null, status: 'paused', currentStep: null, elapsed: null },
    ]);
    assert.match(briefText(result), /runs in progress\n {2}11111111 hornbook-task DH-7 running step implement elapsed 1h 30m/);
    const broken = brief(project, { fetch: false, now: NOW, archon: { runs: () => { throw new Error('archon exploded'); }, get: () => ({}) } });
    assert.equal(broken.runs.active.unavailable, 'archon exploded');
    assert.match(briefText(broken), /runs in progress\nunavailable: archon exploded/);
    const fallback = brief(project, { fetch: false, now: NOW, archon: archon({ runs: [], scopeFallback: true }) });
    assert.equal(fallback.runs.active.unavailable, "Archon's run list fell back to another scope");
  });

  // DH-2857: a run whose check waits for a place looked like a hanging one.
  test('a run in progress says that its check waits for a place and who holds it; without a readable waiter the line stays', (t) => {
    const { project } = fixtures.empty();
    const home = fs.mkdtempSync(path.join(TEST_TMP, 'brief-places-'));
    const before = process.env.HB_HOME;
    process.env.HB_HOME = home;
    t.after(() => { if (before === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = before; });
    const places = placeFolder(t, home);
    // This process is the waiter. On Windows a record older than the process belongs to a previous waiter.
    // Give the run, its wait and the observation different minutes. Only the wait belongs in the message.
    const start = Date.now(), started = new Date(start).toISOString();
    const since = new Date(start + 60_000).toISOString();
    const observed = new Date(start + 120_000).toISOString();
    const minute = since.slice(0, 16).replace('T', ' ');
    // The marker of a run's checks names its worktree; its main checkout gives the project's name.
    places.hold(1, 'holder-run', '/runs/worktrees/x1', { checkout: '/work/other-project' });
    places.hold(2, 'short-run', '/work/third');
    places.wait('11111111-aaaa', { at: Date.parse(since) });
    const view = () => brief(project, { fetch: false, now: observed, archon: archon([
      runRow('11111111-aaaa', { user_message: 'Backlog task DH-7 - do it', status: 'running', current_step_name: 'check', started_at: started }),
      runRow('22222222-bbbb', { user_message: 'Backlog task DH-8 - do it', status: 'running', current_step_name: 'check', started_at: started }),
    ]) });
    const waiting = view();
    // The second place is above the highest one this waiter may take, so its holder is not named.
    assert.deepEqual(waiting.runs.active.map((r) => r.waits), [{ since, holders: [{ run: 'holder-run', project: 'other-project' }] }, undefined]);
    const today = (id, task) => `  ${id} hornbook-task ${task} running step check elapsed 2m`;
    const rows = (result) => { const lines = briefText(result).split('\n'); return lines.slice(lines.indexOf('runs in progress') + 1).slice(0, 2); };
    assert.deepEqual(rows(waiting), [`${today('11111111', 'DH-7')}, waits for a place for its checks since ${minute} UTC, held by run holder-run of other-project`, today('22222222', 'DH-8')]);
    places.clear();
    assert.deepEqual(rows(view()), [today('11111111', 'DH-7'), today('22222222', 'DH-8')]);
    fs.writeFileSync(places.dir, 'not a folder');
    assert.deepEqual(rows(view()), [today('11111111', 'DH-7'), today('22222222', 'DH-8')]);
  });

  test('a paused decision run shows its task, run, every item and the next command', () => {
    const { project } = fixtures.empty();
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'brief-decision-'));
    const transcript = path.join(dir, 'logs', 'run-decision.jsonl');
    const art = path.join(dir, 'artifacts/runs/run-decision');
    fs.mkdirSync(art, { recursive: true });
    fs.writeFileSync(path.join(art, 'implement-stop.json'), JSON.stringify({ coordinatorItems: ['coordinator: choose one', 'coordinator: confirm the path'], remaining: [] }));
    const result = brief(project, { fetch: false, now: NOW, archon: archon([runRow('run-decision', {
      user_message: 'Backlog task DH-7 - do it', status: 'paused', started_at: NOW, transcript_path: transcript,
      metadata: { wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ' } },
    })]) });
    const active = result.runs.active[0];
    assert.equal(active.decision, true);
    assert.deepEqual(active.items, ['coordinator: choose one', 'coordinator: confirm the path']);
    // The brief writes nothing; hb run --check records the pause so hb task interpret can find the run.
    assert.equal(active.next, 'hb run --check run-decision --as <you>');
    assert.match(briefText(result), /runs in progress\n {2}run-deci hornbook-task DH-7 paused decision: coordinator: choose one; coordinator: confirm the path; next: hb run --check run-decision --as <you>/);
  });

  test('the brief leaves out a refused landing for a CLOSED task', () => {
    const { project } = fixtures.refining();
    task(project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'No longer needed.'], { as: 'human:robert' });
    const dir = statePath(project, 'integration');
    fs.mkdirSync(dir, { recursive: true });
    writeJsonFile(dir, 'run-x.json', { v: 1, task: 'DH-1', phase: 'refused', refusal: { code: 'check-failed', kind: 'retry', at: NOW } });
    const result = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.match(briefText(result, NOW), /^  no refused landing$/m);
    assert.deepEqual(result.lane.refused, []);
  });

  test('the lane: section names the open lane with its stage, age and next command, and each refused landing with its code', () => {
    const { project } = fixtures.ready();
    const at = (minutes) => new Date(Date.parse(NOW) - minutes * 60000).toISOString();
    const write = (rel, data) => { fs.mkdirSync(path.dirname(statePath(project, rel)), { recursive: true }); fs.writeFileSync(statePath(project, rel), `${JSON.stringify(data)}\n`); };
    const merge = 'c'.repeat(40);
    write('integration/lane/current.json', { v: 1, id: 'lane-7', integration: 'main', base: 'a'.repeat(40), worktree: path.join(project, 'wt'), conflicts: [], pushed: null, at: at(120),
      steps: [{ task: 'DH-1', base: 'a'.repeat(40), merge, how: 'merge', samePatch: true }],
      result: { head: merge, checks: { test: 'npm test' }, records: [{ name: 'test', exitCode: 0 }], at: at(65) } });
    write('integration/run-x.json', { v: 1, task: 'DH-2', phase: 'refused', refusal: { code: 'check-failed', kind: 'retry', message: 'm', from: 'checks', at: at(30) } });
    const result = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.deepEqual(result.lane, {
      lane: { id: 'lane-7', stage: 'checks passed', since: at(65), next: 'hb lane land --as <coordinator>' },
      refused: [{ task: 'DH-2', code: 'check-failed', kind: 'retry', since: at(30), file: statePath(project, 'integration/run-x.json') }],
    });
    const text = briefText(result, NOW);
    assert.match(text, new RegExp(`^runs to record\\nnone\\nlane:\\n {2}lane lane-7: checks passed, waiting 1h 05m; next: hb lane land --as <coordinator>\\n {2}refused landing DH-2 \\[check-failed\\] retry, waiting 30m; journal ${statePath(project, 'integration/run-x.json').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\ntask branches on another release$`, 'm'));
  });

  test('an ended unrecorded run and a decision pause say how long they have waited, or that it is unknown', () => {
    const { project } = fixtures.empty();
    const ago = (minutes) => new Date(Date.parse(NOW) - minutes * 60000).toISOString();
    const wait = (extra) => ({ wait: { kind: 'attention', nodeId: 'implement-decision-wait', form: 'message', pauseId: 'occ', ...extra } });
    const result = brief(project, { fetch: false, now: NOW, archon: archon([
      runRow('run-ended-aaaa', { completed_at: ago(95) }),
      runRow('run-no-time-bbb'),
      runRow('run-dec1', { status: 'paused', metadata: wait({ waitingSince: ago(12) }) }),
      runRow('run-dec2', { status: 'paused', metadata: wait() }),
    ]) });
    assert.deepEqual(result.runs.toRecord, [
      { kind: 'run', run: 'run-ended-aaaa', workflow: 'hornbook-task', task: null, status: 'completed', action: 'record: hb run --check run-ended-aaaa --as <you>', since: ago(95) },
      { kind: 'run', run: 'run-no-time-bbb', workflow: 'hornbook-task', task: null, status: 'completed', action: 'record: hb run --check run-no-time-bbb --as <you>', since: null },
    ]);
    assert.deepEqual(result.runs.active.map((r) => r.since), [ago(12), null]);
    const text = briefText(result, NOW);
    assert.match(text, /\n {2}run-ende hornbook-task - record: hb run --check run-ended-aaaa --as <you> waiting 1h 35m\n/);
    assert.match(text, /\n {2}run-no-t hornbook-task - record: hb run --check run-no-time-bbb --as <you> waiting unknown\n/);
    assert.match(text, /\n {2}run-dec1 hornbook-task - paused decision: items not readable; next: hb run --check run-dec1 --as <you> waiting 12m\n/);
    assert.match(text, /\n {2}run-dec2 hornbook-task - paused decision: items not readable; next: hb run --check run-dec2 --as <you> waiting unknown\n/);
  });

  test('runs to record lists finished workflow runs, a checked adjudication, and ignores a paused or untimed check line', () => {
    const { project } = fixtures.claimed();
    task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'named.json', {
      run: 'run-named', head: git(project, 'rev-parse', 'origin/main'), verdict: 'passed',
    })], { as: 'codex:w1' });
    fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), [
      JSON.stringify({ run: 'run-checked', workflow: 'hornbook-task', verdict: 'pass', at: NOW }),
      JSON.stringify({ run: 'run-null', workflow: 'hornbook-task', verdict: 'pass', at: null }),
      JSON.stringify({ run: 'run-untimed', workflow: 'hornbook-task', verdict: 'passed' }),
      JSON.stringify({ run: 'run-paused', workflow: 'hornbook-task', verdict: 'paused', at: NOW }),
      JSON.stringify({ launch: 'x', run: 'run-launch', workflow: 'hornbook-task', at: NOW }),
      JSON.stringify({ run: 'run-retired', workflow: 'hornbook-task', retired: true, reason: 'its run folder was deleted', by: 'claude:coordinator', retiredAt: NOW }),
      JSON.stringify({ run: 'run-retired-partial', workflow: 'hornbook-task', retired: true, reason: '', by: 'claude:coordinator', retiredAt: NOW }),
    ].join('\n') + '\n');
    const t = tmp();
    const log = path.join(t, 'logs', 'run.jsonl');
    const proposal = path.join(t, 'artifacts', 'runs', 'run-adj', 'proposal.json');
    fs.mkdirSync(path.dirname(proposal), { recursive: true });
    fs.writeFileSync(proposal, '{}\n');
    const bare = path.join(t, 'bare', 'logs', 'run.jsonl');
    const client = { runs: () => ({ runs: [
      runRow('run-checked', { user_message: 'Backlog task DH-1' }),
      runRow('run-null'),
      runRow('run-untimed'),
      runRow('run-paused'),
      runRow('run-named', { user_message: 'Backlog task DH-1' }),
      runRow('run-launch'),
      runRow('run-retired'),
      runRow('run-retired-partial'),
      { ...runRow('run-groom', { user_message: 'Backlog task DH-1' }), workflow_name: 'hornbook-groom', status: 'failed' },
      { ...runRow('run-cancelled'), status: 'cancelled' },
      { ...runRow('run-blocked'), status: 'blocked' },
      { ...runRow('run-adj', { user_message: 'Backlog task DH-1' }), workflow_name: 'hornbook-adjudicate' },
      { ...runRow('run-adj-none'), workflow_name: 'hornbook-adjudicate' },
      { ...runRow('run-adj-failed'), workflow_name: 'hornbook-adjudicate', status: 'failed' },
    ] }), get: (id) => ({ transcript_path: id === 'run-adj' ? log : bare }) };
    const result = brief(project, { fetch: false, now: NOW, archon: client });
    assert.deepEqual(result.runs.toRecord, [
      { kind: 'run', run: 'run-null', workflow: 'hornbook-task', task: null, status: 'completed', action: 'record: hb run --check run-null --as <you>', since: null },
      { kind: 'run', run: 'run-untimed', workflow: 'hornbook-task', task: null, status: 'completed', action: 'record: hb run --check run-untimed --as <you>', since: null },
      { kind: 'run', run: 'run-paused', workflow: 'hornbook-task', task: null, status: 'completed', action: 'record: hb run --check run-paused --as <you>', since: null },
      { kind: 'run', run: 'run-launch', workflow: 'hornbook-task', task: null, status: 'completed', action: 'record: hb run --check run-launch --as <you>', since: null },
      { kind: 'run', run: 'run-retired-partial', workflow: 'hornbook-task', task: null, status: 'completed', action: 'record: hb run --check run-retired-partial --as <you>', since: null },
      { kind: 'run', run: 'run-groom', workflow: 'hornbook-groom', task: 'DH-1', status: 'failed', action: 'record: hb run --check run-groom --as <you>', since: null },
      { kind: 'run', run: 'run-cancelled', workflow: 'hornbook-task', task: null, status: 'cancelled', action: 'record: hb run --check run-cancelled --as <you>', since: null },
      { kind: 'adjudication', run: 'run-adj', workflow: 'hornbook-adjudicate', task: 'DH-1', status: 'completed', action: 'inspect: hb run --check run-adj --as <coordinator>', since: null },
    ]);
    assert.ok(!briefText(result).includes('run-named'));
    assert.ok(!briefText(result).includes('run-adj-none'));
  });

  test('a DONE task with a claim and passing run is excluded even when its branch is missing', () => {
    const { project } = fixtures.claimed();
    const head = git(project, 'rev-parse', 'origin/main');
    task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'done-run.json', { run: 'run-done', head, verdict: 'passed' })], { as: 'codex:w1' });
    advance(project, 'DH-1', 'DONE');
    assert.ok(briefJson(project).runs.some((r) => r.run === 'run-done' && r.verdict === 'passed' && r.head === head));
    git(project, 'update-ref', '-d', 'refs/remotes/origin/hb/task/DH-1');
    const result = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.equal(result.backlog.stages.DONE, 1);
    assert.deepEqual(result.backlog.claims, []);
    assert.deepEqual(result.staleBranches, []);
    assert.deepEqual(result.runs.toRecord, []);
  });

  test('a passing run whose head is missing from origin is named for its task branch', () => {
    const { project } = fixtures.claimed();
    const head = git(project, 'rev-parse', 'origin/main');
    task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'run-missing', head, verdict: 'passed' })], { as: 'codex:w1' });
    // Only the local remote-tracking ref goes; no branch on origin is touched.
    git(project, 'update-ref', '-d', 'refs/remotes/origin/hb/task/DH-1');
    const result = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.deepEqual(result.runs.toRecord, [{ kind: 'task-run', task: 'DH-1', run: 'run-missing', head, note: 'hb/task/DH-1 missing on origin' }]);
    assert.match(briefText(result), /runs to record\n {2}DH-1 hb\/task\/DH-1 missing on origin/);
  });

  test('a passing run whose head is not an ancestor of the task branch is named, and one on the branch is not', () => {
    const { project } = fixtures.claimed();
    commitOnTaskBranch(project, 'DH-1');
    git(project, 'checkout', '-q', '-b', 'side-work', 'origin/main');
    fs.appendFileSync(path.join(project, 'side.txt'), 'side\n');
    git(project, 'add', 'side.txt');
    git(project, 'commit', '-qm', 'side work');
    const side = git(project, 'rev-parse', 'HEAD');
    git(project, 'checkout', '-q', 'main');
    task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'side.json', { run: 'run-side', head: side, verdict: 'passed' })], { as: 'codex:w1' });
    const off = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.deepEqual(off.runs.toRecord, [{ kind: 'task-run', task: 'DH-1', run: 'run-side', head: side, note: 'not on hb/task/DH-1' }]);
    const branchHead = git(project, 'rev-parse', 'origin/hb/task/DH-1');
    task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'on.json', { run: 'run-on', head: branchHead, verdict: 'passed' })], { as: 'codex:w1' });
    assert.deepEqual(brief(project, { fetch: false, now: NOW, archon: emptyArchon }).runs.toRecord, [{ kind: 'task-run', task: 'DH-1', run: 'run-side', head: side, note: 'not on hb/task/DH-1' }]);
    task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'side2.json', { run: 'run-side-two', head: side, verdict: 'passed' })], { as: 'codex:w1' });
    const both = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.deepEqual(both.runs.toRecord.map((entry) => entry.run), ['run-side-two']);
    const text = briefText(both);
    assert.ok(!text.includes(`DH-1 not on hb/task/DH-1 run-side ${side}`));
    assert.ok(text.includes(`DH-1 not on hb/task/DH-1 run-side-two ${side}`));
  });

  test('a task branch holding another release is listed with both releases, and a missing one is listed too', () => {
    const missing = fixtures.claimed();
    // Only the local remote-tracking ref goes; no branch on origin is touched.
    git(missing.project, 'update-ref', '-d', 'refs/remotes/origin/hb/task/DH-1');
    assert.deepEqual(brief(missing.project, { fetch: false, now: NOW, archon: emptyArchon }).staleBranches, [
      { task: 'DH-1', branch: 'hb/task/DH-1', release: null, active: null, note: 'hb run hornbook-task --task DH-1 prints the fix' },
    ]);
    const other = fixtures.claimed();
    const { project } = other;
    git(project, 'checkout', '-q', '-B', 'release-work', 'origin/hb/task/DH-1');
    fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'rel-A', files: {} }));
    git(project, 'add', '-A');
    git(project, 'commit', '-qm', 'ledger rel-A');
    git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
    git(project, 'fetch', '-q', 'origin');
    git(project, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'rel-B', history: [] }));
    const result = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.deepEqual(result.staleBranches, [{ task: 'DH-1', branch: 'hb/task/DH-1', release: 'rel-A', active: 'rel-B', note: 'hb run hornbook-task --task DH-1 prints the fix' }]);
    assert.match(briefText(result), /task branches on another release\n {2}DH-1 hb\/task\/DH-1 holds rel-A; active rel-B; hb run hornbook-task --task DH-1 prints the fix/);
  });

  test('spend is read from the first Total row of docs/costs.md', () => {
    const { project } = fixtures.empty();
    fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(project, 'docs/costs.md'), [
      '| Task | Runs | Workflows | Time | Input all | Cached | Non-cached | Output | USD |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      '| DH-1 | 2 | 2 | 5m | 100 | 50 | 50 | 10 | $0.50 |',
      '| **Total** | 3 | 4 | 1h | 1000 | 400 | 600 | 20 | $1.23 |',
      '',
    ].join('\n'));
    const b = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.deepEqual(b.spend, { runs: '3', time: '1h', usd: '$1.23', today: { unavailable: 'no active harness in this project' } });
    assert.match(briefText(b), /spend\n {2}cost record: runs 3; time 1h; usd \$1\.23\n {2}today unavailable: no active harness in this project/);
  });

  // DH-1180: the spend part names the cost record and, beside the day limits, today's charged USD and list-price
  // estimate as separate figures; the JSON carries both.
  test("brief prints today's charged spend and estimate beside the day limits, in text and JSON", () => {
    const { project } = fixtures.empty();
    fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(project, 'docs/costs.md'), [
      '| Task | Runs | Workflows | Time | Input all | Cached | Non-cached | Output | USD |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      '| **Total** | 3 | 4 | 1h | 1000 | 400 | 600 | 20 | $1.23 |',
      '',
    ].join('\n'));
    const release = path.join(project, '.harness/releases/rel-1');
    fs.mkdirSync(path.dirname(path.join(release, 'archon/hornbook/.shared/limits.json')), { recursive: true });
    fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
    writeJsonFile(release, 'release.json', { id: 'rel-1' });
    writeJsonFile(release, 'archon/hornbook/.shared/limits.json', { runUsd: 30, runTokens: 400000000, stepUsd: 10, dayUsd: 50, dayTokens: 4000000000, countEstimates: false });
    writeJsonFile(project, '.harness/active.json', { release: 'rel-1' });
    const today = new Date().toISOString();
    fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), [
      JSON.stringify({ launch: 'L1', run: 'api', billing: 'charged' }),
      JSON.stringify({ launch: 'L2', run: 'sub', billing: 'estimate' }),
      '',
    ].join('\n'));
    const rows = [
      runRow('api', { started_at: today, status: 'completed', metadata: { total_tokens_in: 100, total_tokens_out: 0, total_cost_usd: 2 } }),
      runRow('sub', { started_at: today, status: 'completed', metadata: { total_tokens_in: 10, total_tokens_out: 0, total_cost_usd: 5 } }),
    ];
    const b = brief(project, { fetch: false, now: today, archon: archon(rows) });
    assert.deepEqual(b.spend.today, { usd: 7, chargedUsd: 2, estimateUsd: 5, tokens: 110, runs: 2, dayUsd: 50, dayTokens: 4000000000 });
    const text = briefText(b);
    assert.match(text, /spend\n {2}cost record: runs 3; time 1h; usd \$1\.23\n {2}spend today \$2\.00 charged, \$5\.00 estimate of \$50\.00, 110 of 4000000000 tokens, 2 runs/);
  });
});

// --- the session hook and the rules a session reads (acceptance points 11-13, 15) ---

describe('hb brief: the session start hook and the printed rules', () => {
  const hookScript = () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, 'hooks'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'components/core/hooks/session-start.mjs'), path.join(root, 'hooks/session-start.mjs'));
    fs.writeFileSync(path.join(root, 'policy-core.md'), 'POLICY TEXT');
    return path.join(root, 'hooks/session-start.mjs');
  };
  const runHook = (script, project, env = {}) => {
    const { HB_READONLY: ignored, ...baseEnv } = process.env;
    const res = spawnSync(process.execPath, [script], {
      encoding: 'utf8', windowsHide: true, env: { ...baseEnv, CLAUDE_PROJECT_DIR: project, ...env },
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout).hookSpecificOutput.additionalContext;
  };
  const stubProject = (body) => {
    const project = tmp();
    fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
    fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `${body}\n`);
    return project;
  };

  test('a project with a backlog gets the policy followed by the capped short form and its pointer', () => {
    const { project } = fixtures.ready();
    const short = briefJson(project).short;
    assert.equal(runHook(hookScript(), project), `POLICY TEXT\n${short}\n${CAP}`);
  });

  test('a large real backlog retains next, plan and decisions in the hook', () => {
    const { project } = fixtures.plan();
    const b = briefJson(project);
    assert.ok(b.text.split('\n').length > 25);
    const output = runHook(hookScript(), project);
    for (const part of ['next:', 'plan:', 'decisions:']) assert.ok(output.split('\n').some((line) => line.startsWith(part)));
  });

  test('CLI succeeds with Archon absent', () => {
    const { project } = fixtures.ready();
    const result = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'brief', '--project', project, '--no-fetch', '--json'], {
      encoding: 'utf8', env: { ...process.env, HOME: tmp(), ARCHON_HOME: tmp() }, windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    assert.match(JSON.stringify(data.runs), /unavailable/i);
    assert.equal(data.backlog.stages.READY, 1);
    const invalid = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'brief', '--project', project, '--no-fetch', '--now', 'not-a-date'], {
      encoding: 'utf8', env: { ...process.env, HOME: tmp(), ARCHON_HOME: tmp() }, windowsHide: true,
    });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /--now must be an ISO 8601 time/);
  });

  test('the short form is capped at 25 lines', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const project = stubProject(`process.stdout.write(${JSON.stringify(`${lines.join('\n')}\n`)});`);
    assert.equal(runHook(hookScript(), project), `POLICY TEXT\n${lines.slice(0, 25).join('\n')}\n${CAP}`);
    const withBlank = [...lines];
    withBlank[1] = '';
    const blankProject = stubProject(`process.stdout.write(${JSON.stringify(`${withBlank.join('\n')}\n`)});`);
    assert.equal(runHook(hookScript(), blankProject), `POLICY TEXT\n${withBlank.slice(0, 25).join('\n')}\n${CAP}`);
  });

  test('a failed summary is one line naming the reason, and the hook still exits 0', () => {
    const project = stubProject("process.stderr.write('boom: no ledger\\n'); process.exit(1);");
    assert.equal(runHook(hookScript(), project), 'POLICY TEXT\nhb brief: summary unavailable (boom: no ledger); run hb brief');
  });

  test('a read-only session and a project without the script get the policy alone', () => {
    const { project } = fixtures.ready();
    assert.equal(runHook(hookScript(), project, { HB_READONLY: '1' }), 'POLICY TEXT');
    assert.equal(runHook(hookScript(), project, { HB_READONLY: '' }), 'POLICY TEXT');
    assert.equal(runHook(hookScript(), tmp()), 'POLICY TEXT');
  });

  test('claim and next refusals point at hb brief; other task errors do not', () => {
    const { project } = fixtures.ready();
    const refused = run(project, ['claim', 'DH-1'], { as: 'human:robert' });
    assert.equal(refused.status, 1);
    assert.equal(refused.stderr, 'task: DH-1: this task is for agents\n');
    const claimed = fixtures.claimed().project;
    const plan = fixtures.plan().project;
    const refining = fixtures.refining().project;
    const empty = fixtures.empty().project;
    for (const [p, args, actor, reason] of [
      [claimed, ['claim', 'DH-1'], 'codex:w2', /claimed by/],
      [plan, ['claim', 'DH-5'], 'codex:w2', /overlap/],
      [refining, ['claim', 'DH-1'], 'codex:w2', /not READY/],
      [empty, ['next'], 'codex:w2', /no task is available/],
    ]) {
      const result = run(p, args, { as: actor });
      assert.equal(result.status, 1);
      assert.match(result.stderr, reason);
      assert.ok(result.stderr.endsWith(`${POINTER}\n`), result.stderr);
    }
    const missing = run(project, ['show', 'DH-404']);
    assert.equal(missing.status, 1);
    assert.equal(missing.stderr, 'task: no task DH-404\n');
  });
});

// --- release helpers ---

// A clone with its backlog removed, so the release part can be read without the backlog's files counting as drift.
// The manifest keeps the project on the per-part path rather than the no-harness state (DH-506).
function releaseProject() {
  const p = projectFixture();
  fs.writeFileSync(path.join(p.project, 'harness.json'), '{}\n');
  fs.rmSync(path.join(p.project, '.harness/bin'), { recursive: true, force: true });
  fs.mkdirSync(path.join(p.project, '.harness'), { recursive: true });
  return p;
}
const activeFile = (project) => path.join(project, '.harness/active.json');
const setActive = (project, release = 'rel-A') => fs.writeFileSync(activeFile(project), `${JSON.stringify({ release, history: [] })}\n`);
const commitAll = (project, message) => {
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', message);
  return git(project, 'rev-parse', 'HEAD');
};
const releaseOf = (project) => brief(project, { fetch: false, now: NOW, archon: emptyArchon }).release;

test('an adjudication disappears when inspected or named by any receipt', () => {
  const { project, root } = projectFixture();
  const script = path.join(project, '.harness/bin/task.mjs');
  const backlog = path.join(root, 'brief.json');
  fs.writeFileSync(script, `import fs from 'node:fs'; console.log(fs.readFileSync(${JSON.stringify(backlog)}, 'utf8'));`);
  const writeBacklog = (runs) => fs.writeFileSync(backlog, JSON.stringify({ runs, next: [], claims: [], delegations: [], text: 'backlog' }));
  const log = path.join(root, 'logs', 'run.jsonl');
  const artifacts = path.join(root, 'artifacts/runs/run-adj');
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'proposal.json'), '{}');
  const archon = { runs: () => [{ id: 'run-adj', workflow_name: 'hornbook-adjudicate', status: 'completed', user_message: 'DH-1', transcript_path: log }] };
  const options = { fetch: false, now: '2026-01-02T00:00:00Z', archon };
  writeBacklog([]);
  const inspected = brief(project, options);
  assert.deepEqual(inspected.runs.toRecord, [{ kind: 'adjudication', run: 'run-adj', workflow: 'hornbook-adjudicate', task: 'DH-1', status: 'completed', action: 'inspect: hb run --check run-adj --as <coordinator>', since: null }]);
  assert.match(briefText(inspected), /runs to record\n  run-adj hornbook-adjudicate DH-1 inspect:/);
  for (const entry of [{ run: 'run-adj', verdict: 'paused', at: NOW }, { run: 'run-adj', verdict: 'passed', at: null }]) {
    fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify(entry));
    assert.deepEqual(brief(project, options).runs.toRecord, inspected.runs.toRecord);
  }
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run: 'run-adj', verdict: 'passed', at: '2026-01-01T00:00:00Z' }));
  assert.deepEqual(brief(project, options).runs.toRecord, []);
  fs.unlinkSync(path.join(project, '.harness/runs.jsonl'));
  writeBacklog([{ run: 'run-adj', type: 'run' }]);
  assert.deepEqual(brief(project, options).runs.toRecord, []);
  writeBacklog([{ run: 'run-adj', type: 'adjudication' }]);
  const confirmed = brief(project, options);
  assert.deepEqual(confirmed.runs.toRecord, []);
  assert.match(briefText(confirmed), /runs to record\nnone/);
});

test('Windows ENOENT on a proposal distinguishes a broken run folder from missing work', (t) => {
  const project = tmp();
  const runs = path.join(project, 'artifacts', 'runs');
  fs.mkdirSync(path.join(runs, 'empty'), { recursive: true });
  fs.mkdirSync(path.join(runs, 'ready'));
  fs.writeFileSync(path.join(runs, 'ready', 'proposal.json'), '{}');
  fs.writeFileSync(path.join(runs, 'blocked'), 'not a directory');
  const stat = fs.statSync;
  t.mock.method(fs, 'statSync', (file, options) => {
    if (file === path.join(runs, 'blocked', 'proposal.json')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    if (file === path.join(runs, 'denied', 'proposal.json')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    return stat(file, options);
  });
  const listing = ['blocked', 'empty', 'absent', 'denied', 'ready', 'task'].map((id) => ({
    id, status: 'completed', workflow_name: id === 'task' ? 'hornbook-task' : 'hornbook-adjudicate',
    transcript_path: path.join(project, 'logs', 'run.jsonl'),
  }));
  const { entries, unavailable } = toRecordOf({ project, listing, backlog: {} });
  assert.deepEqual(entries.map(({ run }) => run), ['ready', 'task']);
  assert.match(unavailable[0], /^adjudication blocked: ENOTDIR/);
  assert.deepEqual(unavailable.slice(1), ['adjudication denied: EACCES']);
});

test('an unreadable adjudication is reported while other runs remain visible', () => {
  const { project, root } = projectFixture();
  const script = path.join(project, '.harness/bin/task.mjs');
  fs.writeFileSync(script, `console.log(${JSON.stringify(JSON.stringify({ runs: [], next: [], claims: [], delegations: [], text: 'backlog' }))});`);
  fs.mkdirSync(path.join(root, 'artifacts/runs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/runs/run-unreadable'), 'not a directory');
  const archon = {
    runs: () => [
      { id: 'run-unreadable', workflow_name: 'hornbook-adjudicate', status: 'completed', transcript_path: path.join(root, 'logs', 'run.jsonl') },
      { id: 'run-broken', workflow_name: 'hornbook-adjudicate', status: 'completed' },
      { id: 'run-no-path', workflow_name: 'hornbook-adjudicate', status: 'completed' },
      { id: 'run-task', workflow_name: 'hornbook-task', status: 'completed' },
      { id: 'run-absent', workflow_name: 'hornbook-adjudicate', status: 'completed', transcript_path: path.join(root, 'logs', 'run.jsonl') },
    ],
    get: (id) => { if (id === 'run-no-path') return {}; throw new Error('detail unavailable'); },
  };
  const result = brief(project, { fetch: false, now: '2026-01-02T00:00:00Z', archon });
  const expectUnreadable = (value) => {
    assert.match(value.runs.toRecord.unavailable[0], /^adjudication run-unreadable: ENOTDIR/);
    return value.runs.toRecord.unavailable[0];
  };
  assert.deepEqual(result.runs.toRecord, {
    entries: [{ kind: 'run', run: 'run-task', workflow: 'hornbook-task', task: null, status: 'completed', action: 'record: hb run --check run-task --as <you>', since: null }],
    unavailable: [expectUnreadable(result), 'adjudication run-broken: detail unavailable', 'adjudication run-no-path: missing transcript_path'],
  });
  assert.match(briefText(result), /unavailable: adjudication run-broken: detail unavailable/);
  assert.match(briefText(result), /run-task hornbook-task/);
});


test('runs of DONE or CLOSED tasks are one count line in runs to record; open, unnamed and unreadable cases stay listed', () => {
  const { project } = projectFixture();
  const script = path.join(project, '.harness/bin/task.mjs');
  // As the real script: a plain list leaves CLOSED tasks out, list --all names them.
  const writeTask = (failAll) => fs.writeFileSync(script, `
    const all = process.argv.includes('--all');
    if (process.argv[2] === 'list' && all && ${failAll}) { console.error('list failed'); process.exit(1); }
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [{ id: 'DH-1', stage: 'DONE' }, ...(all ? [{ id: 'DH-2', stage: 'CLOSED' }] : []), { id: 'DH-3', stage: 'IMPLEMENTING' }] }));
    else console.log(JSON.stringify({ text: 'backlog', runs: [], next: [], claims: [], delegations: [] }));
  `);
  const done = 'aaaaaaaa-done-run', closed = 'bbbbbbbb-closed-run';
  const rows = [
    runRow(done, { user_message: 'Backlog task DH-1' }),
    { ...runRow(closed, { user_message: 'Backlog task DH-2' }), workflow_name: 'hornbook-groom', status: 'failed' },
    runRow('run-open', { user_message: 'Backlog task DH-3' }),
    runRow('run-unnamed'),
  ];
  // DH-1305 adds since (the run's end, null when the fixture records none) to each run waiting to be recorded.
  const listed = (id, task, workflow = 'hornbook-task', status = 'completed') => ({ kind: 'run', run: id, workflow, task, status, action: `record: hb run --check ${id} --as <you>`, since: null });
  writeTask(false);
  const result = brief(project, { fetch: false, now: NOW, archon: archon(rows) });
  const summary = result.runs.toRecord.find((e) => e.kind === 'finished-task-runs');
  assert.deepEqual(result.runs.toRecord, [listed('run-open', 'DH-3'), listed('run-unnamed', null), summary]);
  assert.equal(summary.count, 2);
  assert.deepEqual(summary.runs, [done, closed]);
  assert.equal(typeof summary.note, 'string');
  assert.ok(!('run' in summary));
  const text = briefText(result);
  assert.match(text, /runs to record\n {2}run-open hornbook-task DH-3 record:.*\n {2}run-unna hornbook-task - record:.*\n {2}2 runs of DONE or CLOSED tasks are not listed \(hb runs recent --limit 100 shows them\)\n/);
  for (const id of [done, closed]) assert.ok(!text.includes(id.slice(0, 8)), id);
  assert.ok(!text.includes(`hb run --check ${done}`));
  assert.ok(!text.includes(`hb run --check ${closed}`));
  writeTask(true);
  const unread = brief(project, { fetch: false, now: NOW, archon: archon(rows) });
  assert.deepEqual(unread.runs.toRecord, [listed(done, 'DH-1'), listed(closed, 'DH-2', 'hornbook-groom', 'failed'), listed('run-open', 'DH-3'), listed('run-unnamed', null)]);
});

test('a proposal of a finished task is counted without asking the engine; one of an open task, or with unread stages, stays listed', () => {
  const project = tmp();
  const artifacts = path.join(project, 'artifacts', 'runs');
  const proposal = (id, task) => {
    fs.mkdirSync(path.join(artifacts, id), { recursive: true });
    fs.writeFileSync(path.join(artifacts, id, 'proposal.json'), '{}');
    return runRow(id, { workflow_name: 'hornbook-adjudicate', user_message: `Backlog task ${task}` });
  };
  const listing = [proposal('adj-done', 'DH-1'), proposal('adj-open', 'DH-2')];
  const read = (finished) => {
    const asked = [];
    const client = { get: (id) => { asked.push(id); return { transcript_path: path.join(project, 'logs', 'run.jsonl') }; } };
    const entries = toRecordOf({ project, listing, backlog: {}, client, finished });
    return { asked, listed: entries.filter((e) => e.kind === 'adjudication').map((e) => e.run), counted: entries.find((e) => e.kind === 'finished-task-runs')?.runs };
  };
  assert.deepEqual(read(new Set(['DH-1'])), { asked: ['adj-open'], listed: ['adj-open'], counted: ['adj-done'] });
  assert.deepEqual(read(null), { asked: ['adj-done', 'adj-open'], listed: ['adj-done', 'adj-open'], counted: undefined });
});

test('unreadable task branch facts are reported while other runs remain visible', () => {
  const { project } = projectFixture();
  const backlog = { runs: [{ task: 'DH-1', type: 'run', verdict: 'passed', run: 'run-head', head: 'a'.repeat(40) }],
    next: [{ id: 'DH-1', stage: 'REVIEW' }], claims: [{ task: 'DH-1' }], delegations: [], text: 'backlog' };
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `console.log(${JSON.stringify(JSON.stringify(backlog))});`);
  git(project, 'update-ref', 'refs/remotes/origin/hb/task/DH-1', 'HEAD');
  const result = brief(project, { fetch: false, now: NOW, archon: archon([runRow('run-other')]) });
  assert.equal(result.runs.toRecord.entries[0].run, 'run-other');
  assert.match(result.runs.toRecord.unavailable[0], /^task-run run-head: cannot compare head/);
  assert.match(briefText(result), /unavailable: task-run run-head: cannot compare head/);
  assert.deepEqual(result.staleBranches, [{ task: 'DH-1', branch: 'hb/task/DH-1', release: null, active: null, note: 'hb run hornbook-task --task DH-1 prints the fix' }]);
  assert.match(briefText(result), /DH-1 hb\/task\/DH-1 holds no readable release/);
});


test('malformed and release-less task ledgers report an unreadable release', () => {
  const { project } = projectFixture();
  const backlog = { runs: [], next: [], claims: [{ task: 'DH-1' }], delegations: [], text: 'backlog' };
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `console.log(${JSON.stringify(JSON.stringify(backlog))});`);
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'rel-active', history: [] }));
  for (const contents of ['{', '{}']) {
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), contents);
    git(project, 'add', '-f', '.harness/ledger.json');
    git(project, 'commit', '-qm', 'task ledger');
    git(project, 'update-ref', 'refs/remotes/origin/hb/task/DH-1', 'HEAD');
    const result = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
    assert.deepEqual(result.staleBranches, [{ task: 'DH-1', branch: 'hb/task/DH-1', release: null, active: 'rel-active', note: 'hb run hornbook-task --task DH-1 prints the fix' }]);
    assert.match(briefText(result), /DH-1 hb\/task\/DH-1 holds no readable release; active rel-active/);
  }
});

test('a failed origin fetch is visible alongside locally available facts', () => {
  const { project, root } = projectFixture();
  const backlog = { runs: [], next: [], claims: [{ task: 'DH-1' }], delegations: [], text: 'backlog' };
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `console.log(${JSON.stringify(JSON.stringify(backlog))});`);
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'rel-active', history: [] }));
  git(project, 'checkout', '-q', '--detach');
  importCommits(project, 'refs/remotes/origin/hb/backlog', [{ files: { 'hb.json': '{}' } }]);
  importCommits(project, 'refs/remotes/origin/main', [{ files: { '.harness/ledger.json': '{"release":"cached-A"}', '.harness/active.json': '{"release":"cached-A"}' } }]);
  git(project, 'remote', 'set-url', 'origin', path.join(root, 'missing-origin'));
  const result = brief(project, { fetch: true, now: NOW, archon: archon([runRow('run-other')]) });
  assert.match(result.release.fetchUnavailable, /^origin fetch:/);
  assert.match(briefText(result), /detached.*cached.*origin\/main.*cached-A/);
  assert.equal(result.release.target.release, 'cached-A');
  assert.match(result.runs.toRecord.unavailable[0], /^origin fetch:/);
  assert.equal(result.runs.toRecord.entries[0].run, 'run-other');
  assert.match(result.staleBranches.unavailable, /^origin fetch:/);
  assert.equal(result.staleBranches.entries[0].task, 'DH-1');
  assert.equal(result.backlog.text, 'backlog');
  assert.equal(result.release.id, 'rel-active');
  assert.equal((briefText(result).match(/unavailable: origin fetch:/g) || []).length, 3);
  backlog.claims = [];
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `console.log(${JSON.stringify(JSON.stringify(backlog))});`);
  const empty = brief(project, { fetch: true, now: NOW, archon: emptyArchon });
  assert.deepEqual(empty.staleBranches.entries, []);
  assert.deepEqual(empty.runs.toRecord.entries, []);
  assert.match(empty.staleBranches.unavailable, /^origin fetch:/);
  assert.match(empty.runs.toRecord.unavailable[0], /^origin fetch:/);
  const offline = brief(project, { fetch: false, now: NOW, archon: emptyArchon });
  assert.equal(offline.release.fetchUnavailable, undefined);
  assert.ok(Array.isArray(offline.staleBranches));
  assert.ok(Array.isArray(offline.runs.toRecord));
});


test('a failed stage read leaves other changes visible and preserves the previous stages', () => {
  const { project } = projectFixture();
  const script = path.join(project, '.harness/bin/task.mjs');
  const writeTask = (fail, stage = 'READY') => fs.writeFileSync(script, `
    if (process.argv[2] === 'list') {
      ${fail ? "console.error('list failed'); process.exit(1);" : `console.log(JSON.stringify({ tasks: [{ id: 'DH-1', stage: '${stage}' }] }));`}
    } else console.log(JSON.stringify({ text: 'backlog', runs: [], next: [], claims: [], delegations: [] }));
  `);
  writeTask(false);
  brief(project, { fetch: false, now: NOW, archon: emptyArchon });
  writeTask(true);
  const broken = brief(project, { fetch: false, now: LATER, archon: archon([runRow('new-run', { status: 'running' })]) });
  assert.equal(broken.changed.stagesUnavailable, 'task stages: list failed');
  assert.deepEqual(broken.changed.started, [{ run: 'new-run', status: 'running' }]);
  assert.match(briefText(broken), /changed\nunavailable: task stages: list failed\n  run new-run started/);
  writeTask(false, 'REVIEW');
  const recovered = brief(project, { fetch: false, now: LATER, archon: emptyArchon });
  assert.deepEqual(recovered.changed.stages, [{ task: 'DH-1', from: 'READY', to: 'REVIEW' }]);
  assert.equal(recovered.changed.stagesUnavailable, undefined);
});


test('a failed run list leaves other changes visible and preserves the previous runs', () => {
  const { project } = projectFixture();
  const script = path.join(project, '.harness/bin/task.mjs');
  const writeTask = (stage) => fs.writeFileSync(script, `
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [{ id: 'DH-1', stage: '${stage}' }] }));
    else console.log(JSON.stringify({ text: 'backlog', runs: [], next: [], claims: [], delegations: [] }));
  `);
  writeTask('READY');
  brief(project, { fetch: false, now: NOW, archon: archon([runRow('run-a', { status: 'running' })]) });
  writeTask('REVIEW');
  const broken = brief(project, { fetch: false, now: LATER, archon: { runs: () => { throw new Error('offline'); } } });
  assert.equal(broken.changed.runsUnavailable, 'Archon runs: offline');
  assert.deepEqual(broken.changed.stages, [{ task: 'DH-1', from: 'READY', to: 'REVIEW' }]);
  assert.match(briefText(broken), /changed\nunavailable: Archon runs: offline\n  DH-1 READY → REVIEW/);
  const recovered = brief(project, { fetch: false, now: LATER, archon: archon([runRow('run-a')]) });
  assert.deepEqual(recovered.changed.ended, [{ run: 'run-a', status: 'completed' }]);
  assert.equal(recovered.changed.runsUnavailable, undefined);
});

test('recovery reports events since the last successful run listing', () => {
  const { project } = projectFixture();
  const middle = new Date(Date.parse(NOW) + 60000).toISOString();
  const recovery = new Date(Date.parse(LATER) + 60000).toISOString();
  brief(project, { fetch: false, now: NOW, archon: emptyArchon });
  brief(project, { fetch: false, now: LATER, archon: { runs: () => { throw new Error('offline'); } } });
  const result = brief(project, { fetch: false, now: recovery, archon: archon([
    runRow('unseen', { started_at: middle, completed_at: LATER }),
  ]) });
  assert.deepEqual(result.changed.started, [{ run: 'unseen', status: 'completed' }]);
  assert.deepEqual(result.changed.ended, [{ run: 'unseen', status: 'completed' }]);
});

test('a failed ledger read leaves other changes visible and preserves the previous ledger', () => {
  const { project } = projectFixture();
  const script = path.join(project, '.harness/bin/task.mjs');
  const before = git(project, 'rev-parse', 'HEAD');
  const writeTask = (fail, stage, ledger) => fs.writeFileSync(script, `
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [{ id: 'DH-1', stage: '${stage}' }] }));
    else ${fail ? "{ console.error('ledger failed'); process.exit(1); }" : `console.log(JSON.stringify({ ledger: '${ledger}', text: 'backlog', runs: [], next: [], claims: [], delegations: [] }));`}
  `);
  writeTask(false, 'READY', before);
  brief(project, { fetch: false, now: NOW, archon: emptyArchon });
  git(project, 'commit', '--allow-empty', '-qm', 'ledger change');
  const after = git(project, 'rev-parse', 'HEAD');
  writeTask(true, 'REVIEW', after);
  const broken = brief(project, { fetch: false, now: LATER, archon: archon([runRow('new-run', { status: 'running' })]) });
  assert.equal(broken.changed.ledgerUnavailable, 'backlog ledger: ledger failed');
  assert.deepEqual(broken.changed.stages, [{ task: 'DH-1', from: 'READY', to: 'REVIEW' }]);
  assert.deepEqual(broken.changed.started, [{ run: 'new-run', status: 'running' }]);
  assert.match(briefText(broken), /changed\nunavailable: backlog ledger: ledger failed\n  DH-1 READY → REVIEW\n  run new-run started/);
  writeTask(false, 'REVIEW', after);
  const recovered = brief(project, { fetch: false, now: LATER, archon: emptyArchon });
  assert.equal(recovered.changed.ledgerUnavailable, undefined);
  assert.equal(recovered.changed.commits.length, 1);
  assert.match(recovered.changed.commits[0], /ledger change/);
});

test('a failed ledger comparison is reported and retried from the previous ledger', () => {
  const { project } = projectFixture();
  const script = path.join(project, '.harness/bin/task.mjs');
  const before = git(project, 'rev-parse', 'HEAD');
  const writeTask = (ledger) => fs.writeFileSync(script, `
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [] }));
    else console.log(JSON.stringify({ ledger: '${ledger}', text: 'backlog', runs: [], next: [], claims: [], delegations: [] }));
  `);
  writeTask(before);
  brief(project, { fetch: false, now: NOW, archon: emptyArchon });
  git(project, 'commit', '--allow-empty', '-qm', 'ledger comparison recovery');
  const after = git(project, 'rev-parse', 'HEAD');
  writeTask('missing-ledger');
  const broken = brief(project, { fetch: false, now: LATER, archon: emptyArchon });
  assert.match(broken.changed.ledgerUnavailable, /^backlog ledger comparison:/);
  assert.match(briefText(broken), /changed\nunavailable: backlog ledger comparison:/);
  writeTask('another-missing-ledger');
  const stillBroken = brief(project, { fetch: false, now: LATER, archon: emptyArchon });
  assert.match(stillBroken.changed.ledgerUnavailable, /^backlog ledger comparison:/);
  writeTask(after);
  const recovered = brief(project, { fetch: false, now: LATER, archon: emptyArchon });
  assert.equal(recovered.changed.ledgerUnavailable, undefined);
  assert.match(recovered.changed.commits[0], /ledger comparison recovery/);
});


test('implement guidance reads active release overrides and survives missing or unknown data', () => {
  const { project } = releaseProject();
  setActive(project);
  const dir = path.join(project, '.harness/releases/rel-A');
  fs.mkdirSync(path.join(dir, 'archon/hornbook/hornbook-task'), { recursive: true });
  const workflow = path.join(dir, 'archon/hornbook/hornbook-task/hornbook-task.yaml');
  fs.writeFileSync(workflow, 'provider: codex\nmodel: other\neffort: low\nnodes:\n  - id: implement\n    model: gpt-6.1-terra\n    effort: high\n    prompt: hi\n');
  const release = path.join(dir, 'release.json');
  fs.writeFileSync(release, '{}');
  fs.copyFileSync(path.resolve('docs/model-guidance.json'), path.join(dir, 'model-guidance.json'));
  const read = () => brief(project, { fetch: false, now: NOW, archon: emptyArchon });
  assert.equal(read().implementGuidance.guidance.model, 'gpt-6.1-terra');
  for (const quote of ['"', "'"]) {
    fs.writeFileSync(workflow, `provider: ${quote}codex${quote} # provider\nmodel: other\neffort: low\nnodes:\n  - id: implement\n    model: ${quote}gpt-6.1-terra${quote} # model\n    effort: ${quote}high${quote}\n    prompt: hi\n`);
    const result = read();
    assert.equal(result.implementGuidance.guidance.model, 'gpt-6.1-terra');
    assert.match(briefText(result), /codex\/gpt-6\.1-terra high/);
  }
  fs.writeFileSync(release, JSON.stringify({ archon: { models: { 'hornbook-task': { implement: { provider: 'codex', model: 'gpt-6.1-terra', effort: 'medium' } } } } }));
  assert.equal(read().implementGuidance.guidance.effort, 'medium');
  fs.writeFileSync(release, JSON.stringify({ archon: { models: { 'hornbook-task': { implement: { provider: 'codex', model: 'unknown', effort: 'high' } } } } }));
  assert.match(read().implementGuidance.unavailable, /no guidance/);
  fs.unlinkSync(workflow);
  const result = read();
  assert.ok(result.implementGuidance.unavailable);
  assert.ok(result.runs);
});
