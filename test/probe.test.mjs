// DH-106: behaviour probes re-check the findings about Jev, DeepSeek and Archon. This file keeps the code registry in
// step with docs/findings.md, and covers the runner, history, comparisons, paid-probe refusals, the CLI and the
// recorded requests. Every service is a stub (test/fixtures/jev/stub.mjs, test/fixtures/probe/archon/stub.mjs): no
// network, no key and no spend.
import assert from 'node:assert/strict';
import cp, { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltins } from './runtime-fakes.cjs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { HARNESS_GITIGNORE } from '../src/util.mjs';
import { stateName, stateRel } from '../src/names.mjs';
import {
  DEEPSEEK_MODEL, FINDINGS, HISTORY_FILE, PROBES, ProbeRefusal, appendHistory, createContext, createScratchProject, finding, historyFile,
  lastByService, lastSuccessful, monthSpend, printRecord, probeExit, probeReminder, probeStatus, probeTimeout, readHistory, registry,
  runProbe, runProbes, selectProbes,
} from '../src/probe.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const fixtureDir = path.join(repoRoot, 'test/fixtures/probe');
const jevStub = path.join(repoRoot, 'test/fixtures/jev/stub.mjs');
const archonStub = path.join(fixtureDir, 'archon/stub.mjs');
const project = (name) => fs.mkdtempSync(path.join(TEST_TMP, `probe-${name}-`));
const rawHash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const NOW = '2026-11-13T07:00:00.000Z';
const fixedNow = () => new Date(NOW);
const probeOf = (id) => PROBES.find((p) => p.id === id);
const checkOf = (id, ok, observed) => ({ finding: id, ok, expected: finding(id).expected, observed });
const line = (over = {}) => ({
  time: '2026-11-01T00:00:00.000Z', probe: 'probe-fake', service: 'archon', version: '0.13.2', result: 'unchanged',
  detail: '1 check(s) unchanged', requests: 0, ...over,
});
const fakeProbe = (run, over = {}) => ({ id: 'probe-fake', service: 'archon', paid: false, findings: ['F-ARCHON-1'], run, ...over });

test('paid-probe scratch state stays outside the selected store', () => {
  const home = project('scratch-home');
  const store = path.join(home, '.hornbook');
  fs.mkdirSync(store);
  const scratch = createScratchProject('deepseek-groom', { home, root: TEST_TMP });
  assert.ok(fs.statSync(scratch).isDirectory());
  assert.ok(!scratch.startsWith(store + path.sep));
  assert.throws(() => createScratchProject('deepseek-groom', { home, root: store }), /overlap/);
  assert.deepEqual(fs.readdirSync(store), []);
});
const fakeContext = (dir, lines = []) => ({ project: dir, now: fixedNow, print: (l) => lines.push(l) });

// One docs/findings.md row: Finding|Service|Version|Evidence|Probes|Expected observation|What a change means.
function docsRows() {
  const text = fs.readFileSync(path.join(repoRoot, 'docs/findings.md'), 'utf8');
  return text.split(/\r?\n/).filter((l) => /^\|\s*F-/.test(l)).map((l) => {
    const cells = l.split('|').slice(1, -1).map((c) => c.trim());
    assert.equal(cells.length, 7, `a findings row has 7 cells: ${l}`);
    const [id, service, version, evidence, probes, expected] = cells;
    return { id, service, version, evidence, probes: probes.split(',').map((p) => p.trim()), expected };
  });
}

test('docs/findings.md and the code registry agree in both directions, and every finding has a probe', () => {
  const rows = docsRows();
  assert.equal(new Set(FINDINGS.map((f) => f.id)).size, FINDINGS.length, 'finding ids are unique');
  assert.equal(new Set(PROBES.map((p) => p.id)).size, PROBES.length, 'probe ids are unique');
  assert.equal(rows.length, FINDINGS.length, 'the page lists every finding once');
  for (const f of FINDINGS) {
    const row = rows.find((r) => r.id === f.id);
    assert.ok(row, `docs/findings.md lists ${f.id}`);
    assert.equal(row.service, f.service, `${f.id} service`);
    assert.equal(row.version, f.version, `${f.id} version`);
    assert.equal(row.evidence, f.evidence, `${f.id} evidence`);
    assert.deepEqual(row.probes, f.probes, `${f.id} probe ids`);
    assert.equal(row.expected, f.expected, `${f.id} expected observation`);
    assert.ok(f.probes.length, `${f.id} has at least one probe`);
    for (const id of f.probes) {
      assert.ok(probeOf(id), `${f.id} names a probe that exists: ${id}`);
      assert.ok(probeOf(id).findings.includes(f.id), `${id} names ${f.id} back`);
    }
  }
  for (const row of rows) assert.ok(FINDINGS.some((f) => f.id === row.id), `the registry has ${row.id}`);
  for (const probe of PROBES) {
    assert.ok(probe.findings.length, `${probe.id} re-tests at least one finding`);
    for (const id of probe.findings) assert.ok(FINDINGS.some((f) => f.id === id), `${probe.id} names a finding that exists: ${id}`);
    assert.equal(typeof probe.expected, 'string');
    assert.ok(probe.expected.trim(), `${probe.id} has an expected observation`);
  }
});

