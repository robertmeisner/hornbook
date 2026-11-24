// npm test for this repository: node --test on the test files, with the cap for the test runs going at once (DH-155). The test
// process gets an isolated home, XDG and hb folders and an empty global Git config (DH-156), so no test reads the person's.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collectLeaks } from './process-leaks.mjs';
import { testRoot } from './test-root.mjs';
import { storeDir } from '../src/util.mjs';

export { testRoot };
// Every test may run for TEST_TIMEOUT_MS (DH-169): one that does not settle fails, and its file's other tests still run.
const TEST_TIMEOUT_MS = 1800000;

// The line the gate reads from this run's output; test/running-suites.test.mjs and the gate read it too.
const RECORD = '# hb-test-concurrency ';

// null: no cap, Node's default. Otherwise the cores shared out among the test runs going, and never below 2.
export function testConcurrency({ cores, active }) {
  return active <= 1 ? null : Math.max(2, Math.floor(cores / active));
}

const PATTERN = 'test/**/*.test.mjs';

// The quick scans of the source text. The whole suite runs them first and stops when one fails, so a mistake a scan
// finds in a second does not fail the run at its end, many minutes later (DH-409). Node sorts the files it is given, so
// an order within one run is not possible: they run once before the suite, and again inside it, which costs about a second.
export const SCANS = ['hornbook-task-no-push', 'implement-fix-prompts', 'windows-hidden', 'workflows-doc'].map((name) => `test/${name}.test.mjs`);

// Every run gets the limit right after --test; several runs add the cap, then any reporters, before the files: the named ones, or the pattern.
export function suiteArgs({ cores, active, timeoutMs = TEST_TIMEOUT_MS, files = [PATTERN], reporters = [] }) {
  const cap = testConcurrency({ cores, active });
  return ['--test', `--test-timeout=${timeoutMs}`, ...(cap === null ? [] : [`--test-concurrency=${cap}`]), ...reporters, ...files];
}

// The quick tier (DH-824): the four scans, measured fast files and explicit task-required coverage below, so a groom or an
// implement check runs it instead of the whole suite. `npm run test:quick` runs exactly these files; the whole suite still
// runs at landing, and at verify and the final gate unless the afterFix tier (npm run test:changed) stands in for it.
// test/check-tier-quick.test.mjs checks that each entry exists.
// Original entries measured under 5 seconds solo on 2026-11-14 (a 10-second cut ran too long at 127-193 s on a busy machine).
// Task-required additions are noted inline and their actual duration is recorded with that task's checks.
const QUICK_NAMES = [
  'adjudicate-deferred', 'adjudicate-task-file-citation', 'agent-guide-commands', 'archon-gitconfig-detach',
  'archon-gitconfig-stale', 'archon-gitconfig', 'archon-projects', 'backlog-additive', 'backlog-authority-claimed',
  'backlog-branch-defaults', 'backlog-candidate-recheck', 'backlog-decisions', 'backlog-delegation-guard', 'backlog-documents',
  'backlog-exhausted-batch', 'backlog-fetch-window', 'backlog-goal-fit', 'backlog-guard-checkout', 'backlog-guard',
  'backlog-history-upgrade', 'backlog-improvement', 'backlog-manifest', 'backlog-newer-receipt', 'backlog-next-order',
  'backlog-optimisation-race', 'backlog-optimisation-release', 'backlog-optimisation', 'backlog-path-ownership',
  'backlog-priority', 'backlog-readjudicate', 'backlog-ready', 'backlog-record-example', 'backlog-split-parent', 'backlog', 'check-tier-quick',
  // DH-846 requires the CI workflow text test in quick; it reads two files with fs and ran in about 0.1 s solo on 2026-11-17.
  'ci-workflow',
  'cli-help', 'continuation', 'costs', 'deliver-build-lock', 'dh-161-coordinator-playbook', 'dh-17-git-start-retry', 'dh-227-guide-discovery',
  // DH-829's DoD requires its new regression and the changed apply expectations in quick.
  'dh-31-apply', 'dh-829-untracked-release-files',
  // DH-1007's usage-line test starts three hb processes in empty folders and ran in 0.4 s solo on 2026-11-19.
  'dh-849-cli-usage',
  'dh-256-hb-on-path', 'dh-358-status-failure-not-clean', 'dh-432-ui-update', 'dh-624-policy-documentation',
  'dh-627-tracked-codex-hook', 'dh-655-cache-weight', 'dh-712-validation-cause', 'dh-74-backlog-skill',
  'dh-783-init-local-remote', 'diff', 'doctor-tool-state', 'effort-hint', 'failed-check-report', 'groom-budget',
  // DH-1053's pack test runs the shipped script in a fixture folder and reads the groom source; it ran in 0.1 s solo on 2026-11-22.
  'groom-context-pack', 'groom-split-state',
  // DH-1032's effort test builds two small release fixtures and starts one supervisor; it ran in 5.7 s through the runner on 2026-11-22.
  'dh-1032-task-effort',
  // DH-1048's .gitignore regression spawns one git check-ignore per audited path and ran in 0.2 s solo on 2026-11-21.
  'dh-1048-gitignore-keys',
  'hb-archon', 'hb-coordinator', 'host-release', 'implement-config', 'integrate-fixture-publication', 'integrate', 'isolation',
  'jev-build', 'jev-evidence', 'model-set-sonnet', 'npm-test-script', 'outdated', 'plugin-prefix', 'policy-planted-instructions',
  'process-leaks-start-time', 'process-leaks', 'pump-confirm', 'pump', 'readme-start', 'review-contract', 'review-range',
  'run-builder', 'run-release', 'run-reused-skills', 'run-task-prefix', 'running-suites', 'runs-cache-share', 'runs-report',
  // DH-879's shipped-text regression reads six source files with fs and ran in 146 ms solo on 2026-11-17.
  'sessions', 'shipped-text',
  'situation-skills', 'skill-text', 'snapshot', 'split-drafts-reach-steps',
  // DH-906's stall-dump test ran in 2.4 to 2.7 s wall (2.1 s in node --test) through npm test, solo, on 2026-11-17.
  'stall-dump', 'suggestions-split',
  // DH-997's reporter test feeds the reporter a hand-made event list and calls two functions of this file: no process, no wait; it ran in 0.2 s in node --test solo on 2026-11-19.
  'suite-agent-guard', 'suite-files', 'test-concurrency', 'test-durations-reporter', 'test-proof', 'test-timeout', 'tools-announce',
  // DH-1012's ui-page test uses fake children, injected health and readiness answers and local remotes; it ran in 1.1 s solo on 2026-11-19.
  'ui-page', 'validate',
  'wordmerge', 'workflow-routing',
];
export const QUICK = [...SCANS, ...QUICK_NAMES.map((name) => `test/${name}.test.mjs`)];

