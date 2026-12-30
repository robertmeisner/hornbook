import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { doctor, printDoctor, rtkHookReport, rtkVersion } from '../src/doctor.mjs';
import { countStep, pipedKind, transcriptFolder } from '../src/evidence.mjs';
import { standInSource } from './archon-stand-in.mjs';
import { treeHash, writeFile, writeJson } from '../src/util.mjs';
import { toolPath } from '../src/tools.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

// Every fixture is a plain folder of synthetic records written by this file: no transcript, prompt or output is copied
// from a real run. Commands are placeholders, and the marker below proves that no record text reaches the report.
const HOME = path.join(TEST_TMP, 'doctor-home');
process.env.HB_HOME = HOME;
const RELEASE = 'dev-harness-1.0.0';
const WT = 'C:\\Users\\tester\\wt\\task-1';
const MARKER = 'MARKER-7f3a-synthetic';
const plat = `${process.platform}-${process.arch}`;
const SKILLS = { 'hb-testing': {}, 'ds-blast-radius': {}, ponytail: {}, 'ds-principles': {}, 'ds-blueprint': {} };
const RELEASE_JSON = { id: RELEASE, components: { rtk: { kind: 'tool', version: '1.1.0' } }, tools: { rtk: { version: '1.1.0', bin: { 'win32-x64': 'rtk.exe', 'linux-x64': 'rtk', 'darwin-arm64': 'rtk' } } }, skills: SKILLS, plugins: [] };

// --- synthetic transcript records ---
const A = (uuid, content) => ({ type: 'assistant', uuid, message: { content } });
const bash = (id, command) => ({ type: 'tool_use', id, name: 'Bash', input: { command } });
const skill = (id, name) => ({ type: 'tool_use', id, name: 'Skill', input: { skill: name } });
const hook = (uuid, toolUseID, updated) => ({ type: 'attachment', uuid, attachment: { type: 'hook_success', hookEvent: 'PreToolUse', toolUseID, stdout: JSON.stringify({ hookSpecificOutput: { permissionDecisionReason: 'RTK auto-rewrite', updatedInput: { command: updated } } }) } });
const implement = [
  A('a1', [bash('t1', 'cmd-a | cmd-b')]), hook('h1', 't1', 'cmd-a | rtk-b'),           // partly rewritten
  A('a2', [bash('t2', 'cmd-c')]),                                                      // a shell call with no pipe
  A('a3', [bash('t3', 'cmd-d | cmd-e')]), hook('h3', 't3', 'rtk-d | rtk-e'),           // fully rewritten
  A('a4', [bash('t5', `cmd-p | cmd-q ${MARKER}`)]),                                    // piped, raw
  A('a5', [bash('g1', 'a | b')]), hook('hg', 'g1', 'x'),                               // unequal positions
  A('a6', [{ type: 'tool_use', id: 'm1', name: 'Monitor', input: { command: 'watch' } }]), hook('hm', 'm1', 'y'), // a Monitor call and its hook
  A('a7', [skill('s1', 'hb-testing'), skill('s2', 'other-skill')]),
  hook('hz', 'zz', 'q'),                                                              // a hook with no call of this node
  { type: 'user', uuid: 'u1', message: { content: [{ type: 'tool_result', tool_use_id: 't5', content: MARKER }] } },
  A('a2b', [bash('t2', 'cmd-c')]),                                                     // t2 repeated in a later record
];
// A resumed fix session starts with copies of implement's records (same uuids and tool ids), then its own records. The
// mixed row carries a copied block (t1) with the node's own call (f2), and only the own call counts.
const fix = [
  ...implement,
  A('f1', [bash('f1', 'cmd-x | cmd-y')]),
  A('mix', [bash('t1', 'cmd-a | cmd-b'), bash('f2', 'cmd-z')]), hook('hf2', 'f2', 'rtk-z'),
];
const plan = [A('p1', [bash('p1', 'ls')]), '{not json'];
const review = [A('r1', [bash('r1', 'ls | head')])];

const ENC = (wt) => wt.replace(/[^A-Za-z0-9]/g, '-');
const lines = (rows) => rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
const step = (provider, sessionIds, origin = 'fresh', resumeFrom = null, state = 'completed') => ({ provider, state, sessionIds, origin, resumeFrom });
const STEPS = {
  plan: step('claude', ['plan-s']),
  implement: step('claude', ['impl-s']),
  'review-r1': step('codex', ['rev-s']),
  'fix-r1': step('claude', ['fix-s'], 'resumed', 'implement'),
  'fix-r2': step('claude', [], 'fresh', null, 'skipped'),
};
const SESSIONS = { 'plan-s': plan, 'impl-s': implement, 'rev-s': review, 'fix-s': fix };

