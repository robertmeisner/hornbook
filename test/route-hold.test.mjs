// Provider-route holds: the recorded failures, the Archon quota wait and the stored credits hold that keep a launch
// from starting into a provider that has just said it has no allowance left.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { runWorkflow } from '../src/run-start.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { CLAUDE_CHARGE_VARS } from '../src/limits.mjs';
import { statePath } from '../src/names.mjs';
import { projectIo } from '../src/pump.mjs';
import { CREDITS_WORDINGS, HOLD_MS, clearHold, holdLine, holdRefusal, holdsForWorkflow, recordedQuotaDomain, recordHolds, routeHolds } from '../src/route-hold.mjs';
import { RUN as HELP_RUN, node as retroNode, stage, useArchon } from './run-retrospective-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { sealRelease } from './release-fixture.mjs';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const ROUTE = 'claude/claude-sonnet-5-5';
const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');

// A project with only its state folder: enough for the recorded failures, the stored holds and the clear command.
function stateProject() {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'state-'));
  fs.mkdirSync(statePath(project), { recursive: true });
  return project;
}

// One blocked run as `hb run --check` records it: its journal row and the run record it links.
function blockedRun(project, { id = 'run-1', at, errors, bindings, quotaDomain }) {
  const artifacts = path.join(project, 'artifacts', 'runs', id);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({
    run: id, verdict: 'blocked', completedAt: at, nodeErrors: errors, bindings, quotaDomain,
  }));
  const journal = statePath(project, 'runs.jsonl');
  fs.appendFileSync(journal, `${JSON.stringify({ run: id, workflow: 'hornbook-task', verdict: 'blocked', at, artifacts, quotaDomain })}\n`);
}

const claudeBinding = { provider: 'claude', requestedModel: 'claude-sonnet-5-5' };
const claudeNode = { nodeId: 'review', execution: { binding: { provider: 'claude', model: { requested: 'claude-sonnet-5-5' } } } };
const claudeSteps = [{ provider: 'claude', model: 'claude-sonnet-5-5' }];

function launchBilling(project, run, billing, quotaDomain) {
  fs.appendFileSync(statePath(project, 'runs.jsonl'), `${JSON.stringify({ launch: `launch-${run}`, run, workflow: 'demo', billing, quotaDomain })}\n`);
}

function quotaRows(id = 'paused-run') {
  return [{ id, status: 'paused', started_at: '2000-01-01T00:00:00Z',
    metadata: { wait: { kind: 'quota', nodeId: 'review', resumeAt: '2099-01-02T00:00:00.000Z' } } }];
}

test('only two proved different billing domains can ignore a hold on the same Claude model', () => {
  const project = stateProject();
  const runs = quotaRows();
  const readDetail = () => ({ id: 'paused-run', nodes: [claudeNode] });
  const held = (domain, read = readDetail, steps = claudeSteps) => holdsForWorkflow(project, 'demo', { now: NOW, steps, runs, readDetail: read, domain });
  // A later accounting row which did not come from launch cannot turn unknown provenance into a known domain.
  fs.writeFileSync(statePath(project, 'runs.jsonl'), JSON.stringify({ run: 'paused-run', billing: 'charged', verdict: 'paused' }) + '\n');
  assert.equal(held('subscription').length, 1);
  launchBilling(project, 'paused-run', 'charged');
  assert.equal(held('subscription', () => ({ id: 'paused-run', nodes: [claudeNode, {
    nodeId: 'unbound', state: 'pending', execution: { node: { kind: 'agent' } },
  }] })).length, 1, 'a pending AI step without a verified provider does not prove a separate billing domain');
  fs.writeFileSync(statePath(project, 'runs.jsonl'), '');
  launchBilling(project, 'paused-run', 'charged', 'charged');
  assert.equal(held('charged')[0]?.domain, 'charged');
  assert.equal(held('subscription').length, 0);
  assert.equal(held(null).length, 1);
  assert.equal(held('subscription', () => ({ id: 'paused-run', nodes: [claudeNode, { nodeId: 'other', execution: { binding: { provider: 'pi' } } }] })).length, 1);
  assert.equal(held('subscription', readDetail, [...claudeSteps, { provider: 'pi', model: 'other' }]).length, 1);
});

