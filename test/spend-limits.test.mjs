// DH-41: spend limits. The limits and their release copy, Claude step caps, and hb run's daily refusal, spend watch
// and stop reasons. A linked node binary under tools/archon/ is the stand-in Archon; a --require shim answers from STATE.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { noteOf, playLaterProgram } from './later-program.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { ownerGone } from '../src/archon.mjs';
import { checkSpend, todaySpend } from '../src/run-costs.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { renderedSteps } from '../src/run-effort.mjs';
import { buildBatch, checkRun, deepseekReader, deepseekSpend, runModes } from '../src/verdict-recording.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { buildRelease, builderIdentity, capSteps } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { printDoctor } from '../src/doctor.mjs';
import { DEFAULT_LIMITS, LIMITS_FILE, ON_BRANCH, capStop, dayRefusal, daySpend, overLimit, releaseLimits, resolveLimits, runSpend, spendGapLine, spendLine, spendStop, stopNext, stopNotice, weighedRunTokens } from '../src/limits.mjs';
import { parseNodes } from '../src/models.mjs';
import { install } from '../src/project.mjs';
import { readJson, storeDir, writeFile, writeJson } from '../src/util.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeRelease, writeWorkflows } from './release-fixture.mjs';
import { diskCheck } from '../src/disk-capacity.mjs';
import { checkLimit, checksOf, lfsEnv, quietLimit, setupOf } from '../src/integrate.mjs';
import { checkBuildCapacity } from '../src/run-prepare.mjs';
import { statePath } from '../src/names.mjs';
import { transcriptFolder } from '../src/evidence.mjs';
import { deepseekPrice } from '../src/deepseek.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { preparedProviderReceipt, requirePrepared } from './archon-fixtures.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
const RUN = 'abcdef01-2345-4789-abcd-ef0123456789';
const plat = `${process.platform}-${process.arch}`;
const NODE = path.basename(process.execPath);
const root = fs.mkdtempSync(path.join(TEST_TMP, 'spend-'));
const home = path.join(root, 'home');
const STATE = path.join(root, 'state');
const local = (c) => path.join(ROOT, 'components', c);
const repoArchon = readJson(path.join(ROOT, 'hornbook.lock.json')).components.archon;

// The stand-in under both tool versions the tests use: a hand-made release ('test') and a built one (the pinned version).
for (const v of ['test', repoArchon.version]) {
  const bin = path.join(home, '.hornbook/tools/archon', v, NODE);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
}

// runs: listing.json. get <other>: details.json. get --verbose <run> while its process lives: polls.json, one per call.
// Any other get <run>: the next of statuses.json as { status }, then final.json. cancel and abandon fail on their .fail flag.
// run: prints its log path and waits run.ms; wait.json instead keeps it until hb ends it (hold) or until it has answered
// `answers` polls or the file `until` exists. answered counts the poll answers written. Either wait ends at LIMIT_MS, and limit.json then names it.
// run.ended marks the run as over, whatever process has its id by then: the run writes it at its end, and a cancel or an
// abandon writes it too, also a refused one, because hb ends the run's process before it asks for either.
// argv.jsonl logs every call.
const LIMIT_MS = 120000;
const SHIM = `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const f = (n) => path.join(${JSON.stringify(STATE)}, n), has = (n) => fs.existsSync(f(n));
  const json = (n, d) => (has(n) ? JSON.parse(fs.readFileSync(f(n), 'utf8')) : d);
  const out = (o) => { fs.writeSync(1, JSON.stringify(o)); process.exit(0); };
  // answered is an append-only log, one line per answer: appending never truncates it, and a count of complete lines never reads a partial one.
  const answered = () => (has('answered') ? (fs.readFileSync(f('answered'), 'utf8').match(/\\n/g) ?? []).length : 0);
  const answer = (o) => { fs.writeSync(1, JSON.stringify(o)); fs.appendFileSync(f('answered'), '1\\n'); process.exit(0); };
  const alive = () => { if (has('run.ended')) return false; try { process.kill(json('run.pid'), 0); return true; } catch { return false; } };
  const args = process.argv.slice(2);
  const [sub, id] = args;
  if (path.basename(process.argv[1] ?? '') === 'project') {
    if (sub === 'add' && id === '--path' && args[2] === process.cwd()) out({ ok: true, project: { id: 'p1', path: process.cwd() }, registered: true });
    out({ projects: [] });
  }
  fs.appendFileSync(f('argv.jsonl'), JSON.stringify(args) + '\\n');
  if (sub === 'status') out({ runs: [] });
  if (sub === 'runs') out(json('listing.json', { runs: [] }));
  if (sub === 'get' && id !== ${JSON.stringify(RUN)}) out(json('details.json', {})[id] ?? {});
  if (sub === 'get' && args.includes('--verbose') && has('run.pid') && alive()) {
    const polls = json('polls.json', [{ nodes: [] }]);
    const n = json('poll.n', 0);
    fs.writeFileSync(f('poll.n'), String(n + 1));
    answer(polls[Math.min(n, polls.length - 1)]);
  }
  const statuses = json('statuses.json', []);
  if (sub === 'get' && !args.includes('--verbose') && statuses.length) {
    fs.writeFileSync(f('statuses.json'), JSON.stringify(statuses.slice(1)));
    out({ status: statuses[0] });
  }
  if (sub === 'get') out(json('final.json', {}));
  if (['cancel', 'abandon'].includes(sub)) fs.writeFileSync(f('run.ended'), '');
  if (['cancel', 'abandon'].includes(sub) && has(sub + '.fail')) { fs.writeSync(2, sub + ' refused'); process.exit(1); }
  if (sub === 'wait' && id === ${JSON.stringify(RUN)}) {
    out({ ok: true, action: 'wait', runId: id, result: 'attention', attention: { kind: 'terminal', runId: id, status: 'completed' } });
  }
  if (sub === 'run' && id === '--workflow') {
    const flag = key => args[args.indexOf(key) + 1];
    if (flag('--workflow') !== 'w' || flag('--project') !== 'p1' || flag('--message') !== 'x' || !args.includes('--no-worktree')) process.exit(1);
    out({ ok: true, status: 'admitted', workflowName: 'w', runId: ${JSON.stringify(RUN)} });
  }
  if (sub === 'run') {
    fs.rmSync(f('run.ended'), { force: true });
    fs.writeFileSync(f('run.pid'), String(process.pid));
    // What the run's steps would inherit from this process: PATH and the self-update setting.
    fs.writeFileSync(f('run.env'), JSON.stringify({ PATH: Object.entries(process.env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '', DISABLE_AUTOUPDATER: process.env.DISABLE_AUTOUPDATER ?? null }));
    fs.writeSync(1, 'run log logs/' + ${JSON.stringify(RUN)} + '.jsonl\\n');
    const wait = json('wait.json', null);
    const end = performance.now() + json('run.ms', 0), limit = performance.now() + ${LIMIT_MS};
    const ended = () => (wait?.until ? has(wait.until) : wait?.answers ? answered() >= wait.answers : false);
    while (wait ? !ended() && performance.now() < limit : performance.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    if (wait && !ended()) fs.writeFileSync(f('limit.json'), JSON.stringify({ mode: wait.answers ? 'answers' : 'hold', answered: answered(), expected: wait.answers ?? null }));
    fs.writeFileSync(f('run.ended'), '');
  }
  process.exit(0);
}
`;
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, SHIM);
const env = { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
const previous = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
Object.assign(process.env, env);
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

const put = (name, value) => writeJson(path.join(STATE, name), value);
const calls = (sub) => {
  const f = path.join(STATE, 'argv.jsonl');
  const all = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return sub ? all.filter((a) => a[0] === sub) : all;
};
const hb = (args, cwd) => spawnSync(process.execPath, [HB, ...args], { cwd, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '' }, windowsHide: true });

// Archon 0.13.2's verbose node shape: execution.node.kind and execution.spend with a source per figure.
const NA = { source: 'unavailable', reason: 'not_applicable' };
const spendOf = (usd, tokens) => ({
  // No cache reads here, so the run limit's weighed count equals the raw one; test/dh-655-cache-weight.test.mjs covers the weight.
  tokens: tokens == null ? { source: 'unavailable', reason: 'unsupported' } : { source: 'provider', value: { input: tokens - 10, output: 10, cacheRead: 0, cacheWrite: 1 } },
  costUsd: usd == null ? { source: 'unavailable', reason: 'unsupported' } : { source: 'provider', value: usd },
});
const node = (nodeId, kind, { usd, tokens, state = 'completed', start = 0, error, provider, model, origin, sessionIds, spend } = {}) => ({
  nodeId, state, startedAt: new Date(Date.UTC(2026, 10, 5, 12, 0, start)).toISOString(), durationMs: 1000, ...(error && { error }), ...(sessionIds && { sessionIds }),
  execution: { node: { id: nodeId, kind }, ...(provider && { binding: { provider, ...(model && { model: { requested: model } }), ...(origin && { sessionOrigin: origin }) } }),
    spend: spend ?? (kind === 'exec' ? { tokens: NA, costUsd: NA } : spendOf(usd, tokens)) },
});
const agent = (id, usd, tokens, o = {}) => node(id, 'agent', { usd, tokens, ...o });
const gate = { nodeId: 'gate', state: 'completed' };
// A DeepSeek step: claude/deepseek-flash with its own token split, start and Claude CLI figure.
const DS_SPLIT = { input: 2_000_000, cacheRead: 1_000_000, output: 1_000_000 };
const dsNode = (nodeId, start, split, cost, state = 'completed') => ({
  nodeId, state, startedAt: start, durationMs: 1000,
  execution: { node: { id: nodeId, kind: 'agent' }, binding: { provider: 'claude', model: { requested: 'deepseek-flash' } },
    spend: { tokens: { source: 'provider', value: { ...split, cacheWrite: 0 } }, costUsd: { source: 'provider', value: cost } } },
});

// --- limits.mjs, pure ---