// A project folder with its release, run lines, run records and transcripts. A line's artifacts is a folder name under
// the project's artifacts folder, written as an absolute path.
function world({ runs = [], records = {}, sessions = SESSIONS, settings = 'rtk hook claude', release = RELEASE_JSON, active = RELEASE } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'doctor-'));
  const project = path.join(root, 'project');
  const home = path.join(root, 'home');
  writeJson(path.join(project, '.harness/active.json'), { release: active });
  writeJson(path.join(project, `.harness/releases/${active}/release.json`), { ...release, id: active });
  const artifacts = (name) => path.join(root, 'artifacts', name);
  writeFile(path.join(project, '.harness/runs.jsonl'), runs.map((l) => (typeof l === 'string' ? l : JSON.stringify(l.artifacts ? { ...l, artifacts: artifacts(l.artifacts) } : l))).join('\n') + '\n');
  for (const [name, rec] of Object.entries(records)) writeJson(path.join(artifacts(name), 'run-record.json'), rec);
  for (const [id, rows] of Object.entries(sessions)) writeFile(path.join(home, '.claude/projects', ENC(WT), `${id}.jsonl`), lines(rows));
  if (settings) writeJson(path.join(home, '.claude/settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: settings }] }] } });
  return { project, home };
}

const run = (id, workflow, at, artifacts = id, verdict = 'passed') => ({ run: id, workflow, verdict, release: RELEASE, at, artifacts });
const record = (id, steps = STEPS, verdict = 'passed') => ({ run: id, verdict, workingPath: WT, steps });
const check = (w, { versionOf = () => '0.48.0' } = {}) => doctor(w.project, {
  home: w.home, versionOf,
  external: { auth: () => ({ claude: true, codex: true }), plugins: () => [{ id: 'hb-core@skills-dir', enabled: true }], projects: () => [], spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 5, dayTokens: 1000 }) },
});
const text = (report) => {
  const out = [];
  const log = console.log;
  console.log = (...a) => out.push(a.join(' '));
  try { printDoctor(report); } finally { console.log = log; }
  return out.join('\n');
};
const rtkRow = (report) => report.components.find((c) => c.id === 'rtk');
const implementLine = 'implement (claude): shell 5, rewritten 3, piped 4 (rewritten part 2, of which partly 1; raw 1; alignment unknown 1), unmatched hook 1, skills hb-testing, other-skill.';
const fixLine = 'fix-r1 (claude): shell 2, rewritten 1, piped 1 (rewritten part 0, of which partly 0; raw 1), unmatched hook 0, skills none.';

// The base world: hornbook-task's latest passed run is run-r1, with a resumed fix step and a Codex review.
const base = () => world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1') } });

test('AC 5: the RTK row names the version the user hook runs, a bare rtk resolved on PATH, and warns when it is not pinned', () => {
  const seen = [];
  const bare = check(base(), { versionOf: (exe) => { seen.push(exe); return '0.48.0'; } });
  assert.deepEqual(seen, ['rtk']);
  assert.match(rtkRow(bare).active, /claude: user hook runs rtk 0\.48\.0 \(PATH\)/);
  assert.deepEqual(bare.warnings.filter((w) => /pinned/.test(w)), ['the Claude hook runs rtk 0.48.0 (PATH); the pinned version is 1.1.0']);

  const pinned = check(base(), { versionOf: () => '1.1.0' });
  assert.match(rtkRow(pinned).active, /claude: user hook runs rtk 1\.1\.0 \(PATH\)/);
  assert.equal(pinned.warnings.some((w) => /pinned/.test(w)), false);

  const absolute = world({ settings: '"C:\\tools\\rtk.exe" hook claude' });
  const seenAbs = [];
  check(absolute, { versionOf: (exe) => { seenAbs.push(exe); return '1.1.0'; } });
  assert.deepEqual(seenAbs, ['C:\\tools\\rtk.exe']);

  assert.equal(rtkRow(check(world({ settings: null }))).active.startsWith('claude: no hook'), true);
  assert.deepEqual(rtkHookReport(null, '1.1.0'), { active: 'claude: no hook', warnings: [] });
});

