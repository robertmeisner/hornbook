import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checksExpected, checksKey, checksProblems } from '../src/archon.mjs';
import { integrationReuse } from '../src/integrate.mjs';
import { expandRounds } from '../src/build.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/harness/.shared';
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));
// The execution contract each mkRepo result records: the runtime running the gate and its default check limit.
const EXECUTION = { node: process.version, platform: process.platform, arch: process.arch, limitSeconds: 3600 };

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
  // This fixture is its own run, even when the suite runs inside an outer harness node.
  const env = { ...process.env, WORKFLOW_ID: 'run' };
  delete env.ARCHON_NODE_EXECUTION;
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
  assert.deepEqual({ ...e, log: undefined, durationMs: undefined, loadAverage: undefined }, { name: 'test', command: r.config.test, exitCode: 0, log: undefined, head: r.git('rev-parse', 'HEAD'), tree, key, step: 'implement', reused: false, execution: EXECUTION, durationMs: undefined, loadAverage: undefined, slowCheck: false, slowFiles: [], testConcurrency: null });
  assert.ok(Number.isInteger(e.durationMs));
  assert.ok(Number.isFinite(e.loadAverage) || e.loadAverage === null);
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
  // An empty commit changes HEAD but not the tree: the result still describes another commit, so it is not reused.
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'same tree');
  runsAgain('empty commit with the same tree', 'verify', '--reuse');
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

  r.setConfig({ test: 'node -e "console.error(\'boom\'); process.exit(3)"' });
  res = r.gate('implement');
  assert.notEqual(res.status, 0);
  assert.equal(r.entries()[0].exitCode, 3);
  assert.match(res.stdout, /FAIL test/);
  assert.match(fs.readFileSync(r.entries()[0].log, 'utf8'), /boom/, 'the failed check output stays in its log');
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

test('checksProblems: a key cut by the output preview still counts, a different or too short one does not', () => {
  const k = '8908bdf9554387f7d85bedfc34d9fca6';
  const node = (out) => [{ nodeId: 'verify', state: 'completed', outputPreview: out }];
  const reused = [{ reused: true, key: k }];
  assert.deepEqual(checksProblems(node('no commit since the run started at 25078a4; the branch holds 1 commit(s)\nchecks key 8908bdf9554387f7d85bedfc3...'), reused, k), []);
  assert.equal(checksProblems(node('x\nchecks key 8908bdf95543...'), reused, k).length, 1);
  assert.equal(checksProblems(node('x\nchecks key 1111bdf9554387f7d85bedfc3...'), reused, k).length, 1);
});

test('checksProblems: reused results count only for the final key printed by a completed gate node', () => {
  const entry = (o) => ({ name: 'test', command: 'c', exitCode: 0, log: 'l', head: 'h', tree: 't', key: 'K', step: 'implement', ...o });
  const verify = (state, out) => [{ nodeId: 'verify', state, outputPreview: `1 commit(s) since origin/main\n${out}` }];
  const finalGate = (state, out) => [{ nodeId: 'final-gate', state, outputPreview: out }];
  const ok = verify('completed', 'checks key K reused from implement\nreused test (c)');
  assert.deepEqual(checksProblems(ok, [entry({ reused: false })], 'X'), []);
  assert.deepEqual(checksProblems([], null, 'X'), []);
  assert.deepEqual(checksProblems(ok, [entry({ reused: true })], 'K'), []);
  assert.deepEqual(checksProblems(ok, [entry({ reused: true })], 'X'), ["checks mismatch: the reused checks are for key K, but the final commit's key is X"]);
  assert.deepEqual(checksProblems(ok, [entry({ reused: true })], null), ["checks mismatch: the reused checks are for key K, but the final commit's key is none"]);
  assert.deepEqual(checksProblems(verify('completed', 'checks key J reused from implement'), [entry({ reused: true })], 'K'), ['checks mismatch: no completed gate node printed checks key K']);
  assert.deepEqual(checksProblems(verify('failed', 'checks key K reused from implement'), [entry({ reused: true })], 'K'), ['checks mismatch: no completed gate node printed checks key K']);
  // A fix's post-fix PASS may be reused by final-gate at the final commit; its key is printed by that completed node.
  assert.deepEqual(checksProblems(finalGate('completed', 'checks key K reused from post-fix'), [entry({ reused: true, step: 'post-fix' })], 'K'), []);
  assert.deepEqual(checksProblems([...verify('completed', ''), ...finalGate('completed', 'checks key K reused from post-fix')], [entry({ reused: true })], 'K'), []);
  assert.deepEqual(checksProblems(finalGate('failed', 'checks key K reused from post-fix'), [entry({ reused: true })], 'K'), ['checks mismatch: no completed gate node printed checks key K']);
});

