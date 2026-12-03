import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';

const gate = path.resolve(process.env.HB_TEST_GATE ?? 'components/workflows/.shared/gate.mjs');
const repo = path.join(TEST_TMP, 'repo');
const artifacts = path.join(TEST_TMP, 'artifacts');
const logDir = path.join(TEST_TMP, 'logs');
fs.mkdirSync(logDir);
const transcript = path.join(logDir, 'run-1.jsonl');
fs.mkdirSync(repo);
fs.mkdirSync(artifacts);
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
};
git('init', '-q');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
// The gate's shared files are test fixtures, not the implementer's uncommitted work.
fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
git('commit', '--allow-empty', '-qm', 'initial');
const baseline = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim();
git('update-ref', 'refs/remotes/origin/main', baseline);
const task = 'Backlog task DH-1 (version abcdef012345): Example\n\nAcceptance criteria:\n1. Works\n\nDefinition of done:\n1. Done';
const provenance = (base = baseline) => ({ run: 'run-1', workflow: 'hornbook-task', baseline: base, task, criteriaSnapshot: { id: 'DH-1', version: 'abcdef012345', criteria: [{ number: 1, text: 'Works' }] } });
fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance()));
const workflow = fs.readFileSync('components/workflows/hornbook-task/hornbook-task.yaml', 'utf8');
const loop = workflow.match(/until_bash: (.+)/)[1];
const final = workflow.match(/- id: implement-result[\s\S]*?      (node .+final .+)/)[1].replace('{{implementMaxTries}}', '7');
const installed = path.join(repo, '.archon/workflows/hornbook/.shared');
fs.mkdirSync(installed, { recursive: true });
fs.copyFileSync(gate, path.join(installed, 'gate.mjs'));
fs.cpSync('components/workflows/.shared', installed, { recursive: true, force: false });
const evaluate = (record = true, isFinal = false) => {
  const result = spawnSync('bash', ['-c', isFinal ? final : loop], { cwd: repo, env: { ...process.env, ARTIFACTS_DIR: artifacts, LOG_DIR: logDir, WORKFLOW_ID: 'run-1', HB_INTEGRATION_BRANCH: 'main' }, encoding: 'utf8', windowsHide: true });
  if (record && !isFinal) {
    const n = fs.readFileSync(transcript, 'utf8').split('\n').filter((line) => line.includes('node_complete')).length + 1;
    const event = (type, content) => JSON.stringify({ workflow_id: 'run-1', step: `implement-iteration-${n}`, type, content, ...(type === 'exec_output' && { exit_code: result.status, stderr_tail: result.stderr.trim() }) });
    fs.appendFileSync(transcript, `${event('exec_output', '<until_bash>')}\n${event('node_complete', 'implement')}\n`);
  }
  return result;
};
const run = (...args) => evaluate(true, args.length > 0);
const report = (complete, remaining) => fs.writeFileSync(path.join(artifacts, 'implement-status.json'), JSON.stringify({ complete, remaining }));
const clear = () => { for (const f of ['implement-diagnostic.json', 'implement-progress.json', 'implement-attempts.jsonl']) fs.rmSync(path.join(artifacts, f), { force: true }); fs.writeFileSync(transcript, '{"type":"workflow_start"}\n'); };
clear();
const commit = () => git('commit', '--allow-empty', '-qm', 'progress');

test('coordinator stops immediately and lists every item, coordinator first', () => {
  clear();
  report(false, ['run: tests', 'coordinator: scope', 'verify: Windows']);
  const result = run();
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), 'coordinator-owned work stops retries; answer questions with --criterion and --answer or mark actions with --done after doing them at the named place (main checkout means the main checkout, not the run worktree); coordinator: scope; run: tests; verify: Windows');
  assert.match(run('final', '7').stderr, /coordinator-owned work stops retries; answer questions with --criterion and --answer or mark actions with --done after doing them at the named place \(main checkout means the main checkout, not the run worktree\); coordinator: scope; run: tests; verify: Windows/);
});

test('a valid coordinator item stops even when the report is malformed', () => {
  clear();
  report(false, ['coordinator: scope decision', 'run: ']);
  const result = run();
  assert.equal(result.status, 0);
  assert.match(result.stdout, /coordinator-owned work stops retries; answer questions with --criterion and --answer or mark actions with --done after doing them at the named place \(main checkout means the main checkout, not the run worktree\); coordinator: scope decision; run: invalid or contradictory implement-status.json; run:/);
  assert.match(run('final').stderr, /coordinator-owned work stops retries; answer questions with --criterion and --answer or mark actions with --done after doing them at the named place \(main checkout means the main checkout, not the run worktree\); coordinator: scope decision/);
});

test('invalid and contradictory fresh reports never pass the final gate', () => {
  for (const value of ['{', JSON.stringify({ complete: true, remaining: ['run: work'] }), JSON.stringify({ complete: false, remaining: ['run: '] })]) {
    clear();
    fs.writeFileSync(path.join(artifacts, 'implement-status.json'), value);
    assert.equal(run().status, 1);
    assert.match(run('final', '7').stderr, /implement incomplete after 7 tries/);
    assert.equal(fs.existsSync(path.join(artifacts, 'implement-status.json')), false);
  }
});

