// DH-2929: an attempt that a usage limit, empty credits, a missing sign-in or workflow plugins that are not ready kept
// from running gets no card: hb bench-replay run stops there and --resume starts that attempt again. An attempt that ran
// and failed keeps its unsolved card. Stand-in claude and hb programs on PATH; no network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, git, tmp } from './backlog-helpers.mjs';
import { replayEnv } from './bench-replay-standins.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HELD = ['test/add.test.mjs'];
const ADD_FIX = 'export const add = (a, b) => a + b;\n';
const CHECK = "import { readdirSync } from 'node:fs';\nfor (const f of readdirSync('test')) await import('./test/' + f);\n";

function commit(project, files) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true });
    fs.writeFileSync(path.join(project, f), text);
  }
  git(project, 'add', '--', ...Object.keys(files));
  git(project, 'commit', '-qm', Object.keys(files).join(' '));
  return git(project, 'rev-parse', 'HEAD');
}

let shared;
const fixture = () => shared ??= (() => {
  const { project } = fixtures.tasks(2);
  const baseline = commit(project, {
    'hornbook.json': JSON.stringify({ checkTiers: { full: { test: 'node run-all.mjs' }, singleTest: ['node', '{test}'] } }),
    'run-all.mjs': CHECK, 'src/add.mjs': 'export const add = (a, b) => a - b;\n', 'test/base.test.mjs': '',
  });
  const accepted = commit(project, {
    'src/add.mjs': ADD_FIX, 'test/add.test.mjs': "import assert from 'node:assert';\nimport { add } from '../src/add.mjs';\nassert.equal(add(2, 3), 5);\n",
  });
  const setOf = (...ids) => {
    const file = path.join(tmp(), 'set.json');
    fs.writeFileSync(file, JSON.stringify({ tasks: ids.map((id) => ({ id, title: `Task ${id}`, baseline, accepted, tests: HELD, size: 'M', kind: 'code' })) }));
    return file;
  };
  return { project, one: setOf('DH-1'), two: setOf('DH-1', 'DH-2') };
})();

// One call: `stop` is how the stand-ins end the attempt; without it both arms write the accepted fix.
function replay(work, stop, ...args) {
  const out = tmp();
  const fix = { 'src/add.mjs': ADD_FIX };
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'bench-replay', 'run', '--project', fixture().project, '--work', work, ...args], {
    encoding: 'utf8', windowsHide: true,
    env: {
      ...replayEnv(), HB_REPLAY_FIXTURE_OUT: out, HB_REPLAY_FIXTURE_HELD: JSON.stringify(HELD),
      HB_REPLAY_FIXTURE_FIX: JSON.stringify({ harness: fix, direct: fix }), HB_REPLAY_FIXTURE_STOP: JSON.stringify(stop ?? {}),
    },
  });
  const log = path.join(out, 'calls.jsonl');
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...res, calls, programs: [...new Set(calls.map((c) => c.prog))].sort() };
}
const start = (work, stop, set = fixture().one) => replay(work, stop, '--set', set, '--model', 'claude/replay-model');
const resume = (work, stop) => replay(work, stop, '--resume');
const workDir = () => path.join(tmp(), 'work with spaces');
const cards = (work) => fs.readdirSync(path.join(work, 'cards')).sort();
const solved = (work, arm) => JSON.parse(fs.readFileSync(path.join(work, 'cards', `DH-1-${arm}.json`), 'utf8')).solved;

const quotaStop = (state) => ({ schema: 1, run: 'run-2', occurrence: `${state === 'paused' ? 'pause' : 'failed'}:1`, state, complete: true, steps: [{ step: 'implement', provider: 'claude' }] });
// The hb run --wait answer of a run that stopped in the build, and what its run record holds.
const build = (body, record = {}) => ({ hb: { at: 'hornbook-task', code: body.verdict === 'paused' ? 0 : 1, body, record } });
const session = (result, extra = {}) => ({ claude: { code: 1, stderr: '', events: [{ type: 'result', subtype: 'success', is_error: true, result, session_id: 's', total_cost_usd: 0.1, usage: { input_tokens: 1, output_tokens: 1 }, ...extra }] } });

const LIMITED = build({ verdict: 'paused', problems: [], quotaStops: [quotaStop('paused')] }, { quotaPaused: true });
const CAUSES = [
  { name: 'a usage limit', cause: /usage limit/, harness: LIMITED, direct: session("You've hit your session limit · resets 3pm (UTC)") },
  {
    name: 'empty credits', cause: /credits/, direct: session('Credit balance is too low'),
    harness: build({ verdict: 'blocked', problems: ['provider account has no credits at implement: "Credit balance is too low"; add credits to the account'] }),
  },
  {
    name: 'a missing sign-in', cause: /sign-in/, direct: session('Not logged in · Please run /login'),
    harness: build({ verdict: 'blocked', problems: ['the run failed at implement'] }, { nodeErrors: { implement: "Loop node 'implement' failed: provider reported unknown: Not logged in · Please run /login" } }),
  },
  {
    // What claude -p answers when the login ends part-way, and Archon's own class for a refused login.
    name: 'an expired sign-in', cause: /sign-in/, direct: session('Failed to authenticate. API Error: 401 OAuth token has expired. Please obtain a new token or refresh your existing token.'),
    harness: build({ verdict: 'blocked', problems: ['the run failed at implement'] }, { nodeErrors: { implement: "Loop node 'implement' failed: provider reported auth: Failed to authenticate. API Error: 401 OAuth token has expired." } }),
  },
  {
    name: 'a refused API key', cause: /sign-in/, direct: session('Invalid API key · Fix external API key'),
    harness: build({ verdict: 'blocked', problems: ['the run failed at implement'] }, { nodeErrors: { implement: "Loop node 'implement' failed: provider reported auth: the key was refused" } }),
  },
  {
    name: 'workflow plugins that are not ready', cause: /[Ww]orkflow plugins/,
    harness: { hb: { at: 'hornbook-task', launch: 'hb: starting\nchecking the folder\nWorkflow plugins are not ready: hb-review is not enabled\n' } },
  },
];

