// DH-1408: the acceptance packet runs the allowed commands its criteria name on the integrated head and shows each result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { deliver } from '../src/deliver.mjs';
import { releasePath } from '../src/project.mjs';
import { sharedWorkflowFile, statePath } from '../src/names.mjs';
import { writeJson } from '../src/util.mjs';
import { sealRelease } from './release-fixture.mjs';

// The packet's commands take a short heavy-check slot (DH-2206): keep it in a private store, never the person's.
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'dh-1398-home-'));
const VERIFY = 'receipts/DH-1/verify/01.json';
const DELEGATION = 'receipts/_global/delegation/01.json';
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const criteria = (...commands) => commands.map((c) => ({ checked: false, text: c === null ? 'The guide names the option.' : `\`${c}\`: red before, green after.` }));

// A real repository at ACCEPTANCE whose verify receipt names its HEAD; the ledger reads are stubbed.
function fixture(acceptance, { files = {}, singleTest, limit, setup, lfs, integrated } = {}) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'packet-'));
  git(project, 'init', '-q');
  for (const [file, body] of Object.entries({ 'test/x.test.mjs': '', ...files })) {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), body);
  }
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'head');
  const head = git(project, 'rev-parse', 'HEAD');
  writeJson(statePath(project, 'active.json'), { release: 'r1' });
  const shared = (name) => sharedWorkflowFile(releasePath(project, 'r1'), name);
  writeJson(shared('check-tiers.json'), { full: { test: 'npm test' }, ...(singleTest && { singleTest }) });
  writeJson(shared('checks.json'), { test: 'npm test' });
  if (limit) writeJson(shared('check-limit.json'), { seconds: limit });
  if (setup) writeJson(shared('check-setup.json'), setup);
  if (lfs) writeJson(shared('lfs.json'), lfs);
  sealRelease(releasePath(project, 'r1'));
  const receipts = {
    [VERIFY]: { task: 'DH-1', type: 'verify', run: 'source-1', integration: 'main', integrated: integrated ?? head, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }] },
    [DELEGATION]: { task: '*', type: 'delegation', role: 'owner', delegate: 'codex:worker', scope: '*', actor: { kind: 'human', id: 'human:owner' } },
  };
  const writes = [];
  const runs = [];
  const deps = {
    recordAdmission: () => {}, sayAdmission: () => {}, now: () => '2026-01-01T00:00:00.000Z', refreshRefs: () => ({ ok: true }),
    task: (_p, args) => {
      if (args[0] === 'show') return { ledger: 'l', version: 'v', meta: { coordinator: 'codex:worker', po: 'human:po', owner: 'human:owner' }, sections: { acceptance } };
      if (args[0] === 'history') return { ledger: 'l', history: args[args.indexOf('--task') + 1] === '*' ? [{ task: '*', type: 'delegation', receipt: DELEGATION }] : [{ task: 'DH-1', type: 'verify', receipt: VERIFY }] };
      if (args[0] === 'status') return { ledger: 'l', version: 'v', stage: 'ACCEPTANCE', claim: { actor: { id: 'codex:worker' } }, open: { task: [], code: [] }, children: [] };
      writes.push(args);
      throw new Error(`unexpected task call ${args.join(' ')}`);
    },
    readReceipt: (_p, _l, file) => receipts[file],
    runs: () => ({ runs: [], total: 0 }), readJournals: () => [], deliveryRuns: () => [],
    launch: async () => { throw new Error('no launch at acceptance'); }, resume: async () => { throw new Error('no resume at acceptance'); },
    acceptanceRunner: (call) => { runs.push(call); return { exitCode: /bad/.test(call.argv.join(' ')) ? 1 : 0, timedOut: false, output: 'line\n'.repeat(30) }; },
  };
  return { project, head, deps, writes, runs };
}
const deliverAt = (f) => deliver(f.project, 'DH-1', 'codex:worker', f.deps);
// The packet's results list; before DH-1408 the packet had none.
const resultsOf = async (f) => {
  const result = await deliverAt(f);
  assert.equal(result.outcome, 'acceptance-required');
  assert.ok(Array.isArray(result.packet.acceptanceChecks.results), 'packet.acceptanceChecks.results is a list');
  return result.packet.acceptanceChecks.results;
};
const worktrees = (project) => git(project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree '));

test('an allowed criterion command shows its exit status; curl is not run and never reaches the runner', async () => {
  const f = fixture(criteria('node --test test/x.test.mjs', 'curl http://example.invalid', null));
  const [node, curl, none] = await resultsOf(f);
  assert.deepEqual({ ...node, output: undefined }, { criterion: 1, command: 'node --test test/x.test.mjs', status: 'pass', exitCode: 0, timedOut: false, output: undefined });
  // The tail keeps the last 20 lines.
  assert.equal(node.output, 'line\n'.repeat(20).trimEnd());
  assert.equal(curl.status, 'not run');
  assert.equal(curl.command, 'curl http://example.invalid');
  assert.match(curl.reason, /not an allowed command/);
  assert.equal(none.status, 'not run');
  assert.equal(none.command, null);
  assert.deepEqual(f.runs.map((r) => r.argv), [['node', '--test', 'test/x.test.mjs']]);
  assert.equal(f.runs[0].run, `acceptance-${f.head.slice(0, 12)}`);
  assert.equal(f.runs[0].limitSeconds, 600);
});

// DH-1465: quoted output before the command no longer hides it; with no allowed span the first spaced one is named.
test('a later allowed command in the criterion runs', async () => {
  const f = fixture([
    { checked: false, text: '`hb deliver` prints `ok: false`; `node --test test/x.test.mjs` passes.' },
    { checked: false, text: '`hb deliver` prints `ok: false`; `curl http://example.invalid` is not run.' },
  ]);
  const [later, none] = await resultsOf(f);
  assert.equal(later.status, 'pass');
  assert.equal(later.command, 'node --test test/x.test.mjs');
  assert.deepEqual(f.runs.map((r) => r.argv), [['node', '--test', 'test/x.test.mjs']]);
  assert.equal(none.status, 'not run');
  assert.equal(none.command, 'hb deliver');
  assert.match(none.reason, /not an allowed command/);
});

test('a failing allowed command shows fail, still asks for acceptance and changes no stage', async () => {
  const f = fixture(criteria('node --test test/bad.test.mjs'));
  const [bad] = await resultsOf(f);
  const result = await deliverAt(f);
  assert.equal(result.outcome, 'acceptance-required');
  assert.equal(result.status.stage, 'ACCEPTANCE');
  assert.deepEqual(f.writes, []);
  assert.equal(bad.status, 'fail');
  assert.equal(bad.exitCode, 1);
});

test('a test file that never ends fails at the limit with timedOut, and the worktree is removed, also when the runner throws', async () => {
  const hang = 'setInterval(() => {}, 1000);\n';
  const ok = "import { test } from 'node:test'; test('ok', () => {});\n";
  const f = fixture(criteria('node --test test/hang.test.mjs', 'node --test test/ok.test.mjs'), { files: { 'test/hang.test.mjs': hang, 'test/ok.test.mjs': ok }, limit: 1 });
  delete f.deps.acceptanceRunner;
  const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('hb-acceptance-'));
  const [timed, next] = await resultsOf(f);
  assert.equal(timed.status, 'fail');
  assert.equal(timed.timedOut, true);
  // The one-second limit holds for the good file too, and a busy machine may need longer to start it.
  assert.equal(next.status, next.timedOut ? 'fail' : 'pass', next.reason ?? next.output);
  const good = fixture(criteria('node --test test/ok.test.mjs'), { files: { 'test/ok.test.mjs': ok } });
  delete good.deps.acceptanceRunner;
  const [passed] = await resultsOf(good);
  assert.equal(passed.status, 'pass', passed.output);
  assert.equal(passed.exitCode, 0);
  assert.equal(worktrees(f.project).length, 1);
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('hb-acceptance-')), before);

  let cwd;
  f.deps.acceptanceRunner = (call) => { cwd = call.cwd; throw new Error('runner broke'); };
  const [thrown] = await resultsOf(f);
  assert.equal(thrown.status, 'not run');
  assert.match(thrown.reason, /runner broke/);
  assert.ok(cwd && !fs.existsSync(cwd));
  assert.equal(worktrees(f.project).length, 1);
});