const REVIEW = ['$ARTIFACTS_DIR/checks.json', '$ARTIFACTS_DIR/check-<name>.log', 'Do not run the full project checks', 'closest'];
const NO_MERGE = 'do not merge, rebase, pull or cherry-pick another branch';
const COMMITS = 'gate.mjs commits "$ARTIFACTS_DIR"';
const FIX_LAST = (ref) => `Fix any failures in the latest $ARTIFACTS_DIR/post-fix/<round>/checks.json and its check logs as well as these review findings, run the checks closest to the change, then commit: ${ref}.output.blockers`;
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
  if (lastLine(sourceFix ?? '') !== FIX_LAST('$review')) problems.push('fix: the source block does not end with $review.output.blockers');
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
  const entry = fs.readFileSync(path.join(root, 'components/delivery/skills/hb-delivery/SKILL.md'), 'utf8');
  assert.ok(entry.includes('(coordinator-playbook.md#implementation-review-and-verification)'), 'entry directly routes implementation');
  const reference = fs.readFileSync(path.join(root, 'components/delivery/skills/hb-delivery/coordinator-playbook.md'), 'utf8').replace(/\r\n/g, '\n');
  const implementation = reference.split('## Implementation, review and verification\n')[1]?.split('\n## ')[0];
  assert.ok(implementation, 'routed implementation section is present');
  const line = implementation.split('\n').find((l) => l.startsWith('7. **Implement**'));
  assert.ok(line, 'hb-delivery has no step 7');
  assert.ok(line.includes(NO_MERGE), line);
});

