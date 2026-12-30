// DH-2944: approved work that has waited two hours while no pump starts builds is raised above the approvals and the runs
// to record, and names the hold instead of a start while builds are held. The ranking runs on in-memory parts; only the
// wiring test builds a small real ledger, as brief-moves-pump does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { flowFacts } from '../src/flow-pace.mjs';
import { movesLines, nextMoves, rankMoves } from '../src/brief-moves.mjs';
import { brief, elapsed } from '../src/brief.mjs';
import * as admission from '../src/quota-admission.mjs';
import { monitorStatus } from '../src/pump-monitor.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { hashFile, writeFile, writeJson } from '../src/util.mjs';
import { makeReady, setup, snapshot, task, tmp } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';

process.env.HB_FETCH_WINDOW = '0';

const NOW = '2026-12-25T12:00:00.000Z';
const HOUR = 3600 * 1000;
const at = (hoursAgo) => new Date(Date.parse(NOW) - hoursAgo * HOUR).toISOString();
const age = (since) => elapsed(since, NOW);
const run = (id, hoursAgo) => ({ kind: 'run', run: `${id}-0000-0000`, workflow: 'hornbook-task', task: 'DH-9', status: 'completed', action: 'record', since: at(hoursAgo) });
const ready = (id, hoursAgo) => ({ id, stage: 'READY', stageSince: at(hoursAgo), condition: null, children: [] });
// briefMonitor's answer, cut to the parts the move reads.
const read = (state, { builds = 2, holds = [] } = {}) => ({ pump: { state, reason: 'test', holds }, settings: { builds, grooms: 1, land: true } });

// Three approvals, two runs to record and the given READY tasks, all of which can be built together.
const parts = ({ tasks = [ready('DH-7', 3)], parallel = tasks.map((t) => t.id), pump = read('stopped'), ...extra } = {}) => ({
  as: 'claude:coord', flow: flowFacts([], tasks, NOW), tasks, pump, lane: { lane: null, refused: [] },
  toRecord: [run('aaaaaaaa', 5), run('bbbbbbbb', 4)],
  backlog: { decisions: ['DH-1', 'DH-2', 'DH-3'].map((id) => ({ task: id, kind: 'po-approval' })), plan: { parallel }, claims: [] },
  ...extra,
});
const START = /hb (pump|task next|deliver|run)\b/;
const QUIET = ['record run aaaaaaaa of DH-9', 'record run bbbbbbbb of DH-9', 'approve DH-1 READY', 'approve DH-2 READY', 'approve DH-3 READY'];

test('a task approved three hours ago is among the three printed moves, with its wait and the pump command', () => {
  const tasks = [ready('DH-6', 2.5), ready('DH-7', 3), ready('DH-8', 0.5)];
  for (const privateRoute of [false, true]) {
    const moves = nextMoves(parts({ tasks, privateRoute }), { age });
    const line = movesLines(moves).find((l) => /build/.test(l));
    assert.ok(line, `no build move among the three: ${JSON.stringify(moves.map((m) => m.action))}`);
    assert.match(line, /^ {2}1\. /);
    assert.match(line, /DH-7 has waited 3h 00m for a build and no pump runs/);
    assert.match(line, /3 READY tasks/);
    assert.match(line, /: hb pump --as claude:coord --detach$/);
    assert.equal(moves.length, 3);
  }
  // Exactly two hours is long enough, and the move replaces the one at the end of the ranking.
  const actions = rankMoves(parts({ tasks: [ready('DH-7', 2)] }), { age }).map((m) => m.action);
  assert.equal(actions.filter((a) => /build/.test(a)).length, 1);
  assert.deepEqual(actions.slice(1), QUIET);
});

test('a due landing stays in front of the wait', () => {
  // By hand on a private route; elsewhere the landing starts the pump, which builds too (DH-3132, brief-moves-pump.test.mjs).
  const tasks = [ready('DH-7', 3), { id: 'DH-4', stage: 'VERIFY', condition: null, children: [] }];
  const moves = nextMoves(parts({ tasks, parallel: ['DH-7'], privateRoute: true }), { age });
  assert.equal(moves[0].command, 'hb lane prep DH-4');
  assert.match(moves[1].reason, /^DH-7 has waited 3h 00m/);
});

