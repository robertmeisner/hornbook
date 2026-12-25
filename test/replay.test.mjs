// DH-1269: hb replay re-derives recent recorded runs' verdicts under a release's gates and fingerprints the differences.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { replayRuns } from '../src/replay.mjs';
import { player } from '../src/ui-assets/fun/replay.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const ACTIVE = 'rel-a';
const BASE = 'b'.repeat(40);
// rel-b and rel-c each add a gate the active release does not require.
const GATES = { 'rel-a': ['review-r1'], 'rel-b': ['review-r1', 'verify'], 'rel-c': ['review-r1', 'verify2'] };

// A project with the three releases installed, rel-a active, and `runs`: [id, record or null, ...journal lines].
// A line is a verdict string (with `at` from the line's own fields) or a whole object.
function project(runs) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'replay-'));
  const state = path.join(dir, '.hornbook');
  for (const [id, gates] of Object.entries(GATES)) {
    fs.mkdirSync(path.join(state, 'releases', id), { recursive: true });
    fs.writeFileSync(path.join(state, 'releases', id, 'release.json'), JSON.stringify({ id, gates: { 'hornbook-task': gates } }));
  }
  fs.writeFileSync(path.join(state, 'active.json'), JSON.stringify({ release: ACTIVE, history: [] }));
  const lines = [];
  for (const [id, record, ...rows] of runs) {
    const artifacts = path.join(dir, 'runs', id);
    if (record) {
      fs.mkdirSync(artifacts, { recursive: true });
      fs.writeFileSync(path.join(artifacts, 'run-record.json'), typeof record === 'string' ? record : JSON.stringify(record));
    }
    for (const row of rows) lines.push(JSON.stringify({ run: id, workflow: 'hornbook-task', artifacts, ...row }));
  }
  fs.writeFileSync(path.join(state, 'runs.jsonl'), `${lines.join('\n')}\n`);
  return dir;
}

const rec = (id, fields = {}) => ({
  run: id, workflow: 'hornbook-task', status: 'completed', problems: [], nodes: { 'review-r1': 'completed' }, stopped: null,
  baseline: BASE, provenance: { release: ACTIVE, baseline: BASE }, ...fields,
});
const passed = (at) => ({ verdict: 'passed', at });
const sorted = (list) => [...list].sort((a, b) => (a.run < b.run ? -1 : a.run > b.run ? 1 : 0));

test('selection: the newest distinct runs by their latest verdict line, a paused line oldest, verdictless lines never', () => {
  const dir = project([
    ['A', rec('A'), { verdict: 'blocked', at: '2026-11-01T00:00:00Z' }, { verdict: 'blocked', at: '2026-11-02T00:00:00Z' }, passed('2026-11-05T00:00:00Z'), { limitsLive: { tokens: 1 } }],
    ['B', rec('B'), passed('2026-11-03T00:00:00Z')],
    ['S', null, { stopped: 'tokens' }],
    // D ties B on `at` and comes later in the journal, so it is the newer of the two.
    ['D', rec('D'), passed('2026-11-03T00:00:00Z')],
    ['P', rec('P', { status: 'paused' }), { verdict: 'paused', at: null }],
  ]);
  const two = replayRuns(dir, { limit: 2 });
  assert.deepEqual(two.replayed, ['A', 'D']);
  assert.deepEqual(two.skipped, []);
  assert.deepEqual(two.changes, []);
  assert.equal(two.limit, 2);
  assert.equal(two.release, ACTIVE);
  const all = replayRuns(dir, { limit: 10 });
  assert.deepEqual(all.replayed, ['A', 'D', 'B', 'P']);
  assert.deepEqual(all.skipped, []);
});

test('derivation: each recorded verdict is derived again from its record', () => {
  const start = rec('x', { baseline: 'c'.repeat(40) });
  const table = [
    ['passed', rec('x'), 'passed'],
    ['blocked by a problem', rec('x', { problems: ['checks failed'] }), 'blocked'],
    ['blocked by a non-completed status', rec('x', { status: 'failed' }), 'blocked'],
    ['blocked by a start problem', { ...start, problems: [`provenance.json names start commit bbbbbbb, but Archon recorded ccccccc; the run's start commit is not verified`] }, 'blocked'],
    ['stopped', rec('x', { stopped: 'token limit' }), 'blocked'],
    ['paused', rec('x', { status: 'paused' }), 'paused'],
    ['refusal-repaired', rec('x', { outcome: 'refusal-repaired', archonStatus: 'failed', nodes: {} }), 'passed'],
  ];
  for (const [name, record, verdict] of table) {
    const at = verdict === 'paused' ? null : '2026-11-05T00:00:00Z';
    const same = replayRuns(project([['x', record, { verdict, at }]]));
    assert.deepEqual(same.changes, [], name);
    assert.deepEqual(same.replayed, ['x'], name);
    // A journal verdict the record does not support is reported, with the derived one.
    const wrong = replayRuns(project([['x', record, { verdict: 'other', at }]]));
    assert.deepEqual(wrong.changes, [{ run: 'x', workflow: 'hornbook-task', kind: 'verdict', recorded: 'other', derived: verdict }], name);
  }
});

