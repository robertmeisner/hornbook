// DH-3007: sourceChecks decides whether a landing takes over the checks of a reviewed build. One reviewed build with a check
// setup is delivered once; each row puts its evidence back, breaks one thing and asks the rule in this process. What a landing
// does with the answer is proved by the real ones in integrate-{ordinary,setup,tier}-reuse and integrate-reuse-other-files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { checksKey } from '../src/run-verify.mjs';
import { checksOf, setupOf, sourceChecks } from '../src/integrate.mjs';
import { git, task } from './backlog-helpers.mjs';
import { ordinaryReuse } from './integrate-tier-reuse-helper.mjs';

const RELEASE = 'test';
const NO_PASS = "hb: the reviewed build's checks run again: the build holds no matching full pass";
const MOVED = "hb: the reviewed build's checks run again: the build's worktree is not at the reviewed commit";

test("a build's checks are taken over only on a true proof, whatever part of it is broken", () => {
  let build;
  ordinaryReuse((run) => { build = run; }, { checkSetup: [process.execPath, '-e', '0'], integrate: false });
  const { p: { project }, archon, review, art, tiers, tree, key, entry, setupLog } = build;
  const dbFile = path.join(archon.state, 'db.json'), checksFile = path.join(art, 'checks.json'), runsFile = path.join(project, '.harness/runs.jsonl');
  const readDb = () => JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  const wt = readDb().details[review.run].working_path, branch = git(wt, 'branch', '--show-current');

  // The stand-in Archon keeps its records and the build's worktree outside the project. A row changes only a few small files
  // there, so their bytes are kept here and written back before each row, and test/rewind.mjs need not copy the whole folder.
  const kept = [dbFile, checksFile, path.join(art, 'run-record.json'), entry.log, setupLog, runsFile].map((file) => [file, fs.readFileSync(file)]);
  function putBack() {
    for (const [file, bytes] of kept) fs.writeFileSync(file, bytes);
    if (fs.existsSync(wt)) git(wt, 'checkout', '-q', '-B', branch, review.head);
    else git(project, 'worktree', 'add', '-q', '-B', branch, wt, review.head);
  }

  // The final gate's printed line and the run's check records, as the gate leaves them.
  function evidence(preview, patch) {
    const db = readDb();
    db.details[review.run].nodes.find((n) => n.nodeId === 'final-gate').outputPreview = preview;
    fs.writeFileSync(dbFile, JSON.stringify(db));
    fs.writeFileSync(checksFile, JSON.stringify([{ ...entry, reused: true, ...patch }]));
  }
  const reusedPass = () => evidence(`checks key ${key} reused from verify`, { step: 'verify' });
  function quickOnly() {
    const quick = checksKey(tree, { tier: 'quick', contract: tiers }, RELEASE);
    evidence(`checks key ${quick} reused from implement`, { step: 'implement', key: quick });
  }
  // The result names another commit with the key that commit would have; the gate printed the build's own key.
  function otherCommit() {
    const head = git(project, 'rev-parse', 'main'), otherTree = git(project, 'rev-parse', `${head}^{tree}`);
    const otherKey = checksKey(otherTree, { tier: 'full', contract: tiers }, RELEASE);
    assert.notEqual(otherKey, key);
    evidence(`checks key ${key} reused from verify`, { step: 'verify', head, tree: otherTree, key: otherKey });
  }
  function withoutWorktree() {
    git(project, 'worktree', 'remove', '--force', wt);
    git(project, 'branch', '-D', branch);
    assert.equal(fs.existsSync(wt), false);
  }

  const journal = {
    release: RELEASE, task: 'DH-1', reviewedHead: review.head, batchBaseline: task(project, ['show', 'DH-1', '--json']).derived.batchBaseline,
    checks: checksOf(project, RELEASE), checkSetup: setupOf(project, RELEASE),
  };
  // The source run of each record the rule returns (null: the checks run again), its lines on standard error, and the verdict hb
  // recorded for the build while it was asked.
  function ask(breakIt, fields) {
    putBack();
    breakIt?.();
    const said = [], real = console.error;
    console.error = (line) => said.push(line);
    let records;
    try { records = sourceChecks(project, { ...journal, ...fields }, review.head); } finally { console.error = real; }
    const added = fs.readFileSync(runsFile, 'utf8').slice(String(kept.at(-1)[1]).length).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    return { from: records?.map((r) => r.sourceRun) ?? null, said, verdict: added.findLast((line) => line.run === review.run && line.verdict)?.verdict ?? null };
  }

  const reused = { from: [review.run], said: [], verdict: 'passed' };
  const refused = (line, verdict = 'passed') => ({ from: null, said: [line], verdict });
  // [the row, what it expects, what it breaks, the journal's own fields]
  const ROWS = [
    ['a fresh pass', reused],
    ['a pass the build itself reused', reused, reusedPass],
    ['the worktree and the run branch are gone', reused, withoutWorktree],
    ['a pass the build reused, without its worktree', reused, () => { withoutWorktree(); reusedPass(); }],
    ['a result that names another commit, without the worktree', refused(NO_PASS, 'blocked'), () => { withoutWorktree(); otherCommit(); }],
    ['a quick pass only', refused(NO_PASS, 'blocked'), quickOnly],
    ['a quick pass only, for a fast-lane landing', refused(NO_PASS, 'blocked'), quickOnly, { fastLaneDigest: 'f'.repeat(64) }],
    ['the worktree at a later commit', refused(MOVED), () => { git(wt, 'checkout', '-q', '--detach'); git(wt, 'commit', '-q', '--allow-empty', '-m', 'later work'); }],
    ["the check's log is gone", refused(NO_PASS), () => fs.rmSync(entry.log)],
    ["the setup's log is altered", refused(NO_PASS), () => fs.writeFileSync(setupLog, 'altered\n')],
  ];

  assert.deepEqual(
    Object.fromEntries(ROWS.map(([row, , breakIt, fields]) => [row, ask(breakIt, fields)])),
    Object.fromEntries(ROWS.map(([row, expected]) => [row, expected])),
  );
});
