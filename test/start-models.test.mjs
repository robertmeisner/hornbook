// hb start names the planned provider profile and the model and effort of each role, from the active release alone
// (DH-2608), and tells the coordinator how to start a stopped pump (DH-3132). The projects are synthetic: no provider, network or real account is used.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { monitorDir, pumpLockAddress } from '../src/pump-status.mjs';
import { routeOf } from '../src/release-target.mjs';
import * as startLines from '../src/start-models.mjs';
import { hashFile, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { advance, fixtures, git, importCommits, makeReady, task } from './backlog-helpers.mjs';
import { privateRoute } from './private-route-fixture.mjs';
import { variant } from './profile-run-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const GUIDE = path.resolve(import.meta.dirname, '../docs/agent-guide.md');
const ASTRA = { provider: 'codex', model: 'gpt-6.3-astra', effort: 'low' };
const OPUS = { provider: 'claude', model: 'opus', effort: 'high' };
const FOLDER = path.join(TEST_TMP, 'private-claude-folder');
const { modelPlanLines } = startLines;
// The generic manifest values, which the plan must never show in place of a step's own.
const STALE = { provider: 'codex', model: 'stale-generic', effort: 'xhigh' };

// The `ready` project with one active release, hashed as a build records it. `change` damages the release afterwards.
function released({ profiles, runtime = 'profile-selection', models, workflows = {}, change, from = fixtures.ready() } = {}) {
  const { project } = from;
  const dir = path.join(project, '.harness/releases/fx-1.0.0');
  fs.mkdirSync(dir, { recursive: true });
  let roster;
  if (profiles) {
    roster = { runtime, failover: false, profiles: Object.entries(profiles).map(([id, own]) => ({
      id, models: own, accounts: { claude: { claudeConfigDir: FOLDER, apiKeyEnv: { anthropic: 'PRIVATE_KEY_NAME' } } }, variants: {},
    })) };
    // One rendered variant, so the roster is verified against its bytes as a real one is.
    const file = path.join(dir, 'provider-profiles', roster.profiles[0].id, 'demo.yaml');
    writeFile(file, variant(OPUS));
    roster.profiles[0].variants.demo = hashFile(file);
    roster.profiles[0].models.demo = { plan: OPUS };
    writeJson(path.join(dir, 'provider-profiles.json'), roster);
  }
  for (const [name, text] of Object.entries(workflows)) writeFile(path.join(dir, 'archon/hornbook', name, `${name}.yaml`), text);
  const release = { id: 'fx-1.0.0', archon: { ...STALE, ...(models && { models }) }, ...(roster && { providerProfiles: roster }) };
  writeJson(path.join(dir, 'release.json'), { ...release, content: treeHash(dir, walk(dir)) });
  writeJson(path.join(project, '.harness/active.json'), { release: 'fx-1.0.0' });
  change?.(dir);
  return project;
}

function startCall(project, args) {
  const env = { ...process.env, HB_HOME: fs.mkdtempSync(path.join(TEST_TMP, 'start-models-home-')) };
  for (const name of ['HB_ACTOR', 'HB_READONLY', 'HB_PROJECT']) delete env[name];
  return { env, words: [HB, 'start', '--no-fetch', ...args, '--project', project] };
}
function start(project, ...args) {
  const { env, words } = startCall(project, args);
  const res = spawnSync(process.execPath, words, { encoding: 'utf8', env, windowsHide: true, timeout: 60000 });
  assert.equal(res.status, 0, res.stderr);
  return res;
}
// The plan's lines on the screen: its headline and the indented lines under it.
function plan(stdout) {
  const lines = stdout.trimEnd().split('\n');
  const at = lines.findIndex((l) => l.startsWith('model plan'));
  assert.ok(at > 0, `hb start names no model plan:\n${stdout}`);
  return lines.slice(at);
}

const MIXED = {
  'hornbook-task': { implement: ASTRA, 'implement-continue': ASTRA, fix: ASTRA, review: OPUS },
  'hornbook-recheck': { review: OPUS },
  'hornbook-groom': { draft: OPUS, 'grill-structure': OPUS, synthesize: { ...OPUS, effort: 'medium' } },
};

test('hb start shows the default profile with the model and effort of build, review and groom, and no account', () => {
  const project = released({ profiles: { mixed: MIXED, other: { 'hornbook-task': { implement: OPUS, review: OPUS } } }, models: { 'hornbook-task': { implement: STALE, review: STALE } } });
  const ledger = 'refs/remotes/origin/hb/backlog';
  const settings = JSON.parse(git(project, 'show', ledger + ':hb.json'));
  importCommits(project, ledger, [{ files: { 'hb.json': JSON.stringify({ ...settings, integration: 'hb/integration' }) } }]);
  importCommits(project, 'refs/remotes/origin/hb/integration', [{ files: {
    '.harness/ledger.json': '{"release":"fx-0.9.0"}', '.harness/active.json': '{"release":"fx-0.9.0"}',
  } }]);
  const { stdout } = start(project);
  assert.match(stdout, /fx-1\.0\.0.*origin\/hb\/integration.*fx-0\.9\.0/);
  assert.deepEqual(plan(stdout).slice(0, 4), [
    'model plan (release fx-1.0.0; the default, not confirmed by a run): profile mixed; --profile selects another',
    '  build, fix: codex gpt-6.3-astra, low effort',
    '  review, recheck, groom draft, groom grill-structure: claude opus (alias), high effort',
    '  groom synthesize: claude opus (alias), medium effort',
  ]);
  assert.match(stdout, /^hb \S+ .*\nhb start: /, 'the version line and the start screen still come first');
  const shown = plan(stdout).join('\n');
  for (const secret of [FOLDER, TEST_TMP, 'PRIVATE_KEY_NAME', 'stale-generic']) assert.ok(!shown.includes(secret), secret);
  const json = start(project, '--json');
  assert.equal(typeof JSON.parse(json.stdout), 'object');
  assert.doesNotMatch(json.stdout + json.stderr, /model plan|default task/i);
});

test('hb start says the plan is unavailable when the release cannot give one, and still starts', () => {
  const [line, ...rest] = plan(start(released({ profiles: { mixed: MIXED }, change: (dir) => fs.rmSync(path.join(dir, 'provider-profiles.json')) })).stdout);
  assert.equal(line, 'model plan: unavailable (release fx-1.0.0 is damaged); tell the person the planned models are unknown');
  assert.deepEqual(rest, []);
});

test('the guide has the agent say its model and the plan first, with an explicit choice over the default', () => {
  const rule = fs.readFileSync(GUIDE, 'utf8').split('\n').find((l) => l.startsWith('**Say which models.**')) ?? '';
  for (const part of [/first message/, /new batch/, /change before switching/, /mismatch/, /unknown/, /never .*(?:account|key)/i, /`--profile`.* wins over /, /alias/, /Example: .*You chose `claude-subscription`, not the default `codex-builds`/]) assert.match(rule, part);
});

test('a release that cannot select a profile shows its own steps, and names what it does not record', () => {
  const lines = modelPlanLines(released({ profiles: { mixed: MIXED }, runtime: 'roster-only', models: { 'harness-task': { implement: { provider: 'claude', model: 'claude-opus-5-6' } } } }));
  assert.deepEqual(lines.slice(0, 3), [
    'model plan (release fx-1.0.0; the default, not confirmed by a run): no provider profile',
    '  build: claude claude-opus-5-6, effort not recorded',
    '  review: model not recorded',
  ]);
});

// A workflow as a build without a model map writes it: one choice at the top, and an effort only on a step with its own.
const written = (name, steps) => [
  `name: ${name}`, 'provider: codex', 'model: gpt-6.1-terra', 'effort: high', 'nodes:',
  '  - id: provenance', '    bash: |', '      true',
  ...steps.flatMap(([id, effort]) => [`  - id: ${id}`, ...(effort ? [`    effort: ${effort}`] : []), '    prompt: |', '      model: not-a-setting']),
  '',
].join('\n');

test('a release without a model map shows the choice its workflows were written with', () => {
  const workflows = {
    'hornbook-task': written('hornbook-task', [['implement'], ['implement-continue'], ['review-r1'], ['fix-r1'], ['review-r2'], ['fix-r2']]),
    'hornbook-recheck': written('hornbook-recheck', [['review']]),
    'hornbook-groom': written('hornbook-groom', [['draft-r1'], ['grill-risk-r1'], ['synthesize-r1', 'medium'], ['draft-r2'], ['grill-risk-fresh-r2'], ['synthesize-fresh-r2', 'medium']]),
  };
  const windows = Object.fromEntries(Object.entries(workflows).map(([name, text]) => [name, text.replaceAll('\n', '\r\n')]));
  for (const files of [workflows, windows]) {
    const lines = modelPlanLines(released({ workflows: files }));
    assert.deepEqual(lines, [
      'model plan (release fx-1.0.0; the default, not confirmed by a run): no provider profile',
      '  build, fix, review, recheck, groom draft, groom grill-risk: codex gpt-6.1-terra, high effort',
      '  groom synthesize: codex gpt-6.1-terra, medium effort',
      '  in your first message, tell the person this plan and the model you run on yourself; say when either changes',
    ]);
  }
});

test('workflow files that name no model leave the plan unavailable', () => {
  const bare = written('hornbook-task', [['implement'], ['review-r1']]).replace(/^(?:provider|model|effort): .*\n/gm, '');
  const lines = modelPlanLines(released({ workflows: { 'hornbook-task': bare } }));
  assert.deepEqual(lines, ['model plan: unavailable (release fx-1.0.0 records no model per step); tell the person the planned models are unknown']);
});

test('every unreadable case is one plain line that names no folder and never the generic manifest model', () => {
  const rewrite = (dir, edit) => {
    const file = path.join(dir, 'release.json');
    writeJson(file, edit(JSON.parse(fs.readFileSync(file, 'utf8'))));
  };
  const cases = [
    [released(), /records no model per step/],
    [released({ profiles: { mixed: MIXED }, change: (dir) => rewrite(dir, (r) => ({ ...r, providerProfiles: { ...r.providerProfiles, failover: true } })) }), /provider profiles of release fx-1\.0\.0 cannot be verified/],
    [released({ change: (dir) => fs.rmSync(dir, { recursive: true }) }), /not in this checkout/],
    [released({ change: (dir) => fs.writeFileSync(path.join(dir, '../../active.json'), '{') }), /cannot be read/],
    [released({ change: (dir) => writeJson(path.join(dir, '../../active.json'), {}) }), /no active release/],
  ];
  for (const [project, why] of cases) {
    const lines = modelPlanLines(project);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^model plan: unavailable \(/);
    assert.match(lines[0], why);
    assert.ok(!lines[0].includes(TEST_TMP) && !lines[0].includes('stale-generic'), lines[0]);
  }
});

// Calls `body` while a stand-in holds the project's pump lock and its status says the pump sleeps; `started` is how it was started.
async function whilePumpRuns(project, started, body) {
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(monitorDir(project), 'pump-status.json'), JSON.stringify({ schema: 1, pid: 4242, phase: 'sleeping', phaseAt: at, startedAt: at, lastCycleAt: at, intervalMs: 60000, held: [], ...started }));
  const pump = net.createServer((s) => { s.on('error', () => {}); s.end('4242\n'); });
  await new Promise((resolve, reject) => { pump.once('error', reject); pump.listen(pumpLockAddress(project, { bind: true }), resolve); });
  try { return await body(); } finally { await new Promise((resolve) => pump.close(resolve)); }
}