describe('limits', () => {
  test('defaults, merge over them and validation that names the key', () => {
    assert.deepEqual(DEFAULT_LIMITS, { runUsd: 30, runTokens: 400000000, stepUsd: 10, dayUsd: 1000, dayTokens: 4000000000, countEstimates: false, deriveStepCaps: true });
    assert.deepEqual(resolveLimits(), DEFAULT_LIMITS);
    assert.deepEqual(resolveLimits({ runUsd: 12.5 }), { ...DEFAULT_LIMITS, runUsd: 12.5 });
    for (const v of [0, -1, '10', null, Infinity, NaN, true]) {
      assert.throws(() => resolveLimits({ dayUsd: v }, 'harness.json'), /^Error: harness\.json: limits\.dayUsd must be a positive finite number/);
    }
    // DH-1180: countEstimates is the one non-numeric limit, a boolean that defaults to false.
    assert.equal(resolveLimits().countEstimates, false);
    assert.equal(resolveLimits({ countEstimates: true }).countEstimates, true);
    for (const v of ['yes', 1, null]) assert.throws(() => resolveLimits({ countEstimates: v }, 'harness.json'), /harness\.json: limits\.countEstimates must be true or false/);
    assert.throws(() => resolveLimits({ foo: 1 }, 'harness.json'), /harness\.json: limits\.foo is not a limit/);
    assert.throws(() => resolveLimits({ stepUsd: 31 }, 'harness.json'), /harness\.json: limits\.stepUsd \(31\) must not exceed limits\.runUsd \(30\)/);
    for (const v of [null, [], 'x']) assert.throws(() => resolveLimits(v, 'harness.json'), /harness\.json: limits must be an object/);
  });

  test('runSpend counts provider-reported AI nodes only and lists finished unmetered ones', () => {
    const s = runSpend({ nodes: [
      node('provenance', 'exec'),
      agent('plan', 2.25, 1000),
      agent('quiet', null, null, { start: 5 }),
      agent('review', null, 500, { start: 10 }),
      node('implement', 'loop', { usd: 1, tokens: 300, start: 20 }),
      agent('busy', null, null, { state: 'running', start: 30 }),
      { nodeId: 'old', state: 'completed' },
    ] });
    assert.deepEqual(s, {
      usd: 3.25, chargedUsd: 3.25, estimateUsd: 0, tokens: 1800, last: 'implement', unmetered: ['quiet'],
      nodes: { plan: { usd: 2.25, tokens: 1000 }, review: { usd: 0, tokens: 500 }, implement: { usd: 1, tokens: 300 } },
    });
    assert.deepEqual(runSpend({ nodes: [node('a', 'exec'), { nodeId: 'b', state: 'failed' }] }), { usd: 0, chargedUsd: 0, estimateUsd: 0, tokens: 0, nodes: {}, unmetered: [], last: null });
  });

  // DH-1277: a step whose figures come from its own session transcript counts as reported by the run and token limits.
  test('runSpend and weighedRunTokens count a transcript-sourced node', () => {
    const resumed = node('fix-r1', 'agent', { spend: {
      tokens: { source: 'transcript', value: { input: 1000, cacheRead: 100, cacheWrite: 0, output: 50 } },
      costUsd: { source: 'transcript', value: 1.5 },
    } });
    const s = runSpend({ nodes: [resumed] });
    assert.deepEqual([s.usd, s.tokens, s.unmetered, s.last], [1.5, 1050, [], 'fix-r1']);
    assert.deepEqual(s.nodes['fix-r1'], { usd: 1.5, tokens: 1050 });
    const weighed = weighedRunTokens({ nodes: [resumed] });
    assert.equal(weighed, 960);
    assert.equal(overLimit({ run: s, weighed }, { ...DEFAULT_LIMITS, runTokens: 960 }), 'run limit 960 of 960 tokens reached after step fix-r1 (cache reads count 0.1; 1050 tokens in all)');
  });

  // DH-1180: a subscription run's provider USD is a list-price estimate; an API run's is a charge. `usd` stays the total.
  test('a subscription run records its provider USD as the estimate and an API run as the charge', () => {
    const detail = { nodes: [agent('plan', 2.25, 1000), agent('review', 1.5, 500, { start: 5 })] };
    const estimate = runSpend(detail, 'estimate');
    assert.deepEqual([estimate.usd, estimate.chargedUsd, estimate.estimateUsd], [3.75, 0, 3.75]);
    assert.deepEqual([estimate.nodes.plan.usd, estimate.nodes.review.usd], [2.25, 1.5]);
    const charged = runSpend(detail, 'charged');
    assert.deepEqual([charged.usd, charged.chargedUsd, charged.estimateUsd], [3.75, 3.75, 0]);
    // A run with no recorded charge mode counts as charged, the conservative default.
    assert.deepEqual([runSpend(detail).chargedUsd, runSpend(detail).estimateUsd], [3.75, 0]);
  });

  // DH-1223: a DeepSeek node is charged its table price; the CLI figure is kept apart and no cap counts it.
  test('runSpend charges a DeepSeek node its table price and keeps the CLI figure as cliEstimateUsd', () => {
    const detail = { nodes: [dsNode('plan', '2026-11-30T02:00:00.000Z', DS_SPLIT, 54.39)] };
    const s = runSpend(detail);
    assert.deepEqual([s.usd, s.chargedUsd, s.estimateUsd, s.cliEstimateUsd], [1.506, 1.506, 0, 54.39]);
    assert.deepEqual(s.nodes.plan, { usd: 1.506, tokens: 3_000_000, cliEstimateUsd: 54.39 });
    // A subscription run still counts its provider figure as the estimate.
    const est = runSpend(detail, 'estimate');
    assert.deepEqual([est.chargedUsd, est.estimateUsd, est.usd], [0, 1.506, 1.506]);
    // A missing or invalid split keeps today's provider figure.
    const bad = runSpend({ nodes: [dsNode('plan', '2026-11-30T02:00:00.000Z', { input: 10, cacheRead: 20, output: 0 }, 54.39)] });
    assert.deepEqual([bad.chargedUsd, bad.nodes.plan.usd, bad.cliEstimateUsd], [54.39, 54.39, 54.39]);
  });

  // DH-1236: a loop Archon records as one aggregate is priced once, through the aggregate, not again through its children.
  test('runSpend counts an aggregate loop once and skips its children (refine-cycle)', () => {
    const at = '2026-11-30T02:00:00.000Z';
    const aggregate = dsNode('refine-cycle', at, { input: 2_254_240, cacheRead: 1_936_640, output: 24_923 }, 0);
    aggregate.execution.node.kind = 'loop';
    aggregate.execution.accounting = 'aggregate';
    aggregate.execution.spend.costUsd = { source: 'unavailable', reason: 'incomplete' };
    const draft = dsNode('refine-cycle.draft', at, { input: 500_000, cacheRead: 400_000, output: 9_000 }, 1);
    const grill = dsNode('refine-cycle.grill-risk', at, { input: 352_089, cacheRead: 300_000, output: 4_000 }, 0.5);
    const s = runSpend({ nodes: [aggregate, draft, grill] });
    assert.deepEqual([s.usd, s.tokens, Object.keys(s.nodes)], [0.136807, 2_279_163, ['refine-cycle']]);
    // Pricing the children too would give 0.202234 and 3,144,252.
    const twice = runSpend({ nodes: [{ ...aggregate, execution: { ...aggregate.execution, accounting: undefined } }, draft, grill] });
    assert.deepEqual([Number(twice.usd.toFixed(6)), twice.tokens], [0.202234, 3_144_252]);
    // A Claude loop's completed aggregate can report no USD (`incomplete`, run c9859315) while a child does: the run keeps
    // the child's USD rather than reporting $0, as it did before the aggregate rule.
    const claudeLoop = { ...aggregate, execution: { ...aggregate.execution, binding: undefined } };
    const fallback = runSpend({ nodes: [claudeLoop, agent('refine-cycle.draft', 1, 509_000), agent('refine-cycle.grill-risk', null, 356_089)] });
    assert.deepEqual([fallback.usd, fallback.tokens, Object.keys(fallback.nodes)],
      [1, 3_144_252, ['refine-cycle', 'refine-cycle.draft', 'refine-cycle.grill-risk']]);
  });

  // DH-1180: the launch-time decision itself, not only the billing parameter the other cases pass.
  test('chargeMode calls a Claude step on a per-token API route charged and a subscription login an estimate', async () => {
    const { chargeMode, CLAUDE_CHARGE_VARS } = await import('../src/limits.mjs');
    const { runChargeMode } = await import('../src/archon.mjs');
    assert.equal(chargeMode(['claude'], {}), 'estimate');
    for (const key of CLAUDE_CHARGE_VARS) assert.equal(chargeMode(['claude'], { [key]: 'x' }), 'charged', key);
    assert.equal(chargeMode(['pi'], {}), 'charged');
    assert.equal(chargeMode(['codex'], {}), 'charged');
    assert.equal(chargeMode(['claude', 'pi'], {}), 'charged');
    // Only the launched workflow's own picks decide: a Pi vendor in another workflow does not mark a Claude run charged.
    const mixed = { archon: { models: { 'claude-wf': { a: { provider: 'claude' } }, 'pi-wf': { b: { provider: 'pi' } } } } };
    assert.equal(runChargeMode(mixed, {}, 'claude-wf'), 'estimate');
    assert.equal(runChargeMode(mixed, {}, 'pi-wf'), 'charged');
    assert.equal(runChargeMode({ archon: { models: { w: { a: { provider: 'claude' }, b: { provider: 'pi' } } } } }, {}, 'w'), 'charged');
    assert.equal(runChargeMode({ archon: { provider: 'claude' } }, { ANTHROPIC_API_KEY: 'key' }, 'w'), 'charged');
  });

  test('daySpend counts this local day only, sums runs without totals from their nodes, and none on a scope fallback', () => {
    const now = new Date(2026, 10, 5, 15, 0);
    const day = (h, m = 0, s = 0, d = 5) => new Date(2026, 10, d, h, m, s).toISOString();
    const listing = { scopeFallback: false, runs: [
      { id: 'a', started_at: day(9), metadata: { total_tokens_in: 1000, total_tokens_out: 200, total_cost_usd: 1.5 } },
      { id: 'b', started_at: day(0), metadata: {} },
      { id: 'c', started_at: day(23, 59, 59, 4), metadata: { total_tokens_in: 9e9, total_tokens_out: 0, total_cost_usd: 9e9 } },
      { id: 'd', started_at: day(14), metadata: { total_tokens_in: 50, total_tokens_out: 5 } },
    ] };
    const asked = [];
    const get = (id) => { asked.push(id); return { nodes: [agent('x', 2, 300)] }; };
    assert.deepEqual(daySpend(listing, get, now), { usd: 3.5, chargedUsd: 3.5, estimateUsd: 0, tokens: 1555, runs: 3 });
    assert.deepEqual(asked, ['b']);
    assert.deepEqual(daySpend({ ...listing, scopeFallback: true }, () => assert.fail('no detail'), now), { usd: 0, chargedUsd: 0, estimateUsd: 0, tokens: 0, runs: 0 });
  });

  // DH-1180: the day splits each run by its launch line's charge mode; a run with no record counts as charged.
  test('daySpend puts a subscription run in the estimate and an API run in the charge, from the charge mode it is given', () => {
    const now = new Date(2026, 10, 5, 15, 0);
    const at = new Date(2026, 10, 5, 9, 0).toISOString();
    const listing = { runs: [
      { id: 'api', started_at: at, metadata: { total_tokens_in: 100, total_tokens_out: 10, total_cost_usd: 2 } },
      { id: 'sub', started_at: at, metadata: {} },
      { id: 'outside', started_at: at, metadata: { total_tokens_in: 1, total_tokens_out: 0, total_cost_usd: 0.5 } },
    ] };
    const billing = new Map([['api', 'charged'], ['sub', 'estimate']]);
    const day = daySpend(listing, () => ({ nodes: [agent('x', 5, 300)] }), now, (id) => billing.get(id) ?? 'charged');
    assert.deepEqual(day, { usd: 7.5, chargedUsd: 2.5, estimateUsd: 5, tokens: 411, runs: 3 });
  });

  // DH-1223: a finished DeepSeek run counts at its run-log price and tokens; a running one is read from Archon.
  test("daySpend counts a finished DeepSeek run at its log price and a running one from Archon", () => {
    const now = new Date(2026, 10, 30, 15, 0);
    const at = '2026-11-30T09:00:00.000Z';
    const listing = { runs: [
      { id: 'done', started_at: at, metadata: { total_tokens_in: 3_000_000, total_tokens_out: 1_000_000, total_cost_usd: 54.39 } },
      { id: 'live', started_at: at, metadata: {} },
    ] };
    const seen = [];
    const get = (id) => { seen.push(id); return { nodes: [dsNode(id, at, DS_SPLIT, 54.39)] }; };
    const deepseekOf = (id) => (id === 'done' ? { usd: 1.506, tokens: 4_000_000 } : id === 'live' ? { running: true } : null);
    assert.deepEqual(daySpend(listing, get, now, () => 'charged', deepseekOf), { usd: 3.012, chargedUsd: 3.012, estimateUsd: 0, tokens: 7_000_000, runs: 2 });
    assert.deepEqual(seen, ['live']);
  });

  // DH-1223: the run log names each DeepSeek run's route, and a finished one's priced USD and tokens.
  test('runModes, deepseekSpend and deepseekReader read the launch and verdict lines', () => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'deepseek-log-'));
    fs.mkdirSync(path.dirname(statePath(dir, 'runs.jsonl')), { recursive: true });
    const log = [
      { launch: 'L', run: 'ds', deepseek: true, billing: 'charged' },
      { launch: 'L2', run: 'plain' },
      { launch: 'L3', run: 'live', deepseek: true },
      // A paused line is not a run's price: the run is still going, and a later final line prices it.
      { launch: 'L4', run: 'paused', deepseek: true },
      { launch: 'L5', run: 'resumed', deepseek: true },
      { run: 'ds', verdict: 'passed', deepseek: true, usd: 1.506, tokens: 4_000_000 },
      { run: 'plain', verdict: 'passed', usd: 54.39, tokens: 10 },
      { run: 'live', limitsLive: { runUsd: 30, dayUsd: 1000 } },
      { run: 'paused', verdict: 'paused', deepseek: true, usd: 38.19, tokens: 5_000_000 },
      { run: 'resumed', verdict: 'paused', deepseek: true, usd: 10, tokens: 1 },
      { run: 'resumed', verdict: 'passed', deepseek: true, usd: 1.506, tokens: 4_000_000 },
      'not json {',
    ];
    fs.writeFileSync(statePath(dir, 'runs.jsonl'), `${log.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`);
    assert.deepEqual(runModes(dir), new Map([['ds', 'deepseek'], ['plain', null], ['live', 'deepseek'], ['paused', 'deepseek'], ['resumed', 'deepseek']]));
    assert.deepEqual(deepseekSpend(dir), new Map([['ds', { usd: 1.506, tokens: 4_000_000 }], ['resumed', { usd: 1.506, tokens: 4_000_000 }]]));
    const of = deepseekReader(dir);
    assert.deepEqual([of('ds'), of('live'), of('plain'), of('paused'), of('resumed')],
      [{ usd: 1.506, tokens: 4_000_000 }, { running: true }, null, { running: true }, { usd: 1.506, tokens: 4_000_000 }]);
  });

  // DH-1180: both engine homes can list one run (a run in the project's own run log is evidence for each home), and the
  // day must count it once. Two distinct runs in two homes both count, which test/archon-provider-move.test.mjs pins.
  test('a run both engine homes list is counted once in the day', () => {
    const now = new Date(2026, 10, 5, 15, 0);
    const at = new Date(2026, 10, 5, 9, 0).toISOString();
    const row = { id: 'shared', started_at: at, metadata: { total_tokens_in: 100, total_tokens_out: 10, total_cost_usd: 2 } };
    const detail = () => assert.fail('a recorded total needs no detail read');
    assert.deepEqual(daySpend([{ runs: [row] }, { runs: [row] }], detail, now), { usd: 2, chargedUsd: 2, estimateUsd: 0, tokens: 110, runs: 1 });
  });

  test('overLimit, capStop, dayRefusal and the doctor line', () => {
    const L = DEFAULT_LIMITS;
    const run = (usd, tokens, last = 'x') => ({ usd, tokens, last });
    assert.equal(overLimit({ run: run(29.99, 0) }, L), null);
    assert.equal(overLimit({ run: run(30, 0) }, L), 'run limit $30.00 of $30.00 reached after step x');
    assert.equal(overLimit({ run: run(1, 399999999) }, L), null);
    assert.equal(overLimit({ run: run(1, 400000000) }, L), 'run limit 400000000 of 400000000 tokens reached after step x');
    const dayBefore = { usd: 990, tokens: 0 };
    assert.equal(overLimit({ run: run(10, 0), dayBefore }, L), 'daily limit $1000.00 of $1000.00 reached after step x');
    assert.equal(overLimit({ run: run(10, 0), dayBefore }, L, { day: false }), null);
    assert.equal(overLimit({ run: run(0, 1), dayBefore: { usd: 0, tokens: 3999999999 } }, L), 'daily limit 4000000000 of 4000000000 tokens reached after step x');
    assert.equal(capStop([agent('a', 1, 1, { state: 'failed', error: 'Claude stopped: exceeded cost cap of $0.02.' })]), 'step a reached its $0.02 cap');
    assert.equal(capStop([agent('a', 1, 1, { state: 'failed', error: 'other' })]), null);
    assert.equal(dayRefusal({ usd: 999.99, tokens: 0, runs: 2 }, L), null);
    assert.match(dayRefusal({ usd: 0, tokens: 4000000000, runs: 2 }, L), /4000000000 of 4000000000 tokens, across 2 runs/);
    assert.equal(spendLine({ usd: 0, tokens: 0, runs: 0 }, L), 'spend today $0.00 charged, $0.00 estimate of $1000.00, 0 of 4000000000 tokens, 0 runs');
    assert.equal(spendLine({ chargedUsd: 2, estimateUsd: 5, tokens: 10, runs: 1 }, L), 'spend today $2.00 charged, $5.00 estimate of $1000.00, 10 of 4000000000 tokens, 1 runs');
  });

  // DH-1180: the money caps count charged USD; the list-price estimate counts only with limits.countEstimates.
  test('overLimit and dayRefusal compare charged USD, or charged plus estimate with countEstimates', () => {
    const run = { usd: 12, chargedUsd: 2, estimateUsd: 10, tokens: 0, last: 'plan' };
    const limits = { ...DEFAULT_LIMITS, runUsd: 5, dayUsd: 5 };
    assert.equal(overLimit({ run }, limits), null);
    assert.equal(overLimit({ run }, { ...limits, countEstimates: true }), 'run limit $12.00 of $5.00 reached after step plan');
    const dayBefore = { usd: 4, chargedUsd: 4, estimateUsd: 0, tokens: 0 };
    const dayLimits = { ...DEFAULT_LIMITS, runUsd: 100, dayUsd: 5 };
    assert.equal(overLimit({ run, dayBefore }, dayLimits), 'daily limit $6.00 of $5.00 reached after step plan');
    const est = { ...run, chargedUsd: 0, estimateUsd: 10 };
    assert.equal(overLimit({ run: est, dayBefore }, dayLimits), null);
    assert.equal(overLimit({ run: est, dayBefore }, { ...dayLimits, countEstimates: true }), 'daily limit $14.00 of $5.00 reached after step plan');
    assert.equal(dayRefusal({ chargedUsd: 4.99, estimateUsd: 100, tokens: 0, runs: 1 }, limits), null);
    assert.match(dayRefusal({ chargedUsd: 4.99, estimateUsd: 100, tokens: 0, runs: 1 }, { ...limits, countEstimates: true }), /today's spend for this project is \$104\.99 of \$5\.00/);
  });
});