test('no flag selects the free probes, --paid every paid one, and --only exactly the ids named', () => {
  assert.deepEqual(selectProbes().map((p) => p.id), ['archon-ignored-keys', 'archon-context-resume', 'archon-cancel', 'archon-default-assistant']);
  assert.deepEqual(selectProbes({ paid: true }).map((p) => p.id), ['jev-adjudication', 'jev-acceptance', 'deepseek-groom', 'deepseek-review']);
  assert.deepEqual(selectProbes({ only: 'jev-acceptance' }).map((p) => p.id), ['jev-acceptance']);
  assert.deepEqual(selectProbes({ only: 'archon-cancel, jev-acceptance, archon-cancel' }).map((p) => p.id), ['archon-cancel', 'jev-acceptance']);
  assert.deepEqual(selectProbes({ only: 'archon-cancel,jev-acceptance', paid: true }).map((p) => p.id), ['jev-acceptance']);
  assert.deepEqual(selectProbes({ only: 'archon-cancel', paid: true }), []);
});

test('an unknown or empty --only is refused before any service runs', () => {
  assert.throws(() => selectProbes({ only: 'nope' }), /unknown probe: nope/);
  assert.throws(() => selectProbes({ only: 'jev-acceptance,nope,two' }), /unknown probe: nope, two/);
  assert.throws(() => selectProbes({ only: ' , ' }), /--only names no probe/);
});

test('one attempt appends exactly one history line, and a corrupt line is skipped on read', () => {
  const dir = project('history');
  appendHistory(dir, line({ probe: 'one' }));
  appendHistory(dir, line({ probe: 'two', result: 'changed' }));
  fs.appendFileSync(historyFile(dir), '{not json\n[]\n\n');
  assert.deepEqual(readHistory(dir).map((r) => r.probe), ['one', 'two']);
  assert.equal(fs.readFileSync(historyFile(dir), 'utf8').split('\n').filter(Boolean).length, 4);
});

test('the history keeps each service last attempt and its last successful observation', () => {
  const history = [
    line({ service: 'archon', version: '0.12.0', result: 'unchanged' }),
    line({ service: 'archon', version: '0.13.2', result: 'error' }),
    line({ service: 'jev', version: 'jev-1.13.0', result: 'changed' }),
    line({ service: 'jev', version: 'jev-1.14.0', result: 'refused' }),
  ];
  assert.equal(lastByService(history).archon.result, 'error');
  assert.equal(lastSuccessful(history, 'archon').version, '0.12.0');
  assert.equal(lastSuccessful(history, 'jev').version, 'jev-1.13.0');
  assert.equal(lastSuccessful(history, 'deepseek'), null);
  const status = probeStatus(project('status'), { history });
  assert.deepEqual(Object.keys(status), ['archon', 'jev', 'deepseek']);
  assert.deepEqual(status.archon, { time: history[1].time, version: '0.13.2', result: 'error' });
  assert.deepEqual(status.jev, { time: history[3].time, version: 'jev-1.14.0', result: 'refused' });
  assert.equal(status.deepseek, null);
});

test('the DeepSeek reminder is due when the last successful observation is over 7 days old', () => {
  const dir = project('reminder');
  assert.match(probeReminder(dir, { now: fixedNow }), /^probe due: no successful DeepSeek observation is recorded; .*deepseek-groom,deepseek-review --paid/);
  appendHistory(dir, line({ service: 'deepseek', version: DEEPSEEK_MODEL, time: '2026-11-01T00:00:00.000Z' }));
  assert.equal(probeReminder(dir, { now: () => new Date('2026-11-08T00:00:00.000Z') }), null, 'exactly 7 days is not over 7 days');
  assert.match(probeReminder(dir, { now: () => new Date('2026-11-09T00:00:00.000Z') }), /^probe due: the last successful DeepSeek observation was 2026-11-01/);
});

test('this month\'s recorded DeepSeek spend counts only positive differences in the local calendar month', () => {
  const at = (year, month, day) => new Date(year, month, day, 12).toISOString();
  const history = [
    line({ service: 'deepseek', time: at(2026, 10, 2), balanceDifference: 0.5 }),
    line({ service: 'deepseek', time: at(2026, 10, 3), balanceDifference: -0.2 }),
    line({ service: 'deepseek', time: at(2026, 9, 31), balanceDifference: 1 }),
    line({ service: 'jev', time: at(2026, 10, 4), balanceDifference: 2 }),
    line({ service: 'deepseek', time: 'not a time', balanceDifference: 3 }),
  ];
  assert.equal(monthSpend(history, new Date(2026, 10, 15, 12)), 0.5);
  assert.equal(monthSpend(history, new Date(2026, 11, 1, 12)), 0);
});

test('the history file is ignored by git', () => {
  const dir = project('ignore');
  fs.writeFileSync(path.join(dir, '.gitignore'), HARNESS_GITIGNORE);
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep\n');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, windowsHide: true }).status, 0);
  fs.mkdirSync(path.join(dir, stateName(dir)), { recursive: true });
  fs.writeFileSync(path.join(dir, stateRel(dir, HISTORY_FILE)), `${JSON.stringify(line())}\n`);
  const res = spawnSync('git', ['check-ignore', stateRel(dir, HISTORY_FILE)], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, 'git check-ignore finds the history file');
  assert.equal(res.stdout.trim(), stateRel(dir, HISTORY_FILE));
});

test('a probe that observes the expected outcome is unchanged and exits 0', async () => {
  const dir = project('unchanged');
  const result = await runProbe(fakeProbe(async () => ({ version: '0.13.2', requests: 0, checks: [checkOf('F-ARCHON-1', true, 'as expected')] })), fakeContext(dir));
  assert.equal(result.record.result, 'unchanged');
  assert.equal(result.record.requests, 0);
  assert.equal(probeExit([result]), 0);
  assert.deepEqual(fs.readdirSync(dir), ['.hornbook']);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.hornbook')), ['probe-history.jsonl']);
});

