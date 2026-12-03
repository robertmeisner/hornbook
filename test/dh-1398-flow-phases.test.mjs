// DH-1411 (split from DH-1398): hb report --flow --per-task, one row per task with the whole minutes of its stays in each
// stage and its person wait, from the ledger replay. Function cases use a hand-built replay; the CLI case a Git ledger.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseTask, renderTask, taskFileName, taskVersion } from '../components/backlog/lib/format.mjs';
import { flowPerTask, formatFlowPerTask } from '../src/metrics-flow.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve('bin/hb.mjs');
const T0 = Date.parse('2026-12-01T00:00:00Z');
const ns = (seconds) => BigInt(T0 + seconds * 1000) * 1_000_000n;
const iso = (seconds) => new Date(T0 + seconds * 1000).toISOString();
const stay = (task, stage, from, to) => ({ task, stage, start: ns(from), end: to === null ? null : ns(to) });
const wait = (task, from, to) => ({ task, start: ns(from), end: to === null ? null : ns(to) });
const ledger = (stageIntervals, waitIntervals = []) => ({ coverage: { status: 'readable' }, stageIntervals, waitIntervals });
const row = (task, cells) => ({ task, REFINING: null, READY: null, IMPLEMENTING: null, REVIEW: null, VERIFY: null, ACCEPTANCE: null, personWait: null, ...cells });

test('function: whole minutes per stage and person wait, a 90-second stay as 2, unknown for a stage with no stay', () => {
  const l = ledger([
    stay('DH-1', 'REFINING', 0, 600), stay('DH-1', 'READY', 600, 690), stay('DH-1', 'IMPLEMENTING', 690, 3690),
    stay('DH-1', 'REVIEW', 3690, 3710), stay('DH-1', 'IMPLEMENTING', 3710, 4310), stay('DH-1', 'VERIFY', 4310, 4400),
    stay('DH-1', 'ACCEPTANCE', 4400, 6200),
    stay('DH-2', 'REFINING', 100, 400), stay('DH-2', 'READY', 400, 1000),
  ], [wait('DH-1', 0, 600), wait('DH-1', 4400, 6200), wait('DH-2', 100, 400)]);
  const result = flowPerTask(l, iso(0), iso(7200));
  assert.deepEqual(result.rows, [
    // REVIEW 20 s is a recorded stay shown as 0; the two IMPLEMENTING stays add up to 50 + 10.
    row('DH-1', { REFINING: 10, READY: 2, IMPLEMENTING: 60, REVIEW: 0, VERIFY: 2, ACCEPTANCE: 30, personWait: 40 }),
    row('DH-2', { REFINING: 5, READY: 10, personWait: 5 }),
  ]);
  // The text table shows `unknown` where JSON has null, never zero.
  const lines = formatFlowPerTask(result).split('\n');
  assert.equal(lines[1], 'task | REFINING | READY | IMPLEMENTING | REVIEW | VERIFY | ACCEPTANCE | person wait');
  assert.equal(lines[3], 'DH-2 | 5 | 10 | unknown | unknown | unknown | unknown | 5');
  assert.throws(() => flowPerTask({ ...l, coverage: { status: 'missing' } }, iso(0), iso(7200)), /ledger history is missing/);
});

test('window: since inside a stay sums the whole stay, stays ending before since give no row, open stay and wait end at now', () => {
  const l = ledger([
    stay('DH-1', 'IMPLEMENTING', 0, 3600), stay('DH-1', 'REVIEW', 3600, 4200),
    stay('DH-2', 'REFINING', 0, 600), stay('DH-2', 'READY', 600, 1200),
    stay('DH-3', 'ACCEPTANCE', 3000, null),
  ], [wait('DH-2', 0, 600), wait('DH-3', 3000, null)]);
  const rows = flowPerTask(l, iso(1800), iso(6600)).rows;
  assert.deepEqual(rows, [
    row('DH-1', { IMPLEMENTING: 60, REVIEW: 10 }),
    row('DH-3', { ACCEPTANCE: 60, personWait: 60 }),
  ]);
  // A row does not change with since; the window only picks the rows.
  assert.deepEqual(flowPerTask(l, iso(0), iso(6600)).rows.filter((r) => r.task !== 'DH-2'), rows);
});

