// hb bench-replay validate and grade (DH-1447): whether a replay instance's held-back tests tell a solved task from an
// unsolved one, and how an attempt scores on them. Every check runs in a scratch copy under the system temporary folder,
// with the commands of that copy's own checkTiers, so the project and the attempt's worktree are never changed. A project
// that declares bench.grader (DH-1656) is judged by that command instead, on the same scratch copies, with no held-back files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkLimitSeconds } from './manifest.mjs';
import { manifestPath } from './names.mjs';
import { copyFile, copyTree, exists, git, readJson, run, walk } from './util.mjs';

const TEST_NAME = /(?:^|\/)(?:[^/]*\.test\.[^/]+|[^/]*_test\.[^/]+|test_[^/]*)$/;

export function readReplaySet(file) {
  if (!file) throw new Error('bench-replay needs --set <replay-set.json>');
  let set;
  try { set = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`cannot read the replay set ${file}: ${e.message}`); }
  if (!Array.isArray(set?.tasks)) throw new Error(`${file} is not a replay set: it has no tasks list`);
  return set;
}

// The scratch copy's test and full commands; refused without singleTest, since solved and regressed could not be told apart.
function tiersOf(dir) {
  const m = readJson(manifestPath(dir), {});
  const { singleTest, full } = m.checkTiers ?? {};
  if (!Array.isArray(singleTest) || !singleTest.includes('{test}')) throw new Error(`${path.basename(manifestPath(dir))} has no checkTiers.singleTest, so solved and regressed cannot be told apart`);
  if (!full || typeof full !== 'object' || !Object.keys(full).length) throw new Error(`${path.basename(manifestPath(dir))} has no checkTiers.full`);
  return { singleTest, full: Object.values(full), timeout: checkLimitSeconds(m) * 1000 };
}

// The project's declared grader, read from its own checkout so one grader judges every instance of a set; null when none.
export function graderOf(project) {
  const grader = readJson(manifestPath(project), {})?.bench?.grader;
  if (grader === undefined) return null;
  if (!Array.isArray(grader?.command) || !grader.command.length || grader.command.some((x) => typeof x !== 'string')) {
    throw new Error(`${path.basename(manifestPath(project))} bench.grader needs a command, a list of strings`);
  }
  return grader;
}

// One verdict of the declared grader on tree, which is a scratch copy; anything but one valid JSON object is refused.
function runGrader(project, grader, { tree, task, set }) {
  const named = `bench.grader ${grader.command.join(' ')}`;
  const argv = grader.command.map((x) => x.replaceAll('{worktree}', tree).replaceAll('{task}', task).replaceAll('{set}', set));
  const timeout = checkLimitSeconds(readJson(manifestPath(project), {})) * 1000;
  const r = run(argv[0], argv.slice(1), { cwd: project, timeout, allowFail: true });
  if (!r.ok) throw new Error(`${named} ${r.error ? `failed: ${r.error.message}` : `exited ${r.status}`}${r.stderr.trim() ? `: ${r.stderr.trim().slice(-400)}` : ''}`);
  let out;
  try { out = JSON.parse(r.stdout); } catch { throw new Error(`${named} printed no JSON object: ${r.stdout.trim().slice(0, 200) || 'nothing'}`); }
  if (!out || typeof out !== 'object' || Array.isArray(out)) throw new Error(`${named} printed no JSON object: ${r.stdout.trim().slice(0, 200)}`);
  if (typeof out.solved !== 'boolean') throw new Error(`${named} printed no boolean solved: ${JSON.stringify(out.solved ?? null)}`);
  if (![true, false, null, undefined].includes(out.regressed)) throw new Error(`${named} printed a regressed that is not true, false or null: ${JSON.stringify(out.regressed)}`);
  if (out.score !== undefined && out.score !== null && !Number.isFinite(out.score)) throw new Error(`${named} printed a score that is not a number: ${JSON.stringify(out.score)}`);
  return { solved: out.solved, regressed: out.regressed ?? null, score: out.score ?? null };
}

function scratch(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `hb-replay-${prefix}-`));
}

// The tree of one commit, written into dir through a throwaway index, so the project's own index and worktrees stay as they are.
function exportCommit(project, commit, dir) {
  const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, '.hb-index') };
  for (const args of [['read-tree', commit], ['checkout-index', '-a', '-f', `--prefix=${dir}${path.sep}`]]) {
    const r = run('git', args, { cwd: project, env, allowFail: true });
    if (!r.ok) throw new Error(`git ${args[0]} ${commit}: ${r.stderr.trim() || `exited ${r.status}`}`);
  }
  fs.rmSync(env.GIT_INDEX_FILE);
}

// The held-back files that exist at the accepted commit; a file the accepted change deleted cannot be copied in.
function heldBack(project, instance) {
  const files = instance.tests.filter((f) => git(project, 'cat-file', '-e', `${instance.accepted}:${f}`).ok);
  if (!files.length) throw new Error(`${instance.id}: none of its test files exists at the accepted commit`);
  return files;
}

function putHeldBack(project, instance, files, dir) {
  for (const f of files) {
    const r = run('git', ['show', `${instance.accepted}:${f}`], { cwd: project, encoding: 'buffer', allowFail: true });
    if (!r.ok) throw new Error(`git show ${instance.accepted.slice(0, 12)}:${f}: exited ${r.status}`);
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), r.stdout);
  }
}

