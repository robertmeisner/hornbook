import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { archonCommand } from './fixture-archon-command.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { readRunInput, runInputLine } from '../src/run-preflight.mjs';
import { resumeDecision } from '../src/run-resume.mjs';
import { buildRelease } from '../src/build.mjs';
import { skillsComponent } from './skill-fixtures.mjs';

const gate = path.resolve(process.env.HB_TEST_GATE ?? 'components/workflows/.shared/gate.mjs');
const dir = path.join(TEST_TMP, 'artifacts');
const repo = path.join(TEST_TMP, 'repo');
const shared = path.join(repo, '.archon/workflows/hornbook/.shared');
fs.mkdirSync(dir);
fs.mkdirSync(shared, { recursive: true });
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
git('init', '-q');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
// The gate's shared files are test fixtures, not the implementer's uncommitted work.
fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
git('commit', '--allow-empty', '-qm', 'baseline');
const baseline = git('rev-parse', 'HEAD');
git('update-ref', 'refs/remotes/origin/main', baseline);
fs.writeFileSync(path.join(repo, 'source.txt'), 'implemented');
git('add', 'source.txt');
git('commit', '-qm', 'work');
const task = 'Backlog task DH-1 (version abcdef012345): Example\n\nAcceptance criteria:\n1. Works\n\nDefinition of done:\n1. Done';
const provenance = (base = baseline) => ({ baseline: base, task, criteriaSnapshot: { id: 'DH-1', version: 'abcdef012345', criteria: [{ number: 1, text: 'Works' }] } });
fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify(provenance()));
const config = (command) => fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify({ test: command }));
config('node -e "process.exit(0)"');
const run = (...args) => spawnSync(process.execPath, [gate, 'implement-complete', dir, ...args], { cwd: repo, env: { ...process.env, HB_INTEGRATION_BRANCH: 'main' }, encoding: 'utf8', windowsHide: true });
const gateRun = (command, ...args) => spawnSync(process.execPath, [gate, command, dir, ...args], { cwd: repo, env: { ...process.env, HB_INTEGRATION_BRANCH: 'main' }, encoding: 'utf8', windowsHide: true });
const write = (value) => fs.writeFileSync(path.join(dir, 'implement-status.json'), value);
const clear = () => { for (const f of ['implement-diagnostic.json', 'implement-progress.json']) fs.rmSync(path.join(dir, f), { force: true }); };

test('completion validates and consumes each fresh report', () => {
  for (const [input, diagnostic] of [
    ['{"complete":true,"remaining":[]}', null],
    ['{"complete":false,"remaining":["run: finish tests"]}', /finish tests/],
    ['{', /invalid/],
    ['{"complete":true,"remaining":[1]}', /invalid/],
    ['{"remaining":["run: finish tests",1]}', /invalid.*finish tests/],
    [null, /missing/],
  ]) {
    clear();
    if (input !== null) write(input);
    const result = run();
    assert.equal(result.status, diagnostic ? 1 : 0, result.stderr);
    if (diagnostic) assert.match(result.stderr, diagnostic);
    assert.equal(fs.existsSync(path.join(dir, 'implement-status.json')), false);
  }
  clear();
  write('{"remaining":["run: finish tests",1]}');
  run();
  assert.match(run('final').stderr, /invalid.*finish tests/);
  clear();
  run();
  assert.match(run('final').stderr, /implement incomplete after 5 tries:.*missing/);
  clear();
  write('{"complete":false,"remaining":["run: finish tests"]}');
  run();
  assert.match(run('final').stderr, /implement incomplete after 5 tries:.*finish tests/);
  clear();
  write('{"complete":true,"remaining":["verify: three full-suite passes","Verify: Windows suite"]}');
  assert.equal(run().status, 0);
  clear();
  write('{"complete":false,"remaining":["verify: three full-suite passes","run: finish the parser"]}');
  assert.match(run().stderr, /finish the parser/);
  assert.match(run('final').stderr, /three full-suite passes/);
});

