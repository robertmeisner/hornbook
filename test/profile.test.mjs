// DH-1279: hb profile over a fixture project with a Git ledger, run journal, run records, timing.jsonl and a Claude
// transcript. The fixture is built once; every case reads it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseTask, renderTask, taskFileName, taskVersion } from '../components/backlog/lib/format.mjs';
import { readMetricSources } from '../src/metrics.mjs';
import { profileSince, profileTask } from '../src/profile.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve('bin/hb.mjs');
const SENTINEL = 'PROFILE_RAW_COMMAND_SENTINEL';
const MIN = 60_000;
const git = (cwd, args, { input, env } = {}) => {
  const res = spawnSync('git', args, { cwd, input, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', ...env }, windowsHide: true });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
};
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
const writeJsonl = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); };
const at = (base, minutes) => new Date(Date.parse(base) + minutes * MIN).toISOString();

function buildFixture() {
  const root = path.join(TEST_TMP, 'profile');
  const project = path.join(root, 'repo');
  const workspace = path.join(root, 'workspace');
  const claudeDir = path.join(root, 'claude');
  fs.mkdirSync(project, { recursive: true });
  git(project, ['init', '-q', '-b', 'main']);
  git(project, ['config', 'user.name', 'Fixture']);
  git(project, ['config', 'user.email', 'fixture@example.invalid']);
  git(project, ['remote', 'add', 'origin', path.join(root, 'origin.git')]);
  const state = path.join(project, '.hornbook');
  writeJson(path.join(state, 'active.json'), { release: 'rel-1', history: [{ release: 'rel-1', at: '2026-10-01T00:00:00Z' }] });
  const journal = path.join(state, 'runs.jsonl');
  fs.writeFileSync(journal, '');
  const append = (row) => fs.appendFileSync(journal, `${JSON.stringify(row)}\n`);

  const dated = (iso) => ({ GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso });
  const blob = (text) => git(project, ['hash-object', '-w', '--stdin'], { input: text });
  const base = git(project, ['commit-tree', git(project, ['mktree'], { input: '' }), '-m', 'base'], { env: dated('2026-10-01T00:00:00Z') });
  let seq = 0;
  const codeCommit = () => git(project, ['commit-tree', git(project, ['mktree'], { input: `100644 blob ${blob(`c${++seq}\n`)}\tc${seq}.txt\n` }), '-p', base, '-m', `c${seq}`], { env: dated('2026-10-01T00:00:00Z') });

  // Ledger commits on refs/remotes/origin/hb/backlog: one flat map of path -> blob, written as nested trees.
  const files = new Map();
  let tip = null;
  const tree = (map) => {
    const dirs = new Map(), entries = [];
    for (const [p, b] of map) {
      const i = p.indexOf('/');
      if (i < 0) entries.push(`100644 blob ${b}\t${p}`);
      else dirs.set(p.slice(0, i), (dirs.get(p.slice(0, i)) ?? new Map()).set(p.slice(i + 1), b));
    }
    for (const [d, sub] of dirs) entries.push(`040000 tree ${tree(sub)}\t${d}`);
    return git(project, ['mktree'], { input: `${entries.join('\n')}\n` });
  };
  const commit = (iso, changes) => {
    for (const [p, text] of changes) files.set(p, blob(text));
    tip = git(project, ['commit-tree', tree(files), ...(tip ? ['-p', tip] : []), '-m', 'ledger'], { env: dated(iso) });
    git(project, ['update-ref', 'refs/remotes/origin/hb/backlog', tip]);
  };
  let receiptSeq = 0;
  const actor = (id) => ({ id, kind: id.startsWith('human:') ? 'human' : 'agent', host: id.split(':')[0], session: `s-${id}`, model: 'fixture' });
  const receipt = (task, type, by, role, iso, extra = {}) => [
    `receipts/${task}/${iso.replace(/[-:.]/g, '')}-${String(++receiptSeq).padStart(4, '0')}-${type}.json`,
    `${JSON.stringify({ task, type, at: iso, actor: actor(by), role, harness: 'hornbook-0.12.271', ...extra }, null, 2)}\n`,
  ];
  const spec = (id) => {
    const meta = { id, title: `Task ${id}`, status: 'IDEA', created_date: '2026-10-01 00:00', labels: [], dependencies: [], ordinal: 1,
      po: 'human:alice', owner: 'human:alice', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main',
      environment: 'Linux', paths: ['src/a.mjs'], permissions: 'Local only' };
    const raw = renderTask(meta, { description: `Outcome ${id}`, scope: 'Scope', excluded: 'None', acceptance: [{ checked: false, text: 'Check' }],
      dod: [{ checked: false, text: 'Tests pass' }], plan: 'Plan', questions: '', notes: '', summary: '' });
    return { file: `tasks/${taskFileName(id, meta.title)}`, raw, version: taskVersion(parseTask(raw)) };
  };
  // One lifecycle, `k` stretching every step, in minutes from `start`: IDEA 30k, REFINING 30k (the PO's wait), READY 30k,
  // IMPLEMENTING 60k, VERIFY 30k after the review, then ACCEPTANCE 60k (the owner's wait) after the verify receipt.
  const deliver = (id, start, k, { open = false } = {}) => {
    const t = spec(id), c = codeCommit(), m = (n) => at(start, n * k);
    commit(m(0), [[t.file, t.raw]]);
    commit(m(30), [receipt(id, 'draft', 'claude:drafter', 'coordinator', m(30), { taskVersion: t.version }),
      receipt(id, 'grill', 'codex:reviewer', 'coordinator', m(30), { taskVersion: t.version, findings: [] })]);
    if (open) return;
    commit(m(60), [receipt(id, 'po-decision', 'human:alice', 'po', m(60), { outcome: 'approve', taskVersion: t.version, channel: 'approved' })]);
    commit(m(90), [receipt(id, 'claim', 'codex:w1', 'implementer', m(90), { taskVersion: t.version, branch: `hb/task/${id}`, baseline: base })]);
    commit(m(150), [receipt(id, 'run', 'codex:w1', 'implementer', m(150), { run: `run-${id}`, head: c, verdict: 'passed' }),
      receipt(id, 'review', 'claude:rev', 'coordinator', m(150), { base, head: c, findings: [] })]);
    const verify = receipt(id, 'verify', 'claude:coord', 'coordinator', m(180), { integrated: c, integration: 'main', range: { base, head: c }, reviewedHead: c, checks: [{ name: 'test', exitCode: 0 }] });
    commit(m(180), [verify]);
    commit(m(240), [receipt(id, 'owner-decision', 'human:alice', 'owner', m(240), { outcome: 'accept', verify: verify[0], channel: 'ok' })]);
  };
  commit('2026-10-01T00:00:00Z', [['config.yml', "project_name: fixture\ntask_prefix: DH\nrole_defaults:\n  po: 'human:alice'\n  owner: 'human:alice'\n  coordinator: 'claude:coord'\n  implementer: 'pool:agents'\n"],
    ['hb.json', JSON.stringify({ integration: 'main' })]]);
  deliver('DH-5', '2026-10-05T00:00:00.000Z', 1);
  deliver('DH-1', '2026-11-02T10:00:00.000Z', 1);
  deliver('DH-2', '2026-11-03T00:00:00.000Z', 2);
  deliver('DH-3', '2026-11-04T00:00:00.000Z', 3);
  deliver('DH-4', '2026-11-05T00:00:00.000Z', 1, { open: true });

  // Runs of DH-1: a groom run inside IDEA, a task run across IMPLEMENTING and REVIEW, and a run with no record.
  const addRun = (run, workflow, startedAt, completedAt, record = {}) => {
    const artifacts = path.join(workspace, 'artifacts', 'runs', run);
    const workingPath = path.join(workspace, 'worktrees', run);
    writeJson(path.join(artifacts, 'run-record.json'), { run, workflow, verdict: 'passed', startedAt, completedAt, workingPath,
      claudeConfig: { dir: claudeDir }, provenance: { run, workflow, release: 'rel-1', criteriaSnapshot: { id: 'DH-1' } }, ...record });
    append({ run, workflow, deliveryLaunch: { task: 'DH-1', release: 'rel-1' }, at: startedAt });
    append({ run, workflow, verdict: 'passed', release: 'rel-1', artifacts, at: completedAt });
    return { artifacts, folder: path.join(claudeDir, 'projects', workingPath.replace(/[^A-Za-z0-9]/g, '-')) };
  };
  addRun('g1', 'hornbook-groom', '2026-11-02T10:05:00.000Z', '2026-11-02T10:25:00.000Z', {
    stepTimings: [{ node: 'draft', durationMs: 600000, state: 'completed' }],
    tokens: { run: { input: 800, cacheRead: 0, output: 100, costUsd: 0.2 }, nodes: [] },
  });
  const claude = (model) => ({ provider: 'claude', requestedModel: model, effort: 'medium' });
  const r1 = addRun('r1', 'hornbook-task', '2026-11-02T11:40:00.000Z', '2026-11-02T12:40:00.000Z', {
    steps: {
      implement: { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: ['s-impl'], origin: 'fresh', resumeFrom: null },
      review: { provider: 'claude', model: 'opus', state: 'completed', sessionIds: ['s-review'], origin: 'fresh', resumeFrom: null },
      fix: { provider: 'codex', model: 'gpt-6.2-sol', state: 'completed', sessionIds: ['c-fix'] },
    },
    bindings: { implement: claude('sonnet'), review: claude('opus'), fix: { provider: 'codex', requestedModel: 'gpt-6.2-sol', effort: 'medium' } },
    stepTimings: [
      { node: 'implement', durationMs: 1800000, state: 'completed' }, { node: 'verify', durationMs: 120000, state: 'completed' },
      { node: 'review', durationMs: 600000, state: 'completed' }, { node: 'fix', durationMs: 300000, state: 'completed' },
    ],
    tokens: {
      run: { input: 5000, cacheRead: 1000, output: 900, costUsd: 1.5 },
      nodes: [
        { node: 'implement', use: 'reported', includedIn: null, input: 3000, cacheRead: 500, output: 600, costUsd: 0.9 },
        { node: 'review', use: 'reported', includedIn: null, input: 2000, cacheRead: 500, output: 300, costUsd: 0.6 },
      ],
    },
  });
  writeJsonl(path.join(r1.artifacts, 'timing.jsonl'), [
    { v: 1, id: 'e1', run: 'r1', kind: 'check', check: 'test', tier: 'quick', phase: 'stop-quick', durationMs: 25000 },
    { v: 1, id: 'e2', run: 'r1', kind: 'check', check: 'test', tier: 'full', phase: 'verify', durationMs: 90000 },
    { v: 1, id: 'e3', run: 'r1', kind: 'check', check: 'lint', tier: 'full', phase: 'required-check', durationMs: 4000 },
  ]);
  const call = (id, ts, name, input) => ({ type: 'assistant', uuid: `a-${id}`, timestamp: ts, sessionId: 's-impl', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const done = (id, ts) => ({ type: 'user', uuid: `u-${id}`, timestamp: ts, sessionId: 's-impl', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content: 'ok' }] } });
  writeJsonl(path.join(r1.folder, 's-impl.jsonl'), [
    call('t1', '2026-11-02T11:41:00.000Z', 'Bash', { command: `npm test -- --grep ${SENTINEL}` }), done('t1', '2026-11-02T11:41:30.000Z'),
    call('t2', '2026-11-02T11:42:00.000Z', 'Read', { file_path: 'src/a.mjs' }), done('t2', '2026-11-02T11:42:01.000Z'),
    call('t3', '2026-11-02T11:43:00.000Z', 'Edit', { file_path: 'src/a.mjs' }), done('t3', '2026-11-02T11:43:02.000Z'),
    call('t4', '2026-11-02T11:44:00.000Z', 'Bash', { command: 'git status' }), done('t4', '2026-11-02T11:44:00.500Z'),
    call('t5', '2026-11-02T11:45:00.000Z', 'Bash', { command: 'node --test test/a.test.mjs' }), done('t5', '2026-11-02T11:45:20.000Z'),
  ]);
  // DH-1908: a run that waited from 00:05 until a step started on 2026-11-10 for a usage limit to reset.
  addRun('q1', 'hornbook-task', '2026-11-07T00:00:00.000Z', '2026-11-10T00:02:00.000Z', {
    quotaStops: [{ state: 'paused', pause: { waitingSince: '2026-11-07T00:05:00Z', resumeAt: '2026-11-09T23:59:00Z' } }],
    stepTimings: [{ node: 'review', startedAt: '2026-11-10T00:00:00Z', durationMs: 120000, state: 'completed' }],
  });
  append({ run: 'r-lost', workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', release: 'rel-1' }, at: '2026-11-02T12:50:00.000Z' });
  append({ run: 'r-lost', workflow: 'hornbook-task', verdict: 'passed', release: 'rel-1', artifacts: path.join(workspace, 'artifacts', 'runs', 'r-lost'), at: '2026-11-02T12:55:00.000Z' });
  return { project };
}

const { project } = buildFixture();
const sources = readMetricSources(project);
const NOW = BigInt(Date.parse('2026-11-06T00:00:00Z')) * 1_000_000n;
const hb = (...args) => spawnSync(process.execPath, [CLI, 'profile', ...args], { cwd: project, encoding: 'utf8', windowsHide: true });
const ok = (res) => { assert.equal(res.status, 0, res.stderr); return res.stdout; };
const section = (text, title) => {
  const lines = text.split('\n');
  const from = lines.indexOf(title) + 2;
  const out = [];
  for (let i = from; i < lines.length && lines[i].includes(' | '); i++) out.push(lines[i].split(' | '));
  return out;
};
const stay = (stage, start, minutes, workingMin, personMin, gaps = []) => ({ stage, start, end: at(start, minutes), lengthMs: minutes * MIN,
  workingMs: workingMin * MIN, waitingMs: (minutes - workingMin) * MIN, personWaitMs: personMin * MIN, gaps });

test('AC #1 hb profile DH-1 prints one stage row per ledger stay with working, waiting and person-wait time', () => {
  const expected = [
    stay('IDEA', '2026-11-02T10:00:00.000Z', 30, 20, 0),
    stay('REFINING', '2026-11-02T10:30:00.000Z', 30, 0, 30),
    stay('READY', '2026-11-02T11:00:00.000Z', 30, 0, 0),
    stay('IMPLEMENTING', '2026-11-02T11:30:00.000Z', 60, 50, 0),
    stay('VERIFY', '2026-11-02T12:30:00.000Z', 30, 10, 0, ['run r-lost has no run record']),
    stay('ACCEPTANCE', '2026-11-02T13:00:00.000Z', 60, 0, 60),
  ];
  assert.deepEqual(profileTask(sources, 'DH-1', NOW).stages, expected);
  const rows = section(ok(hb('DH-1')), 'Stages');
  assert.deepEqual(rows, expected.map((s) => [s.stage, s.start, s.end, String(s.lengthMs), String(s.workingMs), String(s.waitingMs), String(s.personWaitMs), s.gaps.join('; ') || '-']));
  for (const s of expected) assert.equal(s.workingMs + s.waitingMs, s.lengthMs);
});

test('AC #2 each run step shows wall time and tokens, its checks, and tool time by kind adding up to the total', () => {
  const p = profileTask(sources, 'DH-1', NOW);
  const r1 = p.runs.find((r) => r.run === 'r1');
  assert.deepEqual([r1.workflow, r1.wallMs, r1.tokens, r1.usd], ['hornbook-task', 3600000, { input: 5000, cacheRead: 1000, output: 900 }, 1.5]);
  const step = (name) => r1.steps.find((s) => s.step === name);
  assert.deepEqual(r1.steps.map((s) => [s.step, s.wallMs]), [['implement', 1800000], ['verify', 120000], ['review', 600000], ['fix', 300000]]);
  const impl = step('implement');
  assert.deepEqual([impl.tokens, impl.usd, impl.gaps], [{ input: 3000, cacheRead: 500, output: 600 }, 0.9, []]);
  assert.deepEqual(impl.checks, [{ check: 'test', tier: 'quick', phase: 'stop-quick', durationMs: 25000 }]);
  assert.deepEqual(step('verify').checks, [{ check: 'test', tier: 'full', phase: 'verify', durationMs: 90000 }]);
  assert.deepEqual(r1.otherChecks, [{ check: 'lint', tier: 'full', phase: 'required-check', durationMs: 4000 }]);
  assert.deepEqual(impl.tools, { testMs: 50000, readMs: 1000, editMs: 2000, otherMs: 500, totalMs: 53500, calls: 5 });
  assert.equal(impl.tools.testMs + impl.tools.readMs + impl.tools.editMs + impl.tools.otherMs, impl.tools.totalMs);
  assert.deepEqual(p.runs.find((r) => r.run === 'g1').steps, [{ step: 'draft', wallMs: 600000, attempts: 1, ai: false, tokens: null, usd: null, checks: [], tools: null, gaps: [] }]);

  const text = ok(hb('DH-1'));
  assert.deepEqual(section(text, 'Steps').find((r) => r[0] === 'r1' && r[1] === 'implement'),
    ['r1', 'implement', '1800000', '3000/600', '0.9', '50000', '1000', '2000', '500', '53500', '-']);
  assert.deepEqual(section(text, 'Checks'), [
    ['r1', 'implement', 'test', 'quick', 'stop-quick', '25000'], ['r1', 'verify', 'test', 'full', 'verify', '90000'], ['r1', '-', 'lint', 'full', 'required-check', '4000'],
  ]);
});

test('AC #3 missing evidence is a named gap or a one-line refusal, never a zero, and no raw command text is printed', () => {
  const p = profileTask(sources, 'DH-1', NOW);
  const lost = p.runs.find((r) => r.run === 'r-lost');
  assert.deepEqual([lost.wallMs, lost.tokens, lost.gaps], [null, null, ['no run record']]);
  const r1 = p.runs.find((r) => r.run === 'r1');
  const review = r1.steps.find((s) => s.step === 'review');
  assert.deepEqual([review.tools, review.gaps], [null, ['no transcript']]);
  const fix = r1.steps.find((s) => s.step === 'fix');
  assert.deepEqual([fix.tools, fix.tokens, fix.gaps], [null, null, ['no usage recorded', 'no Archon log']]);
  const text = ok(hb('DH-1'));
  assert.deepEqual(section(text, 'Runs').find((r) => r[1] === 'r-lost'), ['hornbook-task', 'r-lost', 'passed', '2026-11-02T12:50:00.000Z', 'unknown', 'unknown', 'unknown', 'unknown', 'no run record']);
  assert.deepEqual(section(text, 'Steps').find((r) => r[1] === 'review').slice(5), ['unknown', 'unknown', 'unknown', 'unknown', 'unknown', 'no transcript']);
  const json = ok(hb('DH-1', '--json'));
  for (const out of [text, json]) {
    assert.equal(out.includes(SENTINEL), false);
    assert.equal(out.includes('git status'), false);
  }
  // The fixture's release records no builder, so the release gate adds its own notice line first, as for hb metrics.
  const errors = (res) => res.stderr.trim().split('\n').filter((l) => !l.includes('does not record which hb built it'));
  for (const args of [['DH-99'], ['--since', 'yesterday'], ['DH-1', 'DH-2'], ['DH-1', '--as', 'claude:x']]) {
    const res = hb(...args);
    assert.notEqual(res.status, 0, args.join(' '));
    assert.equal(errors(res).length, 1, res.stderr);
    assert.match(errors(res)[0], /^hb: /);
  }
  assert.deepEqual(errors(hb('DH-99')), ['hb: task DH-99 is not in the ledger']);
});

test('AC #4 --since gives per-stage medians over tasks first DONE in the window, and --json carries the text fields', () => {
  const since = JSON.parse(ok(hb('--since', '2026-11-01', '--json')));
  assert.deepEqual(since.tasks, ['DH-1', 'DH-2', 'DH-3']);
  const row = (stage, working, waiting, person) => ({ stage, tasks: 3, workingMs: working * MIN, waitingMs: waiting * MIN, personWaitMs: person * MIN });
  // DH-1 stretches each step by 1, DH-2 by 2 and DH-3 by 3; only DH-1 has runs, so each median is DH-2's value.
  assert.deepEqual(since.stages, [
    row('IDEA', 0, 60, 0), row('REFINING', 0, 60, 60), row('READY', 0, 60, 0),
    row('IMPLEMENTING', 0, 120, 0), row('VERIFY', 0, 60, 0), row('ACCEPTANCE', 0, 120, 120),
  ]);
  assert.deepEqual(since, profileSince(sources, BigInt(Date.parse('2026-11-01T00:00:00Z')) * 1_000_000n, NOW));
  const text = ok(hb('--since', '2026-11-01'));
  assert.deepEqual(section(text, 'Stages'), since.stages.map((s) => [s.stage, String(s.tasks), String(s.workingMs), String(s.waitingMs), String(s.personWaitMs)]));

  const task = JSON.parse(ok(hb('DH-1', '--json')));
  const taskText = ok(hb('DH-1'));
  assert.deepEqual(section(taskText, 'Stages').map((r) => r.slice(0, 7)), task.stages.map((s) => [s.stage, s.start, s.end, s.lengthMs, s.workingMs, s.waitingMs, s.personWaitMs].map(String)));
  assert.deepEqual(section(taskText, 'Runs').map((r) => r[1]), task.runs.map((r) => r.run));
  assert.equal(section(taskText, 'Steps').length, task.runs.flatMap((r) => r.steps).length);
});

test('AC #5 hb help profile prints both forms', () => {
  const res = spawnSync(process.execPath, [CLI, 'help', 'profile'], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^usage: hb profile <task> \[--json\] \| hb profile --since <date or timestamp> \[--json\]$/m);
});

test('DH-1908 the Runs table leaves a usage-limit wait out of wall time and keeps the recorded start and end', () => {
  const q1 = profileTask(sources, 'DH-1', NOW).runs.find((r) => r.run === 'q1');
  assert.deepEqual([q1.wallMs, q1.startedAt, q1.completedAt], [420000, '2026-11-07T00:00:00.000Z', '2026-11-10T00:02:00.000Z']);
});