test('a differed observation is a changed finding: exit 0, the expected and observed text, and how to file it', async () => {
  const dir = project('changed');
  const lines = [];
  const result = await runProbe(fakeProbe(async () => ({ version: '0.13.2', requests: 0, checks: [checkOf('F-ARCHON-1', false, 'the dry run ignored nothing')] })), fakeContext(dir, lines));
  assert.equal(result.record.result, 'changed');
  assert.match(result.record.detail, /^F-ARCHON-1: expected .*; observed the dry run ignored nothing$/);
  assert.equal(probeExit([result]), 0, 'a changed finding alone exits 0');
  printRecord(result, (l) => lines.push(l));
  const text = lines.join('\n');
  assert.match(text, /probe-fake: changed \(0\.13\.2\)/);
  assert.match(text, /finding changed: F-ARCHON-1/);
  assert.match(text, /expected: .*env, baseUrl and apiKey/);
  assert.match(text, /observed: the dry run ignored nothing/);
  assert.match(text, /for the maintainers of Hornbook, who file it there with hb task new; any other project has nothing to do/);
  assert.doesNotMatch(text, /DH-\d/, 'no task number');
  assert.deepEqual(fs.readdirSync(dir), ['.hornbook'], 'nothing is written outside the history');
});

test('an error and a refusal exit 1, name the cause, and keep what the call reported', async () => {
  const lines = [];
  const dir = project('failed');
  const error = await runProbe(fakeProbe(async () => { throw new Error('the run could not start\nsecond line'); }), fakeContext(dir, lines));
  assert.equal(error.record.result, 'error');
  assert.equal(error.record.detail, 'error: the run could not start');
  assert.equal(probeExit([error]), 1);
  const refusal = await runProbe(fakeProbe(async () => {
    throw Object.assign(new ProbeRefusal('DEEPSEEK_API_KEY is not set'), { requests: 0, version: DEEPSEEK_MODEL, balanceBefore: 9 });
  }), fakeContext(dir, lines));
  assert.equal(refusal.record.result, 'refused');
  assert.equal(refusal.record.version, DEEPSEEK_MODEL);
  assert.equal(refusal.record.balanceBefore, 9);
  assert.equal(refusal.record.detail, 'refused: DEEPSEEK_API_KEY is not set');
  assert.equal(probeExit([refusal]), 1);
  assert.equal(probeExit([error, refusal]), 1, 'an error or refusal exits 1 even beside a completed probe');
  printRecord(refusal, (l) => lines.push(l));
  assert.match(lines.join('\n'), /cause: refused: DEEPSEEK_API_KEY is not set/);
});

// --- DeepSeek --------------------------------------------------------------------------------------

function deepseekContext(dir, { key = 'sk-test', balances = [], aiSteps = 3, run, lines = [] } = {}) {
  const calls = { balance: 0, run: 0 };
  const queue = [...balances];
  const ctx = createContext(dir, {
    env: { ...process.env, HB_PROBE_ROOT: path.join(TEST_TMP, 'probe-deepseek-root') },
    now: fixedNow,
    print: (l) => lines.push(l),
    services: {
      deepseek: {
        key: () => key,
        balance: async () => {
          calls.balance += 1;
          const next = queue.shift();
          if (next instanceof Error) throw next;
          return next;
        },
        aiSteps: () => aiSteps,
        run: run ?? (async () => { calls.run += 1; throw new Error('the run must not start'); }),
      },
    },
  });
  return { ctx, calls, lines };
}

const notCalled = () => { throw new Error('the workflow run must not start'); };

test('a paid DeepSeek probe prints its need first and refuses before any run', async () => {
  const refused = async (probeId, options, cause, extra = {}) => {
    const dir = project('ds-refuse');
    const { ctx, calls, lines } = deepseekContext(dir, { run: notCalled, ...options });
    const result = await runProbe(probeOf(probeId), ctx);
    assert.equal(result.record.result, 'refused', cause);
    assert.match(result.record.detail, cause);
    assert.equal(result.record.requests, 0);
    assert.equal(calls.run, 0, 'no workflow run starts');
    for (const [key, value] of Object.entries(extra)) assert.equal(result.record[key], value, key);
    return { record: result.record, calls, lines };
  };
  const unavailable = await refused('deepseek-groom', { key: null }, /DEEPSEEK_API_KEY is not set/);
  assert.equal(unavailable.calls.balance, 0, 'a missing key is refused before the balance is read');
  await refused('deepseek-groom', { balances: [{ is_available: false, usd: 10, other: [] }] }, /reports is_available false/, { balanceBefore: 10 });
  await refused('deepseek-review', { balances: [{ is_available: true, usd: 10, other: ['EUR'] }] }, /other non-zero currencies: EUR/);
  await refused('deepseek-review', { balances: [{ is_available: true, usd: null, other: [] }] }, /has no USD entry/);
  const lines = unavailable.lines;
  assert.equal(lines[0], '1 workflow run; 3 AI steps; high estimate US$0.05');
});