// One journal for the skips and the gates: the four skipped runs, one run on the active release and one on another.
const shared = () => project([
  ['I', rec('I'), { verdict: 'interrupted', at: '2026-11-06T00:00:00Z' }],
  ['R', rec('R', { status: 'paused' }), { verdict: 'paused', at: null }, { retired: true, reason: 'abandoned', by: 'claude:dh-coordinator', retiredAt: '2026-11-06T01:00:00Z' }],
  ['N', null, passed('2026-11-06T02:00:00Z')],
  ['U', '{broken', passed('2026-11-06T03:00:00Z')],
  ['O', { run: 'O', workflow: 'hornbook-task', status: 'failed', verdict: 'blocked', operatorStop: { reason: 'outcome_unknown' }, provenance: { release: ACTIVE, baseline: BASE } }, { verdict: 'blocked', at: '2026-11-06T04:00:00Z' }],
  ['T', rec('T'), passed('2026-11-05T00:00:00Z')],
  ['V', rec('V', { provenance: { release: 'rel-0', baseline: BASE } }), passed('2026-11-04T00:00:00Z')],
]);

test('skips: interrupted, retired, unreadable and operator-stop runs are listed with their reason, never changed', () => {
  const r = replayRuns(shared(), { release: 'rel-b' });
  assert.deepEqual(sorted(r.skipped), [
    { run: 'I', reason: 'interrupted' }, { run: 'N', reason: 'no record' }, { run: 'O', reason: 'operator stop' },
    { run: 'R', reason: 'retired' }, { run: 'U', reason: 'no record' },
  ]);
  assert.ok(r.changes.every((c) => !['I', 'N', 'O', 'R', 'U'].includes(c.run)), JSON.stringify(r.changes));
  assert.deepEqual(r.replayed, ['T', 'V']);
});

test('gates: a release adding a gate changes the active release run only, by id and by parsed release.json', () => {
  const dir = shared();
  const expected = [
    { run: 'T', workflow: 'hornbook-task', kind: 'gate', recorded: [], derived: ['gate verify is absent'] },
    { run: 'T', workflow: 'hornbook-task', kind: 'verdict', recorded: 'passed', derived: 'blocked' },
  ];
  const byId = replayRuns(dir, { release: 'rel-b' });
  assert.deepEqual(byId.changes, expected);
  assert.equal(byId.release, 'rel-b');
  assert.equal(byId.ok, false);
  const parsed = JSON.parse(fs.readFileSync(path.join(dir, '.hornbook/releases/rel-b/release.json'), 'utf8'));
  assert.deepEqual(replayRuns(dir, { release: parsed }).changes, expected);
  assert.deepEqual(replayRuns(dir).changes, []);
  assert.throws(() => replayRuns(dir, { release: 'rel-missing' }), /rel-missing/);
});

test('fingerprint: the same differences give one fingerprint, other differences another, a clean replay none', () => {
  const dir = shared();
  const first = replayRuns(dir, { release: 'rel-b' });
  assert.match(first.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(replayRuns(dir, { release: 'rel-b' }).fingerprint, first.fingerprint);
  // The release id is not part of it.
  const renamed = { ...JSON.parse(fs.readFileSync(path.join(dir, '.hornbook/releases/rel-b/release.json'), 'utf8')), id: 'renamed' };
  assert.equal(replayRuns(dir, { release: renamed }).fingerprint, first.fingerprint);
  assert.notEqual(replayRuns(dir, { release: 'rel-c' }).fingerprint, first.fingerprint);
  const clean = replayRuns(dir);
  assert.equal(clean.ok, true);
  assert.equal(clean.fingerprint, null);
});

test('command: hb replay exits 1 with the report on a change, 0 without, and refuses --limit 0', () => {
  const dir = shared();
  const hb = (...args) => spawnSync(process.execPath, [CLI, '--project', dir, 'replay', ...args], { encoding: 'utf8', env: { ...process.env, PATH: '' }, windowsHide: true });
  const changed = hb('--json', '--release', 'rel-b');
  assert.equal(changed.status, 1, changed.stderr);
  assert.deepEqual(JSON.parse(changed.stdout), replayRuns(dir, { release: 'rel-b' }));
  const clean = hb('--json');
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(JSON.parse(clean.stdout).ok, true);
  const zero = hb('--limit', '0', '--json');
  assert.equal(zero.status, 1);
  assert.equal(zero.stdout, '');
  assert.match(zero.stderr, /--limit needs a positive whole number/);
});

// The replay of the last day in Live, which is another replay than the one of hb replay above.
test('DH-2958: the replay of the last day goes on when the clock is corrected, and reaches now at its usual end', () => {
  const DAY = 24 * 60 * 60000, start = Date.parse('2026-12-25T10:00:00.000Z');
  // Runs a whole replay with both clocks handed in; the time of day is corrected by `by` ms after 30 seconds.
  const run = (by) => {
    let even = 0, waiting = null;
    const now = () => start + even + (even >= 30000 ? by : 0), shown = [];
    player({ now, even: () => even, wait: (fn, ms) => { waiting = { fn, ms }; }, show: (at) => shown.push(at), calm: () => false }).start();
    while (waiting) { const { fn, ms } = waiting; waiting = null; even += ms; fn(); }
    return { took: even, shown, left: now() - shown.at(-2) };
  };
  const usual = run(0), step = usual.shown[1] - usual.shown[0];
  assert.equal(usual.shown[0], start - DAY);
  for (const by of [200000, -200000]) {
    const { took, shown, left } = run(by), times = shown.slice(0, -1);
    assert.ok(Math.abs(took - usual.took) <= 200, `corrected by ${by / 1000} s it took ${took / 1000} s instead of ${usual.took / 1000} s`);
    assert.ok(times.every((at, i) => !i || at - times[i - 1] === step), `corrected by ${by / 1000} s it goes on in its usual steps`);
    assert.equal(shown.at(-1), null, 'it ends at now');
    assert.ok(left > 0 && left <= step + 200, `the last picture before now is one step away, not ${left / 1000} s`);
  }
});