test('hb start tells who coordinates open tasks to start a stopped pump, and nobody else (DH-3132)', async () => {
  const project = released();
  const line = 'pump: stopped (no pump has run); start it with hb pump --as claude:coord --land --continuous --detach';
  const { stdout } = start(project, '--as', 'claude:coord');
  assert.equal(stdout.split('\n').filter((l) => l === line).length, 1, stdout);
  assert.doesNotMatch(start(project, '--as', 'codex:w1').stdout, /^pump: /m);
  assert.equal(await startLines.stoppedPumpLine(project, 'claude:coord'), line);

  // Silent while a pump holds the lock, and on a private route, where the pump lands nothing.
  await whilePumpRuns(project, {}, async () => assert.equal(await startLines.stoppedPumpLine(project, 'claude:coord'), null));
  const own = path.join(project, '../own.git');
  git(project, 'init', '-q', '--bare', own);
  git(project, 'remote', 'add', 'hb-private', own);
  writeJson(path.join(project, 'harness.json'), { workflowRemote: 'hb-private' });
  assert.equal(routeOf(project).route?.alias, 'hb-private');
  assert.equal(await startLines.stoppedPumpLine(project, 'claude:coord'), null);
});

test('hb start begins a finished task with the pump, and names its command once (DH-3136)', async () => {
  const PUMP = 'hb pump --as claude:coord --land --continuous --detach';
  // The lines under `next, for DH-1 at VERIFY:`.
  const next = (stdout) => {
    const lines = stdout.split('\n'), at = lines.indexOf('next, for DH-1 at VERIFY:');
    assert.ok(at > 0, stdout);
    return lines.slice(at + 1, lines.findIndex((l, i) => i > at && !l.startsWith('  '))).map((l) => l.slice(2));
  };
  const one = fixtures.at('VERIFY'), two = fixtures.tasks(2);
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(two.project, id);
    task(two.project, ['claim', id], { as: 'codex:w1' });
    advance(two.project, id, 'VERIFY');
  }
  const byHand = (ids) => [`hb lane prep ${ids}`, 'hb lane check', 'hb lane land --as claude:coord'];
  for (const [from, ids] of [[one, 'DH-1'], [two, 'DH-1 DH-2']]) {
    const { stdout } = start(released({ from }), '--as', 'claude:coord');
    assert.deepEqual(next(stdout), [PUMP, 'for a task that has to land now:', ...byHand(ids)]);
    assert.equal(stdout.split(PUMP).length, 2, stdout);
    assert.match(stdout, /^pump: stopped \(no pump has run\)$/m);
  }
  // hb start runs beside this process, which answers for the pump's lock.
  const { project } = two;
  const beside = async (dir) => {
    const { env, words } = startCall(dir, ['--as', 'claude:coord']);
    const child = spawn(process.execPath, words, { env, windowsHide: true, timeout: 60000 });
    const out = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (text) => { out[name] += text; });
    const [status] = await once(child, 'close');
    assert.equal(status, 0, out.stderr);
    return out.stdout;
  };
  const running = (started, dir = project) => whilePumpRuns(project, { builds: 1, grooms: 1, ...started }, async () => next(await beside(dir)));
  assert.deepEqual(await running({ land: true }), ['the pump lands DH-1 and DH-2; nothing to do by hand']);
  assert.deepEqual(await running({ land: false }), byHand('DH-1 DH-2'));
  // DH-3147: as hb brief says it, after a failed conflict repair, and where a lane with the task is open and no pump runs.
  const asked = { at: new Date().toISOString(), open: [{ key: 'repair:DH-1:1798686796815', tasks: ['DH-1'], text: 'test', at: new Date().toISOString() }] };
  assert.deepEqual(await running({ land: true, requests: asked }), ['the pump waits for a repair or a decision before it lands DH-1; hb brief shows its request under "open requests of the pump"; the pump lands DH-2']);
  // DH-3170: nor is a task said to land whose yes was taken back.
  const reviewed = task(project, ['show', 'DH-1', '--json']).derived.reviewedHead;
  task(project, ['land-yes', `DH-1@${reviewed}`], { as: 'claude:coord' });
  task(project, ['land-yes', 'DH-1', '--take-back', '--reason', 'a doubt'], { as: 'claude:coord' });
  assert.deepEqual(await running({ land: true }), [`the yes to landing DH-1 was taken back, so the pump leaves it out until that is given again: hb task land-yes DH-1@${reviewed} --as claude:coord; the pump lands DH-2`]);
  const checkDoubt = (output) => {
    assert.ok(output.includes(`hb task land-yes DH-1@${reviewed} --as claude:coord`), output);
    assert.match(output, /a doubt/);
    assert.doesNotMatch(output, /hb lane prep DH-1/);
  };
  checkDoubt(start(project, '--as', 'claude:coord', '--json').stdout);
  writeFile(path.join(project, 'harness.json'), '<<<<<<< HEAD\n');
  checkDoubt(start(project, '--as', 'claude:coord').stdout);
  fs.rmSync(path.join(project, 'harness.json'));
  const current = statePath(project, 'integration/lane/current.json');
  writeJson(current, { v: 1, id: 'lane-1-ab', integration: 'main', base: 'b'.repeat(40), worktree: `${project}-lane`, steps: [{ task: 'DH-1', merge: 'a'.repeat(40) }], conflicts: [], result: null, pushed: null, at: asked.at });
  assert.deepEqual(next(start(project, '--as', 'claude:coord').stdout), ['hb lane check']);
  fs.rmSync(current);
  writeJson(path.join(project, 'harness.json'), { pump: { landAfterYes: true } });
  assert.deepEqual(await running({ land: true }), ["the pump lands DH-1 and DH-2 after the coordinator's yes; hb brief lists each reviewed commit that still waits for one"]);
  // From a linked worktree the primary checkout's settings count; the worktree's own manifest may hold conflict markers.
  const linked = `${project}-linked`;
  git(project, 'worktree', 'add', '-q', '--detach', linked);
  fs.cpSync(path.join(project, '.harness'), path.join(linked, '.harness'), { recursive: true });
  writeFile(path.join(linked, 'harness.json'), '<<<<<<< HEAD\n');
  const at = new Date().toISOString(), requests = { at, open: [{ key: 'land:failed:DH-1@abc', tasks: ['DH-1'], text: 'test', at }] };
  assert.deepEqual(await running({ land: true, requests }, linked), ['the pump waits for a repair or a decision before it lands DH-1; hb brief shows its request under "open requests of the pump"; the pump lands DH-2 after the coordinator\'s yes; hb brief lists each reviewed commit that still waits for one']);

  writeJson(path.join(one.project, 'harness.json'), {});
  git(one.project, 'add', 'harness.json');
  privateRoute(one);
  task(one.project, ['list']); // fetches the private remote
  assert.deepEqual(next(start(one.project, '--as', 'claude:coord').stdout), byHand('DH-1'));
});

test('a human at the terminal gets the model plan without the agent talking points', () => {
  const project = released({ models: MIXED });
  const result = start(project, '--as', 'human:pat');
  assert.match(result.stdout, /^you: human:pat:/m);
  assert.match(result.stdout, /^model plan/m);
  assert.doesNotMatch(result.stdout, /role card:|tell the person|ask the person|^load:|^never:/m);
  assert.match(result.stdout.split('\n').slice(0, 6).join('\n'), /^next: .*hb report/m);
  const old = released();
  assert.doesNotMatch(start(old, '--as', 'human:pat').stdout, /tell the person|ask the person/);
  assert.match(start(old, '--as', 'claude:coord').stdout, /tell the person the planned models are unknown/);
});