// Solved: every held-back test file passes alone through singleTest. Helpers among them (no test name) are copied, not run,
// unless no file has a test name.
function heldBackPass(dir, files) {
  const { singleTest, timeout } = tiersOf(dir);
  const named = files.filter((f) => TEST_NAME.test(f));
  return (named.length ? named : files).every((f) => {
    const argv = singleTest.map((x) => (x === '{test}' ? f : x));
    return run(argv[0], argv.slice(1), { cwd: dir, timeout, allowFail: true }).ok;
  });
}

const fullPass = (dir) => {
  const { full, timeout } = tiersOf(dir);
  return full.every((command) => run(command, [], { cwd: dir, shell: true, timeout, allowFail: true }).ok);
};

function withScratch(prefix, fn) {
  const dir = scratch(prefix);
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function instanceOf(set, id) {
  const instance = set.tasks.find((t) => t.id === id);
  if (!instance) throw new Error(`task ${id} is not in the replay set`);
  return instance;
}

// Valid: the held-back tests fail at the baseline, pass at the accepted commit, and the full check passes there.
export function validateInstance(project, instance, { grader = graderOf(project), set } = {}) {
  try {
    if (grader) {
      const solvedAt = (commit, prefix) => withScratch(prefix, (dir) => {
        exportCommit(project, commit, dir);
        return runGrader(project, grader, { tree: dir, task: instance.id, set }).solved;
      });
      if (solvedAt(instance.baseline, 'baseline')) return { id: instance.id, valid: false, reason: 'not red at baseline' };
      if (!solvedAt(instance.accepted, 'accepted')) return { id: instance.id, valid: false, reason: 'not green at accepted' };
      return { id: instance.id, valid: true, reason: null };
    }
    const files = heldBack(project, instance);
    const red = withScratch('baseline', (dir) => {
      exportCommit(project, instance.baseline, dir);
      putHeldBack(project, instance, files, dir);
      return !heldBackPass(dir, files);
    });
    if (!red) return { id: instance.id, valid: false, reason: 'not red at baseline' };
    return withScratch('accepted', (dir) => {
      exportCommit(project, instance.accepted, dir);
      if (!heldBackPass(dir, files)) return { id: instance.id, valid: false, reason: 'not green at accepted' };
      if (!fullPass(dir)) return { id: instance.id, valid: false, reason: 'full check fails at accepted' };
      return { id: instance.id, valid: true, reason: null };
    });
  } catch (e) {
    return { id: instance.id, valid: false, reason: e.message };
  }
}

export function validateSet(project, { set: file, task } = {}) {
  const set = readReplaySet(file);
  const tasks = task === undefined ? set.tasks : [instanceOf(set, task)];
  const grader = graderOf(project);
  const instances = tasks.map((t) => validateInstance(project, t, { grader, set: path.resolve(file) }));
  return { set: path.resolve(file), valid: instances.filter((i) => i.valid).length, instances };
}

// solved: the held-back tests, copied in from the accepted commit, pass on a copy of the attempt. regressed: the full
// check, on a copy of the attempt without those files, fails although it passes at the baseline.
export function gradeAttempt(project, { set: file, task, worktree } = {}) {
  if (!task) throw new Error('bench-replay grade needs --task <task id>');
  if (!worktree) throw new Error('bench-replay grade needs --worktree <dir>');
  const attempt = path.resolve(worktree);
  if (!exists(attempt) || !fs.statSync(attempt).isDirectory()) throw new Error(`--worktree ${attempt} is not a folder`);
  const instance = instanceOf(readReplaySet(file), task);
  const copyAttempt = (dir) => {
    const own = walk(attempt);
    copyTree(attempt, dir, own);
    // shortcut: installed dependencies are linked, not copied or set up; run checkSetup here once a project needs it.
    if (exists(path.join(attempt, 'node_modules'))) fs.symlinkSync(path.join(attempt, 'node_modules'), path.join(dir, 'node_modules'));
    return own;
  };
  const grader = graderOf(project);
  if (grader) {
    const verdict = withScratch('attempt', (dir) => {
      copyAttempt(dir);
      return runGrader(project, grader, { tree: dir, task: instance.id, set: path.resolve(file) });
    });
    return { task: instance.id, ...verdict, grader };
  }
  const files = heldBack(project, instance);
  const result = withScratch('attempt', (dir) => {
    const own = copyAttempt(dir);
    putHeldBack(project, instance, files, dir);
    const solved = heldBackPass(dir, files);
    const ownSet = new Set(own);
    for (const f of files) {
      if (ownSet.has(f)) copyFile(path.join(attempt, f), path.join(dir, f));
      else fs.rmSync(path.join(dir, f));
    }
    return { solved, attemptFull: fullPass(dir) };
  });
  const baselineFull = result.attemptFull ? null : withScratch('baseline', (dir) => {
    exportCommit(project, instance.baseline, dir);
    return fullPass(dir);
  });
  return { task: instance.id, solved: result.solved, regressed: !result.attemptFull && baselineFull };
}

export const validateText = (r) => [
  ...r.instances.map((i) => `${i.id} ${i.valid ? 'valid' : `invalid: ${i.reason}`}`),
  `${r.valid} of ${r.instances.length} instance${r.instances.length === 1 ? '' : 's'} valid`,
].join('\n');

export const gradeText = (r) => [`task: ${r.task}`, `solved: ${r.solved}`, `regressed: ${r.regressed}`,
  ...(r.grader ? [`score: ${r.score}`, `grader: ${r.grader.command.join(' ')}${r.grader.version === undefined ? '' : ` (version ${r.grader.version})`}`] : [])].join('\n');
