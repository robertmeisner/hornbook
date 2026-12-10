// DH-1656: a project that declares bench.grader in hornbook.json has hb bench-replay grade, validate and run judge an
// attempt with that command instead of checkTiers.singleTest, also for an instance with no test files, and every card
// names its grader so the report never pools two graders. The fixture's grader reads a review record (review.json) in
// the tree it is given, not tests; stand-in claude and hb, no network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, git, tmp } from './backlog-helpers.mjs';
import { standInBin } from './bench-replay-standins.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

const ROOT = path.resolve(import.meta.dirname, '..');
// The project's own grader: solved when the tree's review record approves it. GRADER_MODE makes it fail on purpose.
const GRADER_JS = `import fs from 'node:fs';
import path from 'node:path';
const [worktree, task, set] = process.argv.slice(2);
if (process.env.GRADER_MODE === 'exit') { process.stderr.write('grader broke\\n'); process.exit(1); }
if (process.env.GRADER_MODE === 'yes') { console.log(JSON.stringify({ solved: 'yes' })); process.exit(0); }
if (!fs.existsSync(set) || !task) process.exit(2);
const file = path.join(worktree, 'review.json');
const record = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
console.log(JSON.stringify({ solved: record.approved === true, regressed: record.regressed, score: record.score, reason: 'review record' }));
`;
const GRADER = { command: ['node', 'grader.mjs', '{worktree}', '{task}', '{set}'], version: 'review-1' };
const APPROVED = `${JSON.stringify({ approved: true, score: 1 })}\n`;
const BIN = standInBin();
const PATH = [BIN, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);

function write(dir, files) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
}
function commit(project, files) {
  write(project, files);
  git(project, 'add', '--', ...Object.keys(files));
  git(project, 'commit', '-qm', Object.keys(files).join(' '));
  return git(project, 'rev-parse', 'HEAD');
}

// A ledger with DH-1..DH-3; main holds a baseline with no review record and no checkTiers, an accepted commit whose
// record approves the work, and a later commit. DH-1 replays baseline to accepted; DH-2 starts already approved.
let shared;
const fixture = () => shared ??= (() => {
  const { project } = fixtures.tasks(3);
  const baseline = commit(project, { 'hornbook.json': JSON.stringify({ bench: { grader: GRADER } }), 'grader.mjs': GRADER_JS, 'src/work.txt': 'draft\n' });
  const accepted = commit(project, { 'src/work.txt': 'final\n', 'review.json': APPROVED });
  const later = commit(project, { 'src/more.txt': 'more\n' });
  const set = path.join(tmp(), 'set.json');
  fs.writeFileSync(set, JSON.stringify({ tasks: [
    { id: 'DH-1', title: 'Task DH-1', baseline, accepted, tests: [], size: 'M', kind: 'docs' },
    { id: 'DH-2', title: 'Task DH-2', baseline: accepted, accepted: later, tests: [], size: 'M', kind: 'docs' },
  ] }));
  return { project, baseline, set };
})();

function hb(args, env = {}) {
  const scratch = tmp();
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'bench-replay', ...args, '--project', fixture().project], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, PATH, HOME: tmp(), HB_CLAUDE_CONFIG_DIR: tmp(), HB_FETCH_WINDOW: '0', TMPDIR: scratch, HB_REPLAY_FIXTURE_HELD: '[]', ...env },
  });
  // Every scratch copy is removed when the command ends.
  assert.deepEqual(fs.readdirSync(scratch), [], 'scratch copies left behind');
  return res;
}

function attempt(files = {}) {
  const { project, baseline } = fixture();
  const dir = path.join(tmp(), 'attempt');
  git(project, 'worktree', 'add', '-q', '--detach', dir, baseline);
  write(dir, files);
  return dir;
}
const grade = (worktree, env) => hb(['grade', '--set', fixture().set, '--task', 'DH-1', '--worktree', worktree, '--json'], env);

test('grade: the declared grader judges a tests: [] instance and prints its solved, regressed and score; the attempt is unchanged', () => {
  const dir = attempt({ 'review.json': `${JSON.stringify({ approved: true, score: 0.75, regressed: false })}\n` });
  const state = () => {
    const hash = createHash('sha256');
    const visit = (rel) => {
      for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.name === '.git') continue;
        const f = path.join(rel, e.name);
        if (e.isDirectory()) visit(f); else hash.update(`${f}\0`).update(fs.readFileSync(path.join(dir, f)));
      }
    };
    visit('');
    return { status: git(dir, 'status', '--porcelain'), hash: hash.digest('hex') };
  };
  const before = state();
  const res = grade(dir);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.deepEqual(JSON.parse(res.stdout), { task: 'DH-1', solved: true, regressed: false, score: 0.75, grader: GRADER });
  assert.deepEqual(state(), before);
  // regressed and score the grader leaves out are null.
  const unchanged = grade(attempt());
  assert.equal(unchanged.status, 0, unchanged.stderr + unchanged.stdout);
  assert.deepEqual(JSON.parse(unchanged.stdout), { task: 'DH-1', solved: false, regressed: null, score: null, grader: GRADER });
});

