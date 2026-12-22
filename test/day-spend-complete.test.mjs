import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { archonJson, homeDay, prepareRecovery, prepareRun, todaySpend } from '../src/archon.mjs';
import { taskLaunchInventory } from '../src/task-launch.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { brief } from '../src/brief.mjs';
import { doctor } from '../src/doctor.mjs';
import { LIMITS_FILE } from '../src/limits.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { TEST_TMP } from './temp-root.mjs';

const { project } = setup(1);
const actor = 'codex:w1';
makeReady(project, 'DH-1');
task(project, ['claim', 'DH-1'], { as: actor });
const { claim, version } = task(project, ['status', 'DH-1', '--json']);
const runId = '00000000-0000-4000-8000-000000000001';
const branch = git(project, 'branch', '--show-current').trim();
const baseline = git(project, 'rev-parse', 'HEAD').trim();
const release = 'test';
const state = path.join(project, '.harness');
const dir = path.join(state, 'releases', release);
const proof = { task: 'DH-1', actor, version, branch, baseline, claimBaseline: claim.baseline, claimReceipt: claim.receipt, release };
const workflow = 'hornbook-task';
writeFile(path.join(state, 'runs.jsonl'), JSON.stringify({ run: runId, workflow, deliveryLaunch: proof }) + '\n');
writeJson(path.join(TEST_TMP, 'artifacts/runs', runId, 'provenance.json'), {
  ...proof, run: runId, workflow, criteriaSnapshot: { id: 'DH-1', version },
});
writeJson(path.join(TEST_TMP, 'detail.json'), {
  id: runId, workflow_name: workflow, status: 'failed', user_message: 'Backlog task DH-1 test',
  checkout_baseline: { commit: baseline }, working_path: project, transcript_path: path.join(TEST_TMP, 'logs', runId + '.jsonl'),
});
writeFile(path.join(project, 'docs/costs.md'), '| **Total** | 42 |\n');

process.env.HB_HOME = TEST_TMP;
const busy = engineHome(release);
const legacy = engineHome('0.14.0');
const exe = path.basename(process.execPath);
for (const v of [release, '0.14.0']) {
  fs.mkdirSync(engineHome(v), { recursive: true });
  const bin = path.join(TEST_TMP, '.dev-harness/tools/archon', v, exe);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
}
const tools = { archon: { version: release, bin: { [process.platform + '-' + process.arch]: exe } } };
const { gates, sessions } = writeWorkflows(dir, { w: ['gate'], [workflow]: ['provenance'] });
const lockFingerprint = writeLock(dir, tools);
function limits(dayUsd, dayTokens) {
  writeJson(path.join(dir, LIMITS_FILE), { dayUsd, dayTokens });
  const content = releaseContent(dir);
  writeJson(path.join(dir, 'release.json'), { id: release, tools, gates, sessions, lockFingerprint, content, components: {}, skills: {} });
  writeJson(path.join(state, 'active.json'), { release, content, lockFingerprint });
  installWorkflows(project, dir);
  writeJson(path.join(state, 'ledger.json'), { release, files: ledgerFiles(dir), preexisting: {}, reused: {} });
}

const shim = path.join(TEST_TMP, 'daily.cjs');
const log = path.join(TEST_TMP, 'reads');
writeFile(shim, `
const fs = require('node:fs'), path = require('node:path');
if (path.basename(path.dirname(path.dirname(process.execPath))) === 'archon') {
  const [cmd, action, id] = process.argv.slice(1);
  const old = path.basename(path.dirname(process.execPath)) === '0.14.0';
  // DH-2584: a merged list asks an older home that has runs for its projects.
  if (old && path.basename(cmd) === 'project' && action === 'list') { fs.writeFileSync(1, JSON.stringify({ projects: [] })); process.exit(0); }
  if (process.env.ARCHON_HOME !== (old ? ${JSON.stringify(legacy)} : ${JSON.stringify(busy)}) ||
      path.basename(cmd) !== 'workflow' || !process.argv.includes('--json')) process.exit(1);
  const out = data => { fs.writeFileSync(1, JSON.stringify(data)); process.exit(0); };
  if (action === 'status') out({ runs: [] });
  if (action === 'get' && !old && id === '${runId}') out(JSON.parse(fs.readFileSync(path.join(__dirname, 'detail.json'))));
  const limit = Number(process.argv[process.argv.indexOf('--limit') + 1]);
  if (action !== 'runs' || !(limit > 0) || process.cwd() !== ${JSON.stringify(project)}) process.exit(1);
  fs.appendFileSync(${JSON.stringify(log)}, (old ? 'legacy' : 'busy') + limit + '\\n');
  const mode = process.env.DAY_CASE;
  if (!old && limit > 1000 && mode === 'failed') process.exit(1);
  const history = mode === 'history';
  const total = old ? 1 : history ? 5003 : 1001;
  const midnight = new Date().setHours(0, 0, 0, 0);
  const runs = Array.from({ length: Math.min(total, mode === 'short' ? 1000 : limit) }, (_, i) => ({
    id: old && !history ? 'other' : 'day-' + i, status: 'completed', workflow_name: 'w',
    started_at: new Date(midnight - ((history ? i >= 3 : old) ? 1 : 0)).toISOString(),
    metadata: { total_tokens_in: 1, total_cost_usd: 1, workflow_source: { origin: process.cwd() } },
  }));
  out({ runs, total });
}
`);
process.env.NODE_OPTIONS = '--require=' + JSON.stringify(shim);
const launch = () => prepareRun(project, 'w', 'test', { noWorktree: true, namingMs: 0 });

test('dollars stop launch at the full daily spend', () => {
  limits(1001, 2000);
  assert.throws(launch, /daily limit reached:.*\$1001\.00 of \$1001\.00/);
});