test('journal and stored holds do not mask a hold that applies to the launch', () => {
  const project = stateProject();
  const held = (domain) => holdsForWorkflow(project, 'demo', { now: NOW, steps: claudeSteps, domain });
  launchBilling(project, 'api-run', 'charged', 'charged');
  const nodes = [{ ...claudeNode, state: 'failed', error: 'Credit balance is too low' }];
  recordHolds(project, { run: 'api-run', at: iso(NOW - 2000), nodes, billing: 'charged' });
  assert.equal(held('charged')[0]?.source, 'stored');
  assert.equal(held('subscription').length, 0);
  launchBilling(project, 'subscription-run', 'estimate', 'subscription');
  blockedRun(project, { id: 'subscription-run', at: iso(NOW - 1000),
    errors: { review: 'usage limit reached' }, bindings: { review: claudeBinding }, quotaDomain: 'subscription' });
  assert.equal(held('subscription')[0]?.source, 'journal');
  assert.equal(held('subscription')[0]?.domain, 'subscription');
  recordHolds(project, { run: 'subscription-run', at: iso(NOW), nodes, billing: 'estimate' });
  const widened = held('charged')[0];
  assert.equal(widened?.source, 'stored');
  assert.equal(widened.domain ?? null, null);
  assert.equal(held('subscription')[0]?.source, 'stored');
  assert.equal(clearHold(project, ROUTE), true);
  assert.equal(held('charged').length, 0);
  assert.equal(held('subscription')[0]?.source, 'journal');
});

test('a legacy journal failure with only the executed Claude binding stays unknown', () => {
  const project = stateProject();
  launchBilling(project, 'mixed-run', 'charged');
  // Only the failing Claude step ran before the planned non-Claude step could produce a binding.
  blockedRun(project, { id: 'mixed-run', at: iso(NOW - 1000),
    errors: { review: 'HTTP 429' }, bindings: { review: claudeBinding } });
  const [hold] = holdsForWorkflow(project, 'demo', { now: NOW, steps: claudeSteps, domain: 'subscription' });
  assert.equal(hold?.source, 'journal');
  assert.equal(hold.domain ?? null, null);
});

test('a usage limit with a named reset holds its route until that time', () => {
  const project = stateProject();
  blockedRun(project, {
    at: iso(NOW - 60000),
    errors: { implement: 'provider usage limit reached; the limit resets at 2026-12-01T00:00:00Z' },
    bindings: { implement: claudeBinding },
  });
  const holds = routeHolds(project, { now: NOW });
  assert.equal(holds.length, 1);
  assert.equal(holds[0].route, ROUTE);
  assert.equal(holds[0].until, '2026-12-01T00:00:00.000Z');
  // A reset later than the five-minute window is kept in the state folder by the check that recorded it, so the hold is
  // still read six minutes after the failure, once the journal row has left the window.
  recordHolds(project, { run: 'run-1', at: iso(NOW - 60000), nodes: [{ state: 'failed',
    error: 'provider usage limit reached; the limit resets at 2026-12-01T00:00:00Z',
    execution: { binding: { provider: 'claude', model: { requested: 'claude-sonnet-5-5' } } } }] });
  assert.deepEqual(routeHolds(project, { now: NOW + 6 * 60000 }).map((h) => h.route), [ROUTE]);
  assert.equal(routeHolds(project, { now: NOW + 6 * 60000 })[0].until, '2026-12-01T00:00:00.000Z');
  // A reset the text names earlier than the window does not shorten the five-minute hold.
  recordHolds(project, { run: 'run-2', at: iso(NOW), nodes: [{ state: 'failed',
    error: 'usage limit reached; it resets at 2026-11-29T12:00:30Z',
    execution: { binding: { provider: 'codex', model: { requested: 'gpt-6.2-sol' } } } }] });
  assert.equal(JSON.parse(fs.readFileSync(statePath(project, 'route-holds.json'), 'utf8'))['codex/gpt-6.2-sol'], undefined);
});

