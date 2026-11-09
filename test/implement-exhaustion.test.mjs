import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';

const gate = path.resolve(process.env.HB_TEST_GATE ?? 'components/workflows/.shared/gate.mjs');
const repo = path.join(TEST_TMP, 'repo');
const artifacts = path.join(TEST_TMP, 'artifacts');
fs.mkdirSync(repo);
fs.mkdirSync(artifacts);
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
};
git('init', '-q');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
git('commit', '--allow-empty', '-qm', 'initial');
const baseline = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim();
git('update-ref', 'refs/remotes/origin/main', baseline);
const task = 'Backlog task DH-1 (version abcdef012345): Example\n\nAcceptance criteria:\n1. Works\n\nDefinition of done:\n1. Done';
const provenance = (base = baseline) => ({ baseline: base, task, criteriaSnapshot: { id: 'DH-1', version: 'abcdef012345', criteria: [{ number: 1, text: 'Works' }] } });
const criterion = { number: 1, text: 'Works', implementation_required: true, implementation_met: true, evidence: 'test passed', verify: '' };
fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance()));
fs.writeFileSync(path.join(artifacts, 'criteria.json'), JSON.stringify([criterion]));
fs.writeFileSync(path.join(artifacts, 'plan.md'), '## Commit sequence\n```json\n' + JSON.stringify([{ number: 1, files: ['src/a'], change: 'Add one behavior.', test: 'run test' }]) + '\n```\n');
const workflow = fs.readFileSync('components/workflows/harness-task/harness-task.yaml', 'utf8');
const loop = workflow.match(/until_bash: (.+)/)[1];
const final = workflow.match(/- id: implement-result[\s\S]*?      (node .+final .+)/)[1].replace('{{implementMaxTries}}', '7');
const installed = path.join(repo, '.archon/workflows/harness/.shared');
fs.mkdirSync(installed, { recursive: true });
fs.copyFileSync(gate, path.join(installed, 'gate.mjs'));
fs.cpSync('components/workflows/.shared', installed, { recursive: true, force: false });
const run = (...args) => spawnSync('bash', ['-c', args.length ? final : loop], { cwd: repo, env: { ...process.env, ARTIFACTS_DIR: artifacts, HB_INTEGRATION_BRANCH: 'main' }, encoding: 'utf8', windowsHide: true });
const report = (complete, remaining) => fs.writeFileSync(path.join(artifacts, 'implement-status.json'), JSON.stringify({ complete, remaining }));
const clear = () => { for (const f of ['implement-diagnostic.json', 'implement-progress.json']) fs.rmSync(path.join(artifacts, f), { force: true }); };
const commit = () => git('commit', '--allow-empty', '-qm', 'progress');

test('coordinator stops immediately and lists every item, coordinator first', () => {
  clear();
  report(false, ['run: tests', 'coordinator: scope', 'verify: Windows']);
  const result = run();
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), 'coordinator-owned work stops retries; coordinator: scope; run: tests; verify: Windows');
  assert.match(run('final', '7').stderr, /coordinator-owned work stops retries; coordinator: scope; run: tests; verify: Windows/);
});

test('a valid coordinator item stops even when the report is malformed', () => {
  clear();
  report(false, ['coordinator: scope decision', 'run: ']);
  const result = run();
  assert.equal(result.status, 0);
  assert.match(result.stdout, /coordinator-owned work stops retries; coordinator: scope decision; run: invalid or contradictory implement-status.json; run:/);
  assert.match(run('final').stderr, /coordinator-owned work stops retries; coordinator: scope decision/);
});

test('unfinished tries stop without criterion or check progress', () => {
  clear();
  report(false, ['run: one', 'run: two']);
  assert.equal(run().status, 1);
  report(false, ['run: one']);
  assert.match(run().stdout, /no commit, no newly met criterion and no fewer failing checks since the preceding try; run: one/);
  assert.match(run('final', '7').stderr, /no commit, no newly met criterion and no fewer failing checks/);
  clear();
  report(false, ['run: one']);
  assert.equal(run().status, 1);
  commit();
  report(false, ['run: one']);
  // An empty commit does not change the tree.
  const progressed = run();
  assert.equal(progressed.status, 0);
  assert.match(progressed.stdout, /no commit, no newly met criterion and no fewer failing checks/);
});

test('changed descendant trees advance until exhaustion; returning to a tree does not', () => {
  clear();
  report(false, ['run: finish']);
  assert.equal(run().status, 1);
  for (let i = 0; i < 3; i++) {
    fs.writeFileSync(path.join(repo, 'work'), String(i));
    git('add', 'work');
    git('commit', '-qm', 'change');
    report(false, ['run: finish']);
    assert.equal(run().status, 1);
  }
  assert.match(run('final').stderr, /implement incomplete after 7 tries/);
  fs.writeFileSync(path.join(repo, 'work'), 'temporary');
  git('add', 'work'); git('commit', '-qm', 'temporary');
  fs.writeFileSync(path.join(repo, 'work'), '2');
  git('add', 'work'); git('commit', '-qm', 'restore');
  report(false, ['run: finish']);
  assert.match(run().stdout, /no commit, no newly met criterion and no fewer failing checks/);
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
  assert.match(workflow, /- id: implement-result[\s\S]*?trigger_rule: all_done/);
  assert.match(workflow, /- id: verify[^\n]*\n    depends_on: \[implement, implement-result\]/);
  assert.match(workflow, /- id: review-cycle\n    depends_on: \[verify\]/);
  clear();
  report(false, ['run: unfinished']);
  assert.equal(run().status, 1);
  assert.match(run('final').stderr, /implement incomplete after 7 tries:.*run: unfinished/);
});