// With HB_TEST_RESULTS set, the run also writes the per-file results list to that file through test/test-results-reporter.mjs,
// given as the reporter's destination so no test process needs the variable. Given a destination, it also writes the durations of the
// slow tests there through test/test-durations-reporter.mjs (DH-997). A reporter given explicitly replaces Node's default one, and
// reporters on NODE_OPTIONS (the gate's file-times) add to ours, so spec is added only when NODE_OPTIONS names none.
// A copy of this runner without a reporter file beside it (a probe project) runs without that file, and never fails for it.
export function resultsReporters(env, durations = null) {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const own = [];
  for (const [name, destination] of [['test-results-reporter.mjs', env.HB_TEST_RESULTS && path.resolve(env.HB_TEST_RESULTS)], ['test-durations-reporter.mjs', durations]]) {
    const file = path.join(dir, name);
    if (destination && fs.existsSync(file)) own.push('--test-reporter=' + pathToFileURL(file).href, '--test-reporter-destination=' + destination);
  }
  if (!own.length) return [];
  return /--test-reporter\b/.test(env.NODE_OPTIONS ?? '') ? own : ['--test-reporter=spec', '--test-reporter-destination=stdout', ...own];
}

// Where this run writes the durations of its slow tests (DH-997), or null: beside the HB_TEST_RESULTS file when it is set (the gate
// gives each check its own results file, and so does `hb lane check`, so each gets its own), else a whole-suite run (no arguments;
// only the hornbook-integrate host checks set no HB_TEST_RESULTS) takes test-durations/<UTC time>-<pid>.json under the test root,
// and a named, quick or changed run takes none.
// The suite never deletes these files, as with the stall dumps.
export function durationsFile({ env, args, root, now, pid }) {
  if (env.HB_TEST_RESULTS) return path.resolve(env.HB_TEST_RESULTS).replace(/\.json$/, '') + '-durations.json';
  return args.length ? null : path.join(root, 'test-durations', `${new Date(now).toISOString().replace(/[-:.]/g, '')}-${pid}.json`);
}

const FORM = 'npm test -- test/<file>.test.mjs';
const QUICK_OPTION = '--quick';
const CHANGED_OPTION = '--changed';
const TIERS = { [QUICK_OPTION]: 'the quick tier', [CHANGED_OPTION]: 'the quick tier and the changed test files' };