// Writes the fix receipt for round n at the current HEAD and runs the gate's post-fix checks; returns their checks.json.
function postFixAt(r, n, extraEnv = {}) {
  const head = r.git('rev-parse', 'HEAD');
  const tree = r.git('rev-parse', 'HEAD^{tree}');
  fs.mkdirSync(path.join(r.out, 'fixes'), { recursive: true });
  fs.writeFileSync(path.join(r.out, 'fixes', `${String(n).padStart(2, '0')}.json`), JSON.stringify({ n, reviewed: head, head, tree }));
  const env = { ...process.env, WORKFLOW_ID: 'run', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run', path: `fix-check-r${n}` }), ...extraEnv };
  const result = spawnSync(process.execPath, [GATE, 'post-fix', r.out, String(n), String(n)], { cwd: r.repo, env, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return path.join(r.out, 'post-fix', String(n), 'checks.json');
}

// DH-55 AC3: a fix's post-fix PASS is full checks for that clean commit, so verify and the final gate reuse it instead of
// running the suite again. This replaces the earlier rule that a post-fix result never replaced the final gate's check.
test('a post-fix PASS is reused at verify and final-gate for the same clean commit', () => {
  const r = mkRepo();
  const file = postFixAt(r, 1);
  assert.equal(r.marks(), 1);
  const key = checksKey(r.git('rev-parse', 'HEAD^{tree}'), r.config, 'r1');
  for (const step of ['verify', 'final-gate']) {
    const res = r.gate(step, '--reuse');
    assert.equal(res.status, 0, `${step}: ${res.stderr}`);
    assert.equal(r.marks(), 1, `${step} reran a reusable post-fix PASS`);
    assert.match(res.stdout, new RegExp(`checks key ${key} reused from post-fix`));
    const [entry] = r.entries();
    assert.equal(entry.step, 'post-fix');
    assert.equal(entry.reused, true);
    assert.ok(fs.existsSync(entry.log), `${step}: the reused log is not accessible`);
  }
  assert.ok(fs.existsSync(file));
});

test('post-fix evidence is reused only for the same clean HEAD and tree', () => {
  const r = mkRepo();
  postFixAt(r, 1);
  // An empty commit changes HEAD but not the tree: the result describes another commit, so the checks run.
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'same tree');
  const res = r.gate('final-gate', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marks(), 2, 'a post-fix result from another HEAD was reused');
  assert.doesNotMatch(res.stdout, /reused from/);
  assert.equal(r.entries()[0].reused, false);
});

test('a dirty worktree prevents reusing a post-fix result', () => {
  const r = mkRepo();
  postFixAt(r, 1);
  fs.writeFileSync(path.join(r.repo, 'scratch.txt'), 'x');
  const res = r.gate('final-gate', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marks(), 2, 'the checks did not run on the dirty worktree');
  assert.match(res.stdout, /^checks key none$/m);
  assert.doesNotMatch(res.stdout, /reused from/);
});

test('a changed check contract prevents reusing a post-fix result', () => {
  const r = mkRepo();
  postFixAt(r, 1);
  r.setConfig({ test: `${r.config.test} && node -e ""` });
  const res = r.gate('final-gate', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marks(), 2, 'a post-fix result from another contract was reused');
  assert.doesNotMatch(res.stdout, /reused from/);
});

test('a partial or command-mismatched post-fix list is not reused', () => {
  const r = mkRepo();
  r.setConfig({ one: r.config.test, two: r.config.test });
  const file = postFixAt(r, 1);
  const before = r.marks();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify(saved.slice(0, 1)));
  assert.equal(r.gate('final-gate', '--reuse').status, 0);
  assert.equal(r.marks(), before + 2, 'a partial list must run every configured check');
  // The rerun wrote a fresh passing result; remove it so the next call reads the post-fix evidence again.
  fs.rmSync(path.join(r.out, 'checks.json'), { force: true });
  fs.writeFileSync(file, JSON.stringify([saved[0], { ...saved[1], command: `${saved[1].command} && node -e ""` }]));
  const res = r.gate('final-gate', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marks(), before + 4, 'a command-mismatched list must run every configured check');
  assert.doesNotMatch(res.stdout, /reused from/);
});

test('post-fix evidence that is failed, corrupt or from another runtime is not reused', () => {
  const r = mkRepo();
  const file = postFixAt(r, 1);
  const saved = fs.readFileSync(file, 'utf8');
  const [entry] = JSON.parse(saved);
  const savedLog = fs.readFileSync(entry.log, 'utf8');
  const restore = () => { fs.writeFileSync(file, saved); fs.writeFileSync(entry.log, savedLog); };
  const rerun = (label) => {
    const before = r.marks();
    const res = r.gate('final-gate', '--reuse');
    assert.equal(res.status, 0, `${label}: ${res.stderr}`);
    assert.equal(r.marks(), before + 1, `${label}: the check did not run`);
    assert.doesNotMatch(res.stdout, /reused from/, label);
    assert.equal(r.entries()[0].reused, false, label);
    // The rerun's own passing result is not post-fix evidence: remove it so the next case reads the fix again.
    fs.rmSync(path.join(r.out, 'checks.json'), { force: true });
    restore();
  };
  const edit = (change) => fs.writeFileSync(file, JSON.stringify(JSON.parse(saved).map(change)));
  edit((e) => ({ ...e, exitCode: 1 }));
  rerun('a failed post-fix entry');
  edit((e) => ({ ...e, command: `${e.command} && node -e ""` }));
  rerun('a changed command');
  edit((e) => ({ ...e, execution: { ...e.execution, limitSeconds: 1200 } }));
  rerun('another check limit');
  edit((e) => ({ ...e, execution: { ...e.execution, node: 'v0.0.0' } }));
  rerun('another runtime');
  // The platform is the Windows/WSL input: a result from another platform is not equivalent.
  edit((e) => ({ ...e, execution: { ...e.execution, platform: 'plan9' } }));
  rerun('another platform');
  edit((e) => { const { execution, ...rest } = e; return rest; });
  rerun('no execution identity');
  edit((e) => ({ ...e, testResults: path.join(r.out, 'missing-results.json') }));
  rerun('missing test results');
  fs.rmSync(entry.log);
  rerun('a missing log');
  fs.writeFileSync(file, '{');
  rerun('a corrupt checks.json');
});

// DH-55: reuse needs a readable regular log, not merely a path that exists (B86-55-1). A directory standing in for the
// log declines reuse, and the fallback run records a separate readable log.
test('a directory at a result log path prevents reuse and the checks run again', () => {
  const r = mkRepo();
  assert.equal(r.gate('implement').status, 0);
  const log = path.join(r.out, 'check-test.log');
  fs.rmSync(log);
  fs.mkdirSync(log);
  const res = r.gate('verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marks(), 2, 'a directory at the log path was accepted as reuse evidence');
  assert.doesNotMatch(res.stdout, /reused from/);
  assert.equal(r.entries()[0].reused, false);
  assert.ok(fs.statSync(log).isDirectory(), 'the original directory was not retained');
  assert.ok(fs.statSync(r.entries()[0].log).isFile(), 'the rerun did not record a readable log');
});

test('a directory at a post-fix log path prevents reuse and the checks run again', () => {
  const r = mkRepo();
  const file = postFixAt(r, 1);
  const [entry] = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.rmSync(entry.log);
  fs.mkdirSync(entry.log);
  const res = r.gate('final-gate', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marks(), 2, 'a directory at the post-fix log path was accepted as reuse evidence');
  assert.doesNotMatch(res.stdout, /reused from/);
  assert.equal(r.entries()[0].reused, false);
});

// Windows has no file mode that makes an owned file unreadable; root can read a mode-000 file anywhere.
test('an unreadable log prevents reuse and the checks run again', {
  skip: process.platform === 'win32' ? 'Windows has no unreadable file mode'
    : process.getuid?.() === 0 ? 'root can read a mode-000 file' : false,
}, () => {
  const r = mkRepo();
  assert.equal(r.gate('implement').status, 0);
  const log = path.join(r.out, 'check-test.log');
  fs.chmodSync(log, 0o000);
  const res = r.gate('verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marks(), 2, 'an unreadable log was accepted as reuse evidence');
  assert.doesNotMatch(res.stdout, /reused from/);
  assert.notEqual(r.entries()[0].log, log);
  assert.ok(fs.statSync(r.entries()[0].log).isFile(), 'the rerun did not record a readable log');
});

// A fallback run must keep existing evidence even when the old log path is a nonempty directory.
test('a nonempty directory at a log path is retained when checks rerun', () => {
  const r = mkRepo();
  assert.equal(r.gate('implement').status, 0);
  const oldLog = r.entries()[0].log;
  fs.rmSync(oldLog);
  fs.mkdirSync(oldLog);
  const retained = path.join(oldLog, 'retained-evidence.txt');
  fs.writeFileSync(retained, 'retained evidence');
  const res = r.gate('verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marks(), 2);
  assert.equal(fs.readFileSync(retained, 'utf8'), 'retained evidence');
  const [entry] = r.entries();
  assert.notEqual(entry.log, oldLog);
  assert.ok(fs.statSync(entry.log).isFile());
});

test('failed output remains accessible after a later check', () => {
  const r = mkRepo();
  r.setConfig({ test: 'node -e "console.error(\'first failure\'); process.exit(3)"' });
  assert.notEqual(r.gate('implement').status, 0);
  const failedLog = r.entries()[0].log;
  r.setConfig(r.config);
  assert.equal(r.gate('verify').status, 0);
  assert.notEqual(r.entries()[0].log, failedLog);
  assert.match(fs.readFileSync(failedLog, 'utf8'), /first failure/);
});

test('a post-fix rerun with an existing log is reusable', () => {
  const r = mkRepo();
  const file = postFixAt(r, 1);
  const oldLog = JSON.parse(fs.readFileSync(file, 'utf8'))[0].log;
  postFixAt(r, 1);
  const newLog = JSON.parse(fs.readFileSync(file, 'utf8'))[0].log;
  assert.notEqual(newLog, oldLog);
  assert.ok(fs.statSync(oldLog).isFile());
  const res = r.gate('verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.marks(), 2);
  assert.match(res.stdout, /reused from post-fix/);
});

// DH-931: a repo whose release ships a check-tiers.json with an afterFix tier. Each command appends its tier's letter to one marker
// (Q quick, F full, A afterFix); the afterFix one also records the HB_FULL_PASS_HEAD it was given. `exit` makes the afterFix check fail.
function tieredRepo({ exit = 0, extra = {} } = {}) {
  const r = mkRepo();
  const side = path.dirname(r.out);
  const [marker, seen, script] = ['marker', 'seen', 'tier.cjs'].map((f) => path.join(side, f).replace(/\\/g, '/'));
  fs.writeFileSync(script, "const fs = require('fs'), [marker, seen, letter, code] = process.argv.slice(2);\nfs.appendFileSync(marker, letter);\nif (letter === 'A') fs.writeFileSync(seen, process.env.HB_FULL_PASS_HEAD || 'unset');\nif (process.env.HB_TEST_RESULTS) fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 't', status: 'passed' }]));\nprocess.exit(Number(code));\n");
  const cmd = (letter, code = 0) => `node "${script}" "${marker}" "${seen}" ${letter} ${code}`;
  const tiers = { quick: { test: cmd('Q') }, full: { test: cmd('F') }, afterFix: { test: cmd('A', exit), ...extra }, singleTest: ['node', '{test}'] };
  r.write(`${SHARED}/check-tiers.json`, tiers);
  r.write(`.harness/releases/r1/${SHARED.replace('.archon/workflows/', 'archon/')}/check-tiers.json`, tiers);
  const commit = (name = 'fix.txt') => { fs.writeFileSync(path.join(r.repo, name), 'x'); r.git('add', name); r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', name); };
  const key = (tier) => checksKey(r.git('rev-parse', 'HEAD^{tree}'), { tier, contract: tiers }, 'r1');
  return { ...r, tiers, commit, key, letters: () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : ''), seen: () => fs.readFileSync(seen, 'utf8') };
}

test('afterFix: the post-fix check runs that tier and not the full one, keyed to it, with the head of the last full pass (DH-931)', () => {
  const r = tieredRepo();
  assert.equal(r.gate('verify').status, 0);
  const full = r.git('rev-parse', 'HEAD');
  r.commit('fix1.txt');
  // A value inherited from the caller never reaches the command: the gate sets it from the run's own record.
  const file = postFixAt(r, 1, { HB_FULL_PASS_HEAD: 'stray' });
  assert.equal(r.letters(), 'FA', 'the full tier ran after a fix');
  assert.equal(r.seen(), full);
  const [entry] = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([entry.step, entry.reused, entry.exitCode, entry.key], ['post-fix', false, 0, r.key('afterFix')]);
  assert.notEqual(entry.key, r.key('full'));
  // Several rounds add up: the base stays the last whole-suite pass, not the previous fix.
  r.commit('fix2.txt');
  postFixAt(r, 2);
  assert.equal(r.seen(), full);
  // No full-tier gate takes the afterFix result for a whole-suite one.
  assert.equal(r.gate('verify', '--reuse').status, 0);
  assert.equal(r.letters(), 'FAAF');
  assert.equal(r.entries()[0].reused, false);
});

test('afterFix: HB_FULL_PASS_HEAD is unset unless a passing full-tier result of the run proves a head (DH-931)', () => {
  const seenWith = (prepare) => {
    const r = tieredRepo();
    prepare(r);
    r.commit();
    postFixAt(r, 1, { HB_FULL_PASS_HEAD: 'stray' });
    return r.seen();
  };
  assert.equal(seenWith(() => {}), 'unset', 'no result at all');
  assert.equal(seenWith((r) => assert.equal(r.gate('implement').status, 0)), 'unset', 'the quick tier is not a whole-suite pass');
  assert.equal(seenWith((r) => {
    assert.equal(r.gate('verify').status, 0);
    const file = path.join(r.out, 'checks.json');
    fs.writeFileSync(file, JSON.stringify(r.entries().map((e) => ({ ...e, exitCode: 1 }))));
  }), 'unset', 'a failed full result');
  assert.equal(seenWith((r) => {
    assert.equal(r.gate('verify').status, 0);
    const file = path.join(r.out, 'checks.json');
    fs.writeFileSync(file, JSON.stringify(r.entries().map((e) => ({ ...e, tree: 'a'.repeat(40) }))));
  }), 'unset', 'a result whose key is not for its own tree');
});

test('afterFix: a failing result is a failed post-fix and sends the run into another fix round (DH-931)', () => {
  const r = tieredRepo({ exit: 3 });
  r.commit();
  const file = postFixAt(r, 1);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].exitCode, 3);
  const head = r.git('rev-parse', 'HEAD');
  fs.mkdirSync(path.join(r.out, 'reviews'), { recursive: true });
  fs.writeFileSync(path.join(r.out, 'reviews', '02.json'), JSON.stringify({ n: 2, head, verdict: 'approve', findings: [] }));
  const env = { ...process.env, WORKFLOW_ID: 'run' };
  delete env.ARCHON_NODE_EXECUTION;
  const route = spawnSync(process.execPath, [GATE, 'fix-route', r.out, '2'], { cwd: r.repo, env, encoding: 'utf8', windowsHide: true });
  assert.equal(route.status, 0, route.stderr);
  assert.equal(route.stdout.trim(), 'fix');
});

test('afterFix: the final gate accepts a passing afterFix result for the exact commit, owes the whole suite and never stands in at landing (DH-931)', () => {
  const r = tieredRepo();
  r.commit();
  postFixAt(r, 1);
  const res = r.gate('final-gate', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.letters(), 'A', 'the full tier ran at the final gate');
  assert.match(res.stdout, new RegExp(`^checks key ${r.key('afterFix')} accepted from post-fix \\(afterFix tier\\): the whole suite is owed to the lane check$`, 'm'));
  const entries = r.entries();
  assert.equal(entries.length, 1);
  assert.ok(entries.every((e) => e.wholeSuiteOwed === true && e.reused === false && e.step === 'post-fix' && e.exitCode === 0 && fs.existsSync(e.log)));
  // checksProblems reports nothing for it, and integrationReuse returns null for a record that holds it.
  const nodes = [{ nodeId: 'final-gate', state: 'completed', outputPreview: res.stdout.slice(0, 200) }];
  assert.deepEqual(checksProblems(nodes, entries, checksExpected(r.repo, 'r1', r.repo)), []);
  const tree = r.git('rev-parse', 'HEAD^{tree}'), head = r.git('rev-parse', 'HEAD');
  const options = { tree, head, release: 'r1', checks: r.tiers.full, tiers: r.tiers, execution: EXECUTION, readable: () => true };
  const record = { verdict: 'passed', provenance: { release: 'r1' }, nodes: { 'final-gate': 'completed' }, outputs: { 'final-gate': res.stdout }, checks: entries };
  assert.equal(integrationReuse(record, options), null);
  // The same record holding a reused full-tier result is taken, so the null above is the tier's doing.
  const full = { name: 'test', command: r.tiers.full.test, exitCode: 0, reused: true, head, tree, key: r.key('full'), execution: EXECUTION, log: 'readable' };
  assert.equal(integrationReuse({ ...record, outputs: { 'final-gate': `checks key ${r.key('full')} reused from post-fix` }, checks: [full] }, options)?.length, 1);
});

test('afterFix: another commit, a dirty tree, or a failed or partial result runs the full tier at the final gate (DH-931)', () => {
  const ranFull = (label, { prepare, extra } = {}) => {
    const r = tieredRepo({ extra });
    r.commit();
    const file = postFixAt(r, 1);
    prepare?.(r, file);
    const before = r.letters();
    const res = r.gate('final-gate', '--reuse');
    assert.equal(res.status, 0, `${label}: ${res.stderr}`);
    assert.equal(r.letters(), `${before}F`, `${label}: the full tier did not run`);
    assert.doesNotMatch(res.stdout, /owed to the lane check/, label);
    assert.ok(r.entries().every((e) => e.wholeSuiteOwed === undefined && e.reused === false && e.step === 'final-gate'), label);
  };
  ranFull('another HEAD, same tree', { prepare: (r) => r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'same tree') });
  ranFull('another tree', { prepare: (r) => r.commit('later.txt') });
  ranFull('dirty tree', { prepare: (r) => fs.writeFileSync(path.join(r.repo, 'scratch.txt'), 'x') });
  ranFull('failed result', { prepare: (r, file) => fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).map((e) => ({ ...e, exitCode: 1 })))) });
  ranFull('partial result', { extra: { second: 'node -e ""' }, prepare: (r, file) => fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).slice(0, 1))) });
});

