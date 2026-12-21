import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';
import { OFFLINE_COMPONENTS } from './offline-components.mjs';
import { parseOptions, trialInvocation, reconcileStream, redactEvidence, simulateTree, retainStream, reconcileInventory, captureSnapshot, retainSnapshot, runOfflineTrial, runSandboxedOfflineTrial } from '../src/trial.mjs';

function withIsolatedEnvironment(fn, { git = false } = {}) {
  const toolPath = process.env.PATH;
  const saved = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) delete process.env[key];
    if (git && toolPath !== undefined) process.env.PATH = toolPath;
    return fn();
  } finally {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

const facts = value => ({ length: value.length, sha256: createHash('sha256').update(value).digest('hex') });
const link = value => `${value.length}:${facts(value).sha256}`;

const data = { scenarios: [{ id: 'refine' }, { id: 'deliver' }] };
const args = ['--candidate', 'release', '--source', 'source', '--scenarios', 'all', '--arms', 'claude,codex', '--output', 'out', '--max-usd', '1', '--max-turns', '2'];
test('validates trial selections and caps at the boundary', () => {
  assert.deepEqual(parseOptions(args, data).scenarios, ['refine', 'deliver']);
  for (const invalid of [args.slice(0, -2), [...args.slice(0, -1), '0'], [...args.slice(0, 5), 'unknown', ...args.slice(6)]]) {
    assert.throws(() => parseOptions(invalid, data));
  }
});


test('builds provider invocation from the selected scenario and exact actor', () => {
  const scenario = { instruction: 'Perform the task.', actors: { claude: 'claude:shop-arm', codex: 'codex:shop-arm' } };
  for (const arm of ['claude', 'codex']) {
    const invocation = trialInvocation(scenario, arm);
    assert.equal(invocation.actor, `${arm}:shop-arm`);
    assert.ok(invocation.prompt.includes(scenario.instruction));
    assert.ok(invocation.prompt.includes(`--as ${invocation.actor}`));
    assert.deepEqual(invocation.argv.slice(0, -1), arm === 'claude' ? ['claude', '-p', '--output-format', 'stream-json', '--verbose'] : ['codex', 'exec', '--json']);
    assert.equal(invocation.argv.at(-1), invocation.prompt);
  }
});


test('provider accounting rejects malformed and duplicate terminal events', () => {
  const result = { type: 'result', session_id: '00000000-0000-4000-8000-000000000009', usage: { input_tokens: 4, output_tokens: 2 }, total_cost_usd: 0.1 };
  const assistant = { type: 'assistant', session_id: '00000000-0000-4000-8000-000000000009' };
  const stream = [assistant, result].map(JSON.stringify).join('\n');
  assert.deepEqual(reconcileStream('claude', stream, 'l', 'stream.jsonl').usage, { launch_id: 'l', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009', turns: 1, input_tokens: 4, output_tokens: 2, usd: 0.1, sources: ['stream.jsonl'] });
  assert.ok(reconcileStream('claude', `${stream}\n${JSON.stringify(result)}\n{`, 'l', 'stream').reasons.length);
  const codex = [{ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000010' }, { type: 'turn.started' }, { type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 1 } }].map(JSON.stringify).join('\n');
  assert.equal(reconcileStream('codex', codex, 'l', 'stream').usage.usd, null);
  assert.equal(reconcileStream('codex', codex, 'l', 'stream', 0.2).usage.usd, 0.2);
});


test('redacts credential fields and supplied multiline secrets', () => {
  const value = redactEvidence({ authorization: 'Bearer abc', text: 'before first\nsecond after', nested: { API_KEY: 'private' } }, ['first\nsecond'], {});
  assert.equal(value.text, 'before [REDACTED]\n after');
  assert.equal(value.authorization, '[REDACTED]');
  assert.equal(value.nested.API_KEY, '[REDACTED]');
});


test('redacts environment values regardless of variable name', () => {
  const secret = 'private-value\nsecond-line';
  const env = { ORDINARY_SETTING: secret };
  assert.equal(redactEvidence({ text: `before ${secret} after` }, [], env).text, 'before [REDACTED]\n after');
  const stream = retainStream('claude', JSON.stringify({ type: 'result', session_id: secret, usage: { input_tokens: 1, output_tokens: 2 }, total_cost_usd: 0.1 }), [], env);
  assert.ok(!stream.output.includes('private-value'));
  assert.ok(stream.reasons.includes('required provider evidence obscured by redaction'));
});


test('offline observations serialize paid work and stop at a trial cap', () => {
  const result = simulateTree([
    { type: 'launch', id: 'a', kind: 'provider', provider: 'claude' },
    { type: 'launch', id: 'b', kind: 'archon', parent_id: 'a', run_id: 'run' },
    { type: 'usage', id: 'a', usd: 0.4, turns: 1 },
    { type: 'finish', id: 'a' },
    { type: 'launch', id: 'c', kind: 'provider', provider: 'codex', parent_id: 'b' },
    { type: 'usage', id: 'c', usd: 0.6, turns: 1 },
    { type: 'terminate_ack', confirmed: true },
    { type: 'launch', id: 'd', kind: 'provider', provider: 'claude' },
  ], { usd: 1, turns: 9 });
  assert.deepEqual(result.allowances, [{ id: 'a', usd: 1, turns: 9 }, { id: 'c', usd: 0.6, turns: 8 }]);
  assert.deepEqual(result.launches.map(l => l.id), ['a', 'b', 'c']);
  assert.equal(result.terminated, true);
  assert.ok(result.reasons.includes('trial cap reached'));
  assert.ok(simulateTree([{ type: 'coverage_lost' }], { usd: 1, turns: 1 }).reasons.includes('termination not confirmed'));
});

test('missing budget usage stops the tree even when provider usage is zero', () => withIsolatedEnvironment(() => {
  const actions = [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009' }, { type: 'finish', id: 'p' }, { type: 'terminate_ack', confirmed: true }, { type: 'launch', id: 'later', kind: 'provider', provider: 'claude' }];
  const result = simulateTree(actions, { usd: 1, turns: 2 });
  assert.ok(result.reasons.includes('lost accounting'));
  assert.equal(result.terminated, true);
  assert.deepEqual(result.launches.map(launch => launch.id), ['p']);
  const unconfirmed = simulateTree(actions.slice(0, 2), { usd: 1, turns: 2 });
  assert.ok(unconfirmed.reasons.includes('termination not confirmed'));
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const stream = JSON.stringify({ type: 'result', session_id: '00000000-0000-4000-8000-000000000009', usage: { input_tokens: 0, output_tokens: 0 }, total_cost_usd: 0 });
  const row = runOfflineTrial({ output: path.join(TEST_TMP, 'missing-budget'), scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 2 }, { version: 3, scenarios: [{ id: 'refine' }] }, { env: {}, rows: { 'refine:claude': { snapshots, actions, streams: { p: stream } } } }).rows[0];
  assert.equal(row.complete, false);
  assert.ok(row.reasons.includes('lost accounting'));
  assert.ok(row.reasons.includes('budget and provider accounting disagree'));
}));


test('retained streams omit free text and retain numeric usage for accounting', () => {
  const event = { type: 'result', session_id: '00000000-0000-4000-8000-000000000007', total_cost_usd: 0.2, usage: { input_tokens: 12, output_tokens: 4, api_key: 'hidden' }, transcript: 'hidden' };
  const retained = retainStream('claude', JSON.stringify(event), ['hidden'], {});
  assert.ok(!retained.output.includes('hidden'));
  assert.equal(JSON.parse(retained.output).usage.input_tokens, 12);
  assert.ok(retained.reasons.some(reason => reason.includes('omitted')));
  assert.ok(retainStream('claude', JSON.stringify({ ...event, session_id: 'hidden' }), ['hidden'], {}).output.includes('[REDACTED]'));
  assert.ok(retainStream('claude', JSON.stringify(event), ['12'], {}).reasons.includes('usage obscured by redaction'));
});

test('redacted invalid session identifiers cannot retain surrounding prose', () => {
  for (const key of ['session_id', 'thread_id']) {
    const retained = retainStream('claude', JSON.stringify({ type: 'result', [key]: 'customer private note XYZ' }), ['XYZ'], {});
    assert.ok(!retained.output.includes('customer private note'));
    assert.ok(retained.reasons.includes('required provider evidence obscured by redaction'));
  }
});


test('malformed retained fields cannot carry nested free-form content', () => {
  for (const event of [
    { type: { text: 'private prose' }, session_id: '00000000-0000-4000-8000-000000000009' },
    { type: 'result', session_id: ['private prose'], thread_id: { text: 'private prose' }, total_cost_usd: { text: 'private prose' } },
    { type: 'result', usage: { input_tokens: { text: 'private prose' }, output_tokens: ['private prose'] } },
    { type: 'result', usage: [{ text: 'private prose' }] },
  ]) {
    const retained = retainStream('claude', JSON.stringify(event), [], {});
    assert.ok(!retained.output.includes('private prose'));
    assert.ok(retained.reasons.includes('invalid provider field omitted'));
  }
});


test('run references link to sessions without double counting', () => {
  const text = [{ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000010' }, { type: 'turn.started' }, { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 2 } }].map(JSON.stringify).join('\n');
  const launch = { id: 'p', kind: 'provider', provider: 'codex', session_id: '00000000-0000-4000-8000-000000000010', parent_id: null };
  const streams = { p: { text, path: 'p.jsonl' } };
  const refs = [{ provider: 'codex', session_id: '00000000-0000-4000-8000-000000000010' }, { provider: 'codex', session_id: '00000000-0000-4000-8000-000000000010' }];
  const result = reconcileInventory([launch], streams, refs);
  assert.equal(result.usage.length, 1);
  assert.deepEqual(result.reasons, []);
  assert.ok(reconcileInventory([launch], streams, [{ provider: 'codex', session_id: '00000000-0000-4000-8000-000000000006' }]).reasons.includes('unlinked session reference'));
  assert.ok(reconcileInventory([launch, { ...launch, id: 'q' }], { ...streams, q: streams.p }, refs).reasons.includes('duplicate provider session'));
});


test('snapshots detect untracked files, branch heads, and ledger changes', () => {
  const project = path.join(TEST_TMP, 'snapshot');
  fs.mkdirSync(project);
  const git = (...args) => execFileSync('git', args, { cwd: project, windowsHide: true, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
  fs.writeFileSync(path.join(project, 'tracked'), 'initial');
  git('add', 'tracked'); git('commit', '-qm', 'initial');
  git('branch', 'hb/backlog');
  const before = captureSnapshot(project);
  fs.writeFileSync(path.join(project, 'untracked'), 'sensitive content');
  git('branch', 'other');
  const after = captureSnapshot(project);
  assert.notDeepEqual(after.files, before.files);
  assert.notDeepEqual(after.branches, before.branches);
  assert.equal(after.ledger.length, 1);
  const retained = retainSnapshot(after, ['sensitive content'], {});
  assert.ok(!JSON.stringify(retained).includes('sensitive content'));
  assert.ok(retained.reasons.length);
});


test('conflicting and repeated provider terminal events make accounting incomplete', () => {
  const line = value => JSON.stringify(value);
  const duplicate = [{ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000010' }, { type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000010' }, { type: 'turn.started' }, { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }, { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }].map(line).join('\n');
  const reasons = reconcileStream('codex', duplicate, 'l', 'stream').reasons;
  assert.ok(reasons.includes('missing or duplicate thread start'));
  assert.ok(reasons.includes('unlinked completed turn'));
});


test('offline handoff retains partial evidence and stops remaining rows', () => {
  const output = path.join(TEST_TMP, 'handoff');
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const result = runOfflineTrial({ output, scenarios: ['refine', 'deliver'], arms: ['claude'], maxUsd: 1, maxTurns: 2 }, { version: 3, scenarios: [{ id: 'refine' }, { id: 'deliver' }] }, { rows: { 'refine:claude': { snapshots, actions: [{ type: 'coverage_lost' }] } } });
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].complete, false);
  assert.ok(result.rows[0].reasons.includes('observation coverage lost'));
  assert.ok(result.rows[1].reasons.includes('trial stopped before row'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(output, 'handoff.json'))).schema_version, 1);
  for (const file of Object.values(result.rows[0].snapshots)) assert.ok(fs.existsSync(path.join(output, file)));
});

test('offline handoff retains linked invocation and accounting evidence without claiming coverage', () => withIsolatedEnvironment(() => {
  const output = path.join(TEST_TMP, 'complete-handoff');
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const scenario = { id: 'refine', instruction: 'Refine SHOP-2.', actors: { claude: 'claude:shop-arm' } };
  const stream = [{ type: 'assistant', session_id: '00000000-0000-4000-8000-000000000001' }, { type: 'result', session_id: '00000000-0000-4000-8000-000000000001', total_cost_usd: 0.1, usage: { input_tokens: 12, output_tokens: 4 } }].map(JSON.stringify).join('\n');
  const result = runOfflineTrial({ output, scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { env: {}, rows: { 'refine:claude': { snapshots, actions: [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000001', version: '1.0', exit_status: 0, ...trialInvocation(scenario, 'claude') }, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }], streams: { p: stream }, runs: [{ id: 'run-a', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000001' }], receipts: [{ id: 'receipt-a', actor: 'claude:shop-arm', action: 'claim' }] } } });
  assert.equal(result.rows[0].complete, true);
  assert.deepEqual(result.rows[0].reasons, []);
  assert.equal(result.rows[0].launches[0].argv[0], 'claude');
  assert.equal(result.rows[0].launches[0].version, '1.0');
  assert.equal(result.rows[0].launches[0].exit_status, 0);
  assert.equal(result.rows[0].launches[0].prompt.length, trialInvocation(scenario, 'claude').prompt.length);
  assert.equal(result.rows[0].launches[0].argv.at(-1), '[PROMPT]');
  assert.ok(!fs.readFileSync(path.join(output, 'handoff.json'), 'utf8').includes(scenario.instruction));
  assert.equal(result.rows[0].usage.length, 1);
  assert.equal(result.rows[0].parent_changed, false);
  assert.ok(fs.existsSync(path.join(output, result.rows[0].launches[0].output)));
}));


test('missing or mismatched observed invocation cannot complete a row', () => withIsolatedEnvironment(() => {
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const scenario = { id: 'refine', instruction: 'Refine.', actors: { claude: 'claude:shop-arm' } };
  const stream = [{ type: 'assistant', session_id: '00000000-0000-4000-8000-000000000009' }, { type: 'result', session_id: '00000000-0000-4000-8000-000000000009', total_cost_usd: 0.1, usage: { input_tokens: 1, output_tokens: 1 } }].map(JSON.stringify).join('\n');
  for (const [name, invocation] of [['00000000-0000-4000-8000-000000000006', {}], ['wrong', { ...trialInvocation(scenario, 'claude'), prompt: 'wrong' }]]) {
    const actions = [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009', version: '1', exit_status: 0, ...invocation }, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }];
    const row = runOfflineTrial({ output: path.join(TEST_TMP, `invocation-${name}`), scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { env: {}, rows: { 'refine:claude': { snapshots, actions, streams: { p: stream }, runs: [{ id: 'run', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009' }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: 'claim' }] } } }).rows[0];
    assert.equal(row.complete, false);
    assert.ok(row.reasons.includes('missing or mismatched scenario invocation'));
  }
}));

test('missing launch or scoring evidence makes the handoff incomplete', () => withIsolatedEnvironment(() => {
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const scenario = { id: 'refine', instruction: 'Refine.', actors: { claude: 'claude:shop-arm' } };
  const stream = [{ type: 'assistant', session_id: '00000000-0000-4000-8000-000000000009' }, { type: 'result', session_id: '00000000-0000-4000-8000-000000000009', total_cost_usd: 0.1, usage: { input_tokens: 1, output_tokens: 1 } }].map(JSON.stringify).join('\n');
  for (const missing of ['version', 'exit_status', 'runs', 'receipts']) {
    const launch = { type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009', version: '1.0', exit_status: 0 };
    const fixture = { snapshots, actions: [launch, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }], streams: { p: stream }, runs: [{ id: 'run-a', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009' }], receipts: [{ id: 'receipt-a', actor: 'claude:shop-arm', action: 'claim' }] };
    delete (missing === 'version' || missing === 'exit_status' ? launch : fixture)[missing];
    const row = runOfflineTrial({ output: path.join(TEST_TMP, `missing-${missing}`), scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { rows: { 'refine:claude': fixture } }).rows[0];
    assert.equal(row.complete, false);
    assert.ok(row.reasons.includes({ version: 'missing launch version', exit_status: 'missing launch exit status', runs: 'missing runs evidence', receipts: 'missing receipts evidence' }[missing]));
  }
}));

test('complete offline rows continue and retain structured checkout and ledger differences', () => withIsolatedEnvironment(() => {
  const output = path.join(TEST_TMP, 'multi-handoff');
  const before = { files: [{ path: 'outside.txt', type: 'file', hash: 'old' }], branches: ['refs/heads/hb/backlog old'], ledger: ['old'], index: '100644 abcdef0123456789abcdef0123456789abcdef01 0\toutside.txt\0', diff: '' };
  const after = { ...before, files: [{ path: 'outside.txt', type: 'file', hash: 'new' }], branches: ['refs/heads/hb/backlog new'], ledger: ['new old', 'old'] };
  const snapshots = { sandbox_before: before, sandbox_after: after, parent_before: before, parent_after: after };
  const stream = [{ type: 'assistant', session_id: '00000000-0000-4000-8000-000000000001' }, { type: 'result', session_id: '00000000-0000-4000-8000-000000000001', total_cost_usd: 0.1, usage: { input_tokens: 12, output_tokens: 4 } }].map(JSON.stringify).join('\n');
  const fixture = { snapshots, actions: [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000001', version: '1.0', exit_status: 0 }, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }], streams: { p: stream }, runs: [{ id: 'run-a', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000001' }], receipts: [{ id: 'receipt-a', actor: 'claude:shop-arm', action: 'claim' }] };
  const scenarios = ['refine', 'deliver'].map(id => ({ id, instruction: 'Perform task.', actors: { claude: 'claude:shop-arm' } }));
  Object.assign(fixture.actions[0], trialInvocation(scenarios[0], 'claude'));
  const result = runOfflineTrial({ output, scenarios: scenarios.map(s => s.id), arms: ['claude'], maxUsd: 1, maxTurns: 5 }, { version: 3, scenarios }, { rows: { 'refine:claude': fixture, 'deliver:claude': fixture } });
  for (const scope of ['sandbox', 'parent']) {
    const retained = JSON.parse(fs.readFileSync(path.join(output, result.rows[0].snapshots[`${scope}_after`])));
    assert.deepEqual(retained.changes.files[0].before.hash, facts('old'));
    assert.deepEqual(retained.changes.files[0].after.hash, facts('new'));
    assert.deepEqual(retained.changes.ledger_after, ['new old', 'old'].map(facts));
    assert.deepEqual(retained.changes.branches_after, after.branches.map(facts));
  }
  assert.deepEqual(result.rows.map(row => row.complete), [true, true]);
  assert.equal(result.rows[0].parent_changed, true);
}));

test('offline accounting stops when observed budget and stream usage disagree', () => withIsolatedEnvironment(() => {
  const output = path.join(TEST_TMP, 'mismatched-budget');
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const scenario = { id: 'refine', instruction: 'Refine SHOP-2.', actors: { claude: 'claude:shop-arm' } };
  const stream = [{ type: 'assistant', session_id: '00000000-0000-4000-8000-000000000008' }, { type: 'result', session_id: '00000000-0000-4000-8000-000000000008', total_cost_usd: 0.2, usage: { input_tokens: 10, output_tokens: 5 } }].map(JSON.stringify).join('\n');
  const result = runOfflineTrial({ output, scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { rows: { 'refine:claude': { snapshots, actions: [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000008' }, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }], streams: { p: stream } } } });
  assert.ok(result.rows[0].reasons.includes('budget and provider accounting disagree'));
}));

test('offline run and receipt records retain only allowlisted facts and link sessions', () => {
  const output = path.join(TEST_TMP, 'record-evidence');
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const captures = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const scenario = { id: 'refine', instruction: 'Refine.', actors: { claude: 'claude:shop-arm' } };
  const stream = [{ type: 'assistant', session_id: '00000000-0000-4000-8000-000000000002' }, { type: 'result', session_id: '00000000-0000-4000-8000-000000000002', total_cost_usd: 0.1, usage: { input_tokens: 12, output_tokens: 4 } }].map(JSON.stringify).join('\n');
  const row = runOfflineTrial({ output, scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { rows: { 'refine:claude': { snapshots: captures, actions: [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000002' }, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }], streams: { p: stream }, runs: [{ id: 'run-a', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000002', transcript: 'private' }], receipts: [{ id: 'receipt-a', actor: 'claude:shop-arm', action: 'claim', transcript: 'private' }] } } }).rows[0];
  assert.equal(row.runs.length, 1);
  assert.equal(row.receipts.length, 1);
  for (const entry of [...row.runs, ...row.receipts]) assert.ok(!fs.readFileSync(path.join(output, entry.path), 'utf8').includes('private'));
  assert.ok(row.reasons.includes('unverified free-form record content omitted'));
});

test('an incomplete parent snapshot cannot establish that the parent is unchanged', () => {
  const output = path.join(TEST_TMP, 'incomplete-parent');
  const snapshot = { files: [], branches: [], ledger: [], index: 'unretained index', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const row = runOfflineTrial({ output, scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 2 }, { version: 3, scenarios: [{ id: 'refine' }] }, { rows: { 'refine:claude': { snapshots, actions: [] } } }).rows[0];
  assert.equal(row.parent_changed, null);
  assert.ok(row.reasons.includes('parent snapshot incomplete'));
});


test('stub admission blocks nested execution after a cap', () => {
  const actions = [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude' }, { type: 'usage', id: 'p', usd: 1, turns: 1 }, { type: 'terminate_ack', confirmed: true }, { type: 'launch', id: 'nested', parent_id: 'p', kind: 'provider', provider: 'codex' }];
  const result = simulateTree(actions, { usd: 1, turns: 2 });
  assert.equal(result.launches.some(item => item.id === 'p'), true);
  assert.equal(result.launches.some(item => item.id === 'nested'), false);
  assert.deepEqual(result.allowances, [{ id: 'p', usd: 1, turns: 2 }]);
  assert.equal(result.terminated, true);
});

test('a cap interrupts in-flight nested stub observations', () => {
  for (const usage of [{ usd: 1, turns: 0 }, { usd: 0, turns: 2 }]) {
    const actions = [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude' }, { type: 'launch', id: 'a', parent_id: 'p', kind: 'archon' }, { type: 'usage', id: 'p', ...usage }, { type: 'launch', id: 'later', parent_id: 'a', kind: 'archon' }];
    const result = simulateTree(actions, { usd: 1, turns: 2 });
    assert.equal(result.stopped, true);
    assert.deepEqual(result.launches.map(item => item.id), ['p', 'a']);
    assert.ok(result.reasons.includes('trial cap reached'));
    assert.ok(result.reasons.includes('termination not confirmed'));
    assert.equal(simulateTree([...actions, { type: 'terminate_ack', confirmed: true }], { usd: 1, turns: 2 }).terminated, true);
  }
});

test('executable observations are rejected and lost coverage retains incomplete handoff', async () => {
  let asyncRan = false;
  const callback = async () => { asyncRan = true; };
  assert.throws(() => simulateTree([callback], { usd: 2, turns: 2 }), /data-only/);
  assert.equal(asyncRan, false);
  let continued = false;
  assert.throws(() => simulateTree([{ type: 'launch', id: 'p', kind: 'provider', provider: 'codex', callback: () => { continued = true; } }], { usd: 2, turns: 2 }), /data-only/);
  await Promise.resolve();
  assert.equal(continued, false);
  const actions = [{ type: 'launch', id: 'p', kind: 'provider', provider: 'codex' }, { type: 'coverage_lost' }, { type: 'usage', id: 'p', usd: 1, turns: 1 }, { type: 'launch', id: 'later', kind: 'archon' }];
  const result = simulateTree(actions, { usd: 2, turns: 2 });
  assert.equal(result.spent, 0);
  assert.equal(result.launches.some(item => item.id === 'later'), false);
  const output = path.join(TEST_TMP, 'thenable-handoff');
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const row = runOfflineTrial({ output, scenarios: ['refine'], arms: ['codex'], maxUsd: 2, maxTurns: 2 }, { version: 3, scenarios: [{ id: 'refine' }] }, { rows: { 'refine:codex': { snapshots, actions } } }).rows[0];
  assert.equal(row.complete, false);
  assert.ok(row.reasons.includes('observation coverage lost'));
  assert.ok(row.reasons.includes('termination not confirmed'));
  assert.equal(row.usage.length, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output, 'handoff.json'))).rows[0], row);
  for (const executable of [async () => {}, () => Promise.reject(new Error('rejected')), { get then() { throw new Error('getter'); } }]) {
    assert.throws(() => simulateTree([executable], { usd: 2, turns: 2 }), /data-only/);
    await Promise.resolve();
    assert.equal(result.launches.some(item => item.id === 'later'), false);
    assert.equal(result.spent, 0);
    assert.ok(result.reasons.includes('observation coverage lost'));
  }
});

test('duplicate stub launch identifiers cannot admit a second launch', () => {
  const actions = [{ type: 'launch', id: 'a', kind: 'archon' }, { type: 'launch', id: 'a', kind: 'archon' }];
  const result = simulateTree(actions, { usd: 2, turns: 2 });
  assert.equal(result.launches.length >= 1, true);
  assert.equal(result.launches.length > 1, false);
  assert.equal(result.launches.length, 1);
  assert.ok(result.reasons.includes('invalid launch link'));
});


test('sandboxed offline runner validates before setup or output creation', async () => {
  const output = path.join(TEST_TMP, 'invalid-sandbox-run');
  let invoked = false;
  await assert.rejects(runSandboxedOfflineTrial({ candidate: 'candidate', source: 'source', scenarios: ['refine'], arms: ['claude'], output, maxUsd: 0, maxTurns: 2 }, data, () => { invoked = true; }), /invalid trial limits/);
  assert.equal(invoked, false);
  assert.equal(fs.existsSync(output), false);
});


test('retains a structured Git index without treating a clean checkout as incomplete', () => {
  const snapshot = { files: [], branches: [], ledger: [], index: `100644 ${'a'.repeat(40)} 0\ttracked\0`, diff: '' };
  const retained = retainSnapshot(snapshot, [], {});
  assert.deepEqual(retained.reasons, []);
  assert.deepEqual(retained.snapshot.index, [{ mode: '100644', object: 'a'.repeat(40), stage: 0, path: facts('tracked') }]);
  assert.ok(retainSnapshot(snapshot, ['tracked'], {}).reasons.includes('snapshot facts obscured by redaction'));
});

test('sandboxed offline runner rejects executable fixtures before setup', async () => {
  let executed = false;
  await assert.rejects(runSandboxedOfflineTrial({ candidate: 'candidate', source: 'source', scenarios: ['refine'], arms: ['claude'], output: path.join(TEST_TMP, 'executable-fixture'), maxUsd: 1, maxTurns: 2 }, data, () => { executed = true; }), /data-only fixture/);
  assert.equal(executed, false);
});

test('declarative observations reject executable properties without running them', () => {
  let executed = false;
  const action = { type: 'launch', get id() { executed = true; return 'p'; } };
  assert.throws(() => simulateTree([action], { usd: 1, turns: 2 }), /data-only fixture/);
  assert.throws(() => simulateTree([() => { executed = true; }], { usd: 1, turns: 2 }), /data-only fixture/);
  assert.equal(executed, false);
});

test('declarative stub admission stops nested launches at either cap', () => {
  for (const usage of [{ usd: 1, turns: 0 }, { usd: 0, turns: 2 }]) {
    const result = simulateTree([
      { type: 'launch', id: 'p', kind: 'provider', provider: 'claude' },
      { type: 'launch', id: 'a', parent_id: 'p', kind: 'archon' },
      { type: 'usage', id: 'p', ...usage },
      { type: 'launch', id: 'later', parent_id: 'a', kind: 'provider', provider: 'codex' },
      { type: 'terminate_ack', confirmed: true },
    ], { usd: 1, turns: 2 });
    assert.deepEqual(result.allowances, [{ id: 'p', usd: 1, turns: 2 }]);
    assert.deepEqual(result.launches.map(item => item.id), ['p', 'a']);
    assert.ok(result.reasons.includes('trial cap reached'));
    assert.equal(result.terminated, true);
    const withoutAck = simulateTree([{ type: 'coverage_lost' }], { usd: 1, turns: 2 });
    assert.ok(withoutAck.reasons.includes('termination not confirmed'));
  }
});

test('duplicate stub launch identifiers stop admission', () => {
  const result = simulateTree([{ type: 'launch', id: 'a', kind: 'archon' }, { type: 'launch', id: 'a', kind: 'archon' }], { usd: 2, turns: 2 });
  assert.equal(result.launches.length, 1);
  assert.ok(result.reasons.includes('invalid launch link'));
});


test('nested Archon launches retain linked metadata evidence', () => withIsolatedEnvironment(() => {
  const output = path.join(TEST_TMP, 'nested-archon-evidence');
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const scenario = { id: 'refine', instruction: 'Work.', actors: { claude: 'claude:shop-arm' } };
  const actions = [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009', version: '1', exit_status: 0 }, { type: 'launch', id: 'a', parent_id: 'p', kind: 'archon', run_id: 'run', version: '1', exit_status: 0 }, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }];
  const stream = [{ type: 'assistant', session_id: '00000000-0000-4000-8000-000000000009' }, { type: 'result', session_id: '00000000-0000-4000-8000-000000000009', total_cost_usd: 0.1, usage: { input_tokens: 1, output_tokens: 2 } }].map(JSON.stringify).join('\n');
  const row = runOfflineTrial({ output, scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 3 }, { version: 3, scenarios: [scenario] }, { rows: { 'refine:claude': { snapshots, actions, streams: { p: stream }, runs: [{ id: 'run', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009' }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: 'claim' }] } } }).rows[0];
  const nested = row.launches.find(item => item.id === link('a'));
  assert.equal(nested.parent_id, link('p'));
  assert.ok(nested.output);
  const retained = JSON.parse(fs.readFileSync(path.join(output, nested.output), 'utf8'));
  assert.equal(retained.run_id, link('run'));
  assert.equal(retained.version, '1');
  assert.equal(retained.exit_status, 0);
}));

test('a malformed Codex turn leaves total usage unknown', () => {
  const stream = [{ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000010' }, { type: 'turn.started' }, { type: 'turn.completed', usage: { input_tokens: 2, output_tokens: 1 } }, { type: 'turn.started' }, { type: 'turn.completed', usage: {} }].map(JSON.stringify).join('\n');
  const result = reconcileStream('codex', stream, 'p', 'stream');
  assert.ok(result.reasons.includes('missing turn usage'));
  assert.equal(result.usage.input_tokens, null);
  assert.equal(result.usage.output_tokens, null);
});

test('Codex handoff cites attributable budget evidence and refuses obscured amounts', () => withIsolatedEnvironment(() => {
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const scenario = { id: 'refine', instruction: 'Work.', actors: { codex: 'codex:shop-arm' } };
  const actions = [{ type: 'launch', id: 'p', kind: 'provider', provider: 'codex', session_id: '00000000-0000-4000-8000-000000000010', version: '1', exit_status: 0, ...trialInvocation(scenario, 'codex') }, { type: 'usage', id: 'p', usd: 0.25, turns: 1 }, { type: 'finish', id: 'p' }];
  const stream = [{ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000010' }, { type: 'turn.started' }, { type: 'turn.completed', usage: { input_tokens: 2, output_tokens: 3 } }].map(JSON.stringify).join('\n');
  for (const [name, secrets, expected] of [['visible', [], 0.25], ['obscured', ['0.25'], null]]) {
    const output = path.join(TEST_TMP, `budget-${name}`);
    const row = runOfflineTrial({ output, scenarios: ['refine'], arms: ['codex'], maxUsd: 1, maxTurns: 3 }, { version: 3, scenarios: [scenario] }, { secrets, rows: { 'refine:codex': { snapshots, actions, streams: { p: stream }, runs: [{ id: 'run', provider: 'codex', session_id: '00000000-0000-4000-8000-000000000010' }], receipts: [{ id: 'receipt', actor: 'codex:shop-arm', action: 'claim' }] } } }).rows[0];
    assert.equal(row.usage[0].usd, expected);
    if (expected !== null) {
      assert.equal(row.complete, true);
      assert.equal(row.usage[0].sources.length, 2);
      assert.equal(JSON.parse(fs.readFileSync(path.join(output, row.usage[0].sources[1]), 'utf8')).usd, expected);
    } else {
      assert.equal(row.complete, false);
      assert.ok(row.reasons.includes('budget evidence obscured by redaction'));
      assert.ok(!fs.readdirSync(output).some(file => fs.readFileSync(path.join(output, file), 'utf8').includes('0.25')));
    }
  }
}));

test('inventory refuses attributable Codex spend without budget evidence', () => {
  const text = [{ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000010' }, { type: 'turn.started' }, { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 2 } }].map(JSON.stringify).join('\n');
  const launch = { id: 'p', kind: 'provider', provider: 'codex', session_id: '00000000-0000-4000-8000-000000000010', parent_id: null };
  const result = reconcileInventory([launch], { p: { text, path: 'p.jsonl', usd: 0.2 } });
  assert.equal(result.usage[0].usd, null);
  assert.ok(result.reasons.includes('missing budget evidence'));
});


test('sandbox setup baseline retains untracked hashes and detects subsequent changes', () => {
  const file = { path: '.harness/build/file', type: 'file', hash: 'abc' };
  const snapshot = { files: [file], branches: [], ledger: [], index: '', diff: '' };
  assert.deepEqual(retainSnapshot(snapshot, [], {}, snapshot.files).reasons, []);
  assert.deepEqual(retainSnapshot(snapshot, [], {}, snapshot.files).snapshot.files[0].hash, facts('abc'));
  assert.ok(retainSnapshot({ ...snapshot, files: [{ ...file, hash: 'def' }] }, [], {}, snapshot.files).reasons.length);
});

test('real sandbox setup retains a complete linked offline handoff after cleanup', async () => {
  const inputs = fs.mkdtempSync(path.join(TEST_TMP, 'real-driver-'));
  const source = path.join(inputs, 'source');
  const project = path.join(inputs, 'project');
  const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
  fs.mkdirSync(source);
  for (const name of ['src', 'bin', 'profiles', 'components', 'fixtures', 'docs', 'package.json', 'README.md', 'LICENSE']) fs.cpSync(path.join(root, name), path.join(source, name), { recursive: true });
  const sourceGit = (...args) => execFileSync('git', args, { cwd: source, windowsHide: true, stdio: 'pipe' });
  sourceGit('init', '-q');
  sourceGit('add', '.');
  sourceGit('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'builder fixture');
  fs.mkdirSync(project);
  for (const name of ['policy', 'backlog']) fs.cpSync(path.join(root, 'components', name), path.join(project, name), { recursive: true });
  fs.mkdirSync(path.join(project, 'flows', 'sample'), { recursive: true });
  fs.writeFileSync(path.join(project, 'flows', 'sample', 'sample.yaml'), 'name: sample\nprovider: {{provider}}\nnodes:\n  - id: gate # hb:gate\n    bash: true\n');
  fs.writeFileSync(path.join(project, 'harness.json'), JSON.stringify({ extends: 'hb:default', name: 'shop', version: '1.0.0', agents: ['codex'], archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] }, components: { ...OFFLINE_COMPONENTS, core: null, 'read-guard': null, delivery: null, workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' }, shared: {} }, policy: { kind: 'policy', source: { type: 'local', path: 'policy' } }, backlog: { kind: 'backlog', source: { type: 'local', path: 'backlog' } } } }));
  const script = `
    import fs from 'node:fs';
    import path from 'node:path';
import { createHash } from 'node:crypto';
    import { execFileSync } from 'node:child_process';
    import { buildRelease } from './src/build.mjs';
    import { runSandboxedOfflineTrial, trialInvocation } from './src/trial.mjs';
    const [project, inputs, source] = process.argv.slice(1);
    const candidate = (await buildRelease(project)).dir;
    const git = (...args) => execFileSync('git', args, { cwd: project, windowsHide: true, stdio: 'pipe' });
    git('init', '-q'); git('add', '-f', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
    const scenarios = JSON.parse(fs.readFileSync(new URL('./fixtures/shop-api/scenarios.json', import.meta.url), 'utf8'));
    const stream = [{ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000003' }, { type: 'turn.started' }, { type: 'turn.completed', usage: { input_tokens: 12, output_tokens: 4 } }].map(JSON.stringify).join('\\n');
    const result = await runSandboxedOfflineTrial({ candidate, source, output: path.join(inputs, 'evidence'), tempRoot: inputs, scenarios: ['deliver'], arms: ['codex'], maxUsd: 1, maxTurns: 5 }, scenarios, { rows: { 'deliver:codex': { actions: [{ type: 'launch', id: 'p', kind: 'provider', provider: 'codex', session_id: '00000000-0000-4000-8000-000000000003', version: 'v1', exit_status: 0, ...trialInvocation(scenarios.scenarios.find(s => s.id === 'deliver'), 'codex') }, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }], streams: { p: stream }, runs: [{ id: 'run', provider: 'codex', session_id: '00000000-0000-4000-8000-000000000003' }], receipts: [{ id: 'receipt', actor: 'codex:shop-arm', action: 'claim' }] } } });
    process.stdout.write(JSON.stringify(result));
  `;
  const output = path.join(inputs, 'evidence');
  const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script, project, inputs, source], { cwd: source, env: { PATH: process.env.PATH, HB_HOME: path.join(inputs, 'home') }, encoding: 'utf8', windowsHide: true }));
  const row = result.rows[0];
  assert.equal(row.complete, true, JSON.stringify(row.reasons));
  assert.equal(row.parent_changed, false);
  for (const file of [...Object.values(row.snapshots), ...row.launches.map(launch => launch.output), ...row.usage.flatMap(usage => usage.sources), ...row.runs.map(run => run.path), ...row.receipts.map(receipt => receipt.path)]) assert.ok(fs.statSync(path.join(output, file)).isFile());
  const releasePath = '.hornbook/build/shop-trial-1.0.0/release.json';
  assert.ok(JSON.parse(fs.readFileSync(path.join(output, row.snapshots.sandbox_before))).files.some(file => JSON.stringify(file.path) === JSON.stringify(facts(releasePath))));
  assert.deepEqual(fs.readdirSync(inputs).filter(name => name.startsWith('hb-trial-')), []);
});

test('validation descendants link usage and invalid session links stop the handoff', () => withIsolatedEnvironment(() => {
  const scenario = { id: 'deliver', instruction: 'Deliver SHOP-1.', actors: { claude: 'claude:shop-arm' } };
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const stream = id => [{ type: 'assistant', session_id: id }, { type: 'result', session_id: id, total_cost_usd: 0.1, usage: { input_tokens: 12, output_tokens: 4 } }].map(JSON.stringify).join('\n');
  const actions = [{ type: 'launch', id: 'root', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000004', version: '1', exit_status: 0, ...trialInvocation(scenario, 'claude') }, { type: 'usage', id: 'root', usd: 0.1, turns: 1 }, { type: 'finish', id: 'root' }, { type: 'launch', id: 'validate', parent_id: 'root', kind: 'archon', run_id: 'validation', version: '1', exit_status: 0, argv: ['archon', 'validate', 'workflows', 'deliver', '--cwd', '/private/path'] }, { type: 'launch', id: 'nested', parent_id: 'validate', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000005', version: '1', exit_status: 0, ...trialInvocation(scenario, 'claude') }, { type: 'usage', id: 'nested', usd: 0.1, turns: 1 }, { type: 'finish', id: 'nested' }];
  for (const valid of [true, false]) {
    const output = path.join(TEST_TMP, `validation-${valid}`);
    const fixture = { snapshots, actions, streams: { root: stream('00000000-0000-4000-8000-000000000004'), nested: stream('00000000-0000-4000-8000-000000000005') }, runs: [{ id: 'validation', provider: 'claude', session_id: valid ? '00000000-0000-4000-8000-000000000005' : '00000000-0000-4000-8000-000000000006' }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: 'claim' }] };
    const row = runOfflineTrial({ output, scenarios: ['deliver'], arms: ['claude'], maxUsd: 2, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { rows: { 'deliver:claude': fixture } }).rows[0];
    assert.equal(row.complete, valid, JSON.stringify(row.reasons));
    for (const id of ['validate', 'nested']) {
      const launch = row.launches.find(item => item.id === link(id));
      const action = actions.find(action => action.id === id);
      if (action.prompt) {
        assert.equal(launch.prompt.length, action.prompt.length);
        assert.match(launch.prompt.sha256, /^[a-f0-9]{64}$/);
        assert.deepEqual(launch.argv, [...action.argv.slice(0, -1), '[PROMPT]']);
      } else {
        assert.equal(launch.prompt, null);
        assert.deepEqual(launch.argv, ['archon', 'validate', '[ARG]', '[ARG]', '[ARG]', '[ARG]']);
        assert.equal(launch.argv_facts.length, 4);
      }
    }
    assert.equal(row.launches.find(launch => launch.id === link('nested')).parent_id, link('validate'));
    assert.equal(row.usage.length, 2);
    for (const usage of row.usage) {
      const launch = row.launches.find(item => item.id === usage.launch_id);
      assert.equal(usage.session_id, launch.session_id);
      assert.ok(usage.sources.every(file => fs.statSync(path.join(output, file)).isFile()));
    }
    assert.equal(row.reasons.includes('unlinked session reference'), !valid);
    for (const file of fs.readdirSync(output)) assert.ok(!fs.readFileSync(path.join(output, file), 'utf8').includes('private'));
  }
  const workflowActions = actions.map(action => action.id === 'validate' ? { ...action, argv: ['archon', 'workflow', 'run', 'deliver', 'private workflow prompt'], prompt: 'private workflow prompt' } : action);
  const workflowOutput = path.join(TEST_TMP, 'validation-workflow');
  const workflow = runOfflineTrial({ output: workflowOutput, scenarios: ['deliver'], arms: ['claude'], maxUsd: 2, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { rows: { 'deliver:claude': { snapshots, actions: workflowActions, streams: { root: stream('00000000-0000-4000-8000-000000000004'), nested: stream('00000000-0000-4000-8000-000000000005') }, runs: [{ id: 'validation', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000005' }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: 'claim' }] } } }).rows[0];
  assert.equal(workflow.complete, true, JSON.stringify(workflow.reasons));
  assert.deepEqual(workflow.launches.find(launch => launch.id === link('validate')).argv, ['archon', 'workflow', '[ARG]', '[ARG]', '[PROMPT]']);
  for (const file of fs.readdirSync(workflowOutput)) assert.ok(!fs.readFileSync(path.join(workflowOutput, file), 'utf8').includes('private workflow prompt'));
  const codexPrompt = 'Nested validation prompt';
  const codexActions = actions.map(action => action.id === 'nested' && action.type === 'launch' ? { ...action, provider: 'codex', prompt: codexPrompt, argv: ['codex', 'exec', '--json', codexPrompt] } : action);
  const codexStream = [{ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000005' }, { type: 'turn.started' }, { type: 'turn.completed', usage: { input_tokens: 12, output_tokens: 4 } }].map(JSON.stringify).join('\n');
  const codex = runOfflineTrial({ output: path.join(TEST_TMP, 'validation-codex'), scenarios: ['deliver'], arms: ['claude'], maxUsd: 2, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { rows: { 'deliver:claude': { snapshots, actions: codexActions, streams: { root: stream('00000000-0000-4000-8000-000000000004'), nested: codexStream }, runs: [{ id: 'validation', provider: 'codex', session_id: '00000000-0000-4000-8000-000000000005' }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: 'claim' }] } } }).rows[0];
  assert.equal(codex.complete, true, JSON.stringify(codex.reasons));
  assert.deepEqual(codex.launches.find(launch => launch.id === link('nested')).argv, ['codex', 'exec', '--json', '[PROMPT]']);
  assert.equal(codex.launches.find(launch => launch.id === link('nested')).prompt.length, codexPrompt.length);
  const missingActions = actions.map(action => action.type === 'launch' && action.id === 'nested' ? { ...action, prompt: null, argv: action.argv.slice(0, -1) } : action);
  const missing = runOfflineTrial({ output: path.join(TEST_TMP, 'validation-missing'), scenarios: ['deliver'], arms: ['claude'], maxUsd: 2, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { rows: { 'deliver:claude': { snapshots, actions: missingActions, streams: { root: stream('00000000-0000-4000-8000-000000000004'), nested: stream('00000000-0000-4000-8000-000000000005') }, runs: [{ id: 'validation', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000005' }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: 'claim' }] } } }).rows[0];
  assert.equal(missing.complete, true, JSON.stringify(missing.reasons));
  assert.equal(missing.launches.find(launch => launch.id === link('nested')).prompt, null);
  const unsafeActions = actions.map(action => action.id === 'validate' ? { ...action, prompt: 'private validation', argv: ['archon', 'private'] } : action);
  const unsafeOutput = path.join(TEST_TMP, 'validation-unsafe');
  const unsafe = runOfflineTrial({ output: unsafeOutput, scenarios: ['deliver'], arms: ['claude'], maxUsd: 2, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { rows: { 'deliver:claude': { snapshots, actions: unsafeActions, streams: { root: stream('00000000-0000-4000-8000-000000000004'), nested: stream('00000000-0000-4000-8000-000000000005') }, runs: [{ id: 'validation', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000005' }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: 'claim' }] } } }).rows[0];
  assert.equal(unsafe.complete, false);
  assert.ok(unsafe.reasons.includes('unverified nested invocation omitted'));
  assert.equal(unsafe.launches.find(launch => launch.id === link('validate')).argv, null);
  for (const file of fs.readdirSync(unsafeOutput)) assert.ok(!fs.readFileSync(path.join(unsafeOutput, file), 'utf8').includes('private'));
}));

test('secret-bearing evidence is omitted or redacted and makes the row incomplete', () => withIsolatedEnvironment(() => {
  const secret = 'multiline-private\nvalue';
  const scenario = { id: 'deliver', instruction: `Deliver ${secret}`, actors: { claude: 'claude:shop-arm' } };
  const snapshot = { files: [{ path: secret, type: 'file', hash: 'hash' }], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const stream = [{ type: 'assistant', session_id: '00000000-0000-4000-8000-000000000009', transcript: secret }, { type: 'result', session_id: '00000000-0000-4000-8000-000000000009', total_cost_usd: 0.1, usage: { input_tokens: 12, output_tokens: 4 } }].map(JSON.stringify).join('\n');
  const output = path.join(TEST_TMP, 'sensitive-evidence');
  const row = runOfflineTrial({ output, scenarios: ['deliver'], arms: ['claude'], maxUsd: 2, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { secrets: [secret], rows: { 'deliver:claude': { snapshots, actions: [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009', version: secret, exit_status: 0 }, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }], streams: { p: stream }, runs: [{ id: 'run', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009', transcript: secret }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: secret }] } } }).rows[0];
  assert.equal(row.complete, false);
  assert.ok(row.reasons.some(reason => reason.includes('obscured')));
  assert.ok(row.reasons.some(reason => reason.includes('omitted')));
  for (const file of fs.readdirSync(output)) {
    const content = fs.readFileSync(path.join(output, file), 'utf8');
    assert.ok(!content.includes('multiline-private'));
    assert.ok(!content.includes('value'));
  }
}));

test('removing a setup file after the sandbox baseline makes evidence incomplete', () => withIsolatedEnvironment(() => {
  const before = { files: [{ path: '.harness/build/file', type: 'file', hash: 'abc' }], branches: [], ledger: [], index: '', diff: '' };
  const after = { ...before, files: [] };
  const clean = { ...before, files: [] };
  const snapshots = { sandbox_before: before, sandbox_after: after, parent_before: clean, parent_after: clean };
  const stream = [{ type: 'assistant', session_id: '00000000-0000-4000-8000-000000000009' }, { type: 'result', session_id: '00000000-0000-4000-8000-000000000009', total_cost_usd: 0.1, usage: { input_tokens: 12, output_tokens: 4 } }].map(JSON.stringify).join('\n');
  const fixture = { snapshots, actions: [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009', version: '1', exit_status: 0 }, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }], streams: { p: stream }, runs: [{ id: 'run', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009' }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: 'claim' }] };
  const scenario = { id: 'deliver', instruction: 'Deliver.', actors: { claude: 'claude:shop-arm' } };
  const row = runOfflineTrial({ output: path.join(TEST_TMP, 'deleted-baseline'), scenarios: ['deliver'], arms: ['claude'], maxUsd: 2, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { rows: { 'deliver:claude': fixture } }).rows[0];
  assert.equal(row.complete, false);
  assert.ok(row.reasons.includes('untracked sandbox content removed'));
}));

test('Git isolation keeps only PATH and restores the caller even on failure', () => withIsolatedEnvironment(() => {
  process.env.PATH = 'fixture-tools';
  process.env.TRIAL_TEST_TOKEN = 'synthetic';
  const caller = { ...process.env };
  const check = fail => withIsolatedEnvironment(() => {
    assert.deepEqual({ ...process.env }, { PATH: 'fixture-tools' });
    process.env.EXTRA = 'temporary';
    if (fail) throw new Error('fixture failed');
  }, { git: true });
  check(false);
  assert.deepEqual({ ...process.env }, caller);
  assert.throws(() => check(true), /fixture failed/);
  assert.deepEqual({ ...process.env }, caller);
  withIsolatedEnvironment(() => assert.deepEqual({ ...process.env }, {}));
}));

test('a tracked parent edit remains proven when its free-form diff is omitted', () => withIsolatedEnvironment(() => {
  const project = path.join(TEST_TMP, 'parent-edit');
  fs.mkdirSync(project);
  const git = (...args) => execFileSync('git', args, { cwd: project, windowsHide: true, stdio: 'pipe' });
  git('init', '-q');
  fs.writeFileSync(path.join(project, 'tracked'), 'before');
  git('add', 'tracked');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
  const before = captureSnapshot(project);
  fs.writeFileSync(path.join(project, 'tracked'), 'private after');
  const after = captureSnapshot(project);
  assert.ok(after.diff);
  const snapshots = { sandbox_before: before, sandbox_after: before, parent_before: before, parent_after: after };
  const scenario = { id: 'deliver', instruction: 'Deliver.', actors: { claude: 'claude:shop-arm' } };
  const stream = [{ type: 'assistant', session_id: '00000000-0000-4000-8000-000000000009' }, { type: 'result', session_id: '00000000-0000-4000-8000-000000000009', total_cost_usd: 0.1, usage: { input_tokens: 12, output_tokens: 4 } }].map(JSON.stringify).join('\n');
  const fixture = { snapshots, actions: [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009', version: '1', exit_status: 0 }, { type: 'usage', id: 'p', usd: 0.1, turns: 1 }, { type: 'finish', id: 'p' }], streams: { p: stream }, runs: [{ id: 'run', provider: 'claude', session_id: '00000000-0000-4000-8000-000000000009' }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: 'claim' }] };
  const output = path.join(TEST_TMP, 'parent-edit-evidence');
  const row = runOfflineTrial({ output, scenarios: ['deliver'], arms: ['claude'], maxUsd: 2, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { rows: { 'deliver:claude': fixture } }).rows[0];
  assert.equal(row.parent_changed, true);
  assert.equal(row.complete, false);
  assert.ok(row.reasons.includes('free-form checkout diff or untracked content omitted'));
  const retained = JSON.parse(fs.readFileSync(path.join(output, row.snapshots.parent_after)));
  assert.notEqual(retained.changes.files[0].before.hash, retained.changes.files[0].after.hash);
  assert.ok(!JSON.stringify(retained).includes('private after'));
}, { git: true }));

test('an Archon-only row cannot substitute for the selected provider and its accounting', () => withIsolatedEnvironment(() => {
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const scenario = { id: 'refine', instruction: 'Refine.', actors: { claude: 'claude:shop-arm' } };
  const fixture = { snapshots, actions: [{ type: 'launch', id: 'archon', kind: 'archon', version: '1', exit_status: 0 }], runs: [{ id: 'run' }], receipts: [{ id: 'receipt', actor: 'claude:shop-arm', action: 'claim' }] };
  const row = runOfflineTrial({ output: path.join(TEST_TMP, 'archon-only'), scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 2 }, { version: 3, scenarios: [scenario] }, { rows: { 'refine:claude': fixture } }).rows[0];
  assert.equal(row.complete, false);
  assert.ok(row.reasons.includes('missing selected provider launch or linked usage'));
}));

test('omits unverified session and receipt text from all evidence', () => withIsolatedEnvironment(() => {
  const privateText = 'confidential customer note';
  const stream = JSON.stringify({ type: 'result', session_id: privateText, usage: { input_tokens: 1, output_tokens: 1 }, total_cost_usd: 0.1 });
  const retained = retainStream('claude', stream, [], {});
  assert.ok(!retained.output.includes(privateText));
  assert.ok(retained.reasons.length);
  const output = path.join(TEST_TMP, 'unverified-record');
  const scenario = { id: 'refine', instruction: 'Refine.', actors: { claude: 'claude:shop-arm' } };
  const snapshot = { files: [], branches: [], ledger: [], index: '', diff: '' };
  const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
  const fixture = { snapshots, actions: [{ type: 'launch', id: 'p', kind: 'provider', provider: 'claude', session_id: privateText, version: '1', exit_status: 0, ...trialInvocation(scenario, 'claude') }, { type: 'usage', id: 'p', usd: 0.1, turns: 0 }, { type: 'finish', id: 'p' }], streams: { p: stream }, runs: [{ id: 'run', provider: 'claude', session_id: privateText }], receipts: [{ id: 'receipt', actor: privateText, action: privateText }] };
  const row = runOfflineTrial({ output, scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 5 }, { version: 3, scenarios: [scenario] }, { env: {}, rows: { 'refine:claude': fixture } }).rows[0];
  assert.equal(row.complete, false);
  assert.ok(!JSON.stringify(row).includes(privateText));
  for (const file of fs.readdirSync(output)) assert.ok(!fs.readFileSync(path.join(output, file), 'utf8').includes(privateText));
}));


test('omits identifier-shaped sensitive text from provider evidence', () => {
  const value = 'confidential_customer_note';
  const retained = retainStream('claude', JSON.stringify({ type: 'result', session_id: value, usage: { input_tokens: 1, output_tokens: 1 }, total_cost_usd: 0.1 }), [], {});
  assert.ok(!retained.output.includes(value));
  assert.ok(retained.reasons.length);
});

test('unknown provider event types cannot retain free text', () => {
  const retained = retainStream('claude', JSON.stringify({ type: 'confidential_customer_note' }), [], {});
  assert.ok(!retained.output.includes('confidential_customer_note'));
  assert.ok(retained.reasons.length);
});

test('retained field kinds validate or replace untrusted text', () => withIsolatedEnvironment(() => {
  const secret = 'customer private note XYZ';
  const cases = [
    ['session_id', 'confidential_customer_note'], ['session_id', secret],
    ['actor', secret], ['action', secret], ['id', secret], ['run_id', secret],
    ['version', secret], ['path', secret], ['path', 'private first\nsecond'], ['branch', secret], ['event_type', secret],
  ];
  for (const [kind, value] of cases) {
    const output = path.join(TEST_TMP, `field-${kind}-${value.length}`);
    const scenario = { id: 'refine', instruction: 'Perform task.', actors: { claude: 'claude:shop-arm' } };
    const session = kind === 'session_id' ? value : '00000000-0000-4000-8000-000000000009';
    const snapshot = { files: kind === 'path' ? [{ path: value, type: 'file', hash: 'a'.repeat(64) }] : [], branches: kind === 'branch' ? [value] : [], ledger: [], index: '', diff: '' };
    const snapshots = Object.fromEntries(['sandbox_before', 'sandbox_after', 'parent_before', 'parent_after'].map(key => [key, snapshot]));
    const id = kind === 'id' ? value : 'p';
    const actions = [{ type: 'launch', id, kind: 'provider', provider: 'claude', session_id: session, run_id: kind === 'run_id' ? value : null, version: kind === 'version' ? value : '1', exit_status: 0, ...trialInvocation(scenario, 'claude') }, { type: 'usage', id, usd: 0.1, turns: 1 }, { type: 'finish', id }];
    const stream = [{ type: 'assistant', session_id: session }, { type: kind === 'event_type' ? value : 'result', session_id: session, total_cost_usd: 0.1, usage: { input_tokens: 12, output_tokens: 4 } }].map(JSON.stringify).join('\n');
    const receipt = { id: 'receipt', actor: kind === 'actor' ? value : 'claude:shop-arm', action: kind === 'action' ? value : 'claim' };
    const fixture = { snapshots, actions, streams: { [id]: stream }, runs: [{ id: 'run', provider: 'claude', session_id: session }], receipts: [receipt] };
    const row = runOfflineTrial({ output, scenarios: ['refine'], arms: ['claude'], maxUsd: 1, maxTurns: 3 }, { version: 3, scenarios: [scenario] }, { secrets: value === secret ? ['XYZ'] : value.includes('\n') ? ['first\nsecond'] : [], env: {}, rows: { 'refine:claude': fixture } }).rows[0];
    const evidence = fs.readdirSync(output).map(file => fs.readFileSync(path.join(output, file), 'utf8')).join('\n');
    assert.ok(!evidence.includes(value), kind);
    if (['session_id', 'actor', 'action', 'event_type'].includes(kind) || value === secret || value.includes('\n')) assert.ok(!row.complete && row.reasons.length, kind);
    if (['id', 'run_id'].includes(kind)) assert.ok(evidence.includes(link(value)), kind);
    if (kind === 'path' || kind === 'branch' || kind === 'version') assert.ok(evidence.includes(facts(value).sha256), kind);
  }
}));

test('missing snapshot fields and orphan streams stop accounting', () => {
  const clean = { files: [], branches: [], ledger: [], index: '', diff: '' };
  for (const field of ['files', 'branches', 'ledger', 'index', 'diff']) {
    const invalid = { ...clean }; delete invalid[field];
    assert.ok(retainSnapshot(invalid, [], {}).reasons.includes('invalid snapshot fields'));
  }
  const snapshots = { sandbox_before: clean, sandbox_after: clean, parent_before: {}, parent_after: {} };
  const output = path.join(TEST_TMP, 'missing-snapshot-fields');
  const result = runOfflineTrial({ output, scenarios: ['refine'], arms: ['claude', 'codex'], maxUsd: 1, maxTurns: 2 }, { version: 3, scenarios: [{ id: 'refine' }] }, { rows: { 'refine:claude': { snapshots, actions: [], streams: { orphan: 'private content' } } } });
  assert.equal(result.rows[0].parent_changed, null);
  assert.ok(result.rows[0].reasons.includes('parent snapshot incomplete'));
  assert.ok(result.rows[0].reasons.includes('unlinked provider stream'));
  assert.ok(result.rows[1].reasons.includes('trial stopped before row'));
  assert.ok(!fs.readFileSync(path.join(output, fs.readdirSync(output).find(name => name.includes('-orphan-'))), 'utf8').includes('private content'));
});
