// DH-1975: hb judge calibrate runs the judge on accepted tasks whose outcome people already know and reports how often it
// agrees with them. Every source is passed in: a fixed clock, a fixture of tasks, ledger returns and repair links, build
// cohorts, the day's spend and a stand-in judge. No ledger, no Archon, no provider and no network.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { calibrate, calibrateText, runJudge } from '../src/judge.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = new Date('2026-12-12T00:00:00Z');
const ACTOR = 'claude:coord';
const PLAIN = 'The guide explains the total in one line.';
const TESTED = 'The total is right. Check: test/sum.test.mjs passes.';
const JUDGE = { profile: 'claude-personal', provider: 'claude', model: 'opus' };
const OTHER = 'hornbook-task.implement=codex/gpt-6 high';
const SAME = 'hornbook-task.implement=claude/opus high';

const task = (id, acceptedAt, criteria = [PLAIN, TESTED]) => ({ id, title: `Task ${id}`, acceptedAt, criteria });
// R1 was returned after acceptance; F1 and F2 are linked to repairs; G1 and G2 are good and old enough; G3 is too
// recent to be known good; G4 has only a criterion a test checks.
const CANDIDATES = [
  task('R1', '2026-12-10T10:00:00Z'), task('F1', '2026-11-28T10:00:00Z'), task('F2', '2026-11-10T10:00:00Z'),
  task('G2', '2026-11-25T10:00:00Z'), task('G1', '2026-11-20T10:00:00Z'), task('G3', '2026-12-05T10:00:00Z'),
  task('G4', '2026-11-01T10:00:00Z', [TESTED]),
];

function sources({ cohorts = {}, judgeRuns = [] } = {}) {
  const entries = new Map([OTHER, SAME].map((key) => {
    const [, provider, model] = key.match(/=(\w+)\/(\S+)/);
    return [key, { key, workflow: 'hornbook-task', steps: [{ step: 'implement', provider, model }, { step: 'review', provider: 'claude', model: 'opus' }] }];
  }));
  return {
    ledger: {
      regressions: [{ task: 'R1', at: 1n, toStage: 'IMPLEMENTING' }],
      repairLinks: { links: [{ task: 'F1', repair: 'X1', found: 'after' }, { task: 'F2', repair: 'X2', found: 'acceptance' }], gap: false },
    },
    runs: judgeRuns.map((usd, i) => ({ run: `j${i}`, workflow: 'hornbook-judge', verdict: 'passed', usage: { usd, partial: false } })),
    cohorts: { entries, taskCohort: (id) => cohorts[id] ?? OTHER },
  };
}

// The stand-in judge: answers per task id, each answer a verdict for criterion 1 (the one no test checks).
function standIn(verdicts, log = []) {
  return async (t) => {
    log.push(`judge ${t.id}`);
    return { run: `run-${t.id}`, profile: JUDGE.profile, model: 'claude/opus', usd: 0.5, billing: 'charged',
      answers: verdicts[t.id].map((verdict, i) => ({ criterion: i + 1, verdict, evidence: `seen in ${t.id}` })) };
  };
}

function trial(options, deps) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'hb-judge-'));
  const printed = [];
  const run = calibrate(project, { actor: ACTOR, ...options }, {
    now: NOW, candidates: CANDIDATES, sources: sources(), landed: () => ({ baseline: 'a'.repeat(40), integrated: 'b'.repeat(40) }),
    judgeModel: JUDGE, limits: { runUsd: 5, dayUsd: 1000 }, spend: { chargedUsd: 0 }, print: (line) => printed.push(line), ...deps,
  });
  return { project, printed, run };
}

const VERDICTS = { R1: ['not met'], F1: ['met'], G2: ['not met'], G1: ['partly met'], F2: ['met'] };