test('without such a wait, or while a pump starts builds, the list is the same as before', () => {
  const old = { action: 'start 1 build', reason: '1 READY task can be built together now (DH-7); 0 claims in flight', command: 'hb task next --parallel 1' };
  const pumped = (state) => ({ action: 'let the pump start 1 build', reason: `1 READY task can be built together now (DH-7); the pump is ${state} with 2 build places and claims and starts them itself`, command: 'hb watch --all --as claude:coord' });
  const cases = {
    'one hour': [parts({ tasks: [ready('DH-7', 1)] }), old],
    'no readable time': [parts({ tasks: [{ ...ready('DH-7', 3), stageSince: null }] }), old],
    'nothing can be built': [parts({ parallel: [] }), null],
    'another task waits, this one does not': [parts({ tasks: [ready('DH-7', 1), ready('DH-8', 9)], parallel: ['DH-7'] }), old],
    'idle pump': [parts({ pump: read('idle') }), pumped('idle')],
    'working pump': [parts({ pump: read('working') }), pumped('working')],
    'pump held on grooms only': [parts({ pump: read('quota-held', { holds: [{ workflow: 'hornbook-groom', route: 'codex/a', until: null }] }) }), old],
  };
  for (const [name, [p, last]] of Object.entries(cases)) {
    const moves = rankMoves(p, { age });
    assert.deepEqual(moves.slice(0, 5).map((m) => m.action), QUIET, name);
    assert.deepEqual(moves.slice(5), last ? [last] : [], name);
  }
});

test('a pump that runs without starting builds is not told to start again: the builds are claimed by hand', () => {
  for (const [pump, why] of [[read('idle', { builds: 0 }), /the pump is idle without build places/], [read('stalled'), /the pump is stalled/], [undefined, /no pump is known to start builds/]]) {
    const [first] = rankMoves({ ...parts(), pump }, { age });
    assert.match(first.reason, why);
    assert.equal(first.command, 'hb task next --parallel 1');
  }
});

test('held builds: the line names the hold and holds no start command', () => {
  const until = at(-2);
  const hold = (h) => ({ holds: [{ workflow: 'hornbook-task', route: 'claude/opus', until, ...h }] });
  const quotaStop = { level: 'stop', account: 'codex', reset: until };
  const cases = {
    'route hold, stopped pump': [{ pump: read('stopped', hold()) }, `claude/opus is held until ${until}`],
    'route hold, held pump': [{ pump: read('quota-held', hold()) }, `claude/opus is held until ${until}`],
    'route hold, pump with other work': [{ pump: read('working', hold()) }, `claude/opus is held until ${until}`],
    'credits hold': [{ pump: read('stopped', hold({ until: null })) }, 'claude/opus is held until somebody clears it'],
    'usage limit': [{ quotaStop }, `codex, the account builds use, is at its usage limit until ${until}`],
    'usage limit, idle pump': [{ pump: read('idle'), quotaStop: { ...quotaStop, profile: 'work' } }, `the pump is idle but its builds are held; codex, the account builds use with the profile work, is at its usage limit until ${until}`],
  };
  for (const [name, [extra, words]] of Object.entries(cases)) {
    const moves = nextMoves(parts(extra), { age });
    const line = movesLines([moves[0]])[1];
    assert.ok(line.includes(words), `${name}: ${line}`);
    assert.match(line, /DH-7 has waited 3h 00m/, name);
    assert.doesNotMatch(line, START, name);
  }
  // A hold that has run out holds nothing.
  assert.match(rankMoves(parts({ pump: read('stopped', hold({ until: at(1) })) }), { age })[0].command, /^hb pump /);
});

test('only a limit on an account the build uses holds it', () => {
  const rows = [{ account: 'claude', atLimit: true, usedPercent: null, remainingPercent: 0, window: 'five_hour', reset: at(-2) }, { account: 'codex', unknown: true }];
  const stop = (provider) => admission.launchStop({}, null, [{ provider, model: 'm' }], {}, Date.parse(NOW), rows);
  assert.equal(stop('claude')?.account, 'claude');
  assert.equal(stop('codex'), null);
});

const LIMITED = (now, stamp) => `${JSON.stringify({ timestamp: stamp, apiError: 'usage_limit_reached', quotaLimits: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.parse(now) + HOUR } })}\n`;

test('wiring: hb brief takes the wait and the usage limit from its own reads', () => {
  const { project } = snapshot('brief moves build wait one ready task', () => {
    const p = setup(1);
    makeReady(p.project, 'DH-1');
    return p;
  });
  const approved = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'po-decision').at(-1);
  const now = new Date(Date.parse(approved.at) + 3 * HOUR).toISOString();
  const home = tmp();
  const env = { ...process.env, HOME: home, CODEX_HOME: path.join(home, 'codex'), HB_CLAUDE_CONFIG_DIR: '', CLAUDE_CONFIG_DIR: path.join(home, 'claude') };
  const first = () => brief(project, { fetch: false, now, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: 'claude:coord', monitor: read('stopped'), env }).nextMoves[0];
  const free = first();
  assert.match(free?.reason ?? '', /^DH-1 has waited 3h 00m for a build and no pump runs/, JSON.stringify(free));
  assert.equal(free.command, 'hb pump --as claude:coord --detach');
  const sessions = path.join(home, 'claude/projects/p');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, 's.jsonl'), LIMITED(now, approved.at));
  const held = first();
  assert.match(held.reason, /claude, the account builds use, is at its usage limit until/);
  assert.doesNotMatch(JSON.stringify(held), START);
  removeFolder(home);
});

