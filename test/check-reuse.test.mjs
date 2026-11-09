import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checksExpected, checksKey, checksProblems } from '../src/archon.mjs';
import { expandRounds } from '../src/build.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/harness/.shared';
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));

// A temp git repo that is also its own host project, with the gate's shared files and the r1 release copy of checks.json.
function mkRepo() {
  const repo = tmp('hb-reuse-repo-');
  const side = tmp('hb-reuse-out-');
  const out = path.join(side, 'artifacts');
  fs.mkdirSync(out);
  // Forward slashes and plain quotes behave the same under cmd.exe and sh.
  const marker = path.join(side, 'marker').replace(/\\/g, '/');
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const config = { test: `node -e "require('fs').appendFileSync(process.argv[1],'x')" "${marker}"` };
  const write = (rel, data) => { const f = path.join(repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(data)); };
  const setConfig = (c) => write(`${SHARED}/checks.json`, c);
  setConfig(config);
  write(`${SHARED}/identity.json`, { release: 'r1' });
  write(`.harness/releases/r1/${SHARED.replace('.archon/workflows/', 'archon/')}/checks.json`, config);
  const env = { ...process.env };
  const gate = (...a) => spawnSync(process.execPath, [GATE, 'checks', out, ...a], { cwd: repo, encoding: 'utf8', env, windowsHide: true });
  const marks = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').length : 0);
  const entries = () => JSON.parse(fs.readFileSync(path.join(out, 'checks.json'), 'utf8'));
  return { repo, out, config, git, gate, marks, entries, setConfig, write };
}

test('checks: a passing result is reused only for the same tree, checks and release on a clean worktree', () => {
  const r = mkRepo();
  let res = r.gate('implement');
  assert.equal(res.status, 0, res.stderr);
  const tree = r.git('rev-parse', 'HEAD^{tree}');
  const key = checksKey(tree, r.config, 'r1');
  let [e] = r.entries();
  assert.deepEqual({ ...e, log: undefined, durationMs: undefined }, { name: 'test', command: r.config.test, exitCode: 0, log: undefined, head: r.git('rev-parse', 'HEAD'), tree, key, step: 'implement', reused: false, durationMs: undefined, slowCheck: false, slowFiles: [], testConcurrency: null });
  assert.ok(Number.isInteger(e.durationMs));
  assert.ok(fs.existsSync(e.log));
  assert.ok(res.stdout.startsWith(`checks key ${key}\n`), res.stdout);
  assert.equal(r.marks(), 1);
  const recorded = e;

  res = r.gate('verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marks(), 1);
  [e] = r.entries();
  assert.deepEqual([e.durationMs, e.slowCheck, e.slowFiles], [recorded.durationMs, recorded.slowCheck, recorded.slowFiles]);
  assert.equal(e.reused, true);
  assert.equal(e.step, 'implement');
  assert.ok(fs.existsSync(e.log));
  assert.ok(res.stdout.startsWith(`checks key ${key} reused from implement\nreused test (${r.config.test})`), res.stdout);

  let marks = r.marks();
  const runsAgain = (label, ...a) => {
    const got = r.gate(...a);
    assert.equal(got.status, 0, `${label}: ${got.stderr}`);
    assert.equal(r.marks(), ++marks, `${label}: the check did not run`);
    assert.equal(r.entries()[0].reused, false, label);
    assert.doesNotMatch(got.stdout, /reused from/, label);
    return got;
  };
  runsAgain('no --reuse', 'verify');
  // The key follows the tree, so the new commit changes a file.
  fs.writeFileSync(path.join(r.repo, 'code.txt'), 'x');
  r.git('add', 'code.txt');
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'next');
  runsAgain('new commit', 'verify', '--reuse');
  fs.writeFileSync(path.join(r.repo, 'scratch.txt'), 'x');
  assert.match(runsAgain('untracked file', 'verify', '--reuse').stdout, /^checks key none\n/);
  assert.equal(r.entries()[0].key, null);
  runsAgain('untracked file again', 'verify', '--reuse');
  fs.rmSync(path.join(r.repo, 'scratch.txt'));
  runsAgain('clean again', 'implement');
  r.setConfig({ test: `${r.config.test} && node -e ""` });
  runsAgain('changed configuration', 'verify', '--reuse');
  r.write(`${SHARED}/identity.json`, { release: 'r2' });
  runsAgain('changed release', 'verify', '--reuse');

  res = r.gate('--reuse');
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /GATE FAILED: usage: checks <outDir> \[<step>\] \[--reuse\]/);
  assert.equal(r.marks(), marks);

  r.setConfig({ test: 'node -e "process.exit(3)"' });
  res = r.gate('implement');
  assert.notEqual(res.status, 0);
  assert.equal(r.entries()[0].exitCode, 3);
  assert.match(res.stdout, /FAIL test/);
  res = r.gate('verify', '--reuse');
  assert.notEqual(res.status, 0);
  assert.match(res.stdout, /FAIL test/);
  assert.doesNotMatch(res.stdout, /reused from/);
});