test('the DeepSeek estimate is high enough, and a month near the cap refuses before the run', async () => {
  const dir = project('ds-cap');
  appendHistory(dir, line({ service: 'deepseek', time: new Date(2026, 10, 2, 12).toISOString(), balanceDifference: 4.98 }));
  const { ctx, calls } = deepseekContext(dir, { balances: [{ is_available: true, usd: 20, other: [] }], run: notCalled });
  const result = await runProbe(probeOf('deepseek-review'), ctx);
  assert.equal(result.record.result, 'refused');
  assert.equal(result.record.requests, 0);
  assert.equal(calls.run, 0);
  assert.match(result.record.detail, /high estimate US\$0\.25 would take this month's recorded DeepSeek spend from US\$4\.98 past US\$5/);
  assert.equal(result.record.balanceBefore, 20);
});

test('a completed DeepSeek groom records the balance before, after and the difference', async () => {
  const dir = project('ds-groom');
  assert.equal(new Date(NOW).getFullYear(), 2026, 'the fixed clock is in the recorded month');
  const { ctx, lines } = deepseekContext(dir, {
    balances: [{ is_available: true, usd: 10, other: [] }, { is_available: true, usd: 9.95, other: [] }],
    run: async () => ({
      status: 'completed', verdict: 'passed', artifacts: '',
      bindings: { grill: { provider: 'claude', requestedModel: DEEPSEEK_MODEL, resolvedModel: DEEPSEEK_MODEL } },
      costUsd: 0.46, cliEstimateUsd: 54.39,
    }),
  });
  const result = await runProbe(probeOf('deepseek-groom'), ctx);
  assert.equal(result.record.result, 'unchanged');
  assert.equal(result.record.version, DEEPSEEK_MODEL);
  assert.equal(result.record.requests, 1);
  assert.equal(result.record.balanceBefore, 10);
  assert.equal(result.record.balanceAfter, 9.95);
  assert.equal(result.record.balanceDifference, 0.05);
  assert.equal(lines[0], '1 workflow run; 3 AI steps; high estimate US$0.05');
  assert.equal(probeExit([result]), 0);
});

test('a DeepSeek review that names another file is a changed finding, and a priced cost passes F-DS-3', async () => {
  const dir = project('ds-review');
  const artifacts = path.join(dir, 'artifacts');
  fs.mkdirSync(artifacts);
  fs.writeFileSync(path.join(artifacts, 'review.json'), JSON.stringify({ findings: [{ file: 'src/other.mjs', problem: 'x' }] }));
  const { ctx } = deepseekContext(dir, {
    balances: [{ is_available: true, usd: 10, other: [] }, { is_available: true, usd: 9.8, other: [] }],
    run: async () => ({
      status: 'completed', verdict: 'passed', artifacts, costUsd: 0.01, cliEstimateUsd: 54.39,
      bindings: { review: { provider: 'claude', requestedModel: DEEPSEEK_MODEL } },
    }),
  });
  const result = await runProbe(probeOf('deepseek-review'), ctx);
  assert.equal(result.record.result, 'changed');
  assert.match(result.record.detail, /F-DS-2: .*observed review\.json findings name src\/other\.mjs/);
  assert.doesNotMatch(result.record.detail, /F-DS-3/, 'a positive cost below the CLI estimate holds');
  assert.equal(result.record.balanceDifference, 0.2);
  assert.equal(probeExit([result]), 0, 'a changed finding alone exits 0');
});

// DH-1223: F-DS-3 fails when costUsd is not positive, or is not below the record's Claude CLI estimate.
test('a DeepSeek run with no positive price, or an estimate that is not larger, changes F-DS-3', async () => {
  for (const [costUsd, cliEstimateUsd, observed] of [
    [null, 54.39, /F-DS-3: .*observed costUsd is null; Claude CLI estimate is 54\.39/],
    [0, null, /F-DS-3: .*observed costUsd is 0/],
    [60, 54.39, /F-DS-3: .*observed costUsd is 60; Claude CLI estimate is 54\.39/],
  ]) {
    const dir = project(`ds-cost-${String(costUsd)}`);
    const { ctx } = deepseekContext(dir, {
      balances: [{ is_available: true, usd: 10, other: [] }, { is_available: true, usd: 9.9, other: [] }],
      run: async () => ({
        status: 'completed', verdict: 'passed', costUsd, cliEstimateUsd,
        bindings: { review: { provider: 'claude', requestedModel: DEEPSEEK_MODEL } },
      }),
    });
    const result = await runProbe(probeOf('deepseek-review'), ctx);
    assert.equal(result.record.result, 'changed', String(costUsd));
    assert.match(result.record.detail, observed, String(costUsd));
  }
});

test('a DeepSeek review whose run recorded no artifacts directory is a changed finding', async () => {
  const dir = project('ds-review-no-artifacts');
  const { ctx } = deepseekContext(dir, {
    balances: [{ is_available: true, usd: 10, other: [] }, { is_available: true, usd: 9.9, other: [] }],
    run: async () => ({
      status: 'completed', verdict: 'passed', costUsd: 0.46, cliEstimateUsd: 54.39,
      bindings: { review: { provider: 'claude', requestedModel: DEEPSEEK_MODEL } },
    }),
  });
  const result = await runProbe(probeOf('deepseek-review'), ctx);
  assert.equal(result.record.result, 'changed');
  assert.match(result.record.detail, /F-DS-2: .*observed the run recorded no artifacts directory/);
  assert.doesNotMatch(result.record.detail, /F-DS-3/, 'the cost finding still holds');
});

test('a DeepSeek run that throws still records the request and the balance it spent', async () => {
  const dir = project('ds-run-error');
  const { ctx, calls } = deepseekContext(dir, {
    balances: [{ is_available: true, usd: 10, other: [] }, { is_available: true, usd: 9.94, other: [] }],
    run: async () => { throw new Error('the workflow run failed\nat a node'); },
  });
  const result = await runProbe(probeOf('deepseek-groom'), ctx);
  assert.equal(result.record.result, 'error');
  assert.equal(result.record.detail, 'error: the workflow run failed');
  assert.equal(result.record.requests, 1);
  assert.equal(result.record.balanceBefore, 10);
  assert.equal(result.record.balanceAfter, 9.94);
  assert.equal(result.record.balanceDifference, 0.06);
  assert.equal(calls.balance, 2, 'the balance is read again after the failed run');
  assert.equal(monthSpend(readHistory(dir), new Date(NOW)), 0.06, 'the spend counts toward the monthly cap');
  assert.equal(probeExit([result]), 1);
});

test('a failed DeepSeek run and an unreadable balance still record the known request and starting balance', async () => {
  const dir = project('ds-run-error-no-balance');
  const { ctx, calls } = deepseekContext(dir, {
    balances: [{ is_available: true, usd: 10, other: [] }, new Error('cannot read the DeepSeek balance: down')],
    run: async () => { throw new Error('the workflow run failed'); },
  });
  const result = await runProbe(probeOf('deepseek-review'), ctx);
  assert.equal(result.record.result, 'error');
  assert.equal(result.record.requests, 1);
  assert.equal(result.record.balanceBefore, 10);
  assert.equal('balanceAfter' in result.record, false);
  assert.equal('balanceDifference' in result.record, false);
  assert.equal(calls.balance, 2);
  assert.equal(probeExit([result]), 1);
});

// --- Jev -------------------------------------------------------------------------------------------

const jevEnv = (over = {}) => ({
  ...process.env, HB_JEV_LAUNCHER: jevStub, HB_PROBE_ROOT: path.join(TEST_TMP, 'probe-jev-root'), ...over,
});
const jevContext = (dir, env, lines = []) => createContext(dir, { env: jevEnv(env), now: fixedNow, print: (l) => lines.push(l) });

test('historical Jev replies identify the stale launcher on either fresh probe', async () => {
  const dir = project('jev-stale');
  for (const id of ['jev-adjudication', 'jev-acceptance']) {
    const { record } = await runProbe(probeOf(id), jevContext(dir, {
      HB_JEV_STUB_ANSWER: path.join(fixtureDir, `${id}-answer.json`),
    }));
    assert.equal(record.result, 'error');
    assert.equal(record.version, 'jev-1.14.0');
    assert.match(record.detail, /expected jev-1\.16\.0, reported jev-1\.14\.0/);
    assert.equal(record.requests, 1);
  }
});

test('both Jev probes re-check the recorded requests through the launcher, offline', async () => {
  const dir = project('jev-pass');
  const file = path.join(dir, 'acceptance.json');
  fs.writeFileSync(file, JSON.stringify({ ...readJson(path.join(fixtureDir, 'jev-acceptance-answer.json')), model: 'jev-1.16.0' }));
  const adjudication = await runProbe(probeOf('jev-adjudication'), jevContext(dir, {
    HB_JEV_STUB_ANSWER: jevCitations(dir, 'adjudication', {}, {}), HB_JEV_STUB_EXIT: '2',
  }));
  assert.equal(adjudication.record.result, 'unchanged');
  assert.equal(adjudication.record.version, 'jev-1.16.0');
  assert.equal(adjudication.record.requests, 1);
  assert.deepEqual(adjudication.checks.filter((c) => !c.ok), []);
  const acceptance = await runProbe(probeOf('jev-acceptance'), jevContext(dir, {
    HB_JEV_STUB_ANSWER: file,
  }));
  assert.equal(acceptance.record.result, 'unchanged');
  assert.equal(acceptance.record.version, 'jev-1.16.0');
  assert.deepEqual(acceptance.checks.filter((c) => !c.ok), []);
  assert.deepEqual(readHistory(dir).map((r) => r.probe), ['jev-adjudication', 'jev-acceptance']);
});

// DH-2311: the recorded answer with c0 and c1 replaced, written under TEST_TMP for the stub to return.
const jevCitations = (dir, name, c0, c1) => {
  const answer = readJson(path.join(fixtureDir, 'jev-adjudication-answer.json'));
  answer.model = 'jev-1.16.0';
  Object.assign(answer.decisions.c0, c0);
  Object.assign(answer.decisions.c1, c1);
  const file = path.join(dir, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(answer));
  return file;
};

test("F-JEV-2 accepts the 2026-12-17 citation answers: c0 needs_review true, c1 selected true", async () => {
  const dir = project('jev-2026-12-17');
  const file = jevCitations(dir, 'answer', { status: 'needs_review', value: true, probability: 0.75 }, { status: 'selected', value: true, probability: 0.85 });
  const result = await runProbe(probeOf('jev-adjudication'), jevContext(dir, { HB_JEV_STUB_ANSWER: file, HB_JEV_STUB_EXIT: '2' }));
  assert.equal(result.record.result, 'unchanged', result.record.detail);
  assert.deepEqual(result.checks.filter((c) => !c.ok), []);
});

test('F-JEV-2 still flags a citation Jev confidently selects as false', async () => {
  const dir = project('jev-selected-false');
  const file = jevCitations(dir, 'answer', { status: 'selected', value: false, probability: 0.9 }, {});
  const result = await runProbe(probeOf('jev-adjudication'), jevContext(dir, { HB_JEV_STUB_ANSWER: file }));
  assert.equal(result.record.result, 'changed');
  assert.match(result.record.detail, /F-JEV-2: /);
  assert.deepEqual(result.checks.filter((c) => !c.ok).map((c) => c.finding), ['F-JEV-2']);
});

test('the stub launcher covers selected, needs_review, exit 1, exit 2, no JSON, a timeout and no launcher', async () => {
  const dir = project('jev-modes');
  const prose = ['1 request; price not reported'];
  const run = async (env) => {
    const result = await runProbe(probeOf('jev-adjudication'), jevContext(dir, env, prose));
    return result.record;
  };
  const selected = await run({});
  assert.equal(selected.result, 'unchanged', 'every answer selected, citations true at 0.9: what the findings expect (DH-2311)');
  assert.equal(selected.version, 'jev-1.16.0');
  const needsReview = await run({ HB_JEV_STUB_ANSWER: 'needs-review' });
  assert.equal(needsReview.result, 'changed', 'exit 2 is an answer, not a failure');
  assert.match(needsReview.detail, /F-JEV-1: /);
  assert.doesNotMatch(needsReview.detail, /F-JEV-2: /, 'a citation answered true passes, whatever its status (DH-2311)');
  assert.doesNotMatch(needsReview.detail, /^error:/);
  const exit1 = await run({ HB_JEV_STUB_ANSWER: 'exit1' });
  assert.equal(exit1.result, 'error');
  assert.match(exit1.detail, /Jev failed: Request failed validation or transport/);
  assert.equal(exit1.requests, 1, 'the launcher was started');
  const noJson = await run({ HB_JEV_STUB_ANSWER: 'no-json' });
  assert.equal(noJson.result, 'error');
  assert.match(noJson.detail, /Jev exited 0 without printing an answer/);
  const timeout = await run({ HB_JEV_STUB_ANSWER: 'timeout', HB_JEV_TIMEOUT_MS: '300' });
  assert.equal(timeout.result, 'error');
  assert.match(timeout.detail, /Jev did not answer within 300 ms/);
  const noLauncherEnv = { ...process.env, HB_PROBE_ROOT: path.join(TEST_TMP, 'probe-jev-root') };
  delete noLauncherEnv.HB_JEV_LAUNCHER;
  delete noLauncherEnv.LOCALAPPDATA;
  const missing = await runProbe(probeOf('jev-adjudication'), createContext(dir, { env: noLauncherEnv, now: fixedNow, print: () => {} }));
  assert.equal(missing.record.result, 'refused');
  assert.match(missing.record.detail, /Jev launcher is not configured/);
  assert.equal(missing.record.requests, 0, 'no process was started');
  assert.equal(prose.filter((l) => l === '1 request; price not reported').length, 6, 'each Jev attempt names its one request first');
  assert.equal(readHistory(dir).length, 6, 'each attempt wrote exactly one line');
});

test('the recorded requests are the claim-baseline fixtures, and their answers name the recorded model', () => {
  const recorded = readJson(path.join(fixtureDir, 'jev-fixtures.json'));
  assert.match(recorded.baseline, /^[0-9a-f]{40}$/);
  const adjudication = path.join(fixtureDir, 'jev-adjudication.json');
  const acceptance = path.join(fixtureDir, 'jev-acceptance.json');
  assert.equal(rawHash(adjudication), recorded.adjudication.sha256);
  assert.equal(rawHash(acceptance), recorded.acceptance.sha256);
  assert.equal(rawHash(adjudication), '61b811f99b1ce599a5b40a6bce20a3480b3106b3c54e47d5f1b828c9b4f85165');
  assert.equal(rawHash(acceptance), '93dd6424da8971edfefabd013bce1bc9538e2fb126d555238abf3dc1f01edf2d');
  const adjudicationRequest = readJson(adjudication);
  assert.equal(adjudicationRequest.model, 'jev-latest');
  assert.deepEqual(Object.keys(adjudicationRequest.questions), ['d0', 'c0', 'd1', 'c1']);
  const acceptanceRequest = readJson(acceptance);
  assert.equal(acceptanceRequest.model, 'jev-latest');
  const ids = Object.keys(acceptanceRequest.questions);
  assert.equal(ids.filter((id) => /^m\d+$/.test(id)).length, 16, '16 acceptance criteria');
  assert.equal(ids.filter((id) => /^c\d+$/.test(id)).length, 16);
  assert.deepEqual(recorded.adjudication.questions, ['d0', 'c0', 'd1', 'c1']);
  assert.equal(recorded.acceptance.criteria, 16);
  for (const answer of ['jev-adjudication-answer.json', 'jev-acceptance-answer.json']) {
    assert.equal(readJson(path.join(fixtureDir, answer)).model, 'jev-1.14.0');
  }
  const page = fs.readFileSync(path.join(repoRoot, 'docs/findings.md'), 'utf8');
  for (const hash of ['61b811f99b1ce599a5b40a6bce20a3480b3106b3c54e47d5f1b828c9b4f85165', '93dd6424da8971edfefabd013bce1bc9538e2fb126d555238abf3dc1f01edf2d', recorded.baseline]) {
    assert.ok(page.includes(hash), `docs/findings.md records ${hash}`);
  }
});

// --- Subprocess limits -----------------------------------------------------------------------------

// The child-process options a probe starts while fn runs, so the limit a probe passes is checked where it is set.
async function childCalls(fn) {
  const calls = [];
  const originalSpawn = cp.spawn;
  const originalSpawnSync = cp.spawnSync;
  cp.spawn = function spawn(command, args, options) { calls.push({ kind: 'spawn', command, args, options }); return originalSpawn.call(this, command, args, options); };
  cp.spawnSync = function spawnSync(command, args, options) { calls.push({ kind: 'spawnSync', command, args, options }); return originalSpawnSync.call(this, command, args, options); };
  syncBuiltins();
  try { return { result: await fn(), calls }; } finally {
    cp.spawn = originalSpawn;
    cp.spawnSync = originalSpawnSync;
    syncBuiltins();
  }
}

test('the probe subprocess limit is 60 s, HB_PROBE_TIMEOUT_MS shortens it, and anything else is refused', () => {
  assert.equal(probeTimeout({}), 60_000);
  assert.equal(probeTimeout({ HB_PROBE_TIMEOUT_MS: '' }), 60_000);
  assert.equal(probeTimeout({ HB_PROBE_TIMEOUT_MS: '250' }), 250);
  for (const bad of ['0', '-1', '1.5', 'abc', ' 5']) assert.throws(() => probeTimeout({ HB_PROBE_TIMEOUT_MS: bad }), /HB_PROBE_TIMEOUT_MS must be a positive whole number of milliseconds/, bad);
});

test('the fixture git calls and the detached Archon spawn carry a finite timeout', async () => {
  const dir = project('timeouts');
  const ctx = createContext(dir, {
    env: { ...process.env, HB_TEST_ARCHON: archonStub, HB_PROBE_ROOT: path.join(TEST_TMP, 'probe-timeout-root') },
    now: fixedNow, print: () => {},
  });
  const { result, calls } = await childCalls(async () => [
    await runProbe(probeOf('archon-ignored-keys'), ctx),
    await runProbe(probeOf('archon-cancel'), ctx),
  ]);
  for (const r of result) assert.equal(r.record.result, 'unchanged', JSON.stringify(r.record));
  const gitCalls = calls.filter((c) => c.kind === 'spawnSync' && c.command === 'git');
  assert.ok(gitCalls.length >= 4, `the fixture git calls are recorded: ${gitCalls.length}`);
  for (const call of gitCalls) assert.ok(Number.isFinite(call.options?.timeout) && call.options.timeout > 0, `git ${call.args[0]} has a finite timeout: ${JSON.stringify(call.options)}`);
  const spawned = calls.filter((c) => c.kind === 'spawn');
  assert.equal(spawned.length, 1, 'the detached Archon spawn is recorded');
  assert.equal(spawned[0].options.detached, true);
  assert.ok(Number.isFinite(spawned[0].options.timeout) && spawned[0].options.timeout > 0, `the detached spawn has a finite timeout: ${JSON.stringify(spawned[0].options)}`);
});

// DH-2755: from 0.20 on Archon lists a new run as pending first and stops a running foreground run from a second process.
async function cancelProbe(answer) {
  const root = path.join(project(`cancel-${answer}`), 'root');
  const dir = project(`cancel-${answer}-project`);
  const ctx = createContext(dir, {
    env: { ...process.env, HB_TEST_ARCHON: archonStub, HB_TEST_ARCHON_CANCEL: answer, HB_PROBE_ROOT: root },
    now: fixedNow, print: () => {},
  });
  const { record } = await runProbe(probeOf('archon-cancel'), ctx);
  return { record, cancelled: path.join(ctx.work('archon-cancel', 'home'), 'stub-cancelled') };
}

test('on Archon 0.20 the cancel probe waits for a pending run to be running, stops it and is unchanged', async () => {
  const { record, cancelled } = await cancelProbe('stopped');
  assert.equal(record.result, 'unchanged', record.detail);
  assert.equal(record.version, '0.20.2');
  assert.equal(fs.readFileSync(cancelled, 'utf8'), 'stub-run-1', 'the run was really cancelled');
});

test('on Archon 0.20 a run that a cancel leaves going is a changed finding that says what the engine answered', async () => {
  const results = await Promise.all(['refusal', 'error', 'ignored'].map(cancelProbe));
  for (const [i, answer] of [/cancel exited 2: refused with cannot_stop;/, /cancel exited 1: database disk image is malformed;/, /cancel exited 0: stopped;/].entries()) {
    const { record } = results[i];
    assert.equal(record.result, 'changed', record.detail);
    assert.match(record.detail, answer);
    assert.match(record.detail, /; the run is listed as running$/);
  }
});

async function assertOverrun(name) {
  const dir = project(name);
  const stub = path.join(dir, 'hanging-archon.mjs');
  fs.writeFileSync(stub, "if (process.argv.includes('--version')) { console.log('archon 0.13.2'); process.exit(0); }\nsetInterval(() => {}, 1000);\n");
  const ctx = createContext(dir, {
    env: { ...process.env, HB_TEST_ARCHON: stub, HB_PROBE_TIMEOUT_MS: '250', HB_PROBE_ROOT: path.join(TEST_TMP, `probe-${name}-root`) },
    now: fixedNow, print: () => {},
  });
  const result = await runProbe(probeOf('archon-ignored-keys'), ctx);
  assert.equal(result.record.result, 'error');
  assert.match(result.record.detail, /ran past its limit of 250 ms, so it was ended/);
  assert.equal(probeExit([result]), 1);
  assert.equal(readHistory(dir).length, 1, 'the overrun is recorded as failed');
}

test('a probe subprocess that overruns is ended and recorded as failed with the limit named, so the probe run returns', () => assertOverrun('overrun'));

test('a probe workflow Archon cannot load is an error naming Archon\'s reason, not a changed finding', async () => {
  const dir = project('load-failure');
  const stub = path.join(dir, 'unloadable-archon.mjs');
  // Archon 0.18.0's answer when the probe workflow names a provider the probe home has not installed.
  const error = "Workflow 'probe-ignored-keys' failed to load: Provider 'claude' is not installed. Add it with: archon provider add claude\n\nFix the YAML file and try again.";
  fs.writeFileSync(stub, `if (process.argv.includes('--version')) { console.log('archon 0.18.0'); process.exit(0); }\nconsole.log(${JSON.stringify(JSON.stringify({ ok: false, error }, null, 2))});\nprocess.exit(1);\n`);
  const ctx = createContext(dir, {
    env: { ...process.env, HB_TEST_ARCHON: stub, HB_PROBE_ROOT: path.join(TEST_TMP, 'probe-load-failure-root') },
    now: fixedNow, print: () => {},
  });
  const result = await runProbe(probeOf('archon-ignored-keys'), ctx);
  assert.equal(result.record.result, 'error', JSON.stringify(result.record));
  assert.match(result.record.detail, /failed to load: Provider 'claude' is not installed/);
  assert.equal(probeExit([result]), 1);
});

test('a fixture git slower than the shortened probe limit does not end the probe before its own overrun', { skip: process.platform === 'win32' && 'the git wrapper is a POSIX shell script' }, async () => {
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
  assert.ok(realGit, 'git is on PATH');
  const bin = path.join(TEST_TMP, 'probe-slow-git-bin');
  fs.mkdirSync(bin, { recursive: true });
  // A loaded machine: every fixture git call takes longer than the 250 ms the overrun test gives the probe.
  const log = path.join(bin, 'calls.log');
  fs.rmSync(log, { force: true });
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$1" >> '${log}'\nsleep 0.4\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  // The fixture git runs with the process environment, so the wrapper goes on its PATH for this test only.
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  try {
    await assertOverrun('overrun-slow-git');
    assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['init', 'add', '-c'], 'the three fixture git calls went through the slow wrapper');
  } finally {
    process.env.PATH = before;
  }
});