// A Git ledger: DH-7 drafted at 00:30 (REFINING, the PO's wait), approved at 01:00 (READY, still open).
function fixture() {
  const project = path.join(TEST_TMP, 'repo');
  const git = (args, { input, at } = {}) => {
    const env = { ...process.env, LC_ALL: 'C', ...(at && { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }) };
    const res = spawnSync('git', args, { cwd: project, input, encoding: 'utf8', env, windowsHide: true });
    assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
    return res.stdout.trim();
  };
  fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true });
  git(['init', '-q', '-b', 'main']);
  git(['remote', 'add', 'origin', path.join(TEST_TMP, 'origin.git')]);
  fs.writeFileSync(path.join(project, '.hornbook', 'active.json'), JSON.stringify({ release: 'rel-1', history: [{ release: 'rel-1', at: '2026-10-01T00:00:00Z' }] }));
  const blob = (text) => git(['hash-object', '-w', '--stdin'], { input: text });
  const files = new Map();
  let tip = null;
  const tree = (map) => {
    const dirs = new Map(), entries = [];
    for (const [p, b] of map) {
      const i = p.indexOf('/');
      if (i < 0) entries.push(`100644 blob ${b}\t${p}`);
      else dirs.set(p.slice(0, i), (dirs.get(p.slice(0, i)) ?? new Map()).set(p.slice(i + 1), b));
    }
    for (const [d, sub] of dirs) entries.push(`040000 tree ${tree(sub)}\t${d}`);
    return git(['mktree'], { input: `${entries.join('\n')}\n` });
  };
  const commit = (at, changes) => {
    for (const [p, text] of changes) files.set(p, blob(text));
    tip = git(['commit-tree', tree(files), ...(tip ? ['-p', tip] : []), '-m', 'ledger'], { at });
    git(['update-ref', 'refs/remotes/origin/hb/backlog', tip]);
  };
  let seq = 0;
  const actor = (id) => ({ id, kind: id.startsWith('human:') ? 'human' : 'agent', host: id.split(':')[0], session: `s-${id}`, model: 'fixture' });
  const receipt = (type, by, role, at, extra) => [`receipts/DH-7/${at.replace(/[-:.]/g, '')}-${++seq}-${type}.json`,
    `${JSON.stringify({ task: 'DH-7', type, at, actor: actor(by), role, harness: 'hornbook-0.12.271', ...extra }, null, 2)}\n`];
  const meta = { id: 'DH-7', title: 'Task DH-7', status: 'IDEA', created_date: '2026-12-01 00:00', labels: [], dependencies: [], ordinal: 1,
    po: 'human:alice', owner: 'human:alice', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main',
    environment: 'Linux', paths: ['src/a.mjs'], permissions: 'Local only' };
  const raw = renderTask(meta, { description: 'Outcome', scope: 'Scope', excluded: 'None', acceptance: [{ checked: false, text: 'Check' }],
    dod: [{ checked: false, text: 'Tests pass' }], plan: 'Plan', questions: '', notes: '', summary: '' });
  const version = taskVersion(parseTask(raw));
  commit('2026-11-30T00:00:00Z', [['config.yml', "project_name: fixture\ntask_prefix: DH\nrole_defaults:\n  po: 'human:alice'\n  owner: 'human:alice'\n  coordinator: 'claude:coord'\n  implementer: 'pool:agents'\n"],
    ['hb.json', JSON.stringify({ integration: 'main' })]]);
  commit('2026-12-01T00:00:00Z', [[`tasks/${taskFileName('DH-7', meta.title)}`, raw]]);
  commit('2026-12-01T00:30:00Z', [receipt('draft', 'claude:drafter', 'coordinator', '2026-12-01T00:30:00Z', { taskVersion: version }),
    receipt('grill', 'codex:reviewer', 'coordinator', '2026-12-01T00:30:00Z', { taskVersion: version, findings: [] })]);
  commit('2026-12-01T01:00:00Z', [receipt('po-decision', 'human:alice', 'po', '2026-12-01T01:00:00Z', { outcome: 'approve', taskVersion: version, channel: 'approved' })]);
  return project;
}

test('CLI: report --flow --per-task --json prints the rows; --per-task without --flow exits with the usage line', () => {
  const project = fixture();
  const hb = (...args) => spawnSync(process.execPath, [CLI, 'report', ...args], { cwd: project, encoding: 'utf8', windowsHide: true });
  const res = hb('--flow', '--per-task', '--json', '--since', '2026-12-01T00:45:00Z', '--now', '2026-12-01T02:00:00Z');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout).rows, [row('DH-7', { REFINING: 30, READY: 60, personWait: 30 })]);
  const bad = hb('--per-task');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /usage: hb report .*--flow \[--per-task\]/);
});
