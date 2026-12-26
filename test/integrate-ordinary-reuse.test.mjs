// DH-1026: integration reuses the reviewed run's completed final-gate full-tier result for an ordinary task, whether the
// final gate ran the full tier itself or reused a result, and runs the host checks for every other evidence shape.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { checksKey } from '../src/archon.mjs';
import { integrationReuse } from '../src/integrate.mjs';
import { GATE_NODE, journal } from './integrate-helpers.mjs';
import { ordinaryReuse } from './integrate-tier-reuse-helper.mjs';

const EXECUTION = { node: GATE_NODE, platform: process.platform, arch: process.arch, limitSeconds: 3600 };

// The lines on standard error that say why a reviewed build's checks run again.
const reasons = (ctx) => ctx.stderr.split(/\r?\n/).filter((line) => line.includes("the reviewed build's checks run again"));
const worktree = ({ archon, review }) => JSON.parse(fs.readFileSync(path.join(archon.state, 'db.json'), 'utf8')).details[review.run].working_path;
const once = (make) => { let made; return () => (made ??= make()); };

const quickOnly = once(() => ordinaryReuse(({ tiers, tree, entry }) => {
  const quick = checksKey(tree, { tier: 'quick', contract: tiers }, 'test');
  return { preview: `checks key ${quick} reused from implement`, checks: [{ ...entry, reused: true, step: 'implement', key: quick }] };
}));
const movedWorktree = once(() => ordinaryReuse((run) => {
  const wt = worktree(run);
  git(wt, 'checkout', '-q', '--detach');
  git(wt, 'commit', '-q', '--allow-empty', '-m', 'later work');
}));

// The host ran the one check itself and kept its log.
function checkedInFull(ctx) {
  assert.equal(ctx.result.outcome, 'acceptance-required', JSON.stringify(ctx.result));
  const hostChecks = journal(ctx.p, ctx.result.integration.run).hostChecks;
  assert.ok(hostChecks.length > 0 && hostChecks.every((c) => c.reused !== true), JSON.stringify(hostChecks));
  assert.equal(ctx.archon.checksRun(), ctx.before + 1, 'the host check did not run');
  assert.ok(fs.existsSync(path.join(ctx.p.project, '.harness/integration/host-checks', ctx.result.integration.run)), 'no host check log was written');
}

// The integration reused: every journal record names the source run and the host wrote no check log.
function reused(ctx) {
  const { p, archon, review, before, result } = ctx;
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  const hostChecks = journal(p, result.integration.run).hostChecks;
  assert.ok(hostChecks.length > 0, 'the journal holds no check record');
  assert.ok(hostChecks.every((c) => c.reused === true && c.sourceRun === review.run && c.sourceHead === review.head), JSON.stringify(hostChecks));
  assert.equal(archon.checksRun(), before, 'the host ran a check');
  assert.equal(fs.existsSync(path.join(p.project, '.harness/integration/host-checks', result.integration.run)), false, 'a host check log was written');
  assert.deepEqual(reasons(ctx), [], 'a landing that reuses the checks names a reason');
}

test('an ordinary task integrates a fresh full-tier final-gate pass without host checks', () => reused(ordinaryReuse()));

test('an ordinary task integrates a final-gate pass the run itself reused without host checks', () => reused(ordinaryReuse(({ key, entry }) => ({
  preview: `harness test verified\nchecks key ${key} reused from verify`,
  checks: [{ ...entry, reused: true, step: 'verify' }],
}))));

test("an ordinary task reuses the build's checks after its worktree and run branch are gone", () => reused(ordinaryReuse((run) => {
  const wt = worktree(run), branch = git(wt, 'branch', '--show-current');
  git(run.p.project, 'worktree', 'remove', '--force', wt);
  git(run.p.project, 'branch', '-D', branch);
  assert.equal(fs.existsSync(wt), false);
})));

// The verdict hb's run journal holds last for the build.
const lastVerdict = ({ p, review }) => fs.readFileSync(path.join(p.project, '.harness/runs.jsonl'), 'utf8').trim().split('\n')
  .map((line) => JSON.parse(line)).filter((line) => line.run === review.run && line.verdict).at(-1).verdict;
// A wrong verdict is shown with the problems hb recorded for the build.
const verdictIs = (ctx, expected) => {
  const verdict = lastVerdict(ctx);
  const { problems } = JSON.parse(fs.readFileSync(path.join(ctx.archon.state, 'arch/artifacts/runs', ctx.review.run, 'run-record.json'), 'utf8'));
  assert.equal(verdict, expected, `the last verdict is ${verdict}, not ${expected}; recorded problems: ${JSON.stringify(problems)}`);
};
const withoutWorktree = (run) => {
  const wt = worktree(run), branch = git(wt, 'branch', '--show-current');
  git(run.p.project, 'worktree', 'remove', '--force', wt);
  git(run.p.project, 'branch', '-D', branch);
  assert.equal(fs.existsSync(wt), false);
};