test('newly met criterion advances a retry and malformed checklist preserves the baseline', () => {
  clear();
  const checklist = (entry) => fs.writeFileSync(path.join(artifacts, 'criteria.json'), JSON.stringify([entry]));
  checklist({ ...criterion, implementation_met: false, evidence: '' });
  report(false, ['run: implement']);
  assert.equal(run().status, 1);
  const first = fs.readFileSync(path.join(artifacts, 'implement-progress.json'), 'utf8');
  checklist({ ...criterion, text: 'changed' });
  report(false, ['run: repair']);
  assert.equal(run().status, 1);
  assert.equal(fs.readFileSync(path.join(artifacts, 'implement-progress.json'), 'utf8'), first);
  checklist(criterion);
  report(false, ['run: finish']);
  const progressed = run();
  assert.equal(progressed.status, 1);
  assert.doesNotMatch(progressed.stderr + progressed.stdout, /no commit, no newly met criterion and no fewer failing checks/);
  commit();
  report(false, ['run: finish']);
  assert.match(run().stdout, /no commit, no newly met criterion and no fewer failing checks/);
});

test('missing or malformed prior progress cannot pass', () => {
  for (const damage of ['missing', 'malformed']) {
    clear();
    report(false, ['run: finish']);
    assert.equal(run().status, 1);
    const file = path.join(artifacts, 'implement-progress.json');
    if (damage === 'missing') fs.rmSync(file);
    else fs.writeFileSync(file, '{');
    report(true, []);
    assert.equal(run().status, 1);
    assert.match(run('final').stderr, /repair .*previous progress snapshot/);
  }
});

test('fewer failing commands advance only comparable clean snapshots', () => {
  clear();
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n');
  fs.writeFileSync(path.join(installed, 'identity.json'), JSON.stringify({ release: 'fixture' }));
  const result = path.join(artifacts, 'exit-code');
  const command = `node -e "process.exit(Number(require('fs').readFileSync(${JSON.stringify(result).replaceAll('"', "'")}, 'utf8')))"`;
  fs.writeFileSync(path.join(installed, 'checks.json'), JSON.stringify({ test: command }));
  fs.writeFileSync(result, '1');
  report(false, ['run: fix check']);
  assert.equal(run().status, 1);
  fs.writeFileSync(result, '0');
  report(false, ['run: finish']);
  const improved = run();
  assert.equal(improved.status, 1);
  assert.doesNotMatch(improved.stdout + improved.stderr, /no commit, no newly met criterion and no fewer failing checks/);
  commit();
  report(false, ['run: finish']);
  assert.match(run().stdout, /no commit, no newly met criterion and no fewer failing checks/);
  clear();
  fs.writeFileSync(result, '1');
  report(false, ['run: fix check']);
  assert.equal(run().status, 1);
  fs.writeFileSync(path.join(installed, 'checks.json'), JSON.stringify({ changed: command }));
  fs.writeFileSync(result, '0');
  commit();
  report(false, ['run: finish']);
  assert.match(run().stdout, /no commit, no newly met criterion and no fewer failing checks/);
});

test('stale, null, timed-out and duplicate check results do not establish check progress', () => {
  for (const damage of [
    (p) => { p.checks[0].head = 'stale'; },
    (p) => { p.checks[0].key = null; },
    (p) => { p.checks[0].exitCode = null; },
    (p) => { p.checks[0].timedOut = true; },
    (p) => { p.checks.push({ ...p.checks[0] }); },
  ]) {
    clear();
    report(false, ['run: finish']);
    assert.equal(run().status, 1);
    const file = path.join(artifacts, 'implement-progress.json');
    const prior = JSON.parse(fs.readFileSync(file));
    prior.checks[0].exitCode = 1;
    damage(prior);
    fs.writeFileSync(file, JSON.stringify(prior));
    commit();
    report(false, ['run: finish']);
    assert.match(run().stdout, /no commit, no newly met criterion and no fewer failing checks/);
  }
});