// The test files the whole suite runs (PATTERN, none in a hidden folder or with a hidden name) that changed between base and HEAD,
// for npm run test:changed (DH-931). null, which runs the whole suite, when base is not a commit or git cannot list the change.
// The base is the gate's HB_FULL_PASS_HEAD (the head of a proven whole-suite pass of the run), else its HB_CHANGED_BASE (the claim
// baseline the gate checked against the host's launch record, DH-969): a base is never the run's start, which a resumed build is past.
// Not every .test.mjs file: this repository keeps some outside test/ that the whole suite never runs.
export function changedTests(base, cwd = process.cwd()) {
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (!base || git('rev-parse', '--verify', '--quiet', `${base}^{commit}`).status !== 0) return null;
  const diff = git('diff', '--name-only', '-z', '--diff-filter=ACMR', base, 'HEAD', '--');
  if (diff.status !== 0) return null;
  return diff.stdout.split('\0').filter((f) => f.startsWith('test/') && f.endsWith('.test.mjs') && !f.split('/').some((x) => x.startsWith('.')) && fs.statSync(path.join(cwd, f), { throwIfNoEntry: false })?.isFile());
}

// The most test files a model step may name in one run: naming every file one by one is the whole suite again.
export const MAX_NAMED = 12;
export const REFUSAL = `npm test did not run: this is a model step of a workflow run. The workflow gate runs the project's checks once after your step, in a shared check slot, and names each failing test to you: with the project's afterFix tier (npm run test:changed) the quick tier and the test files changed since the claim baseline, else the whole suite, which landing runs again on the integrated result.\nRun only the test files of your change, at most ${MAX_NAMED} in one run, for example: ${FORM}`;

// Why these arguments are not a named run, or null when they are one (DH-364). A named run is existing test files only:
// an option, a pattern, a folder or another file could start the whole suite again, so none of them reaches node --test.
export function argumentProblem(args) {
  const tier = Object.keys(TIERS).find((o) => args.includes(o));
  if (tier && args.length > 1) return `npm test did not run: ${tier} runs ${TIERS[tier]} alone and takes no other argument. Name test files like this: ${FORM}`;
  if (tier) return null;
  const option = args.find((a) => a.startsWith('-'));
  if (option !== undefined) return `npm test takes test files only: ${option} is an option, and none is passed on. Name test files like this: ${FORM}`;
  // An extended glob can sit in a folder part too, so a path holding any of these characters anywhere is refused.
  const pattern = (f) => /[*?[\]{}()]/.test(f);
  const bad = args.filter((f) => pattern(f) || !f.endsWith('.test.mjs') || !fs.statSync(f, { throwIfNoEntry: false })?.isFile());
  const why = bad.some(pattern) ? ' A path holding * ? [ ] { } ( or ), also in a folder name such as "Program Files (x86)", is taken for a pattern: name the file by a path without them, relative to the repository.' : '';
  return bad.length ? `npm test did not run: ${bad.join(', ')}: each argument must be an existing file whose name ends in .test.mjs, not a pattern, a folder or another file.${why} Name test files like this: ${FORM}` : null;
}

// A model step of a workflow run does not run the whole suite itself: its prompt says so, and the workflow's gate runs
// the suite once after the step, in a shared full-check slot (DH-700). Such a run is recognised narrowly: Claude Code's and
// Archon's node markers, and no gate or host-check supervisor among the ancestor commands, in any working folder (a step
// may check out its own copy elsewhere, DH-902). A gate, hb, a person and CI run as before; HB_ALLOW_FULL_SUITE=1 runs it
// anyway, and a run that names up to MAX_NAMED test files is not the whole suite (DH-364). A wrapper a test starts inside
// the suite carries HB_TEST_IN_SUITE (set by isolatedEnv) and runs: neither its folder nor its ancestors tell it apart.
export function agentOwnRun({ env, ancestors, files = [] }) {
  if (files.length > 0 && files.length <= MAX_NAMED) return false;
  if (!env.CLAUDECODE || !env.ARCHON_NODE_EXECUTION || env.HB_ALLOW_FULL_SUITE || env.HB_TEST_IN_SUITE) return false;
  return ancestors !== null && !ancestors.some((c) => /gate\.mjs|heavy-check-run\.mjs/.test(c));
}

// The commands of this process's ancestors, nearest first. null when they cannot all be read, and then nothing is refused.
// shortcut: reads /proc, so only Linux can refuse; give other systems their own reader when workflow steps run there.
export function ancestorCommands(start = process.ppid, max = 32) {
  const out = [];
  let pid = start;
  try {
    for (let i = 0; pid > 1; i++) {
      if (i === max) return null;
      out.push(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim());
      pid = Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ')[1]);
      if (!Number.isInteger(pid)) return null;
    }
  } catch { return null; }
  // A chain that stops at pid 0 has an ancestor this process cannot see (another PID namespace): unknown, not complete.
  return pid === 0 ? null : out;
}