test('#1 the trial reports agreement, false alarms, misses and partly met answers in the text, the kept file and JSON', async () => {
  const { printed, run } = trial({ count: '4' }, { judge: standIn(VERDICTS) });
  const r = await run;
  // R1 not met (known flawed: agrees), F1 met (known flawed: a miss), G2 not met (known good: a false alarm),
  // G1 partly met (known good: judged good, agrees, one partly met answer).
  const want = { judged: 4, agreed: 2, agreement: 0.5, falseAlarms: 1, misses: 1, partlyMet: 1, failed: 0 };
  assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, r.totals[k]])), want);
  assert.deepEqual(r.tasks.map((t) => [t.id, t.known, t.judged]), [['R1', 'flawed', 'flawed'], ['F1', 'flawed', 'good'], ['G2', 'good', 'flawed'], ['G1', 'good', 'good']]);
  const g1 = r.tasks.find((t) => t.id === 'G1');
  assert.deepEqual([g1.profile, g1.model, g1.usd, g1.answers[0].verdict], ['claude-personal', 'claude/opus', 0.5, 'partly met']);

  const kept = JSON.parse(fs.readFileSync(r.file, 'utf8'));
  assert.deepEqual(kept.totals, r.totals);
  assert.deepEqual(JSON.parse(JSON.stringify(r)).totals, kept.totals);
  const text = calibrateText(r);
  for (const line of ['agreed on 2 of 4 tasks (50%)', '1 false alarm', '1 miss', '1 partly met answer', 'G1 known good, judged good', 'claude-personal claude/opus $0.50']) assert.ok(text.includes(line), `text lacks "${line}":\n${text}`);
  assert.ok(text.includes(r.file));
  assert.ok(printed.length >= 1);
});

test('#2 the choice takes only untested work with a known outcome, at most half flawed, newest first', async () => {
  const r = await trial({ count: '4' }, { judge: standIn(VERDICTS) }).run;
  // G3 (7 days old) is not yet known good and G4 has only a tested criterion; F2 would make flawed tasks over half.
  assert.deepEqual(r.tasks.map((t) => t.id), ['R1', 'F1', 'G2', 'G1']);
  assert.deepEqual(r.tasks.map((t) => t.knownWhy), ['returned after acceptance', 'linked to repair X1', 'accepted 16 days ago, with no return or repair', 'accepted 21 days ago, with no return or repair']);
  // With room for ten, only two good tasks exist, so only two flawed ones join them.
  const wide = await trial({}, { judge: standIn(VERDICTS) }).run;
  assert.deepEqual(wide.tasks.map((t) => t.id), ['R1', 'F1', 'G2', 'G1']);
  assert.ok(wide.tasks.filter((t) => t.known === 'flawed').length * 2 <= wide.tasks.length);
});