// --- CLI -------------------------------------------------------------------------------------------

const cli = (args, env = {}, dir = project('cli')) => spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), '--project', dir, ...args], {
  cwd: dir, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true, timeout: 120_000,
});

test('hb probe --list prints every probe with its service, free or paid, findings and expected observation', () => {
  const res = cli(['probe', '--list']);
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split('\n');
  assert.equal(lines.length, PROBES.length);
  for (const probe of PROBES) {
    const found = lines.find((l) => l.startsWith(`${probe.id} `));
    assert.ok(found, `${probe.id} is listed`);
    assert.ok(found.includes(` ${probe.service} `));
    assert.ok(found.includes(probe.paid ? ' paid ' : ' free '));
    assert.ok(found.includes(probe.findings.join(',')));
    assert.ok(found.endsWith(probe.expected));
  }
  assert.ok(lines.some((l) => l.startsWith('archon-cancel archon free F-ARCHON-3 from 0.20 on workflow cancel stops the running run, which is then listed as cancelled; before 0.20 it says cannot be stopped from here and the run goes on')));
});

test('hb probe --list --json prints the registry and hb probe --help shows the four flags', () => {
  const listed = cli(['probe', '--list', '--json']);
  assert.equal(listed.status, 0, listed.stderr);
  const data = JSON.parse(listed.stdout);
  assert.equal(data.findings.length, FINDINGS.length);
  assert.equal(data.probes.length, PROBES.length);
  for (const probe of data.probes) {
    assert.equal(probe.run, undefined, 'the registry carries no function');
    for (const key of ['id', 'service', 'paid', 'findings', 'expected']) assert.ok(key in probe, `${probe.id} registry has ${key}`);
  }
  const help = cli(['probe', '--help']);
  assert.equal(help.status, 0);
  for (const flag of ['--only', '--paid', '--json', '--list']) assert.ok(`${help.stdout}${help.stderr}`.includes(flag), `--help shows ${flag}`);
});