// test-budget.json is not in the key, so a reused result prints the budget it was judged against.
test('checks: a reused slow result prints the budget it was recorded under', () => {
  const r = mkRepo();
  r.write(`${SHARED}/test-budget.json`, { suiteSeconds: 0.001 });
  let res = r.gate('implement');
  assert.equal(res.status, 0, res.stderr);
  const line = /^slow check test: \d+\.\d s, budget 0\.001 s$/m;
  assert.match(res.stdout, line);
  fs.rmSync(path.join(r.repo, SHARED, 'test-budget.json'));
  res = r.gate('verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /reused from implement/);
  assert.match(res.stdout, line);
  assert.deepEqual(r.entries()[0].testBudget, { suiteSeconds: 0.001, fileSeconds: null });
});

test('checksExpected recomputes the key the gate wrote from the final worktree and the release copy', () => {
  const r = mkRepo();
  assert.equal(r.gate('implement').status, 0);
  const { key } = r.entries()[0];
  assert.equal(checksExpected(r.repo, 'r1', r.repo), key);
  const res = r.gate('verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(checksExpected(r.repo, 'r1', r.repo), key);
  const reused = r.entries();
  const nodes = [{ nodeId: 'verify', state: 'completed', outputPreview: `1 commit(s) since origin/main\n${res.stdout}`.slice(0, 200) }];
  assert.deepEqual(checksProblems(nodes, reused, checksExpected(r.repo, 'r1', r.repo)), []);

  fs.writeFileSync(path.join(r.repo, 'scratch.txt'), 'x');
  assert.equal(checksExpected(r.repo, 'r1', r.repo), null);
  assert.match(checksProblems(nodes, reused, checksExpected(r.repo, 'r1', r.repo)).join('\n'), /^checks mismatch: the reused checks are for key \w+, but the final commit's key is none$/);
  fs.rmSync(path.join(r.repo, 'scratch.txt'));
  assert.equal(checksExpected(r.repo, 'r2', r.repo), null);
  assert.equal(checksExpected(r.repo, 'r1', path.join(r.repo, 'gone')), null);
  assert.equal(checksExpected(r.repo, 'r1', ''), null);
});

test('checksProblems: reused results count only for the final key printed by a completed verify', () => {
  const entry = (o) => ({ name: 'test', command: 'c', exitCode: 0, log: 'l', head: 'h', tree: 't', key: 'K', step: 'implement', ...o });
  const verify = (state, out) => [{ nodeId: 'verify', state, outputPreview: `1 commit(s) since origin/main\n${out}` }];
  const ok = verify('completed', 'checks key K reused from implement\nreused test (c)');
  assert.deepEqual(checksProblems(ok, [entry({ reused: false })], 'X'), []);
  assert.deepEqual(checksProblems([], null, 'X'), []);
  assert.deepEqual(checksProblems(ok, [entry({ reused: true })], 'K'), []);
  assert.deepEqual(checksProblems(ok, [entry({ reused: true })], 'X'), ["checks mismatch: the reused checks are for key K, but the final commit's key is X"]);
  assert.deepEqual(checksProblems(ok, [entry({ reused: true })], null), ["checks mismatch: the reused checks are for key K, but the final commit's key is none"]);
  assert.deepEqual(checksProblems(verify('completed', 'checks key J reused from implement'), [entry({ reused: true })], 'K'), ['checks mismatch: node verify did not print checks key K']);
  assert.deepEqual(checksProblems(verify('failed', 'checks key K reused from implement'), [entry({ reused: true })], 'K'), ['checks mismatch: node verify did not print checks key K']);
});

const REVIEW = ['$ARTIFACTS_DIR/checks.json', '$ARTIFACTS_DIR/check-<name>.log', 'Do not run the full project checks', 'closest'];
const NO_MERGE = 'do not merge, rebase, pull or cherry-pick another branch';
const COMMITS = 'gate.mjs commits "$ARTIFACTS_DIR"';
const FIX_LAST = (ref) => `Fix any failures in the latest $ARTIFACTS_DIR/post-fix/<round>/checks.json and its check logs as well as these review findings, run the checks closest to the change, then commit: ${ref}.output.findings`;
const lastLine = (block) => block.split('\n').map((l) => l.trim()).filter(Boolean).at(-1);

// The block of a node: from its id line to the next node or node-level comment.
function block(text, id, indent = '  ') {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === `${indent}- id: ${id}` || l.startsWith(`${indent}- id: ${id} `));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith('  - id: ') && !lines[end].startsWith('  # ') && !(indent !== '  ' && lines[end].startsWith(`${indent}- id: `))) end++;
  return lines.slice(start, end).join('\n');
}

function workflowProblems(source, gateSource = fs.readFileSync(path.join(root, 'components/workflows/.shared/gate.mjs'), 'utf8')) {
  const src = source.replace(/\r\n/g, '\n');
  const text = expandRounds(src, 'harness-task.yaml');
  const problems = [];
  const need = (id, b, s) => { if (!b?.includes(s)) problems.push(`${id}: missing ${s}`); };
  for (const n of [1, 2, 3]) {
    const review = block(text, `review-r${n}`);
    for (const s of REVIEW) need(`review-r${n}`, review, s);
    const fix = block(text, `fix-r${n}`);
    for (const s of REVIEW) need(`fix-r${n}`, fix, s);
    need(`fix-r${n}`, fix, NO_MERGE);
    if (lastLine(fix ?? '') !== FIX_LAST(`$review-r${n}`)) problems.push(`fix-r${n}: does not end with the findings line`);
    // The commit checks run before HEAD is recorded, so a merge, rebase or cherry-pick fails this round first.
    const head = block(text, `review-head-r${n}`);
    const at = head?.indexOf('gate.mjs commits') ?? -1;
    if (at < 0) problems.push(`review-head-r${n}: missing gate.mjs commits`);
    else if (!(head.indexOf('gate.mjs head') > at)) problems.push(`review-head-r${n}: does not run the commits check before gate.mjs head`);
  }
  const sourceFix = block(src, 'fix', '        ');
  need('fix', sourceFix, NO_MERGE);
  if (lastLine(sourceFix ?? '') !== FIX_LAST('$review')) problems.push('fix: the source block does not end with $review.output.findings');
  const implement = block(text, 'implement');
  need('implement', implement, 'gate.mjs implement-complete "$ARTIFACTS_DIR"');
  need('implement', gateSource, "[process.argv[1], 'checks', outDir, 'implement']");
  need('implement', implement, NO_MERGE);
  if (gateSource.includes("[process.argv[1], 'checks', outDir, 'implement', '--reuse']")) problems.push('implement: the stop check must not reuse');
  need('verify', block(text, 'verify'), COMMITS);
  need('verify', block(text, 'verify'), 'gate.mjs checks "$ARTIFACTS_DIR" verify --reuse');
  need('final-gate', block(text, 'final-gate'), COMMITS);
  need('final-gate', block(text, 'final-gate'), 'gate.mjs checks "$ARTIFACTS_DIR" final-gate --reuse');
  return problems;
}

test('harness-task: the stop check always runs, verify and final-gate reuse, review and fix rely on the recorded results', () => {
  const src = fs.readFileSync(path.join(root, 'components/workflows/harness-task/harness-task.yaml'), 'utf8').replace(/\r\n/g, '\n');
  assert.deepEqual(workflowProblems(src), []);
  const editLine = (prefix, from, to) => src.split('\n').map((l) => (l.trimStart().startsWith(prefix) ? l.replace(from, to) : l)).join('\n');
  const noReviewLiteral = editLine('`verify` ran or confirmed', '$ARTIFACTS_DIR/checks.json', 'the results');
  assert.notEqual(noReviewLiteral, src);
  assert.ok(workflowProblems(noReviewLiteral).length >= 3);
  assert.ok(workflowProblems(noReviewLiteral).every((p) => /^review-r\d: /.test(p)));
  const noFixLiteral = editLine("The verify step's full results", 'Do not run the full project checks', 'Avoid the suite');
  assert.notEqual(noFixLiteral, src);
  assert.ok(workflowProblems(noFixLiteral).length >= 3);
  assert.ok(workflowProblems(noFixLiteral).every((p) => /^fix-r\d: /.test(p)));
  const gateSource = fs.readFileSync(path.join(root, 'components/workflows/.shared/gate.mjs'), 'utf8');
  const reusingStop = gateSource.replace("[process.argv[1], 'checks', outDir, 'implement']", "[process.argv[1], 'checks', outDir, 'implement', '--reuse']");
  assert.notEqual(reusingStop, gateSource);
  assert.ok(workflowProblems(src, reusingStop).includes('implement: the stop check must not reuse'));
});

test('hb-delivery step 7 carries the rule for the coordinator and its builds', () => {
  // The component source, not a generated copy under .claude/skills or .agents/skills.
  const skill = fs.readFileSync(path.join(root, 'components/delivery/skills/hb-delivery/SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const line = skill.split('\n').find((l) => l.startsWith('7. **Implement**'));
  assert.ok(line, 'hb-delivery has no step 7');
  assert.ok(line.includes(NO_MERGE), line);
});

test('post-fix evidence does not replace the final gate check', () => {
  const r = mkRepo();
  const head = r.git('rev-parse', 'HEAD');
  const tree = r.git('rev-parse', 'HEAD^{tree}');
  const fixDir = path.join(r.out, 'fixes');
  fs.mkdirSync(fixDir);
  fs.writeFileSync(path.join(fixDir, '01.json'), JSON.stringify({ n: 1, reviewed: head, head, tree }));
  const env = { ...process.env, WORKFLOW_ID: 'run1', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run1', path: 'fix-check-r1' }) };
  const result = spawnSync(process.execPath, [GATE, 'post-fix', r.out, '1'], { cwd: r.repo, env, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(r.marks(), 1);
  assert.equal(r.gate('final-gate', '--reuse').status, 0);
  assert.equal(r.marks(), 2);
  assert.equal(r.entries()[0].step, 'final-gate');
  fs.writeFileSync(path.join(r.repo, 'change'), 'new tree');
  r.git('add', 'change');
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'change');
  assert.equal(r.gate('final-gate', '--reuse').status, 0);
  assert.equal(r.marks(), 3);
});