test('grade: a grader that exits 1 or prints a non-boolean solved is refused, naming the grader command and the cause', () => {
  const dir = attempt({ 'review.json': APPROVED });
  for (const [mode, cause] of [['exit', /exited 1/], ['yes', /solved/]]) {
    const res = grade(dir, { GRADER_MODE: mode });
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /node grader\.mjs \{worktree\} \{task\} \{set\}/, mode);
    assert.match(res.stderr, cause, mode);
    assert.doesNotMatch(res.stderr, /test files/, mode);
  }
});

test('validate: unsolved at the baseline and solved at the accepted commit is valid; solved at both is not red at baseline', () => {
  const res = hb(['validate', '--set', fixture().set, '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.deepEqual(JSON.parse(res.stdout).instances, [
    { id: 'DH-1', valid: true, reason: null },
    { id: 'DH-2', valid: false, reason: 'not red at baseline' },
  ]);
});

test('run and report: every card and scorecard card has grader and score; cards of two graders land in two cohorts', () => {
  const { project, set } = fixture();
  const one = JSON.parse(fs.readFileSync(set, 'utf8'));
  const setOf = (id) => {
    const file = path.join(tmp(), `${id}.json`);
    fs.writeFileSync(file, JSON.stringify({ tasks: one.tasks.filter((t) => t.id === id) }));
    return file;
  };
  const runInto = (id) => {
    const work = path.join(tmp(), 'work');
    const res = hb(['run', '--set', setOf(id), '--work', work, '--model', 'claude/replay-model', '--effort', 'high', '--json'], {
      HB_REPLAY_FIXTURE_OUT: tmp(), HB_REPLAY_FIXTURE_FIX: JSON.stringify({ harness: { 'review.json': `${JSON.stringify({ approved: true, score: 0.5 })}\n` } }),
    });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    return work;
  };
  const work = runInto('DH-1');
  const cards = () => fs.readdirSync(path.join(work, 'cards')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(work, 'cards', f), 'utf8')));
  assert.deepEqual(cards().map((c) => [c.task, c.arm, c.solved, c.grader, c.score]), [
    ['DH-1', 'direct', false, GRADER, null],
    ['DH-1', 'harness', true, GRADER, 0.5],
  ]);

  // Another grader version for DH-2's cards, then both sets of cards in one work folder.
  const manifest = path.join(project, 'hornbook.json');
  const original = fs.readFileSync(manifest, 'utf8');
  const other = { ...GRADER, version: 'review-2' };
  let second;
  try {
    fs.writeFileSync(manifest, JSON.stringify({ bench: { grader: other } }));
    second = runInto('DH-2');
  } finally { fs.writeFileSync(manifest, original); }
  for (const f of fs.readdirSync(path.join(second, 'cards'))) fs.copyFileSync(path.join(second, 'cards', f), path.join(work, 'cards', f));
  assert.ok(cards().every((c) => 'grader' in c && 'score' in c), JSON.stringify(cards()));

  const res = hb(['report', '--work', work, '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const r = JSON.parse(res.stdout);
  const scorecard = JSON.parse(fs.readFileSync(r.scorecard, 'utf8'));
  assert.equal(scorecard.cards.length, 4);
  for (const c of scorecard.cards) assert.ok('grader' in c && 'score' in c, JSON.stringify(c));
  assert.deepEqual(r.cohorts.map((c) => [c.model, c.effort, c.grader]), [['claude/replay-model', 'high', GRADER], ['claude/replay-model', 'high', other]]);
  for (const c of r.cohorts) assert.equal(c.groups.find((g) => g.by === 'all').pairs, 1);
  const text = fs.readFileSync(r.report, 'utf8');
  assert.equal(text.match(/^## Cohort .*grader node grader\.mjs .*review-1/gm)?.length, 1, text);
  assert.equal(text.match(/^## Cohort .*grader node grader\.mjs .*review-2/gm)?.length, 1, text);
});