test('a 429 and a usage limit with no reset hold five minutes from the recorded time', () => {
  const project = stateProject();
  blockedRun(project, { id: 'run-429', at: iso(NOW - 2 * 60000),
    errors: { implement: 'Gemini API error: 429 Too Many Requests' }, bindings: { implement: claudeBinding } });
  blockedRun(project, { id: 'run-limit', at: iso(NOW - 60000),
    errors: { review: "you've hit your usage limit; try again later" },
    bindings: { review: { provider: 'codex', requestedModel: 'gpt-6.2-sol' } } });
  const holds = new Map(routeHolds(project, { now: NOW }).map((h) => [h.route, h]));
  assert.equal(holds.size, 2);
  assert.equal(holds.get(ROUTE).until, iso(NOW - 2 * 60000 + HOLD_MS));
  assert.equal(holds.get('codex/gpt-6.2-sol').until, iso(NOW - 60000 + HOLD_MS));
  // The window from each failure still holds until it ends.
  assert.deepEqual(routeHolds(project, { now: NOW + 2 * 60000 }).map((h) => h.route).sort(), [ROUTE, 'codex/gpt-6.2-sol'].sort());
  // A bare number that is not a status holds nothing.
  const other = stateProject();
  blockedRun(other, { at: iso(NOW - 1000), errors: { implement: 'spent 1429 tokens' }, bindings: { implement: claudeBinding } });
  assert.deepEqual(routeHolds(other, { now: NOW }), []);
});

test('the provider-limit texts this project recorded hold their routes', () => {
  const project = stateProject();
  const at = iso(NOW - 60000);
  // Exact nodeErrors from this project's run records.
  const claude = "Node 'grill-structure-r1' failed: the provider's usage or credit limit is used up until 2026-11-30T21:00:00.000Z: You've hit your weekly limit · resets Nov 30, 10pm (Europe/Warsaw)";
  const gemini = "Loop iteration 1 failed: Loop 'implement' iteration 1 failed: provider reported unknown: {\"error\":{\"message\":\"{\\n \\\"error\\\": {\\n \\\"code\\\": 429,\\n \\\"message\\\": \\\"You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.";
  const codex = "Node 'synthesize-r2' failed: the provider's usage or credit limit is used up. Resume the run once it reopens: You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 1st, 2026 12:22 AM.";
  blockedRun(project, { id: 'claude-limit', at, errors: { 'grill-structure-r1': claude },
    bindings: { 'grill-structure-r1': { provider: 'claude', requestedModel: 'claude-opus-5-5' } } });
  blockedRun(project, { id: 'gemini-429', at, errors: { implement: gemini },
    bindings: { implement: { provider: 'pi', requestedModel: 'google/gemini-4-neon' } } });
  blockedRun(project, { id: 'codex-limit', at, errors: { 'synthesize-r2': codex },
    bindings: { 'synthesize-r2': { provider: 'codex', requestedModel: 'gpt-6.2-sol' } } });
  const holds = new Map(routeHolds(project, { now: NOW }).map((h) => [h.route, h]));
  assert.equal(holds.get('claude/claude-opus-5-5')?.until, '2026-11-30T21:00:00.000Z');
  // A 429 with no named reset holds the five-minute window.
  assert.equal(holds.get('pi/google/gemini-4-neon')?.until, iso(NOW - 60000 + HOLD_MS));
  // The reset a Codex limit names without a zone is read as UTC.
  assert.equal(holds.get('codex/gpt-6.2-sol')?.until, '2026-12-01T00:22:00.000Z');
});

test('a workflow whose steps are only on codex/gpt-6.2-sol is not held', () => {
  const project = stateProject();
  blockedRun(project, { at: iso(NOW - 60000), errors: { implement: 'usage limit reached' }, bindings: { implement: claudeBinding } });
  assert.deepEqual(holdsForWorkflow(project, 'demo', { steps: [{ provider: 'codex', model: 'gpt-6.2-sol' }], now: NOW }), []);
  assert.deepEqual(holdsForWorkflow(project, 'demo', { steps: [{ provider: 'claude', model: 'claude-sonnet-5-5' }], now: NOW }).map((h) => h.route), [ROUTE]);
});

