// DH-1408: the commands acceptance criteria name, run on the integrated head for the acceptance packet. Only
// `node --test <one test/ file>` and the release's singleTest command for one test file run; every other command, and
// a criterion with none, is shown as not run with the reason. A result never changes a stage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireHeavyCheckSync, ADMITTED_ENV, CUSTODY_ENV } from '../components/backlog/lib/heavy-checks.mjs';
import { CLAUDE_STRIPPED } from './claude-config.mjs';
import { admittedEnv, checkExecution, keptHostSetup, runGitEnv, setupOf } from './integrate.mjs';
import { ownSetup } from './lfs-setup.mjs';
import { MANIFEST_NAMES, sharedWorkflowFile } from './names.mjs';
import { releasePath } from './project.mjs';
import { git, markTempOwner, readJson, run } from './util.mjs';

export const LIMIT = 5;
const MAX_SECONDS = 600;
const SAFE = /^[A-Za-z0-9_./=:@+,-]+$/;
const testFile = (t) => /^test\/[A-Za-z0-9_./-]+$/.test(t) && !t.includes('..');
const NOT_ALLOWED = 'not an allowed command: acceptance runs only `node --test <one test/ file>` or the release singleTest command for one test file, never the whole suite (DH-1348)';

// A criterion's command (its first backticked text that is an allowed command) as an argument list, or, when none is,
// the reason its first backticked text with a space does not run (DH-1465: quoted output before the command).
export function parseCommand(text, singleTest) {
  const spans = (String(text ?? '').match(/`[^`]*`/g) ?? []).map((t) => t.slice(1, -1).trim()).filter((t) => t.includes(' '));
  if (!spans.length) return { command: null, reason: 'the criterion names no command' };
  const parsed = spans.map((command) => parseSpan(command, singleTest));
  return parsed.find((p) => p.argv) ?? parsed[0];
}

function parseSpan(command, singleTest) {
  const tokens = command.split(/\s+/);
  if (!tokens.every((t) => SAFE.test(t))) return { command, reason: 'the command has a shell character' };
  if (tokens.length === 3 && tokens[0] === 'node' && tokens[1] === '--test') {
    return testFile(tokens[2]) ? { command, argv: tokens } : { command, reason: 'the file must be one relative test/ path with no .., flag or shell character' };
  }
  if (singleTest && tokens.length === singleTest.length && singleTest.every((x, i) => (x === '{test}' ? testFile(tokens[i]) : x === tokens[i]))) return { command, argv: tokens };
  return { command, reason: NOT_ALLOWED };
}

// DH-1716: the named test files with a bare name (no `/`) replaced by the one path `integrated` tracks with that exact last
// segment; a bare name with no, several or no readable match goes to `unresolved` and out of `files`. A path with a folder
// `integrated` does not track goes to `unresolved` too, and is kept as written when the commit cannot be read (DH-2213).
// Files stay once each.
export function resolveTestFiles(project, names, integrated) {
  let paths; // read once, on the first name; null when the commit is missing or the listing fails
  const tracked = () => {
    if (paths !== undefined) return paths;
    const found = /^[0-9a-f]{40,64}$/.test(integrated ?? '') && git(project, 'cat-file', '-e', `${integrated}^{commit}`).ok;
    const r = found ? git(project, 'ls-tree', '-r', '--name-only', '-z', integrated) : null;
    return (paths = r?.ok ? r.stdout.split('\0').filter(Boolean) : null);
  };
  const files = [];
  const unresolved = [];
  const add = (file) => { if (!files.includes(file)) files.push(file); };
  for (const name of names) {
    if (unresolved.some((u) => u.name === name)) continue;
    const all = tracked();
    if (name.includes('/')) {
      if (!all || all.includes(name)) add(name);
      else unresolved.push({ name, reason: 'no tracked file at this path', matches: [] });
      continue;
    }
    const matches = all ? all.filter((p) => p.split('/').at(-1) === name).sort() : [];
    if (!all) unresolved.push({ name, reason: 'the integrated commit is not in the local repository', matches: [] });
    else if (matches.length === 1) add(matches[0]);
    else unresolved.push({ name, reason: matches.length ? 'several tracked files have this name' : 'no tracked file has this name', matches });
  }
  return { files, unresolved };
}

const tail = (text) => {
  const bytes = Buffer.from(String(text ?? '').trimEnd().split('\n').slice(-20).join('\n'));
  return bytes.subarray(Math.max(0, bytes.length - 2000)).toString('utf8');
};

// The default runner: the bounded supervisor that ends the process tree at the limit.
const keptRunner = (project) => ({ argv, cwd, candidate, run: id, execution, env }) => {
  const r = keptHostSetup(project, id, { command: argv, cwd, candidate, execution, env });
  let output = '';
  try { output = fs.readFileSync(path.join(project, r.output), 'utf8'); } catch { /* no log: an empty tail */ }
  return { exitCode: r.exitCode, timedOut: r.timedOut, output };
};

// Why the release's check setup, which the packet run does not run, keeps the commands from running; null when it does not.
// DH-2912: a setup that only fills the listed Git LFS files matters only while the commit's list, else the release's, names one.
function setupReason(project, release, integrated) {
  try {
    const setup = release ? setupOf(project, release) : null;
    if (setup === null) return null;
    if (!ownSetup(setup)) {
      const committed = MANIFEST_NAMES.map((name) => git(project, 'show', `${integrated}:${name}`)).find((r) => r.ok);
      const needs = (committed && JSON.parse(committed.stdout).lfs?.needs) ?? readJson(sharedWorkflowFile(releasePath(project, release), 'lfs.json')).needs;
      return needs.length ? 'lfs.needs names Git LFS files for the checks, which the packet run does not fill' : null;
    }
  } catch { /* an unreadable setup or list: not run, as with a setup */ }
  return 'the release configures a check setup, which the packet run does not run';
}

// One entry per criterion. Allowed commands run one at a time, at most LIMIT, in a detached throwaway worktree at
// `integrated` that is removed afterwards, also after an error.
export function packetResults(project, { criteria, release, integrated, singleTest, runner }) {
  const list = Array.isArray(criteria) ? criteria.map((c) => c?.text ?? '') : String(criteria ?? '').split('\n').filter((t) => t.trim());
  let allowed = 0;
  const entries = list.map((text, i) => {
    const parsed = parseCommand(text, singleTest);
    const entry = { criterion: i + 1, command: parsed.command, status: 'not run', exitCode: null, timedOut: false, output: '' };
    if (!parsed.argv) return { ...entry, reason: parsed.reason };
    return ++allowed > LIMIT ? { ...entry, reason: `over the limit of ${LIMIT}` } : { ...entry, argv: parsed.argv };
  });
  const due = entries.filter((e) => e.argv);
  const skip = (reason) => due.forEach((e) => { e.reason = reason; });
  // The command runs as a top-level test run, not as a child of a test runner this process may be under, and without
  // the coordinator's provider routing and keys, as the test suite runs (DH-1811).
  const base = { ...process.env };
  for (const k of ['NODE_TEST_CONTEXT', ...CLAUDE_STRIPPED, 'OPENAI_API_KEY', 'GEMINI_API_KEY']) delete base[k];
  let env = base, setup = null;
  if (due.length) {
    try {
      if (release) env = runGitEnv(project, release, base);
      setup = setupReason(project, release, integrated);
    } catch (e) { setup = e.message; }
  }
  if (!due.length) { /* nothing to run */ } else if (setup) skip(setup);
  else if (!/^[0-9a-f]{40,64}$/.test(integrated ?? '') || !git(project, 'cat-file', '-e', `${integrated}^{commit}`).ok) skip(`the integrated commit ${integrated ?? '(none)'} is not in the local repository`);
  else {
    let folder = null;
    try {
      folder = markTempOwner(fs.mkdtempSync(path.join(os.tmpdir(), 'hb-acceptance-')));
      const wt = path.join(folder, 'wt');
      const added = run('git', ['worktree', 'add', '-q', '--detach', wt, integrated], { cwd: project, allowFail: true, env });
      if (!added.ok) skip(`cannot make a worktree at ${integrated}: ${added.stderr.trim()}`);
      else {
        let execution = null;
        try { execution = release ? checkExecution(project, release) : null; } catch { /* no release limit: the cap */ }
        execution = { ...execution, limitSeconds: Math.min(execution?.limitSeconds ?? MAX_SECONDS, MAX_SECONDS) };
        const call = runner ?? keptRunner(project);
        const id = `acceptance-${integrated.slice(0, 12)}`;
        // DH-2206: the commands share one short slot and run as admitted, so the test command inside them waits only for
        // other short checks, never behind whole suites; an already admitted parent's slot covers them (no second slot).
        const slot = base[ADMITTED_ENV] || base[CUSTODY_ENV] ? null : acquireHeavyCheckSync({ project, run: id, short: true, kind: 'acceptance' });
        try {
          const admitted = slot ? { ...env, ...admittedEnv(slot) } : env;
          for (const e of due) {
            try {
              const r = call({ argv: e.argv, cwd: wt, candidate: integrated, run: id, execution, limitSeconds: execution.limitSeconds, env: admitted });
              Object.assign(e, { status: r.exitCode === 0 && !r.timedOut ? 'pass' : 'fail', exitCode: r.exitCode ?? null, timedOut: r.timedOut === true, output: tail(r.output) });
            } catch (error) {
              e.reason = `the command could not run: ${error.message}`;
            }
          }
        } finally {
          slot?.releaseSync();
        }
      }
    } catch (error) {
      due.filter((e) => e.status === 'not run' && !e.reason).forEach((e) => { e.reason = `the packet run failed: ${error.message}`; });
    } finally {
      if (folder) {
        if (fs.existsSync(path.join(folder, 'wt'))) git(project, 'worktree', 'remove', '--force', path.join(folder, 'wt'));
        fs.rmSync(folder, { recursive: true, force: true });
      }
    }
  }
  return entries.map(({ argv, ...e }) => e);
}