// DH-1811: the packet's commands never see the coordinator's provider keys.
test('a criterion command run by the real runner finds no provider key the parent environment holds', async () => {
  const probe = "import { test } from 'node:test'; import assert from 'node:assert/strict';\n"
    + "test('no keys', () => { assert.deepEqual(['DEEPSEEK_API_KEY', 'ANTHROPIC_API_KEY'].filter((k) => k in process.env), []); });\n";
  const f = fixture(criteria('node --test test/keys.test.mjs'), { files: { 'test/keys.test.mjs': probe } });
  delete f.deps.acceptanceRunner;
  const saved = { DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
  Object.assign(process.env, { DEEPSEEK_API_KEY: 'fixture-deepseek', ANTHROPIC_API_KEY: 'fixture-anthropic' });
  try {
    const [keys] = await resultsOf(f);
    assert.equal(keys.status, 'pass', keys.output);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('the release singleTest command runs for one test file, and npm test is not run', async () => {
  const f = fixture(criteria('npm test -- test/x.test.mjs', 'npm test'), { singleTest: ['npm', 'test', '--', '{test}'] });
  const [single, suite] = await resultsOf(f);
  assert.equal(single.status, 'pass');
  assert.equal(suite.status, 'not run');
  assert.match(suite.reason, /whole suite/);
  assert.deepEqual(f.runs.map((r) => r.argv), [['npm', 'test', '--', 'test/x.test.mjs']]);
});

test('commands outside the allowed forms never run, and of six allowed commands only five run', async () => {
  const outside = ['node --test --watch test/x.test.mjs', 'node --test lib/x.test.mjs', 'node --test test/../x.test.mjs', 'node --test test/x.test.mjs;touch y', 'node --test $(id)'];
  const allowed = [1, 2, 3, 4, 5, 6].map((n) => `node --test test/n${n}.test.mjs`);
  const f = fixture(criteria(...outside, ...allowed));
  const results = await resultsOf(f);
  assert.deepEqual(results.slice(0, 5).map((r) => r.status), Array(5).fill('not run'));
  assert.deepEqual(f.runs.map((r) => r.argv[2]), allowed.slice(0, 5).map((c) => c.split(' ')[2]));
  assert.deepEqual(results.slice(5, 10).map((r) => r.status), Array(5).fill('pass'));
  assert.equal(results[10].status, 'not run');
  assert.equal(results[10].reason, 'over the limit of 5');
});

test('a release check setup or an integrated commit missing locally shows every command as not run', async () => {
  const setup = fixture(criteria('node --test test/x.test.mjs'), { setup: ['npm', 'ci'] });
  const [s] = await resultsOf(setup);
  assert.equal(s.status, 'not run');
  assert.match(s.reason, /setup/);
  const missing = fixture(criteria('node --test test/x.test.mjs'), { integrated: 'a'.repeat(40) });
  const [m] = await resultsOf(missing);
  assert.equal(m.status, 'not run');
  assert.match(m.reason, /not in the local repository/);
  assert.deepEqual([...setup.runs, ...missing.runs], []);
});

test('with a list of Git LFS files and no setup of the project the commands run when the list is empty, else the reason names the list', async () => {
  const LIST = ['node', '.archon/workflows/hornbook/.shared/lfs-needs.mjs', 'setup'];
  const first = async (options) => (await resultsOf(fixture(criteria('node --test test/x.test.mjs'), options)))[0];
  const committed = (needs) => ({ files: { 'hornbook.json': JSON.stringify({ lfs: { needs } }) } });
  const released = (needs) => ({ lfs: { runs: 'pointers', needs } });
  assert.equal((await first({ setup: LIST, ...released([]) })).status, 'pass');
  assert.equal((await first({ setup: LIST, ...released(['a.mp4']), ...committed([]) })).status, 'pass', 'the list is the one of the integrated commit');
  for (const named of [released(['a.mp4']), { ...released([]), ...committed(['a.mp4']) }]) {
    const r = await first({ setup: LIST, ...named });
    assert.equal(r.status, 'not run');
    assert.match(r.reason, /lfs\.needs/);
  }
  assert.match((await first({ setup: [...LIST, 'npm', 'ci'], ...released([]) })).reason, /configures a check setup/);
});

// DH-1716: a test file named without its folder is listed by the one path the integrated commit tracks with that name.
const checksOf = async (f) => {
  const result = await deliverAt(f);
  assert.equal(result.outcome, 'acceptance-required');
  const { files, commands, unresolved } = result.packet.acceptanceChecks;
  return { files, commands, unresolved };
};

test('a bare test file name is listed and commanded by its one tracked path', async () => {
  const full = 'plugins/p/server/test/daily-check-tools.test.ts';
  const f = fixture([{ checked: false, text: '`daily-check-tools.test.ts` passes.' }], { files: { [full]: '' }, singleTest: ['npm', 'test', '--', '{test}'] });
  assert.deepEqual(await checksOf(f), { files: [full], commands: [`npm test -- ${full}`], unresolved: [] });
});

test('a bare test file name no tracked file has is unresolved and gets no command', async () => {
  const f = fixture([{ checked: false, text: '`gone.test.mjs` passes.' }], { singleTest: ['npm', 'test', '--', '{test}'] });
  assert.deepEqual(await checksOf(f), { files: [], commands: [], unresolved: [{ name: 'gone.test.mjs', reason: 'no tracked file has this name', matches: [] }] });
});

test('a bare test file name several tracked files have is unresolved with each match', async () => {
  const f = fixture([{ checked: false, text: '`dup.test.mjs` passes.' }], { files: { 'b/dup.test.mjs': '', 'a/dup.test.mjs': '' }, singleTest: ['npm', 'test', '--', '{test}'] });
  assert.deepEqual(await checksOf(f), { files: [], commands: [], unresolved: [{ name: 'dup.test.mjs', reason: 'several tracked files have this name', matches: ['a/dup.test.mjs', 'b/dup.test.mjs'] }] });
});

test('a bare test file name is unresolved when the integrated commit is not in the local repository', async () => {
  const f = fixture([{ checked: false, text: '`x.test.mjs` and `test/x.test.mjs` pass.' }], { integrated: 'a'.repeat(40) });
  const { files, unresolved } = await checksOf(f);
  assert.deepEqual(files, ['test/x.test.mjs']);
  assert.deepEqual(unresolved, [{ name: 'x.test.mjs', reason: 'the integrated commit is not in the local repository', matches: [] }]);
});

test('a bare name and its full path named together give one entry', async () => {
  const f = fixture([{ checked: false, text: '`x.test.mjs` and `test/x.test.mjs` pass.' }]);
  assert.deepEqual((await checksOf(f)).files, ['test/x.test.mjs']);
});

test('a test path with a folder the integrated commit does not hold is unresolved and gets no command (DH-2213)', async () => {
  const f = fixture([{ checked: false, text: '`test/real.test.mjs` and `test/sub/missing.test.mjs` pass.' }], { files: { 'test/real.test.mjs': '' }, singleTest: ['npm', 'test', '--', '{test}'] });
  assert.deepEqual(await checksOf(f), { files: ['test/real.test.mjs'], commands: ['npm test -- test/real.test.mjs'], unresolved: [{ name: 'test/sub/missing.test.mjs', reason: 'no tracked file at this path', matches: [] }] });
});

test('a test path with a folder is listed as written when the integrated commit is not in the local repository', async () => {
  const f = fixture([{ checked: false, text: '`test/sub/missing.test.mjs` passes.' }], { integrated: 'a'.repeat(40) });
  assert.deepEqual(await checksOf(f), { files: ['test/sub/missing.test.mjs'], commands: [], unresolved: [] });
});