test('AC 6: the latest passed run gets one line per Claude step, with counts; a Codex step is not measured and a skipped one is not run', () => {
  const report = check(base());
  const steps = report.evidence.find((e) => e.workflow === 'hornbook-task').steps;
  const line = (node) => steps.find((s) => s.node === node).line;
  assert.equal(line('plan'), 'plan (claude): shell 1, rewritten 0, piped 0 (rewritten part 0, of which partly 0; raw 0), unmatched hook 0, skills none.');
  assert.equal(line('implement'), implementLine);
  assert.equal(line('fix-r1'), fixLine);
  assert.equal(line('review-r1'), 'review-r1 (codex): not measured: Codex steps run no Claude hook.');
  assert.equal(line('fix-r2'), 'fix-r2 (claude): not run (skipped).');
  assert.equal(report.evidence.find((e) => e.workflow === 'hornbook-groom').problem, 'no passed run on this release');
  const printed = text(report);
  assert.ok(printed.includes(implementLine) && printed.includes(fixLine));
  assert.ok(printed.includes('hornbook-groom: no passed run on this release; no step lines'));
});

test('AC 6: a step whose transcript is missing or whose source is missing has boundary unknown, and only a warning', () => {
  const noSource = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1') }, sessions: { 'plan-s': plan, 'fix-s': fix, 'rev-s': review } });
  const report = check(noSource);
  const fixStep = report.evidence.find((e) => e.workflow === 'hornbook-task').steps.find((s) => s.node === 'fix-r1');
  assert.equal(fixStep.line, 'fix-r1 (claude): boundary unknown: source transcript of implement is missing.');
  assert.equal(fixStep.boundary, 'unknown');
  assert.ok(report.warnings.includes('hornbook-task fix-r1: source transcript of implement is missing'));
  assert.equal(report.evidence.find((e) => e.workflow === 'hornbook-task').steps.find((s) => s.node === 'implement').line, 'implement (claude): boundary unknown: transcript missing.');
});

test('AC 7: RTK is exercised only when a counted step has a rewrite, and otherwise gives the first reason that holds', () => {
  assert.equal(rtkRow(check(base())).exercised, 'yes');
  assert.equal(rtkRow(check(world())).exercised, 'no (no run record)');
  const noTranscript = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1') }, sessions: { 'plan-s': plan } });
  assert.equal(rtkRow(check(noTranscript)).exercised, 'no (no transcript)');
  const unknown = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1', { fix: step('claude', ['fix-s'], 'resumed', 'implement') }) }, sessions: { 'fix-s': fix } });
  assert.equal(rtkRow(check(unknown)).exercised, 'no (boundary unknown)');
  const none = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1', { plan: step('claude', ['plan-s']) }) }, sessions: { 'plan-s': plan } });
  assert.equal(rtkRow(check(none)).exercised, 'no (no rewrite)');
  // No Claude step means no measured commands.
  const codexOnly = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1', { 'review-r1': step('codex', ['rev-s']) }) }, sessions: { 'rev-s': review } });
  assert.equal(rtkRow(check(codexOnly)).exercised, 'unmeasured');
});

test('R3: a completed Claude node with no session recorded is boundary unknown with no transcript, and a skipped one is not run', () => {
  const noSession = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1', { plan: step('claude', ['plan-s']), implement: step('claude', [], 'fresh', null, 'completed'), 'fix-r2': step('claude', [], 'fresh', null, 'skipped') }) }, sessions: { 'plan-s': plan } });
  const report = check(noSession);
  const steps = report.evidence.find((e) => e.workflow === 'hornbook-task').steps;
  assert.equal(steps.find((s) => s.node === 'implement').line, 'implement (claude): boundary unknown: no session recorded for a completed node.');
  assert.equal(steps.find((s) => s.node === 'fix-r2').line, 'fix-r2 (claude): not run (skipped).');
  assert.equal(rtkRow(report).exercised, 'no (no transcript)');
});

test('T1: a resumed step counts only its own records, a copied block in a mixed row is dropped, and copied hooks are not unmatched', () => {
  const step = check(base()).evidence.find((e) => e.workflow === 'hornbook-task').steps.find((s) => s.node === 'fix-r1');
  assert.equal(step.counts.shell, 2);
  assert.equal(step.counts.unmatchedHook, 0);
  assert.deepEqual(step.counts.skills, []);
});