// Where the test processes write their stall dumps (DH-906): HB_TEST_STALL_DIR when set, else stall-dumps beside HB_TEST_RESULTS,
// which the gate places in the run's artifacts, else nothing and each test process takes stall-dumps under the test root.
// No import of test/stall-dump.mjs: the copies of this file that tests run have only test-root.mjs and process-leaks.mjs beside them.
export function stallDumpDir(env) {
  if (env.HB_TEST_STALL_DIR) return path.resolve(env.HB_TEST_STALL_DIR);
  return env.HB_TEST_RESULTS ? path.join(path.dirname(path.resolve(env.HB_TEST_RESULTS)), 'stall-dumps') : undefined;
}

// A suite killed by a signal, or one that cannot start, fails the run.
export const exitCodeOf = (result) => (result.error || result.status === null ? 1 : result.status);

// An entry is an empty file named by the pid of the process it stands for, and counts while that process exists.
// shortcut: a reused pid keeps a dead entry counted until the pid is free; that lowers a cap and never raises it.
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

// Writes the entry for process pid under dir, which it creates; throws when it cannot.
export function registerSuite(dir, pid) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, String(pid));
  fs.writeFileSync(file, '');
  return file;
}

// The live entries in dir: a dead one is deleted and not counted, and a folder that cannot be deleted is not counted either.
// 0 when dir does not exist; any other failure to list it throws.
export function runningSuites(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return 0; throw e; }
  let live = 0;
  for (const name of names) {
    const pid = Number(name);
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) live++;
    else try { fs.rmSync(path.join(dir, name), { force: true }); } catch {}
  }
  return live;
}

// Removes one entry. A failure is ignored: a leftover entry stops counting when its process ends.
export function removeSuite(file) {
  try { fs.rmSync(file, { force: true }); } catch {}
}

const IDENTITY = { GIT_AUTHOR_NAME: 'hb tests', GIT_AUTHOR_EMAIL: 'tests@example.invalid', GIT_COMMITTER_NAME: 'hb tests', GIT_COMMITTER_EMAIL: 'tests@example.invalid' };