test('the limit is read on the accounts of the profile the builds use, not on the account of the shell', async () => {
  const { project } = snapshot('brief moves build wait one ready task', () => {
    const p = setup(1);
    makeReady(p.project, 'DH-1');
    return p;
  });
  const approved = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'po-decision').at(-1);
  const now = new Date(Date.parse(approved.at) + 3 * HOUR).toISOString();
  const home = tmp();
  // Three account folders: the default profile's, another allowed profile's and the shell's.
  const folder = Object.fromEntries(['main', 'second', 'shell'].map((name) => [name, path.join(home, name)]));
  const workflow = 'hornbook-task';
  const model = { provider: 'claude', model: 'opus', effort: 'high' };
  const variant = 'name: hornbook-task\nnodes:\n  - id: review\n    provider: claude\n    model: opus\n    prompt: review\n';
  const release = path.join(project, '.harness/releases/test');
  const profile = (id) => {
    writeFile(path.join(folder[id], '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: `uuid-${id}` } }));
    writeFile(variantFile(release, id, workflow), variant);
    return { id, modelClass: 'x', accounts: { claude: { claudeConfigDir: folder[id] } }, providers: ['claude'], efforts: { [workflow]: { review: 'high' } },
      models: { [workflow]: { review: model } }, gates: { [workflow]: [] }, sessions: { [workflow]: {} }, stepCaps: {}, variants: { [workflow]: hashFile(variantFile(release, id, workflow)) } };
  };
  const providerProfiles = { runtime: 'profile-selection', failover: false, profiles: [profile('main'), profile('second')] };
  writeJson(path.join(release, 'provider-profiles.json'), providerProfiles);
  writeJson(path.join(release, 'release.json'), { id: 'test', gates: { [workflow]: [] }, sessions: { [workflow]: {} }, archon: { provider: 'claude', effort: 'high', models: { [workflow]: { review: model } } }, providerProfiles });
  writeJson(path.join(project, '.harness/active.json'), { release: 'test' });
  writeFile(path.join(project, '.archon/workflows/hornbook', workflow, `${workflow}.yaml`), variant);
  const env = { ...process.env, HOME: home, CODEX_HOME: path.join(home, 'codex'), HB_CLAUDE_CONFIG_DIR: '', CLAUDE_CONFIG_DIR: folder.shell };
  const first = (limited, monitor) => {
    for (const [name, dir] of Object.entries(folder)) {
      const file = path.join(dir, 'projects/p/s.jsonl');
      if (name === limited) writeFile(file, LIMITED(now, approved.at)); else fs.rmSync(file, { force: true });
    }
    return brief(project, { fetch: false, now, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: 'claude:coord', monitor, env }).nextMoves[0];
  };
  const held = (move, id) => {
    assert.match(move.reason, new RegExp(`claude, the account builds use with the profile ${id}, is at its usage limit until`));
    assert.doesNotMatch(JSON.stringify(move), START);
  };
  // The pump's profile as monitorStatus passes it on from the status file.
  const status = { schema: 1, builds: 2, grooms: 1, land: true, profile: 'second' };
  const { profile: recorded } = await monitorStatus(project, { io: { readStatus: () => status, probe: async () => null, readInFlight: () => ({ runs: [], unavailable: {} }) } });
  assert.equal(recorded, 'second');
  const pumped = (state) => ({ ...read(state), profile: recorded });

  held(first('main', read('stopped')), 'main');
  assert.equal(first('shell', read('stopped')).command, 'hb pump --as claude:coord --detach');
  // A pump that is up is judged on its own profile, or on the default when it names none.
  held(first('second', pumped('idle')), 'second');
  assert.equal(first('main', pumped('idle')).action, 'let the pump start 1 build');
  held(first('main', read('idle')), 'main');
  // The pump command the move prints names no profile, so a stopped pump's last one does not count.
  assert.equal(first('second', pumped('stopped')).command, 'hb pump --as claude:coord --detach');
  removeFolder(home);
});