test('workflow commands retry failed completion gates and recover', () => {
  clear();
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance(null)));
  const config = (command) => fs.writeFileSync(path.join(installed, 'checks.json'), JSON.stringify({ test: command }));
  config('node -e "process.exit(1)"');
  report(true, []);
  assert.equal(run().status, 1);
  let diagnostic = JSON.parse(fs.readFileSync(path.join(artifacts, 'implement-diagnostic.json')));
  assert.equal(diagnostic.count, 3);
  assert.match(diagnostic.message, /commits gate/);
  assert.match(diagnostic.message, /checks gate/);
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance()));
  commit();
  report(true, []);
  assert.equal(run().status, 1);
  diagnostic = JSON.parse(fs.readFileSync(path.join(artifacts, 'implement-diagnostic.json')));
  assert.equal(diagnostic.count, 1);
  assert.match(diagnostic.message, /checks gate/);
  config('node -e "process.exit(0)"');
  commit();
  report(true, []);
  assert.equal(run().status, 0);
  assert.equal(run('final').status, 0);
});

test('full-check progress permits another try after quick checks pass', () => {
  clear();
  const state = path.join(artifacts, 'full-state');
  const command = (index) => `node -e "process.exit(Number(require('fs').readFileSync('${state}', 'utf8')[${index}]))"`;
  const tiers = { quick: { quick: 'node -e ""' }, full: { first: command(0), second: command(1) }, singleTest: ['node', '-e', '', '{test}'] };
  const tiersFile = path.join(installed, 'check-tiers.json');
  fs.writeFileSync(tiersFile, JSON.stringify(tiers));
  try {
    fs.writeFileSync(state, '11');
    commit();
    report(true, []);
    assert.equal(run().status, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(artifacts, 'implement-progress.json'))).checks.map((x) => x.name), ['first', 'second']);
    fs.writeFileSync(state, '01');
    commit();
    report(true, []);
    const improved = run();
    assert.equal(improved.status, 1);
    assert.doesNotMatch(improved.stdout + improved.stderr, /no commit, no newly met criterion and no fewer failing checks/);
    commit();
    report(true, []);
    assert.match(run().stdout, /no commit, no newly met criterion and no fewer failing checks/);
  } finally { fs.rmSync(tiersFile, { force: true }); }
});

test('empty recovery is used once per run, including after committed progress', () => {
  clear();
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance(spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim())));
  fs.writeFileSync(path.join(artifacts, 'criteria.json'), JSON.stringify([{ ...criterion, implementation_met: false, evidence: '' }]));
  report(false, ['run: implement']);
  let result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /commit 1: Add one behavior\. Files: src\/a\. Test: run test/);
  commit();
  fs.writeFileSync(path.join(artifacts, 'criteria.json'), JSON.stringify([criterion]));
  report(false, ['run: finish']);
  result = run();
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr, /no commit, no newly met criterion and no fewer failing checks/);
  report(false, ['run: finish']);
  result = run();
  assert.equal(result.status, 0);
  assert.match(result.stdout, /no commit, no newly met criterion and no fewer failing checks/);
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance()));
});

test('first empty after a committed try takes precedence over no progress', () => {
  clear();
  commit();
  report(false, ['run: finish']);
  assert.equal(run().status, 1);
  report(false, ['run: finish']);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /commit 1: Add one behavior\. Files: src\/a/);
  assert.doesNotMatch(result.stderr, /no commit, no newly met criterion and no fewer failing checks/);
  report(false, ['run: finish']);
  assert.match(run().stdout, /no commit, no newly met criterion and no fewer failing checks/);
});

test('invalid baseline and previous HEAD fail closed', () => {
  for (const invalid of [null, 'bad', '0'.repeat(40)]) {
    clear();
    fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance(invalid)));
    report(false, ['run: finish']);
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /repair .*run start/);
    assert.doesNotMatch(result.stderr, /commit 1:/);
  }
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance()));
  clear();
  report(false, ['run: finish']);
  assert.equal(run().status, 1);
  const file = path.join(artifacts, 'implement-progress.json');
  const previous = JSON.parse(fs.readFileSync(file));
  previous.head = '0'.repeat(40);
  fs.writeFileSync(file, JSON.stringify(previous));
  report(false, ['run: finish']);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /repair preceding try HEAD/);
  assert.doesNotMatch(result.stderr, /commit 1:/);
});

test('a valid non-ancestor snapshot does not count as commit progress', () => {
  clear();
  report(false, ['run: finish']);
  assert.equal(run().status, 1);
  const file = path.join(artifacts, 'implement-progress.json');
  const previous = JSON.parse(fs.readFileSync(file));
  const tree = spawnSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim();
  const orphan = spawnSync('git', ['commit-tree', tree, '-m', 'orphan'], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(orphan.status, 0, orphan.stderr);
  previous.head = orphan.stdout.trim();
  fs.writeFileSync(file, JSON.stringify(previous));
  report(false, ['run: finish']);
  assert.match(run().stdout, /no commit, no newly met criterion and no fewer failing checks/);
});

test('Git failure fails closed instead of classifying an empty try', () => {
  clear();
  report(false, ['run: finish']);
  const result = spawnSync(process.execPath, [gate, 'implement-complete', artifacts], {
    cwd: repo, env: { ...process.env, PATH: path.join(TEST_TMP, 'no-git'), HB_INTEGRATION_BRANCH: 'main' }, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Git could not read HEAD/);
  assert.doesNotMatch(result.stderr, /commit 1:/);
});