test('workflow blocks later stages and reports the configured exhaustion limit', () => {
  assert.match(workflow, /max_iterations: {{implementMaxTries}}/);
  assert.match(workflow, /- id: implement-result[\s\S]*?trigger_rule: all_done/);
  assert.match(workflow, /- id: verify[^\n]*\n(?: *#.*\n)*    depends_on: \[implement-result\]\n    trigger_rule: all_done/);
  assert.match(workflow, /- id: review-cycle\n(?: *#.*\n)*    depends_on: \[verify\]/);
  clear();
  report(false, ['run: unfinished']);
  assert.equal(run().status, 1);
  assert.match(run('final').stderr, /implement incomplete after 7 tries:.*run: unfinished/);
});

// DH-55 AC1: a commit-gate failure starts no configured check, so its diagnostic is one item, not two.
test('workflow commands retry failed completion gates and recover', () => {
  clear();
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance(null)));
  const config = (command) => fs.writeFileSync(path.join(installed, 'checks.json'), JSON.stringify({ test: command }));
  config('node -e "process.exit(1)"');
  report(true, []);
  assert.equal(run().status, 1);
  let diagnostic = JSON.parse(fs.readFileSync(path.join(artifacts, 'implement-diagnostic.json')));
  assert.equal(diagnostic.count, 1);
  assert.match(diagnostic.message, /commits gate/);
  assert.doesNotMatch(diagnostic.message, /checks gate/);
  assert.equal(diagnostic.checks, 'not-run');
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance()));
  commit();
  report(true, []);
  assert.equal(run().status, 1);
  diagnostic = JSON.parse(fs.readFileSync(path.join(artifacts, 'implement-diagnostic.json')));
  assert.equal(diagnostic.count, 1);
  assert.match(diagnostic.message, /checks gate/);
  assert.equal(diagnostic.checks, 'failed');
  config('node -e "process.exit(0)"');
  commit();
  report(true, []);
  assert.equal(run().status, 0);
  assert.equal(run('final').status, 0);
});

// DH-55 AC1: while work is unfinished the stop check records not-run and never launches the suite. This replaces the
// earlier expectation that every incomplete try ran the configured checks.
test('unfinished work with unchanged head continues until the configured cap without running checks', () => {
  clear();
  fs.rmSync(path.join(artifacts, 'checks.json'), { force: true });
  fs.writeFileSync(path.join(installed, 'checks.json'), JSON.stringify({ test: 'node -e "process.exit(0)"' }));
  for (let i = 0; i < 3; i++) {
    report(false, ['run: unfinished implementation']);
    const result = run();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const diagnostic = JSON.parse(fs.readFileSync(path.join(artifacts, 'implement-diagnostic.json')));
    assert.equal(diagnostic.blocked, false);
    assert.equal(diagnostic.ok, false);
    assert.equal(diagnostic.checks, 'not-run');
    assert.equal(fs.existsSync(path.join(artifacts, 'checks.json')), false, 'an incomplete report ran the configured checks');
  }
  assert.match(run('final').stderr, /implement incomplete after 7 tries.*unfinished implementation/);
});

test('missing or malformed retired progress evidence does not block continuation or completion', () => {
  fs.writeFileSync(path.join(installed, 'checks.json'), JSON.stringify({ test: 'node -e "process.exit(0)"' }));
  for (const damaged of [null, '{']) {
    clear();
    report(false, ['run: finish']);
    assert.equal(run().status, 1);
    const file = path.join(artifacts, 'implement-progress.json');
    if (damaged) fs.writeFileSync(file, damaged);
    report(false, ['run: finish']);
    assert.equal(run().status, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(artifacts, 'implement-diagnostic.json'))).blocked, false);
    commit();
    report(true, []);
    const finished = run();
    assert.equal(finished.status, 0, finished.stdout + finished.stderr);
    assert.equal(run('final').status, 0);
    if (damaged) assert.equal(fs.readFileSync(file, 'utf8'), damaged);
  }
});


test('each evaluated report records its run and Archon iteration, including malformed reports', () => {
  clear();
  report(false, ['run: first']);
  assert.equal(run().status, 1);
  report(false, ['run: second']);
  assert.equal(run().status, 1);
  fs.writeFileSync(path.join(artifacts, 'implement-status.json'), '{');
  assert.equal(run().status, 1);
  const rows = fs.readFileSync(path.join(artifacts, 'implement-attempts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map((r) => [r.run, r.n, r.valid]), [['run-1', 1, true], ['run-1', 2, true], ['run-1', 3, false]]);
  assert.equal(new Set(rows.map((r) => r.id)).size, 3);
  assert.deepEqual(rows.at(-1).result, JSON.parse(fs.readFileSync(path.join(artifacts, 'implement-diagnostic.json'))));
});


test('re-evaluating one report cannot create another implement attempt', () => {
  clear();
  report(false, ['run: first']);
  assert.equal(evaluate(false).status, 1);
  report(false, ['run: first']);
  assert.equal(evaluate(false).status, 1);
  const rows = fs.readFileSync(path.join(artifacts, 'implement-attempts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map((r) => r.n), [1, 1]);
  assert.notEqual(rows[0].id, rows[1].id);
});


test('missing, incomplete or wrong-run transcript cannot identify an attempt', () => {
  for (const content of ['', '{', JSON.stringify({ type: 'node_complete', step: 'implement-iteration-1', content: 'implement', workflow_id: 'old-run' }) + '\n']) {
    clear();
    fs.writeFileSync(transcript, content);
    report(false, ['run: unfinished']);
    assert.equal(evaluate(false).status, 1);
    const row = JSON.parse(fs.readFileSync(path.join(artifacts, 'implement-attempts.jsonl'), 'utf8'));
    assert.equal(row.n, null);
  }
});