test('#3 work built by the judge\'s own model is left out unless asked, an unreadable change is left out, an unknown builder is marked', async () => {
  const deps = {
    sources: sources({ cohorts: { G1: SAME, G2: 'mixed' } }),
    landed: (t) => (t.id === 'F1' ? { reason: 'git cannot read 1111..2222' } : { baseline: 'a'.repeat(40), integrated: 'b'.repeat(40) }),
  };
  const r = await trial({ count: '4' }, { ...deps, judge: standIn(VERDICTS) }).run;
  assert.deepEqual(r.leftOut, [
    { id: 'F1', reason: 'its landed change cannot be read: git cannot read 1111..2222' },
    { id: 'G1', reason: "built by the judge's own model claude/opus; --same-model judges it" },
  ]);
  // One good task is left, so one flawed task joins it: never more flawed than good.
  assert.deepEqual(r.tasks.map((t) => t.id), ['R1', 'G2']);
  const g2 = r.tasks.find((t) => t.id === 'G2');
  assert.deepEqual([g2.builder, g2.builderUnknown], [null, 'its builds ran on more than one model setup (mixed)']);
  assert.match(calibrateText(r), /G2 .*builder's model unknown/);
  assert.match(calibrateText(r), /left out G1: built by the judge's own model/);

  const same = await trial({ count: '4', sameModel: true }, { ...deps, judge: standIn(VERDICTS) }).run;
  assert.ok(same.tasks.some((t) => t.id === 'G1' && t.builder === 'claude/opus' && t.sameModel === true));
  assert.ok(!same.leftOut.some((l) => l.id === 'G1'));
});

test('#4 a trial over the day limit is refused before the judge runs; one within it prints the count and estimate first', async () => {
  const log = [];
  // No earlier judge or recheck run: each task is estimated at limits.runUsd, 4 x $5 = $20, and $15 is spent already.
  await assert.rejects(trial({ count: '4' }, { limits: { runUsd: 5, dayUsd: 30 }, spend: { chargedUsd: 15 }, judge: standIn(VERDICTS, log) }).run,
    /refused: 4 tasks at an estimated \$20\.00 plus today's charged spend of \$15\.00 would pass the day limit of \$30\.00/);
  assert.deepEqual(log, []);

  const order = [];
  const { run } = trial({ count: '4' }, {
    sources: sources({ judgeRuns: [1, 2] }), limits: { runUsd: 5, dayUsd: 30 }, spend: { chargedUsd: 15 },
    print: (line) => order.push(line), judge: standIn(VERDICTS, order),
  });
  const r = await run;
  assert.match(order[0], /^4 tasks to judge, estimated \$6\.00 \(\$1\.50 a run, the mean of 2 finished hornbook-judge runs\); today's charged spend is \$15\.00 of the \$30\.00 day limit/);
  assert.equal(order[1], 'judge R1');
  assert.equal(r.estimate.usd, 6);
});

function judgeRun(project, task, missing, verdict = 'passed') {
  const run = `run-${task}`;
  const artifacts = path.join(project, 'artifacts', run);
  const spend = { usd: 0.42, tokens: 100, nodes: [], unmetered: [] };
  const workflow = 'hornbook-judge';
  const reply = (data) => ({ ok: true, status: 0, stdout: JSON.stringify(data), stderr: '' });
  return async (cmd, args) => {
    assert.deepEqual(args.slice(-2), ['--project', project]);
    const a = args.slice(1, -2);
    if (a[1] === workflow) {
      assert.deepEqual(a, ['run', workflow, '--task', task, '--as', ACTOR, '--profile', JUDGE.profile, '--json']);
      return reply({ run });
    }
    assert.deepEqual(a, ['run', '--wait', run, '--as', ACTOR, '--json']);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true });
    const row = { run, workflow, verdict, release: 'hornbook-0.12.452', artifacts, usd: spend.usd, tokens: spend.tokens, at: NOW.toISOString() };
    if (missing !== 'row') fs.appendFileSync(path.join(project, '.hornbook', 'runs.jsonl'), JSON.stringify(row) + '\n');
    const bindings = { judge: { provider: 'claude', requestedModel: 'opus', resolvedModel: 'claude-opus-5-5' } };
    if (missing !== 'record') fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({
      run, workflow, verdict, artifacts, profile: { id: JUDGE.profile }, bindings, spend, costUsd: spend.usd, billing: 'charged',
    }));
    if (missing !== 'answer') fs.writeFileSync(path.join(artifacts, 'answer.json'), JSON.stringify({
      answers: [{ criterion: 1, verdict: 'met', evidence: 'docs/a.md:3' }],
    }));
    // Fields observed on hb run --wait cef395ab (DH-2008).
    return reply({ run, status: 'completed', verdict, problems: [], failedChecks: [], gates: { provenance: 'completed', 'final-gate': 'completed' },
      claudeConfig: 'claude-personal', tokens: { run: { costUsd: spend.usd } }, spend, stopped: null, recorded: false,
      retrospective: null, suggestions: [], taskRecord: null, deliverables: null });
  };
}

test('each judge run starts under --as and --profile, then reads answers and cost after hb run --wait', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'hb-judge-run-'));
  const options = { task: 'DH-7', actor: ACTOR, profile: JUDGE.profile };
  const calls = mock.fn(judgeRun(project, options.task));
  const r = await runJudge(project, options, calls);
  assert.equal(calls.mock.callCount(), 2);
  assert.deepEqual(r, { run: 'run-DH-7', answers: [{ criterion: 1, verdict: 'met', evidence: 'docs/a.md:3' }], profile: 'claude-personal', model: 'claude/claude-opus-5-5', usd: 0.42, billing: 'charged' });
  await assert.rejects(runJudge(project, { ...options, task: 'DH-8' }, judgeRun(project, 'DH-8', null, 'blocked')), /run run-DH-8: ended blocked/);
});

test('the trial names missing run evidence and continues to the next task', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'hb-judge-runs-'));
  const missing = { R1: 'row', F1: 'record', G2: 'answer' };
  const { tasks } = await trial({ count: '4' }, {
    judge: ({ id }) => runJudge(project, { task: id, actor: ACTOR, profile: JUDGE.profile }, judgeRun(project, id, missing[id])),
  }).run;
  assert.match(tasks[0].failed, /run run-R1: .*journal/);
  assert.match(tasks[1].failed, /run run-F1: .*run-record\.json/);
  assert.match(tasks[2].failed, /run run-G2: .*answer\.json/);
  assert.equal(tasks[3].run, 'run-G1');
});