// What the call says: the task, the arm, the cause, the cost and the command that goes on.
function stopped(res, work, arm, cause, cost) {
  assert.equal(res.status, 1, res.stderr + res.stdout);
  assert.match(res.stderr, new RegExp(`DH-1: the ${arm} arm`));
  assert.match(res.stderr, cause);
  assert.ok(res.stderr.includes(cost), res.stderr);
  assert.ok(res.stderr.includes(`hb bench-replay run --work "${work}" --resume`), res.stderr);
}

for (const { name, cause, harness, direct } of CAUSES) {
  test(`${name}: no card for that attempt, and a resume starts it again and no finished arm`, () => {
    const work = workDir();
    const first = start(work, harness);
    assert.deepEqual(cards(work), []);
    stopped(first, work, 'harness', cause, harness.hb.launch ? '$0.5' : '$1.75');
    assert.deepEqual(first.programs, ['hb']);
    const second = resume(work, direct);
    assert.deepEqual(second.programs, ['claude', 'hb']);
    if (direct) {
      assert.deepEqual(cards(work), ['DH-1-harness.json']);
      stopped(second, work, 'direct', cause, '$0.1');
      const third = resume(work);
      assert.equal(third.status, 0, third.stderr);
      assert.deepEqual(third.programs, ['claude']);
    } else assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(cards(work), ['DH-1-direct.json', 'DH-1-harness.json']);
    assert.deepEqual([solved(work, 'harness'), solved(work, 'direct')], [true, true]);
  });
}

test('two tasks: after such an attempt no further program starts, and the call ends with the cause and the resume command', () => {
  const work = workDir();
  const res = start(work, LIMITED, fixture().two);
  assert.deepEqual(cards(work), []);
  stopped(res, work, 'harness', /usage limit/, '$1.75');
  const last = res.calls.at(-1);
  assert.deepEqual([last.prog, ...last.argv.slice(0, 2)], ['hb', 'run', '--wait']);
  assert.ok(res.calls.every((c) => c.prog === 'hb' && c.cwd.includes('DH-1')), JSON.stringify(res.calls));
});

const LIMIT_TEXT = "You've hit your usage limit";
const says = (text) => ({ type: 'assistant', session_id: 's', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const RAN = [
  {
    name: 'a failed check, and a session that writes about a usage limit and then breaks',
    harness: build({ verdict: 'blocked', problems: ['provider account has no credits at checks: "insufficient_quota"; add credits', `check failed: test says "${LIMIT_TEXT}"`] }, {
      providerCredits: { step: 'checks', wording: 'insufficient_quota' }, nodeErrors: { checks: "Bash node 'checks' failed [exit 1]: Not logged in, insufficient_quota, provider reported auth: Failed to authenticate" },
    }),
    direct: { claude: { code: 1, stderr: LIMIT_TEXT, events: [says(LIMIT_TEXT), { type: 'result', subtype: 'error_during_execution', is_error: true, errors: [LIMIT_TEXT], session_id: 's', total_cost_usd: 0.1 }] } },
  },
  {
    name: 'the spend cap',
    harness: build({ verdict: 'blocked', stopped: { reason: 'runUsd' }, problems: ['spend limit: the run reached its cap'], quotaStops: [quotaStop('failed')] }),
    direct: { claude: { code: 1, events: [{ type: 'result', subtype: 'error_max_budget_usd', is_error: true, session_id: 's', total_cost_usd: 5 }] } },
  },
  {
    name: 'an unknown error',
    harness: { hb: { at: 'hornbook-groom', launch: 'hb: something nobody has seen before\n' } },
    direct: session('API Error: 500 Internal server error'),
  },
  {
    name: 'a run that failed by itself after an earlier limit, and a finished session whose answer is about a limit',
    harness: build({ verdict: 'blocked', problems: ['review found a blocker'], quotaStops: [quotaStop('paused')] }),
    direct: session(LIMIT_TEXT, { is_error: false }),
  },
  {
    name: 'a pause for a decision after an earlier limit, and a session that ends without a result',
    harness: build({ verdict: 'paused', problems: [], quotaStops: [quotaStop('paused')] }),
    direct: { claude: { code: 1, stderr: 'killed', events: [says(LIMIT_TEXT)] } },
  },
];
for (const { name, harness, direct } of RAN) {
  test(`${name}: both attempts ran, so they keep their unsolved cards`, () => {
    const work = workDir();
    const res = start(work, { ...harness, ...direct });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.deepEqual([solved(work, 'harness'), solved(work, 'direct')], [false, false], res.stderr);
  });
}