test('each credits wording is stored in the project state folder and a later read still finds it', () => {
  for (const [i, wording] of CREDITS_WORDINGS.entries()) {
    const project = stateProject();
    const changed = recordHolds(project, {
      run: `credits-${i}`, at: iso(NOW),
      nodes: [{ state: 'failed', error: `provider failed: ${wording} (fixture-secret)`, execution: { binding: { provider: 'claude', model: { requested: 'claude-sonnet-5-5' } } } }],
    });
    assert.equal(changed, true, wording);
    const stored = JSON.parse(fs.readFileSync(statePath(project, 'route-holds.json'), 'utf8'))[ROUTE];
    assert.equal(stored.route, ROUTE);
    assert.equal(stored.run, `credits-${i}`);
    assert.equal(stored.until, null);
    assert.equal(stored.error, wording, 'retain the recognized diagnosis without copying the provider error');
    const later = routeHolds(project, { now: NOW + 30 * 86400000 });
    assert.deepEqual(later.map((h) => h.route), [ROUTE], wording);
    assert.equal(later[0].credits, true);
    // The admission check refuses the route the hold names.
    const held = holdsForWorkflow(project, 'demo', { steps: [{ provider: 'claude', model: 'claude-sonnet-5-5' }], now: NOW + 30 * 86400000 });
    assert.deepEqual(held.map((h) => h.route), [ROUTE], wording);
  }
});

test('OpenAI\'s recorded out-of-credits failure holds its pi route until the clear command', () => {
  const project = stateProject();
  // Archon's node_failed text from the pi-openai grooms of 2026-12-19 (DH-2417).
  const error = 'provider reported unknown: You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.';
  const route = 'pi/openai/gpt-6.2-sol';
  assert.equal(recordHolds(project, { run: 'openai-credits', at: iso(NOW),
    nodes: [{ state: 'failed', error, execution: { binding: { provider: 'pi', model: { requested: 'openai/gpt-6.2-sol' } } } }] }), true);
  const [hold] = routeHolds(project, { now: NOW + 30 * 86400000 });
  assert.equal(hold?.route, route);
  assert.equal(hold.credits, true);
  assert.equal(hold.until, null);
  assert.match(holdLine(hold, 'claude:dh-coordinator'), /clear it with hb run --clear-route-hold pi\/openai\/gpt-6\.2-sol --as claude:dh-coordinator/);
});

test("OpenAI's insufficient_quota answer is stored as a credits hold with no clear time, not a five-minute limit", () => {
  const project = stateProject();
  // OpenAI's error body for an empty or capped account (DH-2421): its message alone reads like a usage limit.
  const error = 'provider reported unknown: {"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","code":"insufficient_quota"}}';
  const route = 'pi/openai/gpt-6.2-sol';
  recordHolds(project, { run: 'openai-quota', at: iso(NOW),
    nodes: [{ state: 'failed', error, execution: { binding: { provider: 'pi', model: { requested: 'openai/gpt-6.2-sol' } } } }] });
  const file = statePath(project, 'route-holds.json');
  const stored = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8'))[route] : undefined;
  assert.equal(stored?.until, null, 'stored as a credits hold until cleared');
  assert.equal(stored.error, 'insufficient_quota');
  const [hold] = routeHolds(project, { now: NOW + 30 * 86400000 });
  assert.equal(hold?.credits, true);
});

test('clearing a credits hold admits the route while the blocked run is still in the journal', () => {
  const project = stateProject();
  const at = iso(NOW - 60000);
  // A real check writes both: the stored credits hold and the blocked journal row (src/run-verify.mjs, src/verdict-recording.mjs).
  recordHolds(project, { run: 'credits-run', at, nodes: [{ state: 'failed', error: 'Credit balance is too low',
    execution: { binding: { provider: 'claude', model: { requested: 'claude-sonnet-5-5' } } } }] });
  blockedRun(project, { id: 'credits-run', at, errors: { review: 'Credit balance is too low' }, bindings: { review: claudeBinding } });
  assert.deepEqual(routeHolds(project, { now: NOW }).map((h) => h.route), [ROUTE]);
  // The command removes the stored hold, and the journal row still inside its five-minute window must not keep the route
  // held: a credits failure clears only with the command.
  assert.equal(clearHold(project, ROUTE), true);
  assert.deepEqual(routeHolds(project, { now: NOW }), []);
  assert.deepEqual(holdsForWorkflow(project, 'demo', { steps: [{ provider: 'claude', model: 'claude-sonnet-5-5' }], now: NOW }), []);
});