test('an unknown --only is refused naming it, and --paid with no paid probe named exits 1', () => {
  const unknown = cli(['probe', '--only', 'nope']);
  assert.equal(unknown.status, 1);
  assert.match(`${unknown.stdout}${unknown.stderr}`, /hb: unknown probe: nope/);
  const none = cli(['probe', '--paid', '--only', 'archon-cancel']);
  assert.equal(none.status, 1);
  assert.match(`${none.stdout}${none.stderr}`, /no paid probe among --only archon-cancel; run: hb probe --list/);
});

test('no flag runs exactly the four free Archon probes, isolated under the probe root, and writes four history lines', () => {
  const dir = project('cli-free');
  const root = path.join(TEST_TMP, 'probe-cli-root');
  const res = cli(['probe', '--json'], {
    HB_TEST_ARCHON: archonStub,
    HB_PROBE_ROOT: root,
    ANTHROPIC_BASE_URL: 'https://probe.invalid/base',
  }, dir);
  assert.equal(res.status, 0, res.stderr);
  const records = JSON.parse(res.stdout);
  assert.deepEqual(records.map((r) => r.probe).sort(), PROBES.filter((p) => !p.paid).map((p) => p.id).sort());
  for (const record of records) {
    assert.equal(record.service, 'archon');
    assert.equal(record.result, 'unchanged', JSON.stringify(record));
    assert.equal(record.version, '0.13.2');
    assert.equal(record.requests, 0);
    assert.equal(record.detail, '1 check(s) unchanged');
    assert.ok(Array.isArray(record.checks) && record.checks.every((c) => c.ok));
  }
  assert.match(res.stderr, /archon-cancel: unchanged \(0\.13\.2\)/, 'human lines go to stderr with --json');
  assert.equal(readHistory(dir).length, 4);
  // Every Archon call ran in... a home of its own under the probe root, not the person's home.
  const homes = [];
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === 'home') homes.push(full);
      else walk(full);
    }
  };
  walk(root);
  assert.ok(homes.length >= 4);
  for (const home of homes) {
    assert.ok(home.startsWith(path.join(root, path.sep)), `${home} is under the probe root`);
    assert.notEqual(path.resolve(home), path.resolve(process.env.HOME));
  }
});