// The environment of a test process: its own home, XDG and hb folders and an empty global Git config, all under dir.
// HB_TEST_REAL_HOME is the account's profile: os.homedir() follows an overridden HOME, the account's home does not.
export function isolatedEnv(env, dir) {
  const home = path.join(dir, 'iso-home');
  const xdg = path.join(dir, 'iso-xdg');
  const hbHome = path.join(dir, 'iso-hb-home');
  const gitConfig = path.join(dir, 'iso-gitconfig');
  for (const d of [home, xdg, hbHome]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(gitConfig, '');
  return {
    ...env,
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: xdg, HB_HOME: hbHome, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1',
    // The runner gives no global identity, so commits a test makes take this one, not the person's (the tests that need a name set it).
    ...IDENTITY,
    // No test may start the background release check; a test of it clears this in its own process (DH-177).
    HB_NO_UPDATE_CHECK: '1',
    // A workflow gate holds this mark from its own hb and a plain shell does not, so tests that compare hb's stderr passed in one and failed in the other (DH-913).
    // Every test process gets it; test/hornbook-names.test.mjs and test/hornbook-state-folder.test.mjs remove it from their own env to see the old-names notice.
    HB_OLD_NAMES_NOTICED: '1',
    // A launch, a preflight or a check prints a still-working line after ten seconds; at load 30 to 60 a fixture command can pass that,
    // and a test that compares hb's stderr would gain a line. A day is a value no test reaches; the test of the line sets its own (DH-995).
    HB_STILL_WORKING_MS: '86400000',
    HB_TEST_TMP: path.dirname(dir), HB_TEST_REAL_HOME: env.HB_TEST_REAL_HOME || realHome(),
    // Marks a test process, so a wrapper a test starts is not taken for a model step's own run (agentOwnRun).
    HB_TEST_IN_SUITE: '1',
    HB_TEST_SOURCE_STORE: env.HB_TEST_SOURCE_STORE ?? storeDir(env),
  };
}

function realHome() {
  try { return os.userInfo().homedir; } catch { return os.homedir(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // npm test -- test/<file>.test.mjs runs only the files it names (DH-364); with no argument it runs the whole suite.
  const args = process.argv.slice(2);
  const quick = args[0] === QUICK_OPTION;
  // --changed: the quick tier plus the changed test files in one run, or the whole suite (no files) when no base is usable.
  const base = process.env.HB_FULL_PASS_HEAD || process.env.HB_CHANGED_BASE;
  const changed = args.length === 1 && args[0] === CHANGED_OPTION ? changedTests(base) : undefined;
  if (changed !== undefined) console.log(changed ? `${CHANGED_OPTION}: the quick tier and ${changed.length} test file(s) changed since ${base}` : `${CHANGED_OPTION}: HB_FULL_PASS_HEAD and HB_CHANGED_BASE are unset, not a commit or have no readable diff, so the whole suite runs`);
  const files = quick ? QUICK : changed === undefined ? args : changed ? [...new Set([...QUICK, ...changed])] : [];
  const problem = argumentProblem(args);
  if (problem || agentOwnRun({ env: process.env, ancestors: ancestorCommands(), files })) {
    console.error(problem ?? REFUSAL);
    process.exit(2);
  }
  const cores = os.availableParallelism();
  const dir = path.join(testRoot(process.env, os.homedir()), 'running-suites');
  // This run's entry: its own reservation until the test process is started, then that process's entry.
  let held = null;
  let active = 1;
  try {
    held = registerSuite(dir, process.pid);
    active = runningSuites(dir);
  } catch (e) {
    console.error(`cannot count the test runs in ${dir}: ${e.message}`);
  }
  console.log(`${RECORD}${JSON.stringify({ value: testConcurrency({ cores, active }), runningSuites: active, cores })}`);
  // The test process runs in an isolated environment of its own, in a folder removed when it ends.
  const root = testRoot(process.env, os.homedir());
  fs.mkdirSync(root, { recursive: true });
  const runDir = fs.mkdtempSync(path.join(root, 'run-'));
  const registry = path.join(runDir, 'processes');
  fs.mkdirSync(registry);
  const env = isolatedEnv(process.env, runDir);
  // The results and durations files are the reporters' destinations; the tests, and the nested runs they start, must not write them too.
  const durations = durationsFile({ env, args, root, now: new Date(), pid: process.pid });
  const reporters = resultsReporters(env, durations);
  const stallDir = stallDumpDir(env);
  if (stallDir) env.HB_TEST_STALL_DIR = stallDir;
  delete env.HB_TEST_RESULTS;
  env.HB_TEST_PROCESS_REGISTRY = registry;
  delete env.HB_TEST_PROCESS_OWNER;
  const preload = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'process-leaks.mjs')).href;
  env.NODE_OPTIONS = [env.NODE_OPTIONS, '--import=' + preload].filter(Boolean).join(' ');
  // The whole suite runs its quick scans first, and prints them only when one fails: the run then stops there (DH-409).
  const scans = files.length ? [] : SCANS.filter((f) => fs.existsSync(f));
  let result = scans.length ? spawnSync(process.execPath, suiteArgs({ cores, active, files: scans }), { encoding: 'utf8', env, windowsHide: true }) : null;
  if (result && exitCodeOf(result) !== 0) {
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    console.error(`npm test stopped: a quick scan of the source failed (${scans.join(', ')}), and the other tests did not run.`);
  } else {
    // Node opens a reporter's destination without making its folder; a copy of this runner without the reporter file makes none.
    if (durations && reporters.includes('--test-reporter-destination=' + durations)) fs.mkdirSync(path.dirname(durations), { recursive: true });
    const child = spawn(process.execPath, suiteArgs({ cores, active, files: files.length ? files : [PATTERN], reporters }), { stdio: 'inherit', env, windowsHide: true });
    if (held && child.pid !== undefined) {
      try {
        const entry = registerSuite(dir, child.pid);
        removeSuite(held);
        held = entry;
      } catch (e) {
        console.error(`cannot register the test process in ${dir}: ${e.message}`);
      }
    }
    // The first event settles the run; a start error arrives as 'error' and may be followed by 'exit'.
    result = await new Promise((resolve) => {
      child.once('error', (error) => resolve({ error }));
      child.once('exit', (status) => resolve({ status }));
    });
  }
  if (held) removeSuite(held);
  const leaks = await collectLeaks(registry);
  for (const leak of leaks) console.error('leaked Node process from ' + leak.owner + ' (pid ' + leak.pid + (leak.stopped ? ', stopped)' : ', could not stop safely)'));
  // A folder that stays locked is named, and does not fail a run that passed (removeSuite does the same for an entry).
  try { fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 10 }); } catch (e) { console.error(`cannot remove ${runDir}: ${e.message}`); }
  process.exitCode = leaks.length ? 1 : exitCodeOf(result);
}