test('re-checking an old credits-blocked run does not re-add a hold the coordinator cleared', () => {
  const creditsNode = { ...retroNode('review', 'failed', 1000, 0), error: 'Insufficient Balance',
    execution: { node: { kind: 'agent' }, binding: { provider: 'claude', model: { requested: 'claude-sonnet-5-5' } } } };
  const s = stage({ status: 'failed', implementState: 'failed', gate: 'failed', seed: false, extraNodes: [creditsNode] });
  const restore = useArchon(s.detail);
  try {
    verifyRun(s.p, HELP_RUN, 'hornbook-task');
    assert.deepEqual(routeHolds(s.p, { now: NOW }).map((h) => h.route), [ROUTE]);
    assert.equal(clearHold(s.p, ROUTE), true);
    // A later check of the same old run records the run again; it must not re-add the cleared credits hold.
    verifyRun(s.p, HELP_RUN, 'hornbook-task');
    assert.deepEqual(routeHolds(s.p, { now: NOW }), []);
    assert.equal(JSON.parse(fs.readFileSync(statePath(s.p, 'route-holds.json'), 'utf8'))[ROUTE], undefined);
  } finally { restore(); }
});

// A stand-in Archon: a linked node binary under tools/archon/, with a --require shim that answers the run list and a run
// detail from files this test writes, and records every invocation.
const platform = `${process.platform}-${process.arch}`;
const archonRoot = fs.mkdtempSync(path.join(TEST_TMP, 'route-hold-archon-'));
const home = path.join(archonRoot, 'home');
const STATE = path.join(archonRoot, 'state');
const standIn = path.join(home, `.dev-harness/tools/archon/test/${path.basename(process.execPath)}`);
fs.mkdirSync(path.dirname(standIn), { recursive: true });
fs.mkdirSync(STATE);
placeStandIn(standIn);
const shim = path.join(archonRoot, 'shim.cjs');
fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  // process.argv is [node, "workflow", <subcommand>, ...]: the binary's first argument is the workflow command.
  const fs = require('fs'), path = require('path');
  const f = (n) => path.join(${JSON.stringify(STATE)}, n);
  const out = (o) => fs.writeSync(1, JSON.stringify(o));
  const [sub, id] = process.argv.slice(2);
  fs.appendFileSync(f('argv.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n');
  if (sub === 'status') out({ runs: [] });
  else if (sub === 'runs') out(JSON.parse(fs.readFileSync(f('runs.json'), 'utf8')));
  else if (sub === 'get') out(JSON.parse(fs.readFileSync(f('details.json'), 'utf8'))[id]);
  process.exit(0);
}`);
after(() => removeFolder(archonRoot));

function setLog(project) {
  fs.writeFileSync(path.join(STATE, 'runs.json'), JSON.stringify({ runs: [], total: 0 }));
  fs.writeFileSync(path.join(STATE, 'details.json'), JSON.stringify({}));
  fs.rmSync(path.join(STATE, 'argv.jsonl'), { force: true });
}

// Runs fn with the stand-in Archon in place.
async function standInArchon(fn) {
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = home;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  try { return await fn(); }
  finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

// A project with an active release whose pinned Archon is the stand-in, and an installed workflow on one route.
function archonProject(name, provider, model) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'launch-'));
  const state = statePath(project);
  fs.mkdirSync(path.join(state, 'releases', 'rel-B'), { recursive: true });
  fs.writeFileSync(path.join(state, 'active.json'), JSON.stringify({ release: 'rel-B', history: [] }));
  fs.writeFileSync(path.join(state, 'releases', 'rel-B', 'release.json'), JSON.stringify({
    id: 'rel-B', archon: { provider, model, effort: 'high' },
    tools: { archon: { version: 'test', bin: { [platform]: path.basename(process.execPath) } } },
  }));
  sealRelease(path.join(state, 'releases', 'rel-B'));
  const dir = path.join(project, '.archon/workflows/hornbook', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.yaml`), `name: ${name}\nprovider: ${provider}\nmodel: ${model}\nnodes:\n  - id: implement\n    prompt: do it\n`);
  setLog(project);
  return project;
}