test('explicit hb-rtk ignores here-document bodies and resumes after exact terminators', () => {
  const count = command => {
    const result = countStep([A('row', [bash('a', command)])]);
    assert.doesNotMatch(JSON.stringify(result), /hb-rtk|private-example/);
    return result.explicitRtk;
  };
  assert.equal(count("cat <<'EOF'\nhb-rtk git status\nEOF"), 0);
  assert.equal(count('cat << EOF\n EOF\nhb-rtk private-example\nEOF'), 0);
  assert.equal(count('cat <<-"END"\n\thb-rtk git status\n\tEND'), 0);
  assert.equal(count('cat <<END\nhb-rtk git status'), 0);
  assert.equal(count('cat <<A <<B\nA\nhb-rtk git status\nB'), 0);
  assert.equal(count('hb-rtk cat <<END\nexample\nEND'), 1);
  assert.equal(count("cat <<-'END' # comment\n\t'unclosed\n\tEND\nhb-rtk git status"), 1);
  assert.equal(count('cat <<EOF\nexample\nEOF\nhb-rtk cat; hb-rtk git status'), 1);
  assert.equal(count('echo "<<EOF" # <<END\ncat <<<word\nhb-rtk git status'), 1);
});

test('explicit hb-rtk calls respect newlines, quotes and shell comments', () => {
  const count = command => countStep([A('row', [bash('a', command)])]).explicitRtk;
  assert.equal(count('cd src\nhb-rtk git status'), 1);
  assert.equal(count('echo x # comment; hb-rtk git status'), 0);
  assert.equal(count('echo "x\nhb-rtk git status"'), 0);
  assert.equal(count("echo '#' # 'ignored\nhb-rtk git status"), 1);
  const c = countStep([A('row', [bash('a', 'echo x | hb-rtk cat; hb-rtk git status')]), hook('h', 'a', 'echo x | cat; hb-rtk git status')]);
  assert.deepEqual([c.shell, c.explicitRtk, c.piped, c.rewritten], [1, 1, 1, 1]);
});

test('T3, T4, T5, T6: repeated calls count once; unmatched hooks and Monitor hooks; partly, fully, raw and unequal pipelines', () => {
  const impl = check(base()).evidence.find((e) => e.workflow === 'hornbook-task').steps.find((s) => s.node === 'implement').counts;
  assert.equal(impl.shell, 5, 'the repeated t2 counts once, and Monitor is not a shell call');
  assert.equal(impl.unmatchedHook, 1, 'the hook for zz has no call of this node');
  assert.equal(impl.partly, 1);
  assert.equal(impl.fully, 1);
  assert.equal(impl.raw, 1);
  assert.equal(impl.alignmentUnknown, 1);
  assert.deepEqual([impl.piped, impl.rewrittenPart], [4, 2]);
  assert.equal(impl.unreadableHook, 0);
  assert.equal(pipedKind('cmd-a | cmd-b', 'cmd-a | rtk-b'), 'partly');
  assert.equal(pipedKind('cmd-d | cmd-e', 'rtk-d | rtk-e'), 'fully');
  assert.equal(pipedKind('cmd-p | cmd-q', 'cmd-p | cmd-q'), 'raw');
  assert.equal(pipedKind('a | b', 'x'), 'alignment-unknown');
  // Standalone commands are not pipeline commands: only the pipeline's own commands decide the kind.
  assert.equal(pipedKind('ls; cat a | head', 'rtk ls; cat a | head'), 'raw', 'a rewritten standalone command alone');
  assert.equal(pipedKind('ls; cat a | head', 'ls; rtk cat a | head'), 'partly', 'one pipeline command rewritten');
  assert.equal(pipedKind('ls; cat a | head', 'rtk ls; rtk cat a | rtk head'), 'fully', 'every pipeline command rewritten, standalone too');
  assert.equal(pipedKind('ls; cat a | head', 'ls; cat a | rtk head'), 'partly', 'last pipeline command rewritten');
});

test('T7: a superseded passed line is not chosen; the run whose last verdict is blocked gives way to an older passed run', () => {
  const w = world({
    runs: [
      run('run-old', 'hornbook-task', '2026-11-05T10:00:00Z', 'rec-old'),
      run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1'),
      run('run-r1', 'hornbook-task', '2026-11-06T11:00:00Z', 'rec-r1', 'blocked'),
    ],
    records: { 'rec-old': record('run-old'), 'rec-r1': record('run-r1') },
  });
  const e = check(w).evidence.find((x) => x.workflow === 'hornbook-task');
  assert.equal(e.run, 'run-old');
});