test('guarded launch reuses the complete project list for a busy day', () => {
  limits(1001, 2000);
  writeFile(log, '');
  const listings = new Map();
  const rows = taskLaunchInventory(project, 'DH-1', (dir, args) => {
    const answer = archonJson(dir, args);
    listings.set(JSON.stringify(args), answer);
    return answer;
  }, { scopedOnly: true });
  assert.throws(() => prepareRun(project, 'w', 'test', { noWorktree: true, guardedTaskLaunch: { listings, rows } }),
    /daily limit reached:.*\$1001\.00 of \$1001\.00/);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n').filter(line => line.startsWith('busy')),
    ['busy1000', 'busy10000']);
});

test('tokens stop launch at the full daily spend', () => {
  limits(2000, 1001);
  assert.throws(launch, /daily limit reached:.*1001 of 1001 tokens/);
});

test('brief keeps the busy home separate from an older home', () => {
  limits(2000, 2000);
  const output = execFileSync(process.execPath, ['bin/hb.mjs', 'brief', '--project', project, '--no-fetch', '--json'], { encoding: 'utf8', windowsHide: true });
  const { spend } = JSON.parse(output);
  console.log("Offline brief spend", JSON.stringify(spend));
  assert.equal(spend.today.chargedUsd, 1001);
  assert.equal(brief(project, { fetch: false }).spend.today.chargedUsd, 1001);
});

for (const mode of ['failed', 'short']) {
  test('unavailable daily spend on a ' + mode + ' larger read', () => {
    limits(2000, 2000);
    process.env.DAY_CASE = mode;
    const gap = doctor(project).spend.unavailable;
    assert.ok(gap?.includes(busy) && gap.includes('1000') && gap.includes('1001'), gap);
    const spend = brief(project, { fetch: false }).spend;
    assert.equal(spend.runs, '42');
    assert.equal(spend.today.unavailable, gap);
    const refused = error => error.message.includes('daily spend unavailable: ' + gap);
    assert.throws(launch, refused);
    assert.throws(() => prepareRecovery(project, { mode: 'resume', runId, actor }), refused);
  });
}

test('history across midnight needs no extra read and duplicate ids count once', () => {
  limits(2000, 2000);
  process.env.DAY_CASE = 'history';
  writeFile(log, '');
  assert.equal(todaySpend(project).chargedUsd, 3);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['busy1000', 'legacy1000']);
});

function dailyReader(t, statuses) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 5, 12) });
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'daily-'));
  const gitDir = path.join(root, '.git');
  fs.mkdirSync(gitDir);
  const file = path.join(gitDir, 'hb/cache/day-spend.json');
  const asked = [];
  function sum(missing, completed_at = new Date().toISOString(), usd = 2, input = 5) {
    asked.length = 0;
    const runs = Object.entries(statuses).map(([id, status]) => ({ id, status, started_at: new Date().toISOString(), completed_at }));
    return homeDay(root, [{ listing: { runs } }], id => id === 'b' ? 'estimate' : 'charged', undefined, {
      get(id) {
        asked.push(id);
        if (id === missing) return null;
        return { nodes: [{ nodeId: 'step', state: 'completed', execution: { node: { kind: 'agent' }, spend: {
          costUsd: { source: 'provider', value: usd }, tokens: { source: 'provider', value: { input, output: 1 } },
        } } }] };
      },
    });
  }
  return { sum, asked, file };
}

test('fresh daily readers reuse failed runs but ask again when a running run ends', t => {
  const statuses = { a: 'failed', b: 'failed', c: 'failed', d: 'running' };
  const { sum, asked } = dailyReader(t, statuses);
  const first = sum();
  assert.deepEqual(first, { usd: 8, chargedUsd: 6, estimateUsd: 2, tokens: 24, runs: 4 });
  assert.deepEqual(asked, ['a', 'b', 'c', 'd']);
  assert.deepEqual(sum(), first);
  assert.deepEqual(asked, ['d']);
  statuses.d = 'failed';
  assert.deepEqual(sum(), first);
  assert.deepEqual(asked, ['d']);
  assert.deepEqual(sum(), first);
  assert.deepEqual(asked, []);
  t.mock.timers.tick(86400000);
  assert.deepEqual(sum(), first);
  assert.deepEqual(asked, ['a', 'b', 'c', 'd']);
});

test('missing details are retried and cache damage or write failure leaves totals intact', t => {
  const { sum, asked, file } = dailyReader(t, { a: 'completed', b: 'cancelled', c: 'paused', d: 'waiting' });
  assert.equal(sum('b').usd, 6);
  const full = sum();
  assert.deepEqual(full, { usd: 8, chargedUsd: 6, estimateUsd: 2, tokens: 24, runs: 4 });
  assert.deepEqual(asked, ['b', 'c', 'd']);
  assert.deepEqual(sum(), full);
  assert.deepEqual(asked, ['c', 'd']);
  writeFile(file, '{');
  assert.deepEqual(sum(), full);
  assert.deepEqual(asked, ['a', 'b', 'c', 'd']);
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.deepEqual(sum(), full);
  assert.deepEqual(asked, ['a', 'b', 'c', 'd']);
});

test('a resumed run that fails again between daily sums has a new cost', t => {
  const { sum, asked } = dailyReader(t, { a: 'failed' });
  assert.equal(sum().usd, 2);
  const later = new Date(Date.now() + 60000).toISOString();
  const updated = { usd: 9, chargedUsd: 9, estimateUsd: 0, tokens: 91, runs: 1 };
  assert.deepEqual(sum(null, later, 9, 90), updated);
  assert.deepEqual(asked, ['a']);
  assert.deepEqual(sum(null, later, 9, 90), updated);
  assert.deepEqual(asked, []);
});