const runArgv = () => (fs.existsSync(path.join(STATE, 'argv.jsonl'))
  ? fs.readFileSync(path.join(STATE, 'argv.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const options = { noWorktree: true, actor: 'claude:tester' };

test('build preparation and the pump distinguish an explicit Claude subscription from an API hold', async () => {
  const project = archonProject('demo', 'claude', 'claude-sonnet-5-5');
  const folder = fs.mkdtempSync(path.join(archonRoot, 'subscription-'));
  const key = 'fixture-money-key-do-not-output';
  fs.writeFileSync(path.join(STATE, 'runs.json'), JSON.stringify({ runs: quotaRows(), total: 1 }));
  fs.writeFileSync(path.join(STATE, 'details.json'), JSON.stringify({ 'paused-run': {
    id: 'paused-run', nodes: [{ ...claudeNode, state: 'running' }],
  } }));
  launchBilling(project, 'paused-run', 'charged', 'charged');
  const authVars = [...CLAUDE_CHARGE_VARS, 'HB_CLAUDE_CONFIG_DIR', 'CLAUDE_CONFIG_DIR'];
  const saved = new Map(authVars.map((k) => [k, process.env[k]]));
  for (const k of authVars) delete process.env[k];
  process.env.ANTHROPIC_API_KEY = key;
  try {
    await standInArchon(async () => {
      await assert.rejects(async () => prepareRun(project, 'demo', '', options), (e) => {
        assert.match(e.message, /claude\/claude-sonnet-5-5/);
        assert.match(e.message, /paused-run/);
        assert.match(e.message, /2099-01-02T00:00:00.000Z/);
        assert.match(e.message, /charged/);
        assert.ok(!e.message.includes(key));
        return true;
      });
      assert.equal(projectIo(project, options.actor).holds('demo')[0]?.domain, 'charged');
      // The ambient API key is still set. The actual work-folder route must strip it for both entry points.
      process.env.HB_CLAUDE_CONFIG_DIR = folder;
      assert.deepEqual((await prepareRun(project, 'demo', '', options)).where, ['--no-worktree']);
      assert.deepEqual(projectIo(project, options.actor).holds('demo'), []);
      process.env.HB_CLAUDE_CONFIG_DIR = path.join(folder, 'missing');
      assert.equal(projectIo(project, options.actor).holds('demo')[0]?.domain, 'charged',
        'if route preparation cannot establish the launch domain, the pump stays conservative');
      delete process.env.HB_CLAUDE_CONFIG_DIR;
      delete process.env.ANTHROPIC_API_KEY;
      const releaseFile = path.join(statePath(project), 'releases', 'rel-B', 'release.json');
      const release = JSON.parse(fs.readFileSync(releaseFile, 'utf8'));
      release.archon.provider = 'codex';
      fs.writeFileSync(releaseFile, JSON.stringify(release));
      sealRelease(path.dirname(releaseFile));
      const prepared = await prepareRun(project, 'demo', '', options);
      assert.deepEqual(prepared.where, ['--no-worktree']);
      assert.equal(prepared.billing, 'charged', 'existing accounting is unchanged');
      assert.equal(prepared.quotaDomain, 'subscription', 'the host carries proof from the effective Claude route');
      assert.deepEqual(projectIo(project, options.actor).holds('demo'), [],
        'the rendered Claude workflow, not the Codex default for the release, determines the domain');
      const id = 'subscription-run';
      launchBilling(project, id, prepared.billing, prepared.quotaDomain);
      const detail = { id, nodes: [{ ...claudeNode, state: 'failed', error: 'HTTP 429' }] };
      const quotaDomain = recordedQuotaDomain(project, id, detail);
      assert.equal(quotaDomain, 'subscription', 'the original launch domain wins over generic accounting');
      blockedRun(project, { id, at: iso(NOW), errors: { review: 'HTTP 429' },
        bindings: { review: claudeBinding }, quotaDomain });
      assert.equal(holdsForWorkflow(project, 'demo', { now: NOW, steps: claudeSteps, domain: 'subscription' })[0]?.run, id,
        'the subscription cannot skip its own provider hold');
      recordHolds(project, { run: 'paused-run', at: iso(NOW), billing: 'charged',
        nodes: [{ ...claudeNode, state: 'failed', error: 'Credit balance is too low' }] });
      for (const file of ['runs.jsonl', 'route-holds.json']) {
        const content = fs.readFileSync(statePath(project, file), 'utf8');
        assert.ok(!content.includes(key) && !content.includes(folder));
      }
      assert.ok(!runArgv().some((args) => ['run', 'cancel', 'resume'].includes(args[0])));
    });
  } finally {
    for (const [k, value] of saved) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
  }
});

test('a paused quota wait with a future resumeAt holds a launch on its waiting node route and names resumeAt', async () => {
  const project = archonProject('demo', 'claude', 'claude-sonnet-5-5');
  fs.writeFileSync(path.join(STATE, 'runs.json'), JSON.stringify({ runs: [{
    id: 'paused-run', workflow_name: 'hornbook-groom', status: 'paused', started_at: '2000-01-01T00:00:00Z',
    metadata: { wait: { kind: 'quota', nodeId: 'review', resumeAt: '2099-01-02T00:00:00.000Z', waitingSince: '2026-11-29T11:00:00Z' } },
  }], total: 1 }));
  fs.writeFileSync(path.join(STATE, 'details.json'), JSON.stringify({ 'paused-run': {
    id: 'paused-run', nodes: [{ nodeId: 'review', state: 'running', execution: { binding: { provider: 'claude', model: { requested: 'claude-sonnet-5-5' } } } }],
  } }));
  await assert.rejects(standInArchon(() => runWorkflow(project, 'demo', '', options)), (e) => {
    assert.match(e.message, /nothing launched: claude\/claude-sonnet-5-5/);
    assert.match(e.message, /quota wait/);
    assert.match(e.message, /2099-01-02T00:00:00.000Z/);
    return true;
  });
  assert.equal(runArgv().some((args) => args[0] === 'run'), false);
});

test('a past resumeAt holds nothing and a run with no step on the held route returns its prepared launch', async () => {
  const project = archonProject('demo', 'claude', 'claude-sonnet-5-5');
  fs.writeFileSync(path.join(STATE, 'runs.json'), JSON.stringify({ runs: [{
    id: 'paused-run', workflow_name: 'hornbook-groom', status: 'paused', started_at: '2000-01-01T00:00:00Z',
    metadata: { wait: { kind: 'quota', nodeId: 'review', resumeAt: '2000-01-01T00:00:00.000Z' } },
  }], total: 1 }));
  fs.writeFileSync(path.join(STATE, 'details.json'), JSON.stringify({ 'paused-run': {
    id: 'paused-run', nodes: [{ nodeId: 'review', execution: { binding: { provider: 'claude', model: { requested: 'claude-sonnet-5-5' } } } }],
  } }));
  const prep = await standInArchon(() => prepareRun(project, 'demo', '', options));
  assert.deepEqual(prep.where, ['--no-worktree']);

  // A credits hold on the claude route does not hold a codex-only workflow.
  fs.writeFileSync(path.join(statePath(project), 'route-holds.json'), JSON.stringify({ [ROUTE]: {
    route: ROUTE, run: 'old', at: iso(NOW), until: null, error: 'Credit balance is too low',
  } }));
  const other = archonProject('codex-demo', 'codex', 'gpt-6.2-sol');
  fs.writeFileSync(path.join(statePath(other), 'route-holds.json'), JSON.stringify({ [ROUTE]: {
    route: ROUTE, run: 'old', at: iso(NOW), until: null, error: 'Credit balance is too low',
  } }));
  const free = await standInArchon(() => prepareRun(other, 'codex-demo', '', options));
  assert.deepEqual(free.where, ['--no-worktree']);
});

// The clear command as a person runs it: in the folder whose start was refused.
const runCommand = (project, command) => spawnSync(process.execPath, [CLI, ...command.split(' ').slice(1)],
  { cwd: project, encoding: 'utf8', windowsHide: true });
const refusalOf = (project) => standInArchon(() => prepareRun(project, 'demo', '', options)).then(() => assert.fail('the launch was not refused'), (e) => e.message);
const pumpLineOf = async (project) => holdLine((await standInArchon(() => projectIo(project, options.actor).holds('demo')))[0], options.actor);

test('a kept usage-limit hold names the early-reset command, and that command admits the launch', async () => {
  const project = archonProject('demo', 'claude', 'claude-sonnet-5-5');
  recordHolds(project, { run: 'limited-run', at: iso(NOW),
    nodes: [{ ...claudeNode, state: 'failed', error: 'You have hit your usage limit, resets 2099-01-02T00:00:00Z' }] });
  const early = /until 2099-01-02T00:00:00\.000Z; .*run limited-run; if the provider lifted the limit early, first go on with the runs it paused or give them up, then clear the hold with (hb run --clear-route-hold \S+ --as \S+)$/;
  const refusal = await refusalOf(project);
  assert.match(refusal, /^nothing launched: claude\/claude-sonnet-5-5/);
  assert.match(refusal, early);
  const line = await pumpLineOf(project);
  assert.match(line, /^holding claude\/claude-sonnet-5-5/);
  assert.match(line, early);
  const command = refusal.match(early)[1];
  assert.equal(command, `hb run --clear-route-hold ${ROUTE} --as claude:tester`);
  assert.equal(line.match(early)[1], command);
  const cleared = runCommand(project, command);
  assert.equal(cleared.status, 0, cleared.stderr);
  assert.equal(cleared.stdout.trim(), `cleared ${ROUTE}`);
  const prep = await standInArchon(() => prepareRun(project, 'demo', '', options));
  assert.deepEqual(prep.where, ['--no-worktree']);
});

test('a hold the command cannot end names its run and no clear command, and the command says what can still hold', async () => {
  const project = archonProject('demo', 'claude', 'claude-sonnet-5-5');
  fs.writeFileSync(path.join(STATE, 'runs.json'), JSON.stringify({ runs: quotaRows(), total: 1 }));
  fs.writeFileSync(path.join(STATE, 'details.json'), JSON.stringify({ 'paused-run': { id: 'paused-run', nodes: [claudeNode] } }));
  const failed = stateProject();
  blockedRun(failed, { id: 'fresh-run', at: iso(NOW - 1000), errors: { review: 'HTTP 429' }, bindings: { review: claudeBinding } });
  const [fresh] = holdsForWorkflow(failed, 'demo', { now: NOW, steps: claudeSteps });
  for (const [run, texts] of [
    ['paused-run', [await refusalOf(project), await pumpLineOf(project)]],
    ['fresh-run', [holdRefusal(fresh, options.actor), holdLine(fresh, options.actor)]],
  ]) for (const text of texts) {
    assert.ok(text.includes(`; run ${run}`), text);
    assert.doesNotMatch(text, /clear-route-hold|lifted the limit/);
  }
  const answer = runCommand(project, `hb run --clear-route-hold ${ROUTE} --as claude:tester`);
  assert.equal(answer.status, 0, answer.stderr);
  assert.match(answer.stdout, /^nothing was held on claude\/claude-sonnet-5-5 .*a paused run, or a run that failed on a limit in the last five minutes, can still hold it$/m);
  assert.match(await refusalOf(project), /; run paused-run$/, 'the paused run still holds the route');
});

test('prepareRun refuses a credits hold with the route and the clear command, and clearing admits the launch', async () => {
  const project = archonProject('demo', 'claude', 'claude-sonnet-5-5');
  fs.writeFileSync(path.join(statePath(project), 'route-holds.json'), JSON.stringify({ [ROUTE]: {
    route: ROUTE, run: 'run-1', at: iso(NOW), until: null, error: 'prepayment credits are depleted',
  } }));
  await assert.rejects(standInArchon(() => runWorkflow(project, 'demo', '', options)), (e) => {
    assert.match(e.message, /nothing launched: claude\/claude-sonnet-5-5/);
    assert.match(e.message, /credits are exhausted/);
    assert.match(e.message, /hb run --clear-route-hold claude\/claude-sonnet-5-5 --as claude:tester/);
    return true;
  });
  assert.equal(runArgv().some((args) => args[0] === 'run'), false);

  // The command clears the stored hold and names the route; a second call says nothing was held.
  const clear = () => spawnSync(process.execPath, [CLI, 'run', '--clear-route-hold', ROUTE, '--as', 'claude:tester', '--project', project],
    { cwd: project, encoding: 'utf8', env: { ...process.env }, windowsHide: true });
  const first = clear();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, new RegExp(`cleared ${ROUTE.replace('/', '\\/')}`));
  assert.equal(clearHold(project, ROUTE), false);
  const second = clear();
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, new RegExp(`nothing was held on ${ROUTE.replace('/', '\\/')}`));

  // A launch that uses the route is admitted once the hold is gone.
  const prep = await standInArchon(() => prepareRun(project, 'demo', '', options));
  assert.deepEqual(prep.where, ['--no-worktree']);
});