test('without an afterFix tier the post-fix check runs the full tier and the final gate reuses it (DH-931)', () => {
  const r = tieredRepo();
  const tiers = { ...r.tiers };
  delete tiers.afterFix;
  r.write(`${SHARED}/check-tiers.json`, tiers);
  r.commit();
  postFixAt(r, 1, { HB_FULL_PASS_HEAD: 'stray' });
  assert.equal(r.letters(), 'F');
  const res = r.gate('final-gate', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.letters(), 'F');
  assert.match(res.stdout, /reused from post-fix/);
  assert.doesNotMatch(res.stdout, /owed to the lane check/);
  assert.equal(r.entries()[0].wholeSuiteOwed, undefined);
});

test('integration reuse requires the verified reviewed tree, full contract, release and runtime', () => {
  const tree = 'a'.repeat(40), head = 'b'.repeat(40), release = 'r1';
  const checks = { test: 'node test' }, execution = { node: process.version, platform: process.platform, arch: process.arch, limitSeconds: 3600 };
  const key = checksKey(tree, checks, release);
  const record = { verdict: 'passed', provenance: { release }, nodes: { 'final-gate': 'completed' }, outputs: { 'final-gate': `checks key ${key} reused from implement` }, checks: [{ name: 'test', command: 'node test', exitCode: 0, reused: true, head, tree, key, execution, log: 'readable' }] };
  const options = { tree, head, release, checks, execution, readable: () => true };
  assert.equal(integrationReuse(record, options)?.length, 1);
  for (const bad of [ { ...options, tree: 'c'.repeat(40) }, { ...options, head: 'd'.repeat(40) }, { ...options, release: 'r2' }, { ...options, checks: { test: 'other' } }, { ...options, execution: { ...execution, node: 'other' } }, { ...options, readable: () => false } ]) assert.equal(integrationReuse(record, bad), null);
  assert.equal(integrationReuse({ ...record, verdict: 'blocked' }, options), null);
  assert.equal(integrationReuse({ ...record, outputs: {} }, options), null);
});