test('the final gate names a failed implement node and its error instead of the missing-status verdict', () => {
  clear();
  fs.rmSync(path.join(dir, 'implement-status.json'), { force: true });
  const nodes = [{ nodeId: 'implement', state: 'failed', error: "Loop iteration 1 failed: Loop 'implement' iteration 1 failed: provider reported unknown: API Error: 400 Content Exists Risk" }];
  const result = spawnSync(process.execPath, [gate, 'implement-complete', dir, 'final', '5'],
    { cwd: repo, env: { ...process.env, HB_INTEGRATION_BRANCH: 'main', ...archonCommand(TEST_TMP, { nodes }) }, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /implement failed:/);
  assert.match(result.stderr, /Content Exists Risk/);
});

test('workflow consumes status before gates and preserves bounded repair scope', () => {
  const yaml = fs.readFileSync('components/workflows/hornbook-task/hornbook-task.yaml', 'utf8');
  assert.match(yaml, /fresh_context: false\s+max_iterations: {{implementMaxTries}}/);
  assert.match(yaml, /until_bash:.*implement-complete/);
  const gateSource = fs.readFileSync(gate, 'utf8');
  assert.match(gateSource, /'commits', outDir/);
  assert.match(gateSource, /'checks', outDir, 'implement'/);
  assert.match(yaml, /trigger_rule: all_done[\s\S]*implement-complete "\$ARTIFACTS_DIR" final/);
  assert.match(yaml, /id: implement-result\s+(?:#.*\s+)*depends_on: \[implement, implement-continue-check\]\s+trigger_rule: all_done/);
  assert.match(yaml, /id: verify[^\n]*\n(?: *#.*\n)*    depends_on: \[implement-result\]\n    trigger_rule: all_done/);
  assert.match(yaml, /fresh \$ARTIFACTS_DIR\/implement-status.json/);
  assert.match(yaml, /required behaviour that review reports missing/);
});

test('a failed commit or check cannot reuse completion on the next try', () => {
  const yaml = fs.readFileSync('components/workflows/hornbook-task/hornbook-task.yaml', 'utf8');
  const condition = yaml.match(/^      until_bash: (.*)$/m)[1];
  const bin = path.join(TEST_TMP, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nshift\nexec '${process.execPath}' '${gate}' "$@"\n`);
  fs.chmodSync(path.join(bin, 'node'), 0o755);
  for (const failed of ['commits', 'checks']) {
    clear();
    if (failed === 'commits') fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify(provenance(null)));
    else config('node -e "process.exit(1)"');
    write('{"complete":true,"remaining":[]}');
    assert.notEqual(run().status, 0);
    assert.match(run('final').stderr, new RegExp(`${failed} gate`));
    const next = run();
    assert.equal(next.status, 1);
    assert.match(next.stdout + next.stderr, /missing.*implement-status.json/);
    assert.notEqual(run('final').status, 0);
    clear();
    const shell = spawnSync('sh', ['-c', condition], { cwd: repo, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ARTIFACTS_DIR: dir }, encoding: 'utf8', windowsHide: true });
    assert.notEqual(shell.status, 0);
    assert.match(fs.readFileSync(path.join(dir, 'implement-gate.txt'), 'utf8'), /missing.*implement-status.json/);
    fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify(provenance()));
    config('node -e "process.exit(0)"');
  }
});

test('a coordinator item is a pending decision that fails the run only at the final gate', () => {
  for (const [remaining, items] of [
    [['run: finish tests', '  Coordinator: approve the new path', 'verify: Windows suite'], 'Coordinator: approve the new path; run: finish tests; verify: Windows suite'],
    [['coordinator: a child task', 'COORDINATOR: an approval'], 'coordinator: a child task; COORDINATOR: an approval'],
  ]) {
    clear();
    write(JSON.stringify({ complete: false, remaining }));
    const loop = run();
    assert.equal(loop.status, 0, loop.stderr);
    assert.equal(loop.stdout.trim(), `coordinator-owned work stops retries; answer questions with --criterion and --answer or mark actions with --done after doing them at the named place (main checkout means the main checkout, not the run worktree); ${items}`);
    // The stop check leaves a pending decision with its exact items, and the decision node prints each of them.
    const diagnostic = JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8'));
    assert.equal(diagnostic.blocked, true);
    assert.equal(diagnostic.pendingDecision, true);
    assert.deepEqual(diagnostic.coordinatorItems, remaining.filter((x) => /^coordinator:/i.test(x.trim())).map((x) => x.trim()));
    const decision = gateRun('implement-decision');
    assert.equal(decision.status, 0, decision.stderr);
    for (const item of diagnostic.coordinatorItems) assert.ok(decision.stdout.includes(item), decision.stdout);
    assert.doesNotMatch(decision.stdout, /^none$/m);
    const result = run('final');
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `GATE FAILED: coordinator-owned work stops retries; answer questions with --criterion and --answer or mark actions with --done after doing them at the named place (main checkout means the main checkout, not the run worktree); ${items}`);
    assert.doesNotMatch(result.stderr, /after \d+ tries/);
  }
  clear();
  write('{"complete":"no","remaining":["coordinator: approve"]}');
  assert.equal(run().status, 0);
  assert.match(run('final').stderr, /coordinator-owned work stops retries; answer questions with --criterion and --answer or mark actions with --done after doing them at the named place \(main checkout means the main checkout, not the run worktree\); coordinator: approve; run: invalid/);
  // No pending stop prints the literal `none`, which the wait's `when:` compares against.
  clear();
  write('{"complete":true,"remaining":["  verify: three full-suite passes"]}');
  assert.equal(run().status, 0);
  assert.equal(gateRun('implement-decision').stdout.trim(), 'none');
  assert.equal(run('final').status, 0);
  const yaml = fs.readFileSync('components/workflows/hornbook-task/hornbook-task.yaml', 'utf8');
  assert.match(yaml, /- id: implement-decision\s+(?:#.*\s+)*depends_on: \[implement\]\s+trigger_rule: all_done\s+bash: \|\s+set -euo pipefail\s+node .*implement-decision "\$ARTIFACTS_DIR"/);
  assert.match(yaml, /- id: implement-decision-wait\s+(?:#.*\s+)*depends_on: \[implement-decision\]\s+when: "\$implement-decision\.output != 'none'"\s+wait:\s+attention: \$implement-decision\.output\s+form: message/);
  assert.match(yaml, /- id: implement-continue\s+(?:#.*\s+)*depends_on: \[implement-decision-wait\]\s+when: "\$implement-decision\.output != 'none'"\s+context: \{ resume: implement \}/);
  assert.match(yaml, /- id: implement-continue-check\s+(?:#.*\s+)*depends_on: \[implement-continue\]\s+when: "\$implement-decision\.output != 'none'"\s+bash: \|\s+set -euo pipefail\s+node .*implement-complete "\$ARTIFACTS_DIR"\n/);
  fs.writeFileSync(path.join(dir, 'implement-diagnostic.json'), JSON.stringify({ ok: false, blocked: true, message: 'coordinator: x' }));
  const verify = spawnSync(process.execPath, [gate, 'checks', dir, 'verify', '--reuse'], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(verify.status, 0);
  assert.doesNotMatch(verify.stdout, /passed through/);
});

test('a reported run-note authority conflict takes the coordinator route while historical disagreement can proceed', () => {
  const yaml = fs.readFileSync('components/workflows/hornbook-task/hornbook-task.yaml', 'utf8');
  assert.match(yaml, /run note asking to publish when Permissions forbids publication requires a coordinator: item/);
  assert.match(yaml, /run note disagreeing only with an old Implementation Note does not require one/);
  fs.writeFileSync(path.join(dir, 'run-input.json'), JSON.stringify(['Publish the result']));
  clear();
  write(JSON.stringify({ complete: false, remaining: ['coordinator: run note asks to publish but Permissions forbids publication'] }));
  assert.equal(run().status, 0);
  assert.match(run('final').stderr, /coordinator-owned work stops retries.*Permissions forbids publication/);
  fs.writeFileSync(path.join(dir, 'run-input.json'), JSON.stringify(['Use the current approach']));
  fs.writeFileSync(path.join(dir, 'task-context.json'), JSON.stringify({ sections: { notes: 'Earlier approach: use the old method' } }));
  clear();
  write(JSON.stringify({ complete: true, remaining: [] }));
  assert.equal(run().status, 0);
  assert.equal(run('final').status, 0);
});

// DH-55 AC1: a report with no qualifying clean committed candidate starts no configured checks. The commit gate runs
// first, and a commit failure is itself the whole diagnostic (the earlier rule also ran the checks then).
test('failed completion gates count separately and a later fresh report can recover', () => {
  clear();
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify(provenance(null)));
  config('node -e "process.exit(1)"');
  write('{"complete":true,"remaining":[]}');
  assert.equal(run().status, 1);
  const first = JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8'));
  assert.equal(first.count, 1);
  assert.match(first.message, /commits gate/);
  assert.doesNotMatch(first.message, /checks gate/);
  assert.equal(first.checks, 'not-run');
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify(provenance()));
  git('commit', '--allow-empty', '-qm', 'repair commits');
  write('{"complete":true,"remaining":[]}');
  assert.equal(run().status, 1);
  const second = JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8'));
  assert.equal(second.count, 1);
  assert.match(second.message, /checks gate/);
  assert.equal(second.checks, 'failed');
  assert.doesNotMatch(second.message, /no changed commit and no fewer failing checks/);
  config('node -e "process.exit(0)"');
  git('commit', '--allow-empty', '-qm', 'repair checks');
  write('{"complete":true,"remaining":[]}');
  assert.equal(run().status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8')).checks, 'passed');
  assert.equal(run('final').status, 0);
});

// DH-55 AC1: an incomplete or malformed report records that the checks did not run, and no configured check starts.
test('an incomplete or malformed report records a not-run state and starts no configured check', () => {
  const marker = path.join(dir, 'incomplete-check-ran');
  config(`node -e "require('fs').writeFileSync('${marker}', 'ran')"`);
  try {
    for (const [input, expected] of [
      ['{"complete":false,"remaining":["run: finish tests"]}', /finish tests/],
      ['{', /invalid/],
      ['{"complete":true,"remaining":["run: not done"]}', /invalid/],
      [null, /missing/],
    ]) {
      clear();
      fs.rmSync(marker, { force: true });
      fs.rmSync(path.join(dir, 'checks.json'), { force: true });
      if (input !== null) write(input);
      const result = run();
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, expected);
      assert.equal(fs.existsSync(marker), false, 'a configured check ran without a ready candidate');
      assert.equal(fs.existsSync(path.join(dir, 'checks.json')), false, 'a check result was written without a ready candidate');
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8')).checks, 'not-run');
    }
  } finally {
    config('node -e "process.exit(0)"');
    fs.rmSync(marker, { force: true });
  }
});

// DH-55 AC1/AC4: a complete report on a dirty worktree has no qualifying candidate; it fails honestly without the suite.
test('a complete report on a dirty worktree starts no configured check', () => {
  const marker = path.join(dir, 'dirty-check-ran');
  config(`node -e "require('fs').writeFileSync('${marker}', 'ran')"`);
  clear();
  fs.rmSync(marker, { force: true });
  fs.rmSync(path.join(dir, 'checks.json'), { force: true });
  fs.writeFileSync(path.join(repo, 'uncommitted.txt'), 'x');
  try {
    write('{"complete":true,"remaining":[]}');
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /worktree is not clean/);
    assert.equal(fs.existsSync(marker), false);
    const diagnostic = JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8'));
    assert.equal(diagnostic.checks, 'not-run');
    assert.equal(diagnostic.ok, false);
  } finally {
    fs.rmSync(path.join(repo, 'uncommitted.txt'), { force: true });
    config('node -e "process.exit(0)"');
    fs.rmSync(marker, { force: true });
  }
});

// DH-969: after the quick tier the stop check's verify phase runs the project's afterFix tier when its check tiers name one, and the
// full tier otherwise; a failure names the tier that ran.
test('the stop check runs the quick tier and then the afterFix tier, never the full tier, and names the tier that failed (DH-969)', () => {
  const tiers = path.join(shared, 'check-tiers.json');
  const scratch = path.join(dir, "implementer's checks");
  fs.mkdirSync(scratch);
  const marks = path.join(scratch, 'tier-marks');
  const marker = "require('node:fs').appendFileSync(process.argv[1], process.argv[2]); process.exitCode = Number(process.argv[3])";
  const mark = (letter, code = 0) => `node -e "${marker}" "${marks}" ${letter} ${code}`;
  const setTiers = (afterFix, full = mark('F')) => fs.writeFileSync(tiers, JSON.stringify({ quick: { test: mark('Q') }, full: { test: full }, ...(afterFix && { afterFix: { test: afterFix } }), singleTest: ['node', '{test}'] }));
  const stop = () => {
    clear();
    fs.rmSync(marks, { force: true });
    fs.rmSync(path.join(dir, 'checks.json'), { force: true });
    write('{"complete":true,"remaining":[]}');
    const result = run();
    return { result, ran: fs.existsSync(marks) ? fs.readFileSync(marks, 'utf8') : '', checks: JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8')).checks, entry: (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'checks.json'), 'utf8'))[0]; } catch { return null; } })() };
  };
  try {
    setTiers(mark('A'));
    let got = stop();
    assert.equal(got.result.status, 0, got.result.stderr);
    assert.deepEqual([got.ran, got.checks, got.entry.step, got.entry.exitCode, got.entry.wholeSuiteOwed], ['QA', 'passed', 'verify', 0, true]);
    setTiers(mark('A', 3));
    got = stop();
    assert.equal(got.result.status, 1);
    assert.match(got.result.stderr, /run: afterFix checks failed; read classification\/results.json and checks.json/);
    assert.deepEqual([got.ran, got.checks, got.entry.exitCode, got.entry.wholeSuiteOwed], ['QA', 'failed', 3, undefined]);
    // Without an afterFix tier the verify phase is the full tier, as before, and owes nothing.
    setTiers(null);
    got = stop();
    assert.equal(got.result.status, 0, got.result.stderr);
    assert.deepEqual([got.ran, got.checks, got.entry.wholeSuiteOwed], ['QF', 'passed', undefined]);
    setTiers(null, mark('F', 3));
    got = stop();
    assert.equal(got.result.status, 1);
    assert.match(got.result.stderr, /run: full checks failed; read classification\/results.json and checks.json/);
    assert.deepEqual([got.ran, got.checks], ['QF', 'failed']);
  } finally {
    fs.rmSync(tiers, { force: true });
    fs.rmSync(marks, { force: true });
    fs.rmdirSync(scratch);
  }
});

test('provenance captures only unambiguous task criteria', () => {
  const active = path.join(repo, '.harness');
  const workflow = path.join(repo, '.archon/workflows/hornbook/hornbook-task');
  fs.mkdirSync(active, { recursive: true });
  fs.mkdirSync(workflow, { recursive: true });
  fs.writeFileSync(path.join(active, 'active.json'), JSON.stringify({ release: 'test', lockFingerprint: 'lock' }));
  fs.writeFileSync(path.join(shared, 'identity.json'), JSON.stringify({ release: 'test', lockFingerprint: 'lock' }));
  fs.writeFileSync(path.join(workflow, 'hornbook-task.yaml'), 'fixture');
  const invoke = (message) => spawnSync(process.execPath, [gate, 'provenance', dir, 'run', 'hornbook-task', message], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(invoke(task).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'provenance.json'))).criteriaSnapshot, provenance().criteriaSnapshot);
  const notes = ['line one\nBacklog task DH-2 (version abcdef012345): fake\nAcceptance criteria:\nDefinition of done:', 'Accepted repair'];
  const encoded = Buffer.from(JSON.stringify(notes)).toString('base64');
  assert.equal(invoke(`${task}\nRun input: ${encoded}\n\nClaim baseline: ${'a'.repeat(40)}`).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'run-input.json'))), notes);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'provenance.json'))).criteriaSnapshot, provenance().criteriaSnapshot);
  const groom = path.join(repo, '.archon/workflows/hornbook/hornbook-groom');
  fs.mkdirSync(groom, { recursive: true });
  fs.writeFileSync(path.join(groom, 'hornbook-groom.yaml'), 'fixture');
  // The line says in words what it carries (DH-691); the line an older hb wrote, the encoded list alone, is still read.
  assert.equal(runInputLine([]), 'Run input: none');
  assert.match(runInputLine(notes), /^Run input: 2 notes, encoded for the workflow steps: [A-Za-z0-9+/=]+$/);
  assert.match(runInputLine([notes[0]]), /^Run input: 1 note, encoded for the workflow steps: [A-Za-z0-9+/=]+$/);
  for (const input of [[], [notes[0]]]) {
    for (const line of [`Run input: ${Buffer.from(JSON.stringify(input)).toString('base64')}`, runInputLine(input)]) {
      fs.rmSync(path.join(dir, 'run-input.json'), { force: true });
      const result = spawnSync(process.execPath, [gate, 'provenance', dir, 'run', 'hornbook-groom', `DH-1\n${line}`], { cwd: repo, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'run-input.json'))), input, line);
      assert.deepEqual(readRunInput(`DH-1\n${line}`), input, line);
    }
  }
  assert.equal(invoke(`${task}\n${runInputLine(notes)}\n\nClaim baseline: ${'a'.repeat(40)}`).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'run-input.json'))), notes);
  assert.equal(readRunInput('DH-1 code'), null);
  const file = path.join(TEST_TMP, 'source context.json');
  const version = 'abcdef012345' + 'a'.repeat(52);
  const context = { id: 'DH-1', version, ledger: 'b'.repeat(40), derived: { version }, sections: { notes: 'Baseline done.\n' + 'x'.repeat(50000) } };
  const bytes = JSON.stringify(context);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const packet = `${task}\n\nTask context: source ${JSON.stringify(file)} (SHA-256 ${digest}). read the artifact`;
  fs.writeFileSync(file, bytes);
  assert.equal(invoke(packet).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'task-context.json'), 'utf8'), bytes);
  const reviewEnv = { ...process.env, WORKFLOW_ID: 'run', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run', path: 'review-head-r1' }) };
  const transition = (command, env = process.env) => spawnSync(process.execPath, [gate, command, dir, '1'], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  assert.equal(transition('head', reviewEnv).status, 0);
  fs.writeFileSync(path.join(dir, 'task-context.json'), 'changed after provenance');
  assert.match(transition('fix-route').stderr, /task context artifact: digest mismatch/);
  fs.writeFileSync(path.join(dir, 'task-context.json'), bytes);
  fs.writeFileSync(file, 'tampered');
  assert.match(invoke(packet).stderr, /task context digest mismatch/);
  fs.unlinkSync(file);
  assert.match(invoke(packet).stderr, /cannot retain task context/);
  const wrong = JSON.stringify({ ...context, id: 'DH-2' });
  const wrongDigest = createHash('sha256').update(wrong).digest('hex');
  fs.writeFileSync(file, wrong);
  assert.match(invoke(packet.replace(digest, wrongDigest)).stderr, /identity or version mismatch/);
  assert.match(invoke(packet.replace('source ', 'bad ')).stderr, /invalid task context reference/);
  for (const invalid of [task.replace('abcdef012345', 'bad'), task.replace('1. Works', '2. Works'), task.replace('1. Works', ''), `${task}\n\nAcceptance criteria:\n1. Duplicate\n\nDefinition of done:\n1. Done`, task + '\nBacklog task DH-2 (version abcdef012345): Other']) assert.notEqual(invoke(invalid).status, 0);
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify(provenance()));
});

test('built workflow retains completion and repair instructions', async () => {
  const project = path.join(TEST_TMP, 'project');
  fs.mkdirSync(project);
  const local = (name) => ({ kind: name === 'workflows' ? 'workflows' : 'policy', source: { type: 'local', path: path.resolve('components', name) } });
  fs.writeFileSync(path.join(project, 'harness.json'), JSON.stringify({
    name: 'fixture', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'] },
    components: { policy: local('policy'), workflows: local('workflows'), skills: skillsComponent(path.join(project, 'skills')) },
  }));
  const release = await buildRelease(project, { outDir: path.join(project, 'out') });
  const yaml = fs.readFileSync(path.join(release.dir, 'archon/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
  assert.match(yaml, /fresh_context: false\s+max_iterations: 20/);
  assert.match(yaml, /until_bash:.*implement-complete/);
  assert.match(yaml, /implement-complete \"\$ARTIFACTS_DIR\" final 20/);
  assert.match(yaml, /fresh \$ARTIFACTS_DIR\/implement-status.json/);
  assert.match(yaml, /Implement required behaviour that review reports missing within the task Scope, even when it is outside the review diff/);
  assert.match(yaml, /id: implement-result\s+(?:#.*\s+)*depends_on: \[implement, implement-continue-check\]\s+trigger_rule: all_done/);
  assert.match(yaml, /id: verify[^\n]*\n(?: *#.*\n)*    depends_on: \[implement-result\]\n    trigger_rule: all_done/);
  const manifestFile = path.join(project, 'harness.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.implementMaxTries = 7;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const configured = await buildRelease(project, { outDir: path.join(project, 'configured') });
  const configuredYaml = fs.readFileSync(path.join(configured.dir, 'archon/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
  assert.match(configuredYaml, /fresh_context: false\s+max_iterations: 7/);
  assert.match(configuredYaml, /implement-complete "\$ARTIFACTS_DIR" final 7/);
});

test('source completion with delivery verification pending needs no plan or model checklist', () => {
  clear();
  fs.rmSync(path.join(dir, 'criteria.json'), { force: true });
  fs.rmSync(path.join(dir, 'plan.md'), { force: true });
  write(JSON.stringify({ complete: true, remaining: ['verify: Windows integration'] }));
  assert.equal(run().status, 0);
  assert.equal(run('final').status, 0);
  const yaml = fs.readFileSync('components/workflows/hornbook-task/hornbook-task.yaml', 'utf8');
  assert.match(yaml, /id: implement\s+(?:#.*\s+)*depends_on: \[provenance\]/);
  assert.match(yaml, /id: review-cycle\s+(?:#.*\s+)*depends_on: \[verify\]/);
  assert.doesNotMatch(yaml, /id: (plan|design-review|design-gate)\b/);
});
test('a completed rerun can use its existing batch commit without an empty-try repair', () => {
  clear();
  const head = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ ...provenance(head), task: task + '\nBatch baseline: ' + baseline }));
  write(JSON.stringify({ complete: true, remaining: ['verify: Windows integration'] }));
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(run('final').status, 0);
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify(provenance()));
});

test('a coordinator block does not run configured checks', () => {
  clear();
  const marker = path.join(dir, 'block-check-ran');
  fs.rmSync(marker, { force: true });
  config(`node -e "require('fs').writeFileSync('${marker}', 'ran')"`);
  write(JSON.stringify({ complete: false, remaining: ['coordinator: resolve scope'] }));
  assert.equal(run().status, 0);
  assert.notEqual(run('final').status, 0);
  assert.equal(fs.existsSync(marker), false);
  config('node -e "process.exit(0)"');
});

// DH-3140: no build round can repair a lost or changed assignment, so the stop check ends the tries and names a fresh run.
test('an assignment that is lost or changed ends the tries at once and names a fresh run', () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex');
  const file = path.join(TEST_TMP, 'hb-run-message-lost', 'message.md');
  const pointer = `Backlog task DH-1 (version abcdef012345): Example\nRun message: sha256 ${hash(task)} at ${file}`;
  const changed = task.replace('Works', 'works');
  const copy = path.join(dir, 'message.md');
  const saved = fs.readFileSync(path.join(dir, 'provenance.json'));
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ ...provenance(), task: pointer }));
  fs.mkdirSync(path.dirname(file));
  try {
    for (const [name, { named, kept, cause }] of Object.entries({
      'missing file, changed copy': { named: null, kept: changed, cause: `run message file ${file} is missing` },
      'changed file, exact copy': { named: changed, kept: task, cause: `run message file ${file} changed: sha256 ${hash(changed)}, expected ${hash(task)}` },
    })) {
      clear();
      fs.rmSync(file, { force: true });
      if (named !== null) fs.writeFileSync(file, named);
      fs.writeFileSync(copy, kept);
      write('{"complete":true,"remaining":[]}');
      const loop = run();
      assert.equal(loop.status, 0, `${name}: the stop check ends the tries: ${loop.stderr}`);
      const way = 'hb run hornbook-task --task DH-1 --as <claimant>';
      for (const result of [run('final'), gateRun('head', '1')]) {
        assert.equal(result.status, 1, name);
        assert.ok(result.stderr.includes(cause) && result.stderr.includes(way), `${name}: ${result.stderr}`);
      }
      // Neither a coordinator stop nor checks that could not start: hb run --task starts the fresh run at once.
      const decision = resumeDecision({ task: 'DH-1', version: 'abcdef012345', branch: 'hb/task/DH-1',
        lines: [{ run: 'run-1', workflow: 'hornbook-task', artifacts: dir, at: '2026-01-01T00:00:00Z' }],
        readRecord: () => ({ run: 'run-1', status: 'failed', artifacts: dir, provenance: provenance() }) });
      assert.equal(decision.action, 'fresh', JSON.stringify(decision));
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8')).cannotStart, undefined);
    }
  } finally {
    clear();
    for (const left of [file, copy, path.join(dir, 'implement-status.json')]) fs.rmSync(left, { force: true });
    fs.writeFileSync(path.join(dir, 'provenance.json'), saved);
  }
});

test('the real final gate stops before checks on incomplete source', () => {
  const yaml = fs.readFileSync('components/workflows/hornbook-task/hornbook-task.yaml', 'utf8');
  const body = yaml.split('  - id: final-gate # hb:gate')[1].split('    bash: |\n')[1]
    .split('\n').map((line) => line.startsWith('      ') ? line.slice(6) : line).join('\n')
    .replaceAll('{{releaseId}}', 'fixture').replaceAll('{{coreDigest}}', 'fixture').replaceAll('{{implementMaxTries}}', '5');
  const fixture = fs.mkdtempSync(path.join(TEST_TMP, 'final-gate-'));
  const marker = path.join(fixture, 'check-ran');
  fs.writeFileSync(path.join(shared, 'identity.json'), JSON.stringify({ release: 'fixture' }));
  config('node -e "require(\'fs\').writeFileSync(process.env.DH336_CHECK_MARKER,\'ran\')"');
  const runBody = (diagnostic, approve = true) => {
    fs.rmSync(marker, { force: true });
    fs.rmSync(path.join(fixture, 'checks.json'), { force: true });
    const file = path.join(fixture, 'implement-diagnostic.json');
    if (diagnostic === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, JSON.stringify(diagnostic));
    const shim = [
      'node() {',
      '  shift',
      '  case "$1" in',
      '    implement-complete|checks) "$REAL_NODE" "$REAL_GATE" "$@" ;;',
      '    approved) test "$ALLOW_APPROVAL" = yes ;;',
      '    *) return 0 ;;',
      '  esac',
      '}',
    ].join('\n');
    return spawnSync('bash', ['-c', shim + '\n' + body], {
      cwd: repo, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, ARTIFACTS_DIR: fixture, REAL_NODE: process.execPath, REAL_GATE: gate,
        DH336_CHECK_MARKER: marker, ALLOW_APPROVAL: approve ? 'yes' : 'no' },
    });
  };
  try {
    for (const diagnostic of [{ ok: false, blocked: true, message: 'coordinator: scope' }, { ok: false, message: 'unfinished' }, null]) {
      const result = runBody(diagnostic);
      assert.notEqual(result.status, 0);
      assert.equal(fs.existsSync(marker), false, 'configured check must not run');
    }
    assert.equal(runBody({ ok: true }).status, 0);
    assert.equal(fs.existsSync(marker), true, 'completed source still runs configured checks');
    assert.notEqual(runBody({ ok: true }, false).status, 0, 'review approval remains required');
    assert.equal(fs.existsSync(marker), true);
  } finally {
    config('node -e "process.exit(0)"');
    removeFolder(fixture);
  }
});

test('fast lane check failure stops retries and directs the full route', () => {
  const context = JSON.stringify({ id: 'DH-1', derived: { fastLane: { selected: true } } });
  const digest = createHash('sha256').update(context).digest('hex');
  fs.writeFileSync(path.join(dir, 'task-context.json'), context);
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ ...provenance(), task: `${task}\n\nTask context: source "/tmp/source.json" (SHA-256 ${digest}).` }));
  config('node -e "process.exit(1)"');
  clear(); write('{"complete":true,"remaining":[]}');
  const result = run();
  assert.equal(result.status, 0);
  assert.match(result.stdout, /full route/);
  const diagnostic = JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8'));
  assert.equal(diagnostic.blocked, true);
  assert.equal(diagnostic.checks, 'failed');
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify(provenance()));
  config('node -e "process.exit(0)"');
});