// DH-741: the line after a spend-stopped build run says what the next run does with the commits on the task branch.
// DH-3189: a release copy that lost a file must not loosen what that file sets.
describe('a value the release sets holds when its folder is missing or half there', () => {
  const project = path.join(root, 'half-release'), id = 'shop-1.0.0', dir = path.join(project, '.hornbook/releases', id);
  const at = (name) => `archon/hornbook/.shared/${name}`;
  const files = { [at('limits.json')]: { runUsd: 7 }, [at('disk.json')]: { runGB: 1e9 }, 'task-run-limit.json': { limit: 1, mode: 'refuse' }, [at('check-limit.json')]: { seconds: 77, quiet: 9 },
    [at('checks.json')]: { test: 'true' }, [at('check-setup.json')]: ['true'], [at('lfs.json')]: { runs: 'pointers' } };
  const runs = { runs: [{ id: RUN, workflow_name: 'hornbook-task', status: 'running' }], total: 1 };
  const capacity = () => {
    try { checkBuildCapacity(project, 'DH-1', { id }, { listings: new Map([[JSON.stringify(['workflow', 'runs', '--limit', '1000']), runs]]) }); return 'no limit'; }
    catch (e) { if (/task-run-limit\.json/.test(e.message)) throw e; return 'refused'; }
  };
  for (const [what, file, read, set] of [
    ['money', at('limits.json'), () => releaseLimits(dir).runUsd, 7],
    ['disk space', at('disk.json'), () => diskCheck(dir, project, {}).ok, false],
    ['runs per task', 'task-run-limit.json', capacity, 'refused'],
    ['check time', at('check-limit.json'), () => checkLimit(project, id), 77],
    ['silent time', at('check-limit.json'), () => quietLimit(project, id, 'test'), 9],
    ['the list of checks', at('checks.json'), () => checksOf(project, id), { test: 'true' }],
    ['the check setup', at('check-setup.json'), () => setupOf(project, id), ['true']],
    ['large files', at('lfs.json'), () => lfsEnv(project, id), { GIT_LFS_SKIP_SMUDGE: '1' }],
  ]) {
    test(what, () => {
      fs.rmSync(dir, { recursive: true, force: true });
      const named = (e) => e.message.includes(id) && e.message.includes(path.basename(file));
      assert.throws(read, named, 'without the folder');
      writeRelease(dir, files);
      assert.deepEqual(read(), set);
      fs.rmSync(path.join(dir, file));
      assert.throws(read, named, 'without the file');
    });
  }

  test('a whole release that sets none of them keeps the defaults', () => {
    fs.rmSync(dir, { recursive: true, force: true });
    writeRelease(dir, { 'policy.md': 'rules\n' });
    assert.deepEqual([releaseLimits(dir), diskCheck(dir, project, {}).ok, capacity(), checkLimit(project, id), quietLimit(project, id, 'test'), checksOf(project, id), setupOf(project, id), lfsEnv(project, id)],
      [DEFAULT_LIMITS, true, 'no limit', 3600, null, {}, null, {}]);
  });
});

describe('the next step after a spend stop', () => {
  const run = { run: RUN, workflow: 'hornbook-task', stopped: 'run limit $40.00 of $30.00 reached after step implement', recorded: { task: 'DH-9' } };

  test('the next: line names the start command and says the new run implements only what is missing, then reviews the commits', () => {
    const line = stopNext(run, 'claude:me');
    assert.ok(line.startsWith('next: after the limit is raised, hb run hornbook-task --task DH-9 --as claude:me; '), line);
    assert.ok(line.includes(ON_BRANCH));
    assert.match(ON_BRANCH, /keeps the commits already on the task branch: its implement step continues from them and adds only what the criteria still lack, then the checks and the independent review run on them/);
  });

  test('a run that was not spend-stopped, or is not a build, prints neither line', () => {
    assert.equal(stopNotice({ ...run, stopped: null }), null);
    assert.equal(stopNext({ ...run, stopped: null }, 'claude:me'), null);
    assert.equal(stopNext({ ...run, workflow: 'hornbook-groom' }, 'claude:me'), null);
    assert.match(stopNotice({ ...run, workflow: 'hornbook-groom' }), /^hb: run .* stopped at a spend limit; this is a spend stop, not an error in the code: run limit/);
  });
});

// DH-740: a hornbook-task run that its uncapped steps carried over its run limit lets a running review finish.
describe('the allowance for a review after an uncapped step', () => {
  const L = DEFAULT_LIMITS; // runUsd 30, stepUsd 10
  const implement = (usd = 40) => node('implement', 'loop', { usd, tokens: 1000, provider: 'codex' });
  const review = (n, usd, o = {}) => agent(`review-r${n}`, usd, 100, { start: 10 * n, provider: 'claude', ...o });
  const stop = (nodes, o = {}) => spendStop({ workflow: 'hornbook-task', detail: { nodes }, limits: L, ...o });
  const OVER = (usd) => `run limit $${usd}.00 of $30.00 reached after step implement`;

  test('review-r1 runs on; fix-r1 is stopped, and the reason names the limit, the amount, implement and fix-r1', () => {
    assert.equal(stop([implement(), review(1, 0.5, { state: 'running' })]), null);
    const reason = stop([implement(), review(1, 2), agent('fix-r1', 0, 0, { state: 'running', start: 20, provider: 'claude' })]);
    assert.equal(reason, `${OVER(42)}; step fix-r1 is not allowed to start while over the limit, only a review may finish`);
    assert.match(stop([implement(), agent('implement-r2', 0, 0, { state: 'running', start: 20, provider: 'codex' })]), /; step implement-r2 is not allowed/);
    // A bash step between the reviews is never stopped, so the review is saved first.
    assert.equal(stop([implement(), review(1, 2), node('save-review-r1', 'exec', { state: 'running', start: 20 })]), null);
  });

  test('the allowed reviews stop at stepUsd while a step runs, never a bash step', () => {
    const spent = review(1, 6);
    assert.equal(stop([implement(), spent, review(2, 3, { state: 'running' })]), null);
    assert.equal(stop([implement(), spent, review(2, 4, { state: 'running' })]), `${OVER(50)}; the allowed review steps spent $10.00, reaching the $10.00 step limit`);
    assert.equal(stop([implement(), spent, review(2, 4), node('save-review-r2', 'exec', { state: 'running', start: 30 })]), null);
  });

  test('capped steps alone over the limit, a day limit, another workflow and an unreported provider stop as before', () => {
    const running = review(1, 0.5, { state: 'running' });
    const capped = [agent('plan', 31, 100, { provider: 'claude' }), running];
    assert.equal(stop(capped), overLimit({ run: runSpend({ nodes: capped }) }, L));
    const day = { usd: 980, tokens: 0 };
    assert.equal(stop([implement(), running], { dayBefore: day }), overLimit({ run: runSpend({ nodes: [implement(), running] }), dayBefore: day }, L));
    assert.equal(stop([implement(), running], { workflow: 'hornbook-groom' }), overLimit({ run: runSpend({ nodes: [implement(), running] }) }, L));
    // A step whose provider Archon does not report counts as capped.
    const unreported = [agent('implement', 40, 1000), running];
    assert.equal(stop(unreported), overLimit({ run: runSpend({ nodes: unreported }) }, L));
    assert.equal(stop([implement(), agent('review-r1', 0.5, 100, { state: 'running', start: 10 })]) === null, false, 'a review whose provider is not reported is not allowed');
  });

  test('the final check says the review was allowed to finish after implement; without a review it is as before', () => {
    const done = [implement(), review(1, 2)];
    const reason = stop(done, { final: true });
    assert.equal(reason, `${OVER(42)}; the review was allowed to finish`);
    assert.equal(stop([implement()], { final: true }), OVER(40));
    assert.equal(stop(done, { final: true, workflow: 'hornbook-groom' }), 'run limit $42.00 of $30.00 reached after step review-r1');
  });

  test('a blocked run whose review-r1 finished keeps its review receipt', () => {
    const dir = fs.mkdtempSync(path.join(root, 'recorded-'));
    fs.mkdirSync(path.join(dir, 'reviews'));
    fs.writeFileSync(path.join(dir, 'reviews/01.json'), JSON.stringify({ n: 1, head: 'h', tree: 't', verdict: 'approve', findings: [] }));
    const stopped = stop([implement(), review(1, 2)], { final: true });
    const { batch } = buildBatch({ workflow: 'hornbook-task', run: 'run1', verdict: 'blocked', problems: [`spend limit: ${stopped}`], stopped, provenance: { task: 'DH-1' }, nodes: {} },
      { actor: 'claude:coord', artifacts: dir, status: { batchBaseline: 'base' }, head: 'h', tree: 't' });
    assert.deepEqual(batch.receipts.map((r) => [r.type, r.node]), [['run', 'run'], ['review', 'review-r1']]);
    assert.equal(batch.receipts[0].verdict, 'blocked');
    assert.match(batch.receipts[0].stopped, /after step implement; the review was allowed to finish$/);
  });
});