test('a pass the build reused stays a pass after its worktree is gone', () => {
  const ctx = ordinaryReuse((run) => {
    withoutWorktree(run);
    return { preview: `checks key ${run.key} reused from verify`, checks: [{ ...run.entry, reused: true, step: 'verify' }] };
  });
  verdictIs(ctx, 'passed');
  reused(ctx);
});

test('a changed check result without a worktree still blocks', () => {
  const ctx = ordinaryReuse((run) => {
    withoutWorktree(run);
    // The result names another commit with the key that commit would have; the gate printed the build's own key.
    const head = git(run.p.project, 'rev-parse', 'main'), tree = git(run.p.project, 'rev-parse', `${head}^{tree}`);
    const key = checksKey(tree, { tier: 'full', contract: run.tiers }, 'test');
    assert.notEqual(key, run.key);
    return { preview: `checks key ${run.key} reused from verify`, checks: [{ ...run.entry, reused: true, step: 'verify', head, tree, key }] };
  });
  verdictIs(ctx, 'blocked');
  checkedInFull(ctx);
});

test('an ordinary task whose evidence is not a full-tier pass runs the host checks', () => checkedInFull(quickOnly()));

test('a build worktree that stands at another commit runs the host checks', () => checkedInFull(movedWorktree()));

test('a reviewed build whose checks are not reused is named with its reason', () => {
  for (const [ctx, reason] of [
    [quickOnly(), 'the build holds no matching full pass'],
    [movedWorktree(), "the build's worktree is not at the reviewed commit"],
  ]) assert.deepEqual(reasons(ctx), [`hb: the reviewed build's checks run again: ${reason}`]);
});

// Every shape the reviewed run's evidence can take without being a full-tier pass for this exact candidate and contract.
test('quick-only, afterFix, wholeSuiteOwed, failed, partial, altered, missing and mismatched evidence run the host checks', () => {
  const checks = { test: 'node test', lint: 'node lint' }, tiers = { quick: checks, full: checks, singleTest: ['node', '{test}'] };
  const tree = 'a'.repeat(40), head = 'b'.repeat(40), release = 'r1';
  const key = checksKey(tree, { tier: 'full', contract: tiers }, release);
  const quick = checksKey(tree, { tier: 'quick', contract: tiers }, release);
  const afterFix = checksKey(tree, { tier: 'afterFix', contract: tiers }, release);
  const entry = (name) => ({ name, command: checks[name], exitCode: 0, reused: false, step: 'final-gate', head, tree, key, execution: EXECUTION, log: 'readable' });
  const record = (patch = {}, preview = `harness ${release} verified\nchecks key ${key}`) => ({ verdict: 'passed', provenance: { release }, nodes: { 'final-gate': 'completed' }, outputs: { 'final-gate': preview }, checks: [entry('test'), entry('lint')], ...patch });
  const options = { tree, head, release, checks, tiers, execution: EXECUTION, readable: () => true };
  assert.equal(integrationReuse(record(), options)?.length, 2, 'the fresh full-tier pass is refused');
  const cases = [
    ['quick-only evidence', record({ checks: [{ ...entry('test'), reused: true, key: quick, step: 'implement' }] }, `checks key ${quick} reused from implement`)],
    ['afterFix evidence', record({ checks: [{ ...entry('test'), key: afterFix, wholeSuiteOwed: true }] }, `checks key ${afterFix} accepted from verify (afterFix tier): the whole suite is owed to the lane check`)],
    ['wholeSuiteOwed evidence', record({ checks: [{ ...entry('test'), wholeSuiteOwed: true }, { ...entry('lint'), wholeSuiteOwed: true }] })],
    ['failed evidence', record({ checks: [{ ...entry('test'), exitCode: 1 }, entry('lint')] })],
    ['partial evidence', record({ checks: [entry('test')] })],
    ['altered evidence', record({ checks: [{ ...entry('test'), command: 'node other' }, entry('lint')] })],
    ['a fresh result that wears the chain fields', record({ checks: [{ ...entry('test'), reused: true }, entry('lint')] })],
    ['missing evidence', record({ checks: undefined })],
    ['a missing log', record(), { ...options, readable: () => false }],
    ['an incomplete final gate', record({ nodes: { 'final-gate': 'failed' } })],
    ['a final gate with no key', record({ outputs: {} })],
    ['a final gate that printed no full-tier key', record({}, `harness ${release} verified\nchecks key none`)],
    ['a different tree', record(), { ...options, tree: 'c'.repeat(40) }],
    ['a different head', record(), { ...options, head: 'd'.repeat(40) }],
    ['a different release', record(), { ...options, release: 'r2' }],
    ['a different contract', record(), { ...options, tiers: { ...tiers, full: { test: 'node other', lint: checks.lint } } }],
    ['a different execution contract', record({ checks: [{ ...entry('test'), execution: { ...EXECUTION, limitSeconds: 1 } }, entry('lint')] })],
  ];
  for (const [label, value, opts] of cases) assert.equal(integrationReuse(value, opts ?? options), null, label);
});