test('T8: a passed-then-blocked recheck is not chosen even when its at is older; the passed run with the newest at wins', () => {
  const w = world({
    runs: [
      run('run-q', 'hornbook-task', '2026-11-06T09:30:00Z', 'rec-q'),
      run('run-p', 'hornbook-task', '2026-11-06T09:00:00Z', 'rec-p'),
      run('run-r', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r'),
      run('run-r', 'hornbook-task', '2026-11-06T08:00:00Z', 'rec-r', 'blocked'),
    ],
    records: { 'rec-q': record('run-q'), 'rec-p': record('run-p'), 'rec-r': record('run-r') },
  });
  assert.equal(check(w).evidence.find((x) => x.workflow === 'hornbook-task').run, 'run-q');
});

test('T9: a missing or disagreeing run record gives no step lines and no older run', () => {
  const missing = world({ runs: [run('run-old', 'hornbook-task', '2026-11-05T10:00:00Z', 'rec-old'), run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-gone')], records: { 'rec-old': record('run-old') } });
  assert.deepEqual(check(missing).evidence.find((x) => x.workflow === 'hornbook-task'), { workflow: 'hornbook-task', run: 'run-r1', problem: 'run record missing' });
  // No usable record is read, so RTK's reason is the missing record, not the absence of a Claude step.
  assert.equal(rtkRow(check(missing)).exercised, 'no (no run record)');
  const disagree = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-other') } });
  assert.equal(check(disagree).evidence.find((x) => x.workflow === 'hornbook-task').problem, 'run record disagrees');
  const older = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': { run: 'run-r1', verdict: 'passed', workingPath: WT } } });
  assert.equal(check(older).evidence.find((x) => x.workflow === 'hornbook-task').problem, 'no step records (verified before this change)');
  assert.equal(rtkRow(check(disagree)).exercised, 'no (no run record)');
  assert.equal(rtkRow(check(older)).exercised, 'no (no run record)');
  // A selected run with no usable record gives no reads, even when another workflow's steps are read.
  const mixed = world({ runs: [run('run-g', 'hornbook-groom', '2026-11-06T09:00:00Z', 'rec-g'), run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-gone')], records: { 'rec-g': record('run-g', { plan: step('claude', ['plan-s']) }) }, sessions: { 'plan-s': plan } });
  assert.equal(rtkRow(check(mixed)).exercised, 'no (no run record)');
});

test('a passed run followed by a malformed recheck line is not trusted: every workflow reads the problem', () => {
  const w = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1'), '{"run":"run-r1","verdict":"blocked"'], records: { 'rec-r1': record('run-r1') } });
  const report = check(w);
  for (const e of report.evidence) assert.match(e.problem, /runs\.jsonl has 1 unreadable line/);
  assert.ok(!report.evidence.some((e) => e.steps));
});

test('AC 6: the hornbook-groom run gets its own step lines, from its draft node', () => {
  const draft = [A('d1', [bash('d1', 'cmd-m | cmd-n')]), hook('hd', 'd1', 'cmd-m | rtk-n')];
  const w = world({ runs: [run('run-g1', 'hornbook-groom', '2026-11-06T10:00:00Z', 'rec-g1')], records: { 'rec-g1': record('run-g1', { 'draft-r1': step('claude', ['draft-s']) }) }, sessions: { 'draft-s': draft } });
  const e = check(w).evidence.find((x) => x.workflow === 'hornbook-groom');
  assert.equal(e.steps[0].line, 'draft-r1 (claude): shell 1, rewritten 1, piped 1 (rewritten part 1, of which partly 1; raw 0), unmatched hook 0, skills none.');
  assert.equal(rtkRow(check(w)).exercised, 'yes');
});

test('AC 10: an unreadable own or source transcript is a warning and boundary unknown, and no session id reaches the output', () => {
  // The session id is a marker: a directory named for it stands in for an unreadable transcript file.
  const ids = { implement: step('claude', ['SID-MARK-9d2']), 'fix-r1': step('claude', ['fix-s'], 'resumed', 'implement') };
  const w = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1', ids) }, sessions: { 'fix-s': fix } });
  fs.mkdirSync(path.join(w.home, '.claude/projects', ENC(WT), 'SID-MARK-9d2.jsonl'));
  const report = check(w);
  const steps = report.evidence.find((e) => e.workflow === 'hornbook-task').steps;
  assert.equal(steps.find((s) => s.node === 'implement').line, 'implement (claude): boundary unknown: transcript unreadable.');
  assert.equal(steps.find((s) => s.node === 'fix-r1').line, 'fix-r1 (claude): boundary unknown: source transcript of implement is unreadable.');
  assert.ok(report.warnings.includes('hornbook-task implement: transcript is unreadable'));
  assert.ok(report.warnings.includes('hornbook-task fix-r1: source transcript of implement is unreadable'));
  assert.equal(rtkRow(report).exercised, 'no (no transcript)');
  assert.equal(text(report).includes('SID-MARK-9d2'), false);
  assert.equal(JSON.stringify(report).includes('SID-MARK-9d2'), false);
  // A malformed line in a readable transcript is counted in a warning, which names no session id either.
  const skipped = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1', { implement: step('claude', ['SID-MARK-9d2']) }) }, sessions: { 'SID-MARK-9d2': [...implement, '{not json'] } });
  const skippedReport = check(skipped);
  assert.ok(skippedReport.warnings.includes('hornbook-task implement: 1 unreadable line(s) skipped in the transcript'));
  assert.equal(text(skippedReport).includes('SID-MARK-9d2'), false);
  assert.equal(JSON.stringify(skippedReport).includes('SID-MARK-9d2'), false);
});

test("the Claude folders default to the OS home even when HB_HOME is set, so the settings and transcripts are the user's", () => {
  assert.equal(process.env.HB_HOME, HOME);
  assert.equal(transcriptFolder(WT), path.join(os.homedir(), '.claude', 'projects', ENC(WT)));
});

test('RTK is optional: a hook that names a missing RTK gives an unknown version and a warning, and nothing throws', () => {
  const missing = path.join(TEST_TMP, 'no-such-dir', 'rtk.exe');
  assert.equal(rtkVersion(missing), null);
  const w = world({ settings: `"${missing}" hook claude` });
  const report = check(w, { versionOf: rtkVersion });
  assert.match(rtkRow(report).active, /claude: user hook runs rtk of unknown version/);
  assert.ok(report.warnings.some((w) => w.startsWith(`could not read the version of the RTK the Claude hook runs (${missing}); harmless for hb`)));
  assert.equal(rtkRow(report).exercised, 'no (no run record)');
  assert.doesNotThrow(() => text(report));
  // The warning names "the hook command doctor names": with the pinned RTK installed, doctor names it as the person's step.
  const claude = world({ settings: `"${missing}" hook claude`, release: { ...RELEASE_JSON, agents: ['claude'] } });
  writeFile(toolPath('rtk', RELEASE_JSON.tools.rtk), 'a stand-in rtk');
  const step = check(claude, { versionOf: rtkVersion }).nextSteps.find((s) => s.id === 'claude-rtk-version');
  assert.ok(step, 'the hook step is printed when the version cannot be read');
  assert.match(step.what, /runs rtk of unknown version, not the pinned 1\.1\.0/);
  assert.match(step.step, / hook claude /);
});

test('R1: a Skill call outside the release is named as called, plain or namespaced; an unsafe Skill input is counted and never echoed', () => {
  const rows = [A('k1', [skill('k1', 'user-skill')]), A('k2', [skill('k2', 'ext:other.name')]), A('k3', [skill('k3', `bad ${MARKER}`)])];
  const w = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1', { plan: step('claude', ['sk-s']) }) }, sessions: { 'sk-s': rows } });
  const report = check(w);
  const line = report.evidence.find((e) => e.workflow === 'hornbook-task').steps[0].line;
  assert.equal(line, 'plan (claude): shell 0, rewritten 0, piped 0 (rewritten part 0, of which partly 0; raw 0), unmatched hook 0, skills ext:other.name, user-skill, other skill calls 1.');
  assert.equal(text(report).includes(MARKER), false);
  assert.equal(JSON.stringify(report).includes(MARKER), false);
});

test('R1: two namespaces of the same plain name are told apart; a name with more than one namespace is counted, not shown', () => {
  const rows = [A('n1', [skill('n1', 'plugin-one:review')]), A('n2', [skill('n2', 'plugin-two:review')]), A('n3', [skill('n3', 'a:b:c')])];
  const counts = countStep(rows);
  assert.deepEqual(counts.skills, ['plugin-one:review', 'plugin-two:review']);
  assert.equal(counts.otherSkillCalls, 1);
});

test('R2: a resumed step whose source transcript has an unreadable line is boundary unknown, never counted from copies', () => {
  // The source's copy of a1 and its hook sit on a line that does not parse, so the resumed session's copies cannot be removed.
  const resumed = [A('a1', [bash('t1', 'cmd-a | cmd-b')]), hook('h1', 't1', 'cmd-a | rtk-b'), A('f1', [bash('f1', 'cmd-x')])];
  const w = world({ runs: [run('run-r1', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r1')], records: { 'rec-r1': record('run-r1', { implement: step('claude', ['src-s']), 'fix-r1': step('claude', ['res-s'], 'resumed', 'implement') }) }, sessions: { 'src-s': ['{"a1 copy'], 'res-s': resumed } });
  const report = check(w);
  const fix = report.evidence.find((e) => e.workflow === 'hornbook-task').steps.find((s) => s.node === 'fix-r1');
  assert.equal(fix.boundary, 'unknown');
  assert.equal(fix.line, 'fix-r1 (claude): boundary unknown: source transcript of implement has unreadable lines.');
  assert.equal(rtkRow(report).exercised, 'no (boundary unknown)');
});

test('AC 3: a resumed rerun counts only its own records, read against the source run in its own worktree; an unreadable source is boundary unknown', () => {
  const SOURCE_WT = 'C:\\Users\\tester\\wt\\task-0';
  const sourceRows = [A('s1', [bash('st1', 'cmd-a | cmd-b')]), hook('sh1', 'st1', 'cmd-a | rtk-b'), A('s2', [bash('st2', 'cmd-c')])];
  const ownRows = [A('n1', [bash('nt1', 'cmd-d | cmd-e')]), hook('nh1', 'nt1', 'rtk-d | rtk-e')];
  // The new run's implement session starts with copies of the source run's records, then its own.
  const resumed = (recovery) => {
    const w = world({
      runs: [run('run-r2', 'hornbook-task', '2026-11-06T10:00:00Z', 'rec-r2')],
      records: { 'rec-r2': { ...record('run-r2', { implement: step('claude', ['new-s']) }), recovery } },
      sessions: {},
    });
    const sourceFolder = path.join(w.home, '.claude/projects', ENC(SOURCE_WT));
    fs.mkdirSync(sourceFolder, { recursive: true });
    fs.mkdirSync(path.join(w.home, '.claude/projects', ENC(WT)), { recursive: true });
    writeFile(path.join(w.home, '.claude/projects', ENC(WT), 'new-s.jsonl'), lines([...sourceRows, ...ownRows]));
    return { w, sourceFolder };
  };
  const source = { run: 'run-r1', sessionId: 'src-s', sessionIds: ['src-s'], workingPath: SOURCE_WT };
  const impl = (w) => check(w).evidence.find((e) => e.workflow === 'hornbook-task').steps.find((s) => s.node === 'implement');
  const resume = resumed({ action: 'resume', source });
  writeFile(path.join(resume.sourceFolder, 'src-s.jsonl'), lines(sourceRows));
  assert.equal(impl(resume.w).boundary, 'known');
  assert.equal(impl(resume.w).counts.shell, 1, 'only the record this run added counts');
  assert.equal(impl(resume.w).counts.rewritten, 1);
  assert.equal(impl(resume.w).counts.piped, 1);
  // A missing source transcript, or one with an unreadable line, leaves the boundary unknown.
  fs.rmSync(path.join(resume.sourceFolder, 'src-s.jsonl'));
  assert.equal(impl(resume.w).line, 'implement (claude): boundary unknown: source transcript of run run-r1 is missing.');
  writeFile(path.join(resume.sourceFolder, 'src-s.jsonl'), lines(['{"copied', ...sourceRows]));
  assert.equal(impl(resume.w).line, 'implement (claude): boundary unknown: source transcript of run run-r1 has unreadable lines.');
  // A source with no recorded working path cannot be found either.
  const noFolder = resumed({ action: 'resume', source: { ...source, workingPath: null } });
  assert.equal(impl(noFolder.w).line, 'implement (claude): boundary unknown: the transcript folder of run run-r1 is unknown.');
  // A fresh start (the pinned Archon's fallback) has no source to remove, so every record in the new session counts.
  const fresh = resumed({ action: 'fresh', code: 'unsupported', reason: 'no cross-run mechanism', source });
  assert.equal(impl(fresh.w).boundary, 'known');
  assert.equal(impl(fresh.w).counts.shell, 3);
});

test('AC 10: no record text reaches the text or JSON output, and a malformed transcript line is a warning', () => {
  const report = check(base());
  assert.ok(report.warnings.includes('hornbook-task plan: 1 unreadable line(s) skipped in the transcript'));
  assert.equal(text(report).includes(MARKER), false);
  assert.equal(JSON.stringify(report).includes(MARKER), false);
  assert.equal(JSON.stringify(report).includes('cmd-'), false);
});

test('AC 8: a verified run records its artifacts folder, and each Claude node its session ids, origin and resume source', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'verify-'));
  const p = path.join(root, 'p');
  const wt = path.join(root, 'wt');
  const home = path.join(root, 'home');
  const runId = '51e898c4-0000-4000-8000-000000000001';
  fs.mkdirSync(wt, { recursive: true });
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: p, encoding: 'utf8', windowsHide: true });
  fs.mkdirSync(path.join(p, '.harness/releases'), { recursive: true });
  // The release is installed with no files, so its content hash is the empty tree; a baseline commit holds its ledger.
  const dir = path.join(p, '.harness/releases', RELEASE);
  fs.mkdirSync(dir, { recursive: true });
  const content = treeHash(dir);
  writeJson(path.join(dir, 'release.json'), { id: RELEASE, content, skills: {}, gates: { 'hornbook-task': ['provenance'] }, sessions: { 'hornbook-task': { implement: 'fresh', 'fix-r1': { resume: 'implement' } } }, tools: { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } } });
  writeJson(path.join(p, '.harness/active.json'), { release: RELEASE });
  writeJson(path.join(p, '.harness/ledger.json'), { release: RELEASE, files: {}, preexisting: {}, reused: {} });
  git('init', '-q', '-b', 'main', p);
  git('add', '.harness/ledger.json');
  git('commit', '-qm', 'baseline');
  const baseline = git('rev-parse', 'HEAD').stdout.trim();
  // The stand-in Archon: a link to node under tools/archon, which answers workflow get from state.json.
  const tool = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  placeStandIn(tool);
  const state = path.join(root, 'state');
  const shim = path.join(root, 'shim.cjs');
  const pipe = path.join(root, 'ipc');
  writeFile(shim, standInSource({ STATE: state, PIPE: pipe, UUID: runId, HELLO_GRANDCHILD: '' }));
  fs.mkdirSync(state, { recursive: true });
  const logs = path.join(root, 'logs');
  const artifacts = path.join(root, 'artifacts/runs', runId);
  writeJson(path.join(artifacts, 'provenance.json'), { release: RELEASE });
  // The delivery launch line carries the rerun recovery decision, which the run record must keep.
  const recovery = { action: 'fresh', code: 'unsupported', reason: 'Archon test cannot continue a prior session', source: { run: 'prior-run', sessionId: 'prior-s' } };
  writeFile(path.join(p, '.harness/runs.jsonl'), `${JSON.stringify({ run: runId, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-task-1', taskBranch: 'hb/task/DH-1', recovery } })}\n`);
  const nodes = [
    { nodeId: 'implement', state: 'completed', sessionIds: ['impl-s'], execution: { binding: { provider: 'claude', model: { requested: 'sonnet' }, sessionOrigin: 'fresh' } } },
    { nodeId: 'fix-r1', state: 'completed', sessionIds: ['fix-s'], execution: { binding: { provider: 'claude', sessionOrigin: 'resumed' } } },
  ];
  writeJson(path.join(state, 'state.json'), { runs: [{ id: runId, status: 'completed', started_at: '2026-11-06T10:00:00Z', completed_at: '2026-11-06T10:05:00Z', working_path: wt, transcript_path: path.join(logs, `${runId}.jsonl`), checkout_baseline: { commit: baseline }, nodes }] });
  const previous = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = home;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  let record0;
  try { record0 = verifyRun(p, runId, 'hornbook-task'); } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  assert.equal(record0.artifacts, artifacts);
  assert.deepEqual(record0.steps, {
    implement: { provider: 'claude', model: 'sonnet', state: 'completed', sessionIds: ['impl-s'], origin: 'fresh', resumeFrom: null },
    'fix-r1': { provider: 'claude', model: null, state: 'completed', sessionIds: ['fix-s'], origin: 'resumed', resumeFrom: 'implement' },
  });
  assert.deepEqual(record0.recovery, recovery);
  const onDisk = JSON.parse(fs.readFileSync(path.join(artifacts, 'run-record.json'), 'utf8'));
  assert.deepEqual(onDisk.steps, record0.steps);
  assert.deepEqual(onDisk.recovery, recovery);
  assert.equal(onDisk.workingPath, wt);
  const last = JSON.parse(fs.readFileSync(path.join(p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').at(-1));
  assert.equal(last.artifacts, artifacts);
  assert.equal(last.run, runId);
});