// --- build ---

const FLOW = 'name: w\ndescription: spend fixture\nprovider: {{provider}}\nmodel: {{model}}\nnodes:\n  - id: gate # hb:gate\n    bash: echo ok\n';

// A small project: the repo's policy, one bash-only workflow and, with tool, the pinned Archon pointing at the stand-in.
function tiny({ limits, extend, workflows = true, tool = false } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'tiny-'));
  writeFile(path.join(dir, 'flows/w/w.yaml'), FLOW);
  const m = {
    ...(extend ? { extends: extend } : {}), name: 'spend', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'low' },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      ...(workflows && { workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' } } }),
      ...(tool && { archon: { kind: 'tool', source: repoArchon.source, assets: { [plat]: NODE }, bin: { [plat]: NODE } } }),
    },
    ...(limits && { limits }),
  };
  writeJson(path.join(dir, 'harness.json'), m);
  if (tool) writeJson(path.join(dir, 'harness.lock.json'), { lockVersion: 1, components: { archon: repoArchon } });
  return dir;
}
const setLimits = (dir, limits) => {
  const m = readJson(path.join(dir, 'harness.json'));
  writeJson(path.join(dir, 'harness.json'), { ...m, limits });
};

// The builds do not touch the stand-in's state, so they run beside the runs, which run one at a time.
describe('builds beside runs', { concurrency: true }, () => {
  describe('the release copy of the limits', { concurrency: false }, () => {
    test('a release has the defaults, or the base profile and the project merged key by key', async () => {
      const plain = await buildRelease(tiny());
      // DH-1051: a release with a workflows component records every capped Claude step, with the configured cap until runs measure it.
      assert.deepEqual(readJson(path.join(plain.dir, LIMITS_FILE)), { ...DEFAULT_LIMITS, stepCaps: { w: {} } });
      const profile = fs.mkdtempSync(path.join(root, 'profile-'));
      writeJson(path.join(profile, 'harness.json'), { name: 'base', version: '0.1.0', limits: { dayUsd: 100 }, components: {} });
      const merged = await buildRelease(tiny({ extend: profile, limits: { runUsd: 10 } }));
      assert.deepEqual(readJson(path.join(merged.dir, LIMITS_FILE)), { ...DEFAULT_LIMITS, dayUsd: 100, runUsd: 10, stepCaps: { w: {} } });
    });

    // DH-1180: countEstimates is accepted, defaults to false and rides into the release's limits record.
    test('a release carries limits.countEstimates, false by default and true when the project asks', async () => {
      const plain = await buildRelease(tiny());
      assert.equal(readJson(path.join(plain.dir, LIMITS_FILE)).countEstimates, false);
      const asks = await buildRelease(tiny({ limits: { countEstimates: true } }));
      assert.equal(readJson(path.join(asks.dir, LIMITS_FILE)).countEstimates, true);
      await assert.rejects(buildRelease(tiny({ limits: { countEstimates: 'yes' } })), /limits\.countEstimates must be true or false/);
    });

    test('a bad limit fails the build, names the key and writes no release', async () => {
      const bad = [['runUsd', '0'], ['runUsd', '-1'], ['dayUsd', '"10"'], ['dayTokens', 'null'], ['runTokens', '1e999'], ['foo', '1'], ['stepUsd', '31']];
      for (const [key, raw] of bad) {
        const dir = tiny();
        const text = fs.readFileSync(path.join(dir, 'harness.json'), 'utf8').replace(/\n}\n?$/, `,\n  "limits": { "${key}": ${raw} }\n}\n`);
        fs.writeFileSync(path.join(dir, 'harness.json'), text);
        await assert.rejects(buildRelease(dir), new RegExp(`limits\\.${key}`), `${key}: ${raw}`);
        assert.ok(!fs.existsSync(path.join(dir, '.harness/build')), `${key}: ${raw} wrote a release`);
        assert.ok(!fs.existsSync(path.join(dir, 'harness.lock.json')), `${key}: ${raw} wrote a lock`);
      }
    });

    test('every limit is in the content hash, with or without a workflows component', async () => {
      for (const workflows of [true, false]) {
        const dir = tiny({ workflows });
        const out = path.join(dir, 'out');
        const content = async () => readJson(path.join((await buildRelease(dir, { outDir: fs.mkdtempSync(path.join(out, '-')) })).dir, 'release.json')).content;
        fs.mkdirSync(out);
        const base = await content();
        assert.ok(fs.existsSync(path.join(out, fs.readdirSync(out)[0], `spend-1.0.0/${LIMITS_FILE}`)), `workflows ${workflows}: no limits file`);
        for (const limits of workflows ? [{ dayTokens: 2e9 }, { stepUsd: 5 }] : [{ dayUsd: 5 }]) {
          setLimits(dir, limits);
          assert.notEqual(await content(), base, `workflows ${workflows}: ${JSON.stringify(limits)}`);
        }
      }
    });
  });

  describe('the step cap', { concurrency: false }, () => {
    const yaml = (provider, nodes) => `name: x\nprovider: ${provider}\nnodes:\n${nodes}`;
    const caps = (text) => Object.fromEntries(parseNodes(text).nodes.map((n) => [n.id, text.split('\n')[n.keys.find((k) => k.name === 'maxBudgetUsd')?.line]?.trim() ?? null]));
    const NODES = [
      '  - id: p\n    prompt: hi',
      '  - id: c\n    command: do-it',
      '  - id: b\n    bash: echo',
      '  - id: l\n    loop:\n      prompt: again\n      until_bash: "true"',
      '  - id: own-codex\n    provider: codex\n    prompt: hi',
      '  - id: own-claude\n    provider: "claude"\n    prompt: hi',
      '  - id: lower\n    maxBudgetUsd: 2\n    prompt: hi',
      '  - id: higher\n    maxBudgetUsd: 50\n    prompt: hi',
    ].join('\n');

    test('Claude prompt and command nodes get it; bash, loop and Codex nodes do not; a lower cap stays', () => {
      assert.deepEqual(caps(capSteps(yaml('claude', NODES), 'claude', 10)), {
        p: 'maxBudgetUsd: 10', c: 'maxBudgetUsd: 10', b: null, l: null, 'own-codex': null, 'own-claude': 'maxBudgetUsd: 10', lower: 'maxBudgetUsd: 2', higher: 'maxBudgetUsd: 10',
      });
      assert.deepEqual(caps(capSteps(yaml('codex', NODES), 'codex', 10)), {
        p: null, c: null, b: null, l: null, 'own-codex': null, 'own-claude': 'maxBudgetUsd: 10', lower: 'maxBudgetUsd: 2', higher: 'maxBudgetUsd: 50',
      });
    });

    test('inline comments do not hide a provider or raise a lower cap', () => {
      const commented = [
        '  - id: own-claude\n    provider: claude # the reviewer\n    prompt: hi',
        '  - id: own-codex\n    provider: "codex" # the builder\n    prompt: hi',
        '  - id: lower\n    maxBudgetUsd: 0.02 # probe\n    prompt: hi',
        "  - id: quoted\n    maxBudgetUsd: '3' # quoted\n    prompt: hi",
        '  - id: higher\n    maxBudgetUsd: 50 # too much\n    prompt: hi',
      ].join('\n');
      assert.deepEqual(caps(capSteps(yaml('codex', commented), 'codex', 10)), {
        'own-claude': 'maxBudgetUsd: 10', 'own-codex': null, lower: 'maxBudgetUsd: 0.02 # probe', quoted: "maxBudgetUsd: '3' # quoted", higher: 'maxBudgetUsd: 50 # too much',
      });
      assert.deepEqual(caps(capSteps(yaml('claude', commented), 'claude', 10)), {
        'own-claude': 'maxBudgetUsd: 10', 'own-codex': null, lower: 'maxBudgetUsd: 0.02 # probe', quoted: "maxBudgetUsd: '3' # quoted", higher: 'maxBudgetUsd: 10',
      });
    });

    test('the shipped workflows: every Claude prompt node in every round, no loop or bash node, and Archon validates them', async (t) => {
      const WORKFLOWS = ['hornbook-task', 'hornbook-groom', 'hornbook-adjudicate'];
      const build = async (provider) => {
        const dir = fs.mkdtempSync(path.join(root, `shipped-${provider}-`));
        writeJson(path.join(dir, 'harness.json'), {
          name: 'shipped', version: '1.0.0', agents: ['claude', 'codex'],
          archon: { provider, model: 'm', effort: 'low', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'ds-ship', 'ds-before-ship', 'hb-project-shape'] },
          components: {
            policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
            skills: skillsComponent(path.join(dir, 'skills')),
            workflows: { kind: 'workflows', source: { type: 'local', path: local('workflows') }, include: ['.shared', ...WORKFLOWS] },
          },
        });
        return (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
      };
      const text = (rel, w) => fs.readFileSync(path.join(rel, 'archon/hornbook', w, `${w}.yaml`), 'utf8');
      const [claude, codex] = await Promise.all([build('claude'), build('codex')]);
      for (const w of WORKFLOWS) {
        const { lines, nodes } = parseNodes(text(claude, w));
        const has = (n, k) => n.keys.some((x) => x.name === k);
        for (const n of nodes) {
          const cap = n.keys.find((k) => k.name === 'maxBudgetUsd');
          const ai = (has(n, 'prompt') || has(n, 'command')) && !n.loop;
          assert.equal(cap ? lines[cap.line].trim() : null, ai ? 'maxBudgetUsd: 10' : null, `${w}: ${n.id}`);
        }
        assert.ok(nodes.some((n) => /-r2$/.test(n.id) && has(n, 'maxBudgetUsd')) || w === 'hornbook-adjudicate', `${w}: a later round has the cap`);
        assert.ok(!text(codex, w).includes('maxBudgetUsd'), `${w} on codex`);
      }
      assert.ok(parseNodes(text(claude, 'hornbook-task')).nodes.find((n) => n.id === 'implement').loop);
      // DH-786: the steps no dollar cap reaches inside the step, as the preflight line reads them: the implement loop alone on
      // Claude, every AI step on Codex.
      for (const w of WORKFLOWS) {
        assert.deepEqual(renderedSteps(text(claude, w)).filter((x) => !x.capped).map((x) => x.node), w === 'hornbook-task' ? ['implement'] : [], `${w} on claude`);
        const ai = parseNodes(text(codex, w)).nodes.filter((n) => n.ai).map((n) => n.id);
        const steps = renderedSteps(text(codex, w));
        assert.ok(ai.length > 0 && steps.every((x) => x.provider === 'codex' && !x.capped), `${w} on codex`);
        assert.deepEqual(steps.map((x) => x.node), ai, `${w} on codex lists every AI step`);
        // The line names a step once: the -r<n> rounds and the -fresh twins of a node stand for their source step.
        const line = spendGapLine(steps, DEFAULT_LIMITS);
        const named = line.slice(line.indexOf('step ') + 5, line.indexOf(';')).split(', ');
        assert.ok(named.length > 0 && named.every((n) => !/-fresh|-r\d/.test(n)) && new Set(named).size === named.length, `${w} on codex names each step once: ${named}`);
      }
      assert.ok(renderedSteps(text(codex, 'hornbook-groom')).some((x) => /-fresh/.test(x.node)), 'hornbook-groom has fresh twins on codex');

      const archon = path.join(storeDir({ HB_HOME: process.env.HB_TEST_REAL_HOME }), 'tools/archon', repoArchon.version, repoArchon.assets[plat]?.name ?? '');
      if (!fs.existsSync(archon)) { t.skip(`the pinned Archon is not installed at ${archon}`); return; }
      const project = fs.mkdtempSync(path.join(root, 'validate-'));
      spawnSync('git', ['init', '-q', project], { windowsHide: true });
      fs.cpSync(path.join(claude, 'archon/hornbook'), path.join(project, '.archon/workflows/hornbook'), { recursive: true });
      // The skills the nodes name, as project skills, so Archon has no host-directory warning to give.
      const named = new Set(WORKFLOWS.flatMap((w) => [...text(claude, w).matchAll(/^ +skills: \[(.*)\]$/gm)].flatMap((m) => m[1].split(',').map((x) => x.trim()))));
      for (const s of named) writeFile(path.join(project, '.claude/skills', s, 'SKILL.md'), `---\nname: ${s}\ndescription: stub\n---\nstub\n`);
      // The test's own Archon home (temp-root) starts with no provider plugins, and `provider add` downloads one. Validation
      // reads only the provider's install receipt, so the matching-tag Claude receipt staged beside the pinned engine
      // (test/archon-fixtures.mjs) goes into that home: no network, and the person's home is not read.
      const receipt = path.join(process.env.ARCHON_HOME, 'plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
      fs.mkdirSync(path.dirname(receipt), { recursive: true });
      fs.copyFileSync(requirePrepared(preparedProviderReceipt(repoArchon.version), `the Archon ${repoArchon.version} Claude provider receipt`), receipt);
      const validate = (w) => new Promise((resolve) => {
        const child = spawn(archon, ['validate', 'workflows', w, '--cwd', project, '--workflow-source', project], { env: { ...process.env, DO_NOT_TRACK: '1', NODE_OPTIONS: '' }, windowsHide: true });
        let output = '';
        child.stdout.on('data', (d) => { output += d; });
        child.stderr.on('data', (d) => { output += d; });
        child.on('close', (status) => resolve({ w, status, output }));
      });
      // One at a time: three Archon processes at once add load the other test files' timeouts feel.
      for (const w of WORKFLOWS) {
        const { status, output } = await validate(w);
        assert.equal(status, 0, `${w}: ${output}`);
        assert.ok(!/WARN|maxBudgetUsd/.test(output), `${w}: ${output}`);
      }
    });
  });

  // --- hb run with the stand-in ---
  describe('with the stand-in', { concurrency: false }, () => {

    // A hand-made project on release 'test', whose single gate is node `gate` of workflow w.
    const p = path.join(root, 'project');
    const wt = path.join(root, 'wt');
    const ARTIFACTS = path.join(root, 'artifacts/runs', RUN);
    const REL = path.join(p, '.harness/releases/test');
    fs.mkdirSync(wt, { recursive: true });
    fs.mkdirSync(REL, { recursive: true });
    spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
    writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
    writeJson(path.join(p, '.harness/ledger.json'), { release: 'test', files: {}, preexisting: {}, reused: {} });
    const tools = { archon: { version: 'test', bin: { [plat]: NODE } } };
    const facts = writeWorkflows(REL, { w: ['gate'] });
    const lockFingerprint = writeLock(REL, tools);
    writeJson(path.join(REL, 'release.json'), { id: 'test', gates: facts.gates, sessions: facts.sessions, tools, lockFingerprint });

    const limitsFile = path.join(REL, LIMITS_FILE);
    const builder = builderIdentity();
    importHost(ROOT, builder, { HB_HOME: home });
    let baseline;
    const useLimits = (own, workflow) => {
      if (own) writeJson(limitsFile, { ...DEFAULT_LIMITS, ...own }); else fs.rmSync(limitsFile, { force: true });
      // A workflow text replaces w's rendered workflow for this test; the next beforeEach writes the plain one back.
      const facts = writeWorkflows(REL, { w: ['gate'] }, workflow ? { w: workflow } : {});
      const release = readJson(path.join(REL, 'release.json'));
      release.gates = facts.gates;
      release.sessions = facts.sessions;
      const surface = '.archon/workflows/hornbook/.shared/limits.json';
      for (const dir of [p, wt]) fs.rmSync(path.join(dir, surface), { force: true });
      installWorkflows(p, REL);
      installWorkflows(wt, REL);
      const files = ledgerFiles(REL);
      writeJson(path.join(p, '.harness/ledger.json'), { release: 'test', files, preexisting: {}, reused: {} });
      release.content = releaseContent(REL);
      release.skills = {};
      writeJson(path.join(REL, 'release.json'), release);
      writeJson(path.join(p, '.harness/active.json'), { release: 'test', content: release.content, lockFingerprint: release.lockFingerprint, builder });
      const git = (...args) => {
        const r = spawnSync('git', args, { cwd: p, encoding: 'utf8', windowsHide: true });
        assert.equal(r.status, 0, r.stderr);
        return r.stdout.trim();
      };
      git('add', '-f', '.harness/active.json', '.harness/ledger.json');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'release fixture');
      baseline = git('rev-parse', 'HEAD');
    };
    const provenance = () => writeJson(path.join(ARTIFACTS, 'provenance.json'), { release: 'test', lockFingerprint: readJson(path.join(REL, 'release.json')).lockFingerprint, builder, baseline });
    const detail = (status, nodes) => ({ checkout_baseline: { commit: baseline }, id: RUN, workflow_name: 'w', status, transcript_path: path.join(root, 'logs', `${RUN}.jsonl`), working_path: wt, nodes, metadata: {}, started_at: '2026-11-05T12:00:00.000Z', completed_at: '2026-11-05T12:05:00.000Z' });
    // A run worktree of its own, clean unless files are named: hb abandons a run only when its folder can be read and holds nothing unsaved.
    const runTree = (...files) => {
      const dir = path.join(fs.mkdtempSync(path.join(root, 'tree-')), 'wt');
      const r = spawnSync('git', ['worktree', 'add', '-q', '--detach', dir], { cwd: p, encoding: 'utf8', windowsHide: true });
      assert.equal(r.status, 0, r.stderr);
      for (const file of files) fs.writeFileSync(path.join(dir, file), 'x\n');
      return dir;
    };
    const today = (id, usd, tokens = 0) => ({ id, workflow_name: 'w', status: 'completed', started_at: new Date().toISOString(), metadata: { total_tokens_in: tokens, total_tokens_out: 0, total_cost_usd: usd } });
    const runsLog = () => fs.readFileSync(path.join(p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    // A workflow with one DeepSeek step: a run of it is a DeepSeek run from launch.
    const DEEPSEEK_WORKFLOW = `name: w
provider: claude
model: test
effort: high
nodes:
  - id: gate # hb:gate
    bash: "true"
  - id: plan
    provider: claude
    model: deepseek-flash
    context: fresh
    prompt: hi
`;

    // Runs w in this process with a fast poll; stderr lines are kept. The stand-in run lasts ms, or until hb ends it (hold),
    // or until answers polls are answered. Both waits end at 120,000 ms, and then the test fails naming that limit.
    async function go(t, { polls = [{ nodes: [] }], final, ms = 0, hold = false, answers = 0, until, onNamed } = {}) {
      put('polls.json', polls.map((d) => ({ status: 'running', ...d })));
      put('final.json', final);
      put('run.ms', ms);
      for (const n of ['wait.json', 'answered', 'limit.json']) fs.rmSync(path.join(STATE, n), { force: true });
      if (hold || answers || until) put('wait.json', hold ? { hold: true } : { answers, until });
      const errors = [];
      t.mock.method(console, 'error', (m) => errors.push(String(m)));
      t.mock.method(console, 'log', () => {});
      const done = await runWorkflow(p, 'w', 'x', { noWorktree: true, signals: new EventEmitter(), queryTimeout: 30000, pollMs: 50, ...(onNamed && { onNamed }) }).then((value) => ({ value }), (error) => ({ error }));
      t.mock.restoreAll();
      const limit = path.join(STATE, 'limit.json');
      if (fs.existsSync(limit)) {
        const { mode, answered, expected } = readJson(limit);
        throw new Error(mode === 'answers' ? `answered ${answered} of ${expected} scripted polls within 120,000 ms` : `hb did not end the stand-in run within 120,000 ms; it answered ${answered} polls`);
      }
      if (done.error) throw done.error;
      const r = done.value;
      return { r, errors, stopped: errors.filter((e) => /stopped:/.test(e)) };
    }

    // Windows soon gives the id of an ended process to a new one: here this test's own process has the run's old id.
    const reuseRunPid = () => put('run.pid', process.pid);

    // Each run below reuses one run id, so its stand-in state, runs.jsonl and the checkouts' shared run-spend.jsonl start empty.
    const fresh = () => {
      fs.rmSync(STATE, { recursive: true, force: true });
      fs.mkdirSync(STATE);
      fs.rmSync(path.join(p, '.harness/runs.jsonl'), { force: true });
      fs.rmSync(path.join(p, '.git/hb/run-spend.jsonl'), { force: true });
    };
    beforeEach(() => {
      fresh();
      fs.rmSync(ARTIFACTS, { recursive: true, force: true });
      fs.mkdirSync(ARTIFACTS, { recursive: true });
      useLimits(null);
    });

    describe('the spend watch', () => {
      test('a run reaching runUsd while it goes is cancelled once, blocked, and runs.jsonl holds the reason', async (t) => {
        useLimits({ runUsd: 1, stepUsd: 1 });
        const nodes = [agent('first', 0.4, 100), agent('second', 0.7, 200, { start: 5 })];
        const { r, stopped } = await go(t, { polls: [{ nodes: nodes.slice(0, 1) }, { nodes }], final: detail('cancelled', nodes), hold: true });
        const reason = 'run limit $1.10 of $1.00 reached after step second';
        // hb ends its Archon process, then cancels the run; Archon reports it cancelled, so nothing is abandoned.
        assert.deepEqual(calls('cancel'), [['cancel', RUN]]);
        assert.equal(calls('abandon').length, 0);
        assert.deepEqual(stopped, [`hb: stopped: ${reason}`]);
        assert.equal(r.verdict, 'blocked');
        assert.ok(r.problems.includes(`spend limit: ${reason}`), r.problems.join('; '));
        assert.equal(r.stopped, reason);
        assert.equal(runsLog().filter((l) => l.run === RUN).at(-1).stopped, reason);
        const record = readJson(path.join(ARTIFACTS, 'run-record.json'));
        assert.deepEqual(record.spend, { usd: 1.1, tokens: 300, nodes: { first: { usd: 0.4, tokens: 100 }, second: { usd: 0.7, tokens: 200 } }, unmetered: [] });
        assert.deepEqual(record.limits, { ...DEFAULT_LIMITS, runUsd: 1, stepUsd: 1 });
        assert.equal(record.stopped, reason);
        const verdictLine = runsLog().at(-1);
        assert.deepEqual([verdictLine.verdict, verdictLine.usd, verdictLine.tokens, verdictLine.stopped], ['blocked', 1.1, 300, reason]);

        // hb run --check reads the same reason from runs.jsonl and exits 1, also when another process has the run's old id.
        reuseRunPid();
        provenance();
        const check = hb(['run', '--check', RUN, '--as', 'test:me', '--project', p], p);
        assert.equal(check.status, 1, check.stderr);
        assert.ok(check.stdout, check.stderr);
        const summary = JSON.parse(check.stdout);
        assert.equal(summary.verdict, 'blocked');
        assert.equal(summary.stopped, reason);
        assert.ok(summary.problems.includes(`spend limit: ${reason}`));
        // DH-741: one plain line names the stop (limit, amount, step) and does not call the run failed.
        const notice = check.stderr.split('\n').filter((l) => l.includes('stopped at a spend limit'));
        assert.deepEqual(notice, [`hb: run ${RUN} stopped at a spend limit; this is a spend stop, not an error in the code: ${reason}`]);
        assert.ok(!/fail/i.test(notice[0]), notice[0]);
        assert.match(notice[0], /run limit \$1\.10 of \$1\.00 reached after step second/);
        // hb run --wait prints the same single line.
        const waited = hb(['run', '--wait', RUN, '--as', 'test:me', '--project', p], p);
        assert.deepEqual(waited.stderr.split('\n').filter((l) => l.includes('stopped at a spend limit')), notice, waited.stderr);
      });

      test('checkSpend lets review-r1 run past runUsd, then stops the run once fix-r1 is seen running, and records the reason', () => {
        const done = [node('implement', 'loop', { usd: 40, tokens: 1000, provider: 'codex' }), agent('review-r1', 2, 100, { start: 10, provider: 'claude' })];
        const args = { runId: RUN, workflow: 'hornbook-task', limits: DEFAULT_LIMITS, dayBefore: { usd: 0, tokens: 0 } };
        const during = [...done.slice(0, 1), agent('review-r1', 0.5, 100, { state: 'running', start: 10, provider: 'claude' })];
        assert.equal(checkSpend(p, { ...args, detail: { nodes: during } }), null);
        assert.ok(!fs.existsSync(path.join(p, '.harness/runs.jsonl')));
        const reason = checkSpend(p, { ...args, detail: { nodes: [...done, agent('fix-r1', 0, 0, { state: 'running', start: 20, provider: 'claude' })] } });
        assert.match(reason, /^run limit \$42\.00 of \$30\.00 reached after step implement; step fix-r1 /);
        assert.equal(runsLog().at(-1).stopped, reason);
        assert.match(checkSpend(p, { ...args, workflow: 'hornbook-groom', detail: { nodes: during } }), /^run limit \$40\.50 of \$30\.00 reached after step implement$/);
      });

      test('a Codex-shaped run reaching runTokens is stopped with the reason in tokens; a run Archon keeps running is reported', async (t) => {
        useLimits({ runTokens: 1000 });
        put('cancel.fail', true);
        put('abandon.fail', true);
        // cancelRun reads the run before the cancel, then reads it again after.
        put('statuses.json', ['running', 'running', 'running']);
        const nodes = [agent('review', null, 1200)];
        const { r, stopped, errors } = await go(t, { polls: [{ nodes }], final: { ...detail('completed', [...nodes, gate]), working_path: runTree() }, hold: true });
        const reason = 'run limit 1200 of 1000 tokens reached after step review';
        assert.deepEqual(stopped, [`hb: stopped: ${reason}`]);
        assert.deepEqual(errors.filter((e) => /could not stop/.test(e)).map((e) => e.split(';')[0]), [`hb: could not stop run ${RUN}: Archon reports it running`]);
        assert.deepEqual(calls().filter((c) => ['cancel', 'abandon'].includes(c[0])), [['cancel', RUN], ['abandon', RUN]]);
        assert.equal(r.verdict, 'blocked');
        assert.ok(r.problems.includes(`spend limit: ${reason}`));
        // hb ended the run's process before the refused cancel, so the run stays ended when another process has its old id.
        reuseRunPid();
        t.mock.method(console, 'error', () => {});
        assert.equal((await checkRun(p, RUN, 'test:me')).status, 'completed');
        t.mock.restoreAll();
      });

      test('a run stopped at its spend limit that Archon still lists as running gets no result until it has ended', async (t) => {
        useLimits({ runTokens: 1000 });
        put('cancel.fail', true);
        put('abandon.fail', true);
        put('statuses.json', Array(12).fill('running'));
        // From the cancel on every look at the clock is a minute later, so the wait for the end is over at once.
        const real = Date.now;
        let later = 0;
        const clock = t.mock.method(Date, 'now', () => real() + (calls('cancel').length ? (later += 61000) : 0));
        const nodes = [agent('review', null, 1200)];
        const { r } = await go(t, { polls: [{ nodes }], final: { ...detail('completed', [...nodes, gate]), working_path: runTree() }, hold: true });
        clock.mock.restore();
        assert.deepEqual([r.verdict, r.status, r.recorded], ['running', 'running', null]);
        assert.deepEqual(runsLog().filter((l) => l.verdict), []);
        // The run has ended: the check records the stop with the reason the run journal kept.
        put('statuses.json', []);
        reuseRunPid();
        provenance();
        t.mock.method(console, 'error', () => {});
        const checked = await checkRun(p, RUN, 'test:me');
        const reason = 'run limit 1200 of 1000 tokens reached after step review';
        assert.deepEqual([checked.status, checked.verdict, checked.stopped], ['completed', 'blocked', reason]);
        assert.deepEqual(runsLog().filter((l) => l.verdict).map((l) => [l.verdict, l.stopped]), [['blocked', reason]]);
      });

      // DH-934, and DH-2995 for every workflow: a run that Archon keeps running, with a file left in its worktree, is not abandoned; the line names the file.
      for (const workflow_name of ['hornbook-task', 'w']) test(`a ${workflow_name} run Archon keeps running is not abandoned while files stay uncommitted, and the line names them`, async (t) => {
        useLimits({ runTokens: 1000 });
        put('cancel.fail', true);
        put('statuses.json', ['running', 'running']);
        const dir = runTree('leftover.txt');
        const nodes = [agent('review', null, 1200)];
        const { errors } = await go(t, { polls: [{ nodes }], final: { ...detail('completed', [...nodes, gate]), workflow_name, working_path: dir, user_message: 'build it' }, hold: true });
        const lines = errors.filter((e) => /could not stop/.test(e));
        assert.equal(lines.length, 1);
        assert.ok(lines[0].startsWith(`hb: could not stop run ${RUN}: Archon reports it running; check it with: `), lines[0]);
        assert.ok(lines[0].includes(`Uncommitted in the run's worktree ${dir} (1 file): leftover.txt. hb does not save these: copy them out of that worktree, do not commit them by hand`), lines[0]);
        assert.ok(lines[0].endsWith('Archon\'s workflow abandon removes the run\'s worktree with any uncommitted files and keeps its branch.'), lines[0]);
        assert.deepEqual(calls().filter((c) => ['cancel', 'abandon'].includes(c[0])), [['cancel', RUN]]);
      });

      test('while a run goes its token limit counts cache reads at a tenth, and its Archon process has hb on PATH and self-update off', async (t) => {
        const step = (id) => ({ ...agent(id, null, 137010), execution: { node: { id, kind: 'agent' }, spend: { costUsd: { source: 'unavailable', reason: 'unsupported' },
          tokens: { source: 'provider', value: { input: 137000, output: 10, cacheRead: 136400, cacheWrite: 0 } } } } });
        const nodes = [step('implement')];
        // 137,010 tokens in all, 14,250 as the run limit counts them: under a limit of 100,000 the run is not stopped.
        useLimits({ runTokens: 100000 });
        const { r } = await go(t, { polls: [{ nodes }, { nodes }], final: detail('completed', [...nodes, gate]), answers: 2 });
        assert.equal(calls('cancel').length, 0);
        assert.deepEqual([r.verdict, r.stopped], ['passed', null], r.problems.join('; '));
        const record = readJson(path.join(ARTIFACTS, 'run-record.json'));
        assert.deepEqual([record.spend.tokens, record.weighedTokens], [137010, 14250]);
        // The run preparation gave the Archon process, whose environment the steps inherit, the step environment.
        const seen = readJson(path.join(STATE, 'run.env'));
        assert.equal(seen.DISABLE_AUTOUPDATER, '1');
        const first = seen.PATH.split(path.delimiter)[0];
        assert.ok(first.startsWith(path.join(home, '.hornbook', 'run-bin') + path.sep), first);
        assert.ok(fs.existsSync(path.join(first, 'hb')), first);

        // Over a limit of 10,000 as weighed: stopped while it goes, and the reason gives both counts.
        fresh();
        useLimits({ runTokens: 10000 });
        const over = await go(t, { polls: [{ nodes }], final: detail('cancelled', nodes), hold: true });
        const reason = 'run limit 14250 of 10000 tokens reached after step implement (cache reads count 0.1; 137010 tokens in all)';
        assert.deepEqual(over.stopped, [`hb: stopped: ${reason}`]);
        assert.equal(over.r.stopped, reason);
      });

      test('a run that crosses the limit in its last step is blocked from the final detail without a cancel; just under passes', async (t) => {
        useLimits({ runUsd: 1, stepUsd: 1 });
        const first = agent('first', 0.5, 10);
        let { r } = await go(t, { polls: [{ nodes: [first] }], final: detail('completed', [first, agent('second', 0.6, 10, { start: 5 }), gate]), ms: 200 });
        const reason = 'run limit $1.10 of $1.00 reached after step second';
        assert.equal(calls('cancel').length, 0);
        assert.equal(r.verdict, 'blocked');
        assert.ok(r.problems.includes(`spend limit: ${reason}`));
        assert.equal(r.stopped, reason);
        // With runs.jsonl gone, --check finds the same reason in the final detail alone; another process has the run's old id.
        reuseRunPid();
        fs.rmSync(path.join(p, '.harness/runs.jsonl'));
        t.mock.method(console, 'error', () => {});
        assert.equal((await checkRun(p, RUN, 'test:me')).stopped, reason);

        // Just under the limit passes; a paused run at its limit is blocked, not paused.
        fresh();
        put('final.json', detail('completed', [first, agent('second', 0.49, 10, { start: 5 }), gate]));
        r = await checkRun(p, RUN, 'test:me');
        assert.equal(r.verdict, 'passed', r.problems.join('; '));
        assert.equal(r.stopped, null);
        fresh();
        put('final.json', detail('paused', [first, agent('second', 0.6, 10, { start: 5 })]));
        r = await checkRun(p, RUN, 'test:me');
        assert.equal(r.verdict, 'blocked');
        t.mock.restoreAll();
      });

      test('today\'s earlier spend plus the run reaching dayUsd cancels it; a run under every limit is untouched', async (t) => {
        put('listing.json', { runs: [today('earlier', 990)] });
        // As Archon 0.13.2 does with a foreground run: the cancel is refused, the abandon cancels it.
        put('cancel.fail', true);
        // cancelRun reads the run before the cancel, then reads it again after.
        put('statuses.json', ['running', 'running']);
        const nodes = [agent('first', 15, 10)];
        const { r, stopped, errors } = await go(t, { polls: [{ nodes }], final: { ...detail('cancelled', nodes), working_path: runTree() }, hold: true });
        assert.deepEqual(stopped, ['hb: stopped: daily limit $1005.00 of $1000.00 reached after step first']);
        assert.deepEqual(calls().filter((c) => ['cancel', 'abandon'].includes(c[0])), [['cancel', RUN], ['abandon', RUN]]);
        assert.equal(errors.filter((e) => /could not stop/.test(e)).length, 0);
        assert.equal(r.status, 'cancelled');
        assert.equal(r.verdict, 'blocked');

        fresh();
        const under = [agent('first', 5, 10)];
        const a = await go(t, { polls: [{ nodes: under }, { nodes: under }], final: detail('completed', [...under, gate]), answers: 2 });
        assert.equal(calls('cancel').length, 0);
        assert.ok(calls('get').filter((c) => c.includes('--verbose')).length > 1, 'the run was polled');
        // The same run without any spend in Archon's record: the verdict and problems do not change.
        fresh();
        put('final.json', detail('completed', [{ nodeId: 'first', state: 'completed' }, gate]));
        t.mock.method(console, 'error', () => {});
        const b = await checkRun(p, RUN, 'test:me');
        t.mock.restoreAll();
        assert.deepEqual([a.r.verdict, a.r.problems], [b.verdict, b.problems]);
        assert.deepEqual([a.r.verdict, a.r.problems, a.r.exitCode], ['passed', [], 0]);
      });

      // DH-1180: a raised money cap reaches a run that is going at its next spend check; its final check uses the
      // effective limits the supervisor recorded. The run is launched under dayUsd 60, and the release active during
      // the run raises it to 300, so reaching 70 neither stops it nor blocks it.
      test('a run launched under dayUsd 60 reaches 70 after the active release raised it to 300 and ends passed', async (t) => {
        useLimits({ runUsd: 1000, dayUsd: 60 });
        const nodes = [agent('first', 70, 10)];
        const raise = () => {
          const dir = path.join(p, '.harness/releases/test2');
          fs.mkdirSync(dir, { recursive: true });
          writeJson(path.join(dir, LIMITS_FILE), { ...DEFAULT_LIMITS, runUsd: 1000, dayUsd: 300 });
          writeJson(path.join(dir, 'release.json'), { ...readJson(path.join(REL, 'release.json')), id: 'test2' });
          writeJson(path.join(p, '.harness/active.json'), { release: 'test2' });
        };
        const { r, stopped } = await go(t, { polls: [{ nodes }], final: detail('completed', [...nodes, gate]), answers: 1, onNamed: raise });
        assert.deepEqual(stopped, []);
        assert.equal(r.verdict, 'passed', r.problems.join('; '));
        assert.equal(r.stopped, null);
        const live = runsLog().filter((line) => line.run === RUN && line.limitsLive).at(-1);
        assert.deepEqual([live.limitsLive.runUsd, live.limitsLive.dayUsd], [1000, 300]);
      });

      // DH-2731: while the log stays unchanged the last answer stands, and the spend check still goes on with it.
      test('a run in the foreground asks Archon again only when its log has grown, and takes a raised cap meanwhile', async (t) => {
        useLimits({ runUsd: 1000, dayUsd: 60 });
        const transcript = path.join(root, 'logs', `${RUN}.jsonl`);
        writeFile(transcript, '{"type":"step"}\n');
        const questions = () => calls('get').filter((c) => c.includes('--verbose')).length;
        const raised = () => runsLog().some((line) => line.run === RUN && line.limitsLive?.dayUsd === 300);
        let ticks = 0;
        let timer;
        let asked;
        // DH-3205: hb's note on the run's owner says since when hb knows it, so a later look does not touch it.
        let noted;
        const metadata = { execution_owner: { host: os.hostname(), pid: process.pid } };
        const startedAt = Date.now();
        t.after(() => { clearInterval(timer); fs.rmSync(transcript, { force: true }); });
        // This timer runs in the poll's own event loop at the poll's own interval, so its ticks count the looks.
        const onNamed = () => {
          timer = setInterval(() => {
            if (++ticks === 20) {
              noted = noteOf(RUN);
              const dir = path.join(p, '.harness/releases/test3');
              writeJson(path.join(dir, LIMITS_FILE), { ...DEFAULT_LIMITS, runUsd: 1000, dayUsd: 300 });
              writeJson(path.join(dir, 'release.json'), { ...readJson(path.join(REL, 'release.json')), id: 'test3' });
              writeJson(path.join(p, '.harness/active.json'), { release: 'test3' });
            }
            if (ticks < 40 || !raised()) return;
            clearInterval(timer);
            asked = questions();
            put('go.on', true);
          }, 50);
        };
        // The run ends above the limit it was launched under, so it passes only when the raise was recorded in time.
        const { r, stopped } = await go(t, { polls: [{ nodes: [agent('first', 50, 10)], transcript_path: transcript, metadata }],
          final: detail('completed', [agent('first', 70, 10), gate]), until: 'go.on', onNamed });
        assert.ok(asked <= 6, `${asked} questions in ${ticks} looks at an unchanged log`);
        assert.deepEqual(stopped, []);
        assert.equal(r.verdict, 'passed', r.problems.join('; '));
        assert.ok(raised(), 'runs.jsonl holds the raised limit');
        assert.equal(noted?.pid, process.pid);
        assert.ok(Date.parse(noted.at) >= startedAt);
        assert.deepEqual(noteOf(RUN), noted, 'the note stays as it is, also after the end of the run');
        // A linked worktree has no run records of its own and reads the same note.
        playLaterProgram(t, new Date(Date.now() + 10_000));
        const from = process.cwd();
        process.chdir(runTree());
        try { assert.equal(ownerGone({ id: RUN, metadata }), true); } finally { process.chdir(from); }
      });

      test('a step stopped at its cap is reported from Archon\'s node error alone', async (t) => {
        const capped = agent('first', 0.03, 10, { state: 'failed', error: 'Claude Code stopped: exceeded cost cap of $0.02.' });
        put('final.json', detail('failed', [capped, { nodeId: 'gate', state: 'skipped' }]));
        t.mock.method(console, 'error', () => {});
        const r = await checkRun(p, RUN, 'test:me');
        assert.equal(r.verdict, 'blocked');
        assert.ok(r.problems.includes('spend limit: step first reached its $0.02 cap'), r.problems.join('; '));
      });

      test('a run on a missing or tampered release keeps its provenance problems and reads no limits from it', () => {
        const over = agent('first', 31, 10);
        const verify = (release, nodes) => {
          fresh();
          writeJson(path.join(ARTIFACTS, 'provenance.json'), { release });
          put('final.json', detail('completed', [...nodes, gate]));
          return verifyRun(p, RUN, 'w');
        };
        // Missing: the defaults would stop $31, but no limits are assumed for a release that is not there.
        let r = verify('gone-1.0.0', [over]);
        assert.ok(r.problems.some((x) => x.startsWith('release gone-1.0.0 named in provenance.json is not installed')), r.problems.join('; '));
        assert.deepEqual([r.verdict, r.stopped, r.limits, r.spend.usd], ['blocked', null, null, 31]);
        // Archon's own cap error still counts, because it does not depend on the release.
        r = verify('gone-1.0.0', [agent('first', 0.03, 10, { state: 'failed', error: 'exceeded cost cap of $0.02.' })]);
        assert.equal(r.stopped, 'step first reached its $0.02 cap');

        // Tampered: its limits file is unreadable and would stop anything; it is never read.
        const dir = path.join(p, '.harness/releases/tampered-1.0.0');
        writeJson(path.join(dir, 'release.json'), { id: 'tampered-1.0.0', content: 'not the hash', gates: { w: ['gate'] }, tools: {} });
        writeFile(path.join(dir, LIMITS_FILE), '{ "runUsd": 0.01, oops');
        r = verify('tampered-1.0.0', [agent('first', 1, 10)]);
        assert.ok(r.problems.some((x) => x.startsWith('release tampered-1.0.0 named in provenance.json does not match its content hash')), r.problems.join('; '));
        assert.deepEqual([r.verdict, r.stopped, r.limits], ['blocked', null, null]);
        fs.rmSync(dir, { recursive: true });
      });
    });

    // DH-1236: every run hb starts records its route at launch, so hb deliver and hb probe --run DeepSeek runs read as DeepSeek while they go.
    describe('the launch route', () => {
      test('a run of a DeepSeek workflow writes deepseek on its launch line, read as DeepSeek while it goes', async (t) => {
        useLimits(null, DEEPSEEK_WORKFLOW);
        let seen;
        const { r } = await go(t, { polls: [{ nodes: [] }], final: detail('completed', [gate]), answers: 1, onNamed: () => {
          const first = runsLog().find((line) => line.run === RUN);
          seen = { deepseek: first?.deepseek, mode: runModes(p).get(RUN) };
        } });
        assert.deepEqual(seen, { deepseek: true, mode: 'deepseek' });
        assert.equal(r.verdict, 'passed', r.problems.join('; '));
      });
    });

    // DH-1236: the launch line alone decides a run's route, so a re-check never re-prices a record made before the pricing.
    describe('the run record route', () => {
      test('verifyRun prices a run only when its launch line marks it DeepSeek; an unmarked record keeps the CLI figure', () => {
        const at = '2026-11-30T02:00:00.000Z';
        const deep = {
          ...detail('completed', [dsNode('plan', at, DS_SPLIT, 5), gate]),
          metadata: { total_tokens_in: 3_000_000, total_cache_read_tokens: 1_000_000, total_tokens_out: 1_000_000, total_cost_usd: 5 },
        };
        // Marked at launch: the record's cost is the table price, and the CLI figure stays as cliEstimateUsd.
        fresh();
        fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ run: RUN, deepseek: true })}\n`);
        provenance();
        put('final.json', deep);
        const marked = verifyRun(p, RUN, 'w');
        assert.deepEqual([marked.costUsd, marked.deepseek, marked.cliEstimateUsd, marked.spend.usd], [1.506, true, 5, 1.506]);
        assert.deepEqual(deepseekSpend(p).get(RUN), { usd: 1.506, tokens: 3_000_000 });
        // The same detail with no launch line: DeepSeek bindings alone do not re-price an older record.
        fresh();
        provenance();
        put('final.json', deep);
        const plain = verifyRun(p, RUN, 'w');
        assert.deepEqual([plain.costUsd, plain.deepseek, plain.cliEstimateUsd], [5, undefined, undefined]);
        assert.equal(plain.tokens.nodes[0].costUsd, 5);
        assert.equal(plain.tokens.total.costUsd, 5);
        assert.equal(plain.spend.usd, 5);
        assert.deepEqual(plain.spend.nodes.plan, { usd: 5, tokens: 3_000_000 });
        assert.equal(deepseekSpend(p).has(RUN), false);
        // spendStop carries the same option: the provider figure crosses runUsd where the table price does not.
        const limits = { ...DEFAULT_LIMITS, runUsd: 2, stepUsd: 2 };
        assert.equal(spendStop({ workflow: 'w', detail: deep, limits, final: true }), null);
        assert.equal(spendStop({ workflow: 'w', detail: deep, limits, final: true, priceDeepseek: false }), 'run limit $5.00 of $2.00 reached after step plan');
      });
    });

    // DH-1277: a resumed Claude step Archon reports incomplete takes its own use from its session transcript: its last
    // cost-state row minus its source's. The rows carry run deb9b57f's implement and fix-r1 numbers.
    describe('a resumed step read from its transcript', () => {
      const RESUMED_WORKFLOW = `name: w
provider: claude
model: test
effort: high
nodes:
  - id: gate # hb:gate
    bash: "true"
  - id: implement
    context: fresh
    prompt: do it
  - id: fix-r1
    context: { resume: implement }
    prompt: fix it
`;
      const IMPLEMENT = { 'deepseek-flash': { inputTokens: 316053, cacheReadInputTokens: 94734464, cacheCreationInputTokens: 0, outputTokens: 217677 } };
      const FIX = { 'deepseek-flash': { inputTokens: 807753, cacheReadInputTokens: 102602880, cacheCreationInputTokens: 0, outputTokens: 224755 } };
      const FIX_SPLIT = { input: 8360116, cacheRead: 7868416, output: 7078 };
      const INCOMPLETE = { tokens: { source: 'unavailable', reason: 'incomplete' }, costUsd: { source: 'unavailable', reason: 'incomplete' } };
      const costRow = (sessionId, modelUsage, totalCostUSD) => ({ type: 'cost-state', sessionId, totalCostUSD, modelUsage });
      const implNode = (model) => node('implement', 'agent', { usd: 0.5, tokens: 100, provider: 'claude', model, origin: 'fresh', sessionIds: ['s-impl'] });
      const fixNode = (model) => node('fix-r1', 'agent', { start: 5, provider: 'claude', model, origin: 'resumed', sessionIds: ['s-fix'], spend: INCOMPLETE });
      const write = (folder, id, lines) => fs.writeFileSync(path.join(folder, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      const claudeDir = path.join(root, 'claude-config');
      const claudeConfig = { dir: claudeDir, source: 'HB_CLAUDE_CONFIG_DIR' };
      const folder = transcriptFolder(wt, claudeDir);
      fs.mkdirSync(folder, { recursive: true });
      write(folder, 's-impl', [{ type: 'user', sessionId: 's-impl', message: { content: 'SECRET implement prompt' } }, costRow('s-impl', IMPLEMENT, 54.389422)]);
      write(folder, 's-fix', [costRow('s-impl', IMPLEMENT, 54.389422), { type: 'user', sessionId: 's-fix', message: { content: 'SECRET fix prompt' } }, costRow('s-fix', FIX, 60.95908)]);
      // The run's launch line names the Claude config folder the transcripts live under, and a DeepSeek run's route.
      const check = ({ deepseek = false } = {}) => {
        useLimits(null, RESUMED_WORKFLOW);
        fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ run: RUN, workflow: 'w', claudeConfig, ...(deepseek && { deepseek: true }) })}\n`);
        provenance();
        const model = deepseek ? 'deepseek-flash' : undefined;
        // The gate is a bash step: it uses no model and adds nothing unknown to the counted steps.
        put('final.json', { ...detail('completed', [implNode(model), fixNode(model), node('gate', 'exec')]), metadata: { total_tokens_unknown: true } });
        const r = hb(['run', '--check', RUN, '--as', 'test:me', '--project', p], p);
        assert.equal(r.status, 0, r.stderr);
        return { r, record: readJson(path.join(ARTIFACTS, 'run-record.json')) };
      };

      test('hb run --check records it with via transcript, counts it, and the step table names it (from transcript)', () => {
        const { r, record } = check();
        const entry = record.tokens.nodes.find((n) => n.node === 'fix-r1');
        assert.deepEqual(entry, { node: 'fix-r1', state: 'completed', use: 'reported', ...FIX_SPLIT, nonCached: 491700, costUsd: 6.569658, via: 'transcript', includedIn: null });
        assert.deepEqual(record.spend.nodes['fix-r1'], { usd: 6.569658, tokens: 8367194 });
        assert.deepEqual(record.spend.unmetered, []);
        assert.equal(record.spend.usd, 0.5 + 6.569658);
        assert.equal(record.tokens.total.steps.unknown, 0);
        assert.equal(record.tokens.total.input, 90 + 8360116);
        assert.equal(record.tokens.run.unknown, true);
        assert.equal(record.stepUsage['fix-r1'].inputTokens, 8360116);
        assert.equal(record.weighedTokens, 100 + weighedRunTokens({ nodes: [{ execution: { node: { kind: 'agent' }, spend: { tokens: { source: 'transcript', value: FIX_SPLIT } } } }] }));
        assert.ok(record.weighedTokens > 1_000_000);
        assert.match(r.stderr, /^fix-r1 \(from transcript\)\s+completed\s+8360116\s+7868416\s+491700\s+7078\s+\$6\.57$/m);
        assert.doesNotMatch(r.stderr, /unmetered steps:.*fix-r1/);
        // The record keeps no transcript text: the filled step's entries carry only numbers and where they came from.
        const extra = Object.entries(entry).filter(([k]) => !['node', 'state', 'use', 'includedIn'].includes(k));
        assert.ok(extra.every(([k, v]) => typeof v === 'number' || (k === 'via' && v === 'transcript')), JSON.stringify(entry));
        assert.ok(Object.values(record.spend.nodes['fix-r1']).every((v) => typeof v === 'number'));
        assert.doesNotMatch(JSON.stringify(record), /SECRET|prompt/);
      });

      test('a DeepSeek run charges it the table price of its split, keeps the transcript USD apart, and the day counts it', () => {
        const { record } = check({ deepseek: true });
        const priced = deepseekPrice(FIX_SPLIT, fixNode().startedAt);
        assert.deepEqual(record.spend.nodes['fix-r1'], { usd: priced, tokens: 8367194, cliEstimateUsd: 6.569658 });
        assert.equal(record.spend.tokens, 100 + 8367194);
        // The journal verdict line carries the record's spend, and the day reads a finished DeepSeek run from it.
        const verdict = runsLog().findLast((l) => l.run === RUN && l.verdict);
        assert.deepEqual([verdict.usd, verdict.tokens], [record.spend.usd, record.spend.tokens]);
        put('listing.json', { runs: [{ id: RUN, workflow_name: 'w', status: 'completed', started_at: new Date().toISOString(), metadata: { total_tokens_unknown: true } }] });
        const day = todaySpend(p);
        assert.deepEqual([day.usd, day.tokens, day.runs], [record.spend.usd, 100 + 8367194, 1]);
        assert.ok(day.usd >= priced);
      });

      test('checkSpend counts its DeepSeek price toward the run limit and names the step', () => {
        const priced = deepseekPrice(FIX_SPLIT, fixNode().startedAt);
        const limits = { ...DEFAULT_LIMITS, runUsd: priced, stepUsd: priced };
        useLimits({ runUsd: priced, stepUsd: priced }, RESUMED_WORKFLOW);
        const reason = checkSpend(p, {
          runId: RUN, workflow: 'w', limits, dayBefore: { usd: 0, tokens: 0 }, sessions: { implement: 'fresh', 'fix-r1': { resume: 'implement' } }, claudeConfig,
          detail: { nodes: [implNode('deepseek-flash'), fixNode('deepseek-flash')], working_path: wt },
        });
        assert.match(reason ?? '', /^run limit \$[\d.]+ of \$[\d.]+ reached after step fix-r1$/);
        assert.equal(runsLog().at(-1).stopped, reason);
      });
    });

    describe('the daily limit at start', () => {
      for (const [what, run] of [['dayUsd', today('a', 1000)], ['dayTokens', today('a', 0, 4000000000)]]) {
        test(`hb run refuses before any workflow run once today reaches ${what}`, () => {
          put('listing.json', { runs: [run, { ...today('old', 5000), started_at: new Date(Date.now() - 86400000 * 2).toISOString() }] });
          const r = hb(['run', 'w', 'x', '--no-worktree', '--project', p], p);
          assert.equal(r.status, 1, r.stderr);
          assert.equal(calls('run').length, 0);
          for (const s of [what === 'dayUsd' ? '$1000.00 of $1000.00' : '4000000000 of 4000000000 tokens', 'across 1 runs', 'after local midnight', 'limits.dayUsd or limits.dayTokens', 'hb build --bump patch and hb apply']) {
            assert.ok(r.stderr.includes(s), `${s}: ${r.stderr}`);
          }
        });
      }

      test('a scope-fallback listing counts nothing; the summary shows spend and unmetered steps; defaults without a limits file', () => {
        put('listing.json', { scopeFallback: true, runs: [today('other', 5000)] });
        put('final.json', detail('completed', [agent('plan', 0.5, 100), agent('quiet', null, null, { start: 5 }), gate]));
        const r = hb(['run', 'w', 'x', '--no-worktree', '--project', p], p);
        assert.equal(calls('run').length, 1);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(JSON.parse(r.stdout).run, RUN);
        provenance();
        const checked = hb(['run', '--check', RUN, '--as', 'test:me', '--project', p], p);
        assert.equal(checked.status, 0, checked.stderr);
        const summary = JSON.parse(checked.stdout);
        assert.deepEqual(summary.spend, { usd: 0.5, tokens: 100 });
        assert.equal(summary.stopped, null);
        assert.match(checked.stderr, /^unmetered steps: quiet$/m);
        assert.deepEqual(readJson(path.join(ARTIFACTS, 'run-record.json')).limits, DEFAULT_LIMITS);
      });
    });

    describe('doctor and receipts', () => {
      test('todaySpend splits charged USD from the list-price estimate; the doctor prints both, or why it is unavailable', (t) => {
        put('listing.json', { runs: [today('a', 1.25, 300), { id: 'b', started_at: new Date().toISOString(), metadata: {} }] });
        put('details.json', { b: { nodes: [agent('x', 0.75, 200)] } });
        // DH-1180: run b launched on a subscription, so its provider USD is an estimate, not a charge.
        fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ launch: 'L', run: 'b', billing: 'estimate' })}\n`);
        useLimits({ dayUsd: 50 });
        const spend = todaySpend(p);
        assert.deepEqual(spend, { usd: 2, chargedUsd: 1.25, estimateUsd: 0.75, tokens: 500, runs: 2, dayUsd: 50, dayTokens: 4000000000 });
        const out = [];
        t.mock.method(console, 'log', (m) => out.push(String(m)));
        const report = { project: p, active: 'test', previous: null, backlog: { state: 'not installed' }, claimReleases: { state: 'unavailable', reason: 'backlog unavailable', guidance: '', claims: [] }, components: [], warnings: [], drift: [] };
        printDoctor({ ...report, spend });
        printDoctor({ ...report, spend: { unavailable: 'Archon is not installed; run: hb tools' } });
        t.mock.restoreAll();
        assert.ok(out.includes('spend today $1.25 charged, $0.75 estimate of $50.00, 500 of 4000000000 tokens, 2 runs'), out.join('\n'));
        assert.ok(out.includes('spend unavailable: Archon is not installed; run: hb tools'));
      });

      test('a hornbook-task run receipt carries spend and stopped', () => {
        const record = { workflow: 'hornbook-task', run: RUN, verdict: 'blocked', nodes: {}, provenance: { task: 'Backlog task DH-1 x', release: 'r', baseline: 'b' }, spend: { usd: 1.5, tokens: 20, nodes: {}, unmetered: [] }, stopped: 'run limit $1.50 of $1.00 reached after step plan' };
        const { batch } = buildBatch(record, { actor: 'claude:x', artifacts: ARTIFACTS, status: { claim: null, batchBaseline: 'b' }, head: 'h', tree: 't' });
        const run = batch.receipts.find((r) => r.type === 'run');
        assert.deepEqual([run.spend, run.stopped], [{ usd: 1.5, tokens: 20 }, record.stopped]);
      });
    });

    // --- a limit change through build and apply ---

    // hb apply is buildRelease then install; both run in this process.
    test('a changed limit needs a new release; the daily refusal follows the active release', async (t) => {
      const dir = tiny({ tool: true });
      spawnSync('git', ['init', '-q', '-b', 'main', dir], { windowsHide: true });
      const apply = async () => install(dir, (await buildRelease(dir)).dir);
      await apply();
      assert.deepEqual(readJson(path.join(dir, '.archon/workflows/hornbook/.shared/limits.json')), { ...DEFAULT_LIMITS, stepCaps: { w: {} } });
      const active = fs.readFileSync(statePath(dir, 'active.json'), 'utf8');
      // The release pins the repository's Archon and binds claude, so its engine home holds that receipt (DH-2156).
      const receipt = preparedProviderReceipt(repoArchon.version);
      const installed = path.join(engineHome(repoArchon.version), 'plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
      fs.mkdirSync(path.dirname(installed), { recursive: true });
      fs.copyFileSync(receipt, installed);

      put('listing.json', { runs: [today('a', 1500)] });
      put('final.json', detail('completed', [gate]));
      t.mock.method(console, 'error', () => {});
      t.mock.method(console, 'log', () => {});
      const run = () => runWorkflow(dir, 'w', 'x', { noWorktree: true, signals: new EventEmitter(), queryTimeout: 30000 });
      await assert.rejects(run(), /daily limit reached: today's spend for this project is \$1500\.00 of \$1000\.00/);
      assert.equal(calls('run').length, 0);

      setLimits(dir, { dayUsd: 2000 });
      await assert.rejects(apply(), /already exists with different content; bump the version/);
      assert.equal(fs.readFileSync(statePath(dir, 'active.json'), 'utf8'), active);
      await buildRelease(dir, { bump: 'patch' });
      await apply();
      assert.equal(readJson(statePath(dir, 'active.json')).release, 'spend-1.0.1');
      assert.equal(readJson(statePath(dir, 'releases/spend-1.0.1', LIMITS_FILE)).dayUsd, 2000);
      await run();
      assert.equal(calls('run').length, 1);
    });

    test('the doctor reports spend as unavailable when Archon is not installed, and its exit code is unchanged', () => {
      const missing = path.join(root, 'no-archon');
      fs.cpSync(p, missing, { recursive: true });
      writeRelease(path.join(missing, '.harness/releases/test'), {}, { gates: {}, components: {}, tools: { archon: { version: 'gone', bin: { [plat]: NODE } } } });
      const cli = hb(['doctor', '--all', '--project', missing], missing);
      assert.match(cli.stdout, /^spend unavailable: Archon is not installed; run: hb tools$/m);
      assert.equal(cli.status, 0, cli.stderr);
    });
  });
});
