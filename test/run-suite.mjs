// npm test for this repository: node --test on the test files, with the cap for the test runs going at once (DH-155). The test
// process gets an isolated home, XDG and hb folders and a global Git config with only maintenance and gc off (DH-156, DH-2395), so no test reads the person's, and
// the launching shell's hb, Claude and provider settings do not reach it (DH-1183), so a build's checks depend on the code.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { changedNames, usesNames } from './changed-names.mjs';
import { collectLeaks } from './process-leaks.mjs';
import { diskRoot, fixturesFolder, prepareTestRoot, STAND_INS, standInKey, testRoot } from './test-root.mjs';
import { storeDir } from '../src/util.mjs';

export { testRoot };
// Every test may run for TEST_TIMEOUT_MS (DH-169): one that does not settle fails, and its file's other tests still run.
const TEST_TIMEOUT_MS = 1800000;

// The line the gate reads from this run's output; test/running-suites.test.mjs and the gate read it too.
const RECORD = '# hb-test-concurrency ';

// null: no cap, Node's default. With a heavy-check limit (DH-1241) every run gets the fixed share floor(cores / limit), never
// below 2, because admission keeps at most that many suites on the machine; limit 0 disables admission and the cap.
// Without a limit (a copy of this runner that has no admission module beside it) the cores are shared out among the
// test runs going, and never below 2. `workers` is the raw HB_HEAVY_WORKERS of an admitted check (DH-1644): a positive
// integer is the number of test files at once (DH-1990); any other value is ignored.
export function testConcurrency({ cores, active, limit, workers }) {
  const share = limit !== undefined ? limit : active > 1 ? active : 0;
  const cap = share > 0 ? Math.max(2, Math.floor(cores / share)) : null;
  const budget = /^\d+$/.test(String(workers ?? '').trim()) ? Number(String(workers).trim()) : 0;
  return budget > 0 ? budget : cap;
}

const PATTERN = 'test/**/*.test.mjs';

// The quick scans of the source text. The whole suite runs them first and stops when one fails, so a mistake a scan
// finds in a second does not fail the run at its end, many minutes later (DH-409). Node sorts the files it is given, so
// an order within one run is not possible: they run once before the suite, and again inside it, which costs about a second.
export const SCANS = ['hornbook-task-no-push', 'implement-fix-prompts', 'windows-hidden', 'workflows-doc'].map((name) => `test/${name}.test.mjs`);

// Every run gets the limit right after --test; several runs add the cap, then any reporters, before the files: the named ones, or the pattern.
export function suiteArgs({ cores, active, limit, workers, timeoutMs = TEST_TIMEOUT_MS, files = [PATTERN], reporters = [] }) {
  const cap = testConcurrency({ cores, active, limit, workers });
  return ['--test', `--test-timeout=${timeoutMs}`, ...(cap === null ? [] : [`--test-concurrency=${cap}`]), ...reporters, ...files];
}

// The quick tier (DH-824): the four scans, measured fast files and explicit task-required coverage below, so a groom or an
// implement check runs it instead of the whole suite. `npm run test:quick` runs exactly these files; the whole suite still
// runs at landing, and at verify and the final gate unless the afterFix tier (npm run test:changed) stands in for it.
// test/check-tier-quick.test.mjs checks that each entry exists.
// Original entries measured under 5 seconds solo on 2026-11-14 (a 10-second cut ran too long at 127-193 s on a busy machine).
// Task-required additions are noted inline and their actual duration is recorded with that task's checks.
// DH-1530 took out every entry no task requires here that ran over 10 s alone (median of three, load 20-40, 2026-12-04);
// they still run in the whole suite, and in the afterFix tier when changed.
const QUICK_NAMES = [
  'adjudicate-task-file-citation', 'agent-guide-commands', 'archon-gitconfig-detach',
  'archon-gitconfig-stale', 'archon-gitconfig', 'backlog-additive', 'backlog-authority-claimed',
  'backlog-candidate-recheck', 'changed-guide-quick',
  'backlog-fetch-window', 'backlog-guard-checkout', 'backlog-guard',
  'backlog-history-upgrade', 'backlog-improvement', 'backlog-manifest', 'backlog-newer-receipt', 'backlog-next-order',
  'backlog-optimisation-race',
  // DH-2175, a send-back DH-2170 found (DH-2028): 4,152 ms in node --test solo at load 4, 3,861 ms at load 16.9, on 2026-12-15.
  'backlog-overlap',
  'backlog-priority', 'backlog-ready', 'backlog-record-example', 'backlog-split-parent', 'backlog',
  // DH-2175's selection checks make one small offline repository; 101 ms in node --test solo at load 1.7 on 2026-12-15.
  'changed-tier-send-backs',
  // DH-846 requires the CI workflow text test in quick; it reads two files with fs and ran in about 0.1 s solo on 2026-11-17.
  'ci-workflow',
  'continuation', 'costs',
  // DH-1223's pricing test is pure functions and ran in 0.1 s solo on 2026-11-30.
  'deepseek-pricing', 'deliver-build-lock', 'dh-161-coordinator-playbook', 'dh-17-git-start-retry', 'dh-227-guide-discovery',
  // DH-829's DoD requires its new regression and the changed apply expectations in quick.
  'dh-31-apply', 'dh-829-untracked-release-files',
  // DH-1007's usage-line test starts three hb processes in empty folders and ran in 0.4 s solo on 2026-11-19.
  'dh-849-cli-usage',
  // DH-2175, a send-back DH-2170 found (DH-2126): 46 ms in node --test solo at load 4, 99 ms at load 13.7, on 2026-12-15.
  'dh-1432-central-files',
  // DH-1626's Claude Code executable check starts only stand-in scripts and ran in 0.3 s solo on 2026-12-08.
  'dh-1626-claude-bin-path',
  'dh-256-hb-on-path', 'dh-358-status-failure-not-clean', 'dh-432-ui-update', 'dh-624-policy-documentation',
  'dh-627-tracked-codex-hook', 'dh-655-cache-weight', 'dh-712-validation-cause', 'dh-74-backlog-skill',
  // DH-1819: a node-policy size limit that broke lane 10 (DH-1807); it ran in 0.8 s wall solo at load 2, and 1623 ms solo at load 25 (DH-1850), on 2026-12-10.
  'dh-776-node-policy',
  'dh-783-init-local-remote', 'diff', 'doctor-tool-state', 'effort-hint', 'failed-check-report', 'fast-lane-auto',
  // DH-1810's leak-owner test runs the gate four times in one small fixture repo; it ran in 1.6 s wall (1.2 s in node --test) solo at load 2.5 on 2026-12-10.
  'gate-leak-owner', 'groom-budget',
  // DH-2304: the snapshot test runs the gate twice in a small fixture repo, the holders test waits on in-process timers; 1.2 s each solo at load 27 on 2026-12-17.
  'gate-machine-snapshot', 'heavy-holders',
  // DH-1053's pack test runs the shipped script in a fixture folder and reads the groom source; it ran in 0.1 s solo on 2026-11-22.
  'groom-context-pack', 'groom-split-state',
  // DH-1850: the link and guide page-size rules over the README and docs/; it ran in 585 ms solo at load 25 on 2026-12-10.
  'guide-links',
  // DH-1976: the guide index rule over docs/guide/; it ran in 0.2 s solo on 2026-12-12.
  'guide-index',
  // DH-1032's effort test builds two small release fixtures and starts one supervisor; it ran in 5.7 s through the runner on 2026-11-22.
  'dh-1032-task-effort',
  // DH-1048's .gitignore regression spawns one git check-ignore per audited path and ran in 0.2 s solo on 2026-11-21.
  'dh-1048-gitignore-keys',
  // The hb-handover skill against hb's own note rules, usage texts and guide pages; it ran in 0.2 s solo on 2026-12-22.
  'handover-skill',
  'hb-archon', 'hb-coordinator', 'host-release', 'implement-config', 'integrate-fixture-publication', 'integrate', 'isolation',
  'jev-build', 'jev-evidence',
  // DH-1164's usage fixtures call the metrics reader in-process and start two hb processes; the file ran in 0.4 s solo on 2026-11-29.
  // DH-2305's machine-load fixtures call the metrics reader in-process and start no process; 0.8 s in node --test solo at load 21 on 2026-12-17.
  'metrics-machine-load',
  'metrics-costs', 'metrics-reliability',
  // DH-2325's restart-carry loops run in-process on an injected clock; about 0.4 s of tests solo through the runner on 2026-12-17.
  'monitor-restart-carry',
  'model-set-sonnet', 'npm-test-script', 'outdated', 'plugin-prefix', 'policy-planted-instructions',
  'process-leaks-start-time', 'process-leaks', 'pump',
  // DH-1632's fake-io pump cases ran in 0.8 s solo through the runner on 2026-12-09.
  'pump-adjudication-recorded',
  // DH-1179 requires both quota files in quick; quota ran in 0.9 s and pump-quota in 0.7 s through the runner on 2026-11-29.
  'pump-quota', 'quota', 'readme-start', 'reproduction-rule', 'review-contract', 'review-range',
  // DH-2340's answer test runs the real hb task interpret on two small ledgers with Archon stubbed; 2.7 to 3.0 s in node --test solo at load 25 on 2026-12-17.
  'run-answer-criteria',
  'run-builder', 'run-reused-skills', 'run-suite-changed', 'run-task-prefix', 'running-suites', 'runs-cache-share', 'runs-report',
  // DH-879's shipped-text regression reads six source files with fs and ran in 146 ms solo on 2026-11-17.
  'sessions', 'shipped-text',
  'situation-skills', 'skill-text', 'snapshot',
  // DH-1647's sparse worktree test makes four small offline repositories and ran in 2.0 s in node --test solo on 2026-12-10.
  'sparse-inputs',
  'split-drafts-reach-steps',
  // DH-906's stall-dump test ran in 2.4 to 2.7 s wall (2.1 s in node --test) through npm test, solo, on 2026-11-17.
  'stall-dump',
  // DH-1238's helper test links a one-line file and forces the copy fallback with an injected link; no 126 MB write, under 0.1 s.
  'stand-in-binary',
  // DH-1648's store test makes one small offline repository with a linked worktree and starts hb 11 times; it ran in 4.1 s in node --test
  // solo at load about 10 (with 15 starts), and 5.3 to 5.8 s at load 23, on 2026-12-10.
  'store',
  // DH-1649's prune test makes one small offline repository and starts hb 5 times; it ran in 1.2 s in node --test solo on 2026-12-10.
  'store-prune',
  'suggestions-split',
  // DH-997's reporter test feeds the reporter a hand-made event list and calls two functions of this file: no process, no wait; it ran in 0.2 s in node --test solo on 2026-11-19.
  'suite-agent-guard',
  // DH-1349's hook test starts the hook about 25 times on small stdin inputs; it ran in 1.4 s in node --test solo on 2026-12-02.
  'suite-warning',
  'test-concurrency', 'test-durations-reporter', 'test-proof', 'test-timeout', 'tools-announce',
  // DH-2175, a send-back DH-2170 named (DH-1737): 742 ms in node --test solo at load 4, 712 ms at load 6.3, on 2026-12-15.
  'ui-own-runs',
  // DH-1850: the hb ui font floor and phone-width rules over every view; it ran in 301 ms solo at load 25 on 2026-12-10.
  'ui-responsive',
  // DH-2175, a send-back DH-2170 found (DH-2033): 583 ms in node --test solo at load 4, 731 ms at load 9.7, on 2026-12-15.
  'ui-run-header',
  // DH-1976: the shared-parts, theme and view-style rules over every hb ui view; they ran in 0.1, 0.1 and 0.3 s solo on 2026-12-12.
  'ui-shared-parts', 'ui-theme', 'ui-view-styles',
  'validate',
  'wordmerge',
  // DH-1850: the plain first sentence of every workflow description; it ran in 124 ms solo at load 25 on 2026-12-10.
  'workflow-about-plain',
  // DH-1819: the workflow description size limit lane 11 nearly crossed (DH-1789); it ran in 0.14 s wall solo at load 2 on 2026-12-10.
  'workflow-about-shipped', 'workflow-routing',
  // DH-2674's upgrade cases use a stand-in engine and a stubbed fetch; 9.2 s in node --test at load 39 on 2026-12-23.
  'upgrade-engine',
];
export const QUICK = [...SCANS, ...QUICK_NAMES.map((name) => `test/${name}.test.mjs`)];

// DH-1784: every *.test.mjs file directly in test/scan/ joins the quick tier by path, read from the folder when the runner runs,
// so a fast rule that reads a whole tree needs no entry above. Returns QUICK's existing files and those, each once, sorted.
export function quickFiles(cwd = process.cwd()) {
  const exists = (f) => fs.statSync(path.join(cwd, f), { throwIfNoEntry: false })?.isFile();
  let scan = [];
  try { scan = fs.readdirSync(path.join(cwd, 'test/scan')).filter((n) => n.endsWith('.test.mjs')).map((n) => `test/scan/${n}`); } catch {}
  return [...new Set([...QUICK, ...scan])].filter(exists).sort();
}

// With HB_TEST_RESULTS set, the run also writes the per-file results list to that file through test/test-results-reporter.mjs,
// given as the reporter's destination so no test process needs the variable. Given a destination, it also writes the durations of the
// slow tests there through test/test-durations-reporter.mjs (DH-997). A reporter given explicitly replaces Node's default one, and
// reporters on NODE_OPTIONS (the gate's file-times) add to ours, so spec is added only when NODE_OPTIONS names none.
// A copy of this runner without a reporter file beside it (a probe project) runs without that file, and never fails for it.
// extra: the coverage run's own reporter (coverageRun), which also needs spec added beside it.
export function resultsReporters(env, durations = null, extra = []) {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const own = [];
  for (const [name, destination] of [['test-results-reporter.mjs', env.HB_TEST_RESULTS && path.resolve(env.HB_TEST_RESULTS)], ['test-durations-reporter.mjs', durations]]) {
    const file = path.join(dir, name);
    if (destination && fs.existsSync(file)) own.push('--test-reporter=' + pathToFileURL(file).href, '--test-reporter-destination=' + destination);
  }
  own.push(...extra);
  if (!own.length) return [];
  return /--test-reporter\b/.test(env.NODE_OPTIONS ?? '') ? own : ['--test-reporter=spec', '--test-reporter-destination=stdout', ...own];
}

// DH-2328: with HB_TEST_COVERAGE set (the lane sets it on one landing check a UTC day), a whole-suite run (an empty resolved
// file list) also measures which lines and branches of src/ and components/ the tests ran, and its reporter writes a summary
// first to a pending file the runner publishes at HB_TEST_COVERAGE when the run passed. root is the disk test root, which the
// run uses as HB_TEST_TMP, so Node's raw coverage files under the run's TMPDIR never fill the in-memory root. null for any
// other run, and in a copy of this runner without the reporter file beside it.
export function coverageRun({ env, files, home }) {
  const reporter = path.join(path.dirname(fileURLToPath(import.meta.url)), 'test-coverage-reporter.mjs');
  if (!env.HB_TEST_COVERAGE || files.length || !fs.existsSync(reporter)) return null;
  const pending = path.resolve(env.HB_TEST_COVERAGE) + '.pending';
  return {
    args: ['--experimental-test-coverage', '--test-coverage-include=src/**', '--test-coverage-include=components/**',
      '--test-reporter=' + pathToFileURL(reporter).href, '--test-reporter-destination=' + pending],
    pending, root: diskRoot(home),
  };
}

// The start of a coverage run: an empty pending file, which the reporter overwrites. A run that does not pass leaves it,
// the lane's sign that this run collected, so that day's coverage stays spent (coverageGiveBack in src/test-coverage.mjs).
// When the lane's reruns of the failed files alone pass the check, the lane publishes it (coveragePublish).
export function coverageStart(coverage) {
  fs.mkdirSync(path.dirname(coverage.pending), { recursive: true });
  fs.writeFileSync(coverage.pending, '');
}

// While a coverage run goes on: Node copies NODE_V8_COVERAGE into every child, even one started with a scrubbed environment,
// and a child that narrowed its umask (test/dh-249-delegation.test.mjs uses 0o777) writes a raw coverage file nobody can read;
// Node then drops the whole report (2026-12-19). Each file in the test process's node-coverage-* folder under tmp is made
// readable as it appears. onFix gets each path made readable. Returns the stop function.
export function keepCoverageReadable(tmp, onFix = () => {}) {
  const watchers = [], seen = new Set();
  const fix = (file) => {
    try { fs.accessSync(file, fs.constants.R_OK); } catch {
      try { fs.chmodSync(file, 0o600); onFix(file); } catch { /* gone, or not ours: Node names it in its warning */ }
    }
  };
  const watch = (dir, onName) => {
    try { watchers.push(fs.watch(dir, (_, name) => name && onName(String(name))).on('error', () => {})); } catch { /* the folder went */ }
  };
  watch(tmp, (name) => {
    if (!name.startsWith('node-coverage-') || seen.has(name)) return;
    seen.add(name);
    const dir = path.join(tmp, name);
    watch(dir, (file) => fix(path.join(dir, file)));
    // Files written before the folder's own watch began.
    try { for (const file of fs.readdirSync(dir)) fix(path.join(dir, file)); } catch { /* the folder went */ }
  });
  return () => { for (const w of watchers) w.close(); };
}

// Even without a coverage event, the empty pending file tells the lane the day was spent.
export function coverageSettle(coverage, destination, passed) {
  if (!passed || !fs.existsSync(coverage.pending)) return;
  if (fs.statSync(coverage.pending).size) fs.renameSync(coverage.pending, path.resolve(destination));
}

// Where this run writes the durations of its slow tests (DH-997), or null: beside the HB_TEST_RESULTS file when it is set (the gate
// gives each check its own results file, and so do `hb lane check` and the hornbook-integrate host check, so each gets its own),
// else a whole-suite run (no arguments) takes test-durations/<UTC time>-<pid>.json under the test root,
// and a named, quick or changed run takes none.
// The suite never deletes these files, as with the stall dumps.
export function durationsFile({ env, args, root, now, pid }) {
  if (env.HB_TEST_RESULTS) return path.resolve(env.HB_TEST_RESULTS).replace(/\.json$/, '') + '-durations.json';
  return args.length ? null : path.join(root, 'test-durations', `${new Date(now).toISOString().replace(/[-:.]/g, '')}-${pid}.json`);
}

const FORM = 'npm test -- test/<file>.test.mjs';
const QUICK_OPTION = '--quick';
const CHANGED_OPTION = '--changed';
const CHANGED_FILES = 'changed test files, direct importers of changed source modules and affected text readers';
const TIERS = { [QUICK_OPTION]: 'the quick tier', [CHANGED_OPTION]: `the quick tier plus ${CHANGED_FILES}` };

// Repository-relative inputs for text assertions outside QUICK. Directory rules mirror a reader's walk, not import dependencies.
// DH-2745: a test file with slow setup is named only where one of its cases checks what the text says; cases that only read
// text sit in test/scan/. No rule names hornbook-workflow-names: a changed bin/ or src/archon.mjs reaches it at the landing.
const TEXT_READERS = [
  // guideText reads the index and every linked topic and checks for missing or unlinked topics. dh-29-guide also checks installed copies.
  // DH-1854: guide-index checks each topic page's opening summary.
  [/^docs\/(?:guide\.md|guide\/[^/]+\.md)$/, 'backlog-landed backlog-settings-owner backlog-skeleton deepseek dh-29-guide ' +
    'dh-509-workflow-skill-component dh-776-node-policy dh-787-required-fields dh-996-backlog-thinning ' +
    'guide-architecture guide-index guide-links guide-text model-sets models no-harness-guidance platform-support suggestions uninstall-records'],
  // DH-1703: backlog-documents refuses lines in the documents components/backlog/lib/documents.mjs copies.
  [/^(?:README\.md|docs\/(?:guide|workflows|backlog|testing|capabilities|evidence|agent-guide|decision-record)\.md|docs\/guide\/[a-z0-9-]+\.md)$/, 'backlog-documents'],
  // guide-architecture also compares the diagram with the component and workflow directory names.
  [/^components\/(?!\.)(?!workflows\/\.)[^/]+\//, 'guide-architecture'],
  // guide-links reads the README and top-level Markdown and checks every entry in the guide directory.
  [/^(?:README|docs\/[^/]+)\.md$/, 'guide-links'],
  [/^docs\/guide(?:\/|$)/, 'guide-links'],
  // Relative link destinations outside the pages enumerated above.
  [/^(?:AGENTS\.md|LICENSE|docs\/designs\/DH-2-backlog\.md|docs\/incidents\/2026-11-08-builds-stopped-finishing\.md)$/, 'guide-links'],
  [/^docs\/assets\/(?:hero\.png|logo\.png|prompts\.md|readme-architecture\.svg|readme-workflow\.svg|social-preview\.png)$/, 'guide-links'],
  // DH-1536: the README's pictures, which readme-graphics regenerates and readme-shape requires, with their DH-1652 narrow drawings.
  [/^docs\/assets\/readme-(?:how-it-works|before-after|hb-ui)(?:-narrow)?\.svg$/, 'guide-links readme-quickstart readme-shape'],
  [/^docs\/assets\/readme-(?:architecture|workflow)\.svg$/, 'readme-quickstart'],
  ['scripts/readme-graphics.mjs', 'readme-quickstart'],
  [/^components\/delivery\/skills\/(?:hb-delivery\/(?:backlog|board|coordinator-playbook)\.md|hb-testing\/SKILL\.md)$/, 'guide-links'],
  ['components/delivery/skills/hb-testing/SKILL.md', 'run-suite-changed'],
  [/^fixtures\/(?:go-checks|python-checks)(?:\/|$)/, 'guide-links'],
  // hornbook-text checks the legacy state/store spelling in these docs and in shipped text families.
  [/^(?:README|docs\/(?:guide|agent-guide|readme-reference|workflows|testing|capabilities|findings)|docs\/guide\/(?:checks|customising|getting-started|landing|maintainers|models|overview|parallel|roles|runs|tasks|uninstall|updating))\.md$/, 'hornbook-text'],
  [/^(?:components|profiles)\/.+\.(?:md|ya?ml|json)$/i, 'hornbook-text'],
  [/^components\/workflows\/([^/.]+)\/\1\.yaml$/, 'rule-contexts workflow-about workflow-about-shipped workflow-schema-validation archon-workflows-020 dh-29-guide'],
  ['README.md', 'model-sets platform-support readme-quickstart readme-shape site step-cap trial-fixture uninstall-records'],
  // DH-1536: the README's former feature list, whose hb ui item two tests read, and whose links readme-shape checks.
  [/^docs\/guide(?:\.md|\/features\.md)$/, 'readme-shape'],
  ['docs/guide/features.md', 'dh-1293-doc-lines ui-connections'],
  ['docs/readme-reference.md', 'backlog-settings-owner backlog-skeleton deepseek dh-1293-doc-lines dh-29-guide dh-509-workflow-skill-component ' +
    'dh-776-node-policy dh-787-required-fields dh-965-personal-instructions dh-996-backlog-thinning ' +
    'model-sets models no-harness-guidance step-cap suggestions uninstall-records'],
  ['docs/workflows.md', 'dh-787-required-fields dh-996-backlog-thinning integrate-runs model-sets models step-cap suggestions'],
  ['docs/capabilities.md', 'dh-509-workflow-skill-component dh-776-node-policy dh-965-personal-instructions platform-support step-cap'],
  ['docs/agent-guide.md', 'dh-29-guide'],
  // DH-2402: skill-condition reads every shipped SKILL.md description through a folder walk, importing none.
  [/^(?:components\/.+\/SKILL\.md|docs\/agent-guide\.md|profiles\/default\/hornbook\.json)$/, 'skill-condition'],
  ['docs/costs.md', 'run-preflight-readiness'],
  ['docs/findings.md', 'probe'],
  ['docs/goals.md', 'dh-1019-policy-vision'],
  ['docs/guide/models.md', 'dh-965-personal-instructions step-cap'],
  ['docs/guide/parallel.md', 'dh-1293-doc-lines'],
  ['docs/guide/runs.md', 'dh-1293-doc-lines step-cap'],
  [/^docs\/guide\/ui-[^/]+\.md$/, 'dh-1293-doc-lines'],
  // DH-1949: these guard tests read every src/ui-*.mjs file through a folder walk or the view registry, importing none directly.
  [/^src\/ui-[^/]+\.mjs$/, 'ui-shared-parts ui-theme ui-view-styles'],
  ['docs/guide/ui-tasks.md', 'ui-connections'],
  ['SECURITY.md', 'dh-1029-security-md'],
  // DH-2656: site reads the publishing workflow and runs the page's own check, importing neither; it also compares the page with the README, above.
  [/^(?:site\/|docs\/site\/|\.github\/workflows\/pages\.yml$)/, 'site'],
  [/^src\/(?:ui-shell\.mjs|ui-assets\/trails-dark\.webp)$/, 'site'], // the page wears the Dark theme and its photo
  [/^(?:CONTRIBUTING\.md|CHANGELOG\.md|\.github\/ISSUE_TEMPLATE\/.+|docs\/guide\/maintainers\.md)$/, 'community-files'],
  [/^(?:LICENSE|THIRD-PARTY-NOTICES\.md)$/, 'package-licence'],
  ['AGENTS.md', 'dh-996-backlog-thinning groom-facts'],
  ['docs/coordinator-rules.md', 'dh-837-integration-main groom-split-state hb-coordinator'],
  [/^(?:bin\/hb(?:-main|-project|-gates)?|src\/(?:help-text|agent-session|identity|cli-origin|session|dashboard-status|brief))\.mjs$/, 'hb-help-light'],
  ['test/fixtures/hb-help-light.json', 'hb-help-light'],
  [/^(?:bin\/hb(?:-main|-project|-gates)?|src\/(?:help-text|agent-session))\.mjs$/, 'delivery-entry dh-455-cli-identity dh-787-cli-first-run hornbook-store next-step person-name probe promote readme-quickstart release-command run-message run-settled-check trust uninstall-records'],
  // DH-2347: backlog-result-cache and backlog-invariants run or patch the task script through test/backlog-helpers.mjs and
  // import no command module; each caused a landing send-back (DH-2291, DH-2298). Solo 7.5 s and 41 s at load 27 to 30 on 2026-12-18.
  [/^components\/backlog\/(?:task|commands\/[^/]+)\.mjs$/, 'backlog-invariants backlog-landed backlog-overlap backlog-result-cache backlog-run ' +
    'backlog-settings-owner next-step'],
  ['components/policy/policy.md', 'backlog-builder dh-1019-policy-vision dh-776-node-policy dh-777-session-start-size dh-996-backlog-thinning orientation report'],
  [/^components\/(?:authoring|delivery\/skills)\/hb-archon\/SKILL\.md$/, 'dh-776-node-policy'],
  ['components/delivery/skills/hb-batch/SKILL.md', 'backlog-settings-owner'],
  ['components/delivery/skills/hb-coordinator/SKILL.md', 'backlog-settings-owner dh-996-backlog-thinning start-changes'],
  ['components/delivery/skills/hb-delivery/SKILL.md', 'backlog-settings-owner backlog-skeleton check-reuse'],
  ['components/delivery/skills/hb-delivery/backlog.md', 'backlog-settings-owner dh-996-backlog-thinning'],
  ['components/delivery/skills/hb-delivery/coordinator-playbook.md', 'backlog-ready-rechecks backlog-skeleton check-reuse dh-1293-doc-lines dh-996-backlog-thinning'],
  ['components/delivery/skills/hb-owner/SKILL.md', 'backlog-settings-owner'],
  ['components/delivery/skills/hb-report/SKILL.md', 'report'],
  ['components/workflows/.shared/task-fields.md', 'groom-rounds run-suggestions'],
  ['components/workflows/.shared/test-writes.cjs', 'dh-1244-check-writes'],
  ['components/workflows/hornbook-groom/hornbook-groom.yaml', 'backlog-builder check-tiers dh-996-backlog-thinning groom-baseline ' +
    'groom-facts groom-restart groom-rounds groom-settle round-wiring task-size workflow-plugins'],
  ['components/workflows/hornbook-integrate/hornbook-integrate.yaml', 'integrate-workflow'],
  ['components/workflows/hornbook-recheck/hornbook-recheck.yaml', 'recheck'],
  ['components/workflows/hornbook-task/hornbook-task.yaml', 'backlog-builder check-reuse check-setup check-tiers implement-complete ' +
    'implement-exhaustion retrospect round-wiring run-suggestions task-size'],
];

const dotFree = (f) => !f.split('/').some((x) => x.startsWith('.') || x === 'node_modules');
const testFile = (f) => /^test\/.*\.test\.mjs$/.test(f) && dotFree(f);

// Every repository-relative `.mjs` file under cwd's from folder, skipping dot folders and node_modules (DH-1204).
function mjsFiles(cwd, from = '') {
  const out = [];
  const walk = (rel) => {
    let entries;
    try { entries = fs.readdirSync(path.join(cwd, rel), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(child);
    }
  };
  walk(from);
  return out;
}

// The static import graph: each imported repository-relative `.mjs` path maps to the files that name it in a relative
// `import` or `export ... from` specifier. A text read, not a parser: dynamic imports and bare or `node:` specifiers are skipped.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*)['"]([^'"]+)['"]/g;
export function importersOf(cwd) {
  const graph = new Map();
  for (const file of mjsFiles(cwd)) {
    let text;
    try { text = fs.readFileSync(path.join(cwd, file), 'utf8'); } catch { continue; }
    for (const [, spec] of text.matchAll(SPECIFIER)) {
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      if (target.startsWith('../') || !target.endsWith('.mjs')) continue;
      if (!graph.has(target)) graph.set(target, new Set());
      graph.get(target).add(file);
    }
  }
  return graph;
}

// The tests a changed src/, bin/ or components/ module selects directly: the test files whose own text names it in a
// relative import or export ... from specifier (DH-1239). A test that reaches it only through another module is not
// selected, and a deleted module still selects its direct importers, because their text still names it.
// DH-2746: of a module that more than WIDE_MODULE test files import, only the importers that use what changed since the
// base commit, or all of them when names cannot settle it. `narrowed` holds each such module with all its importers.
// src/ui.mjs is never narrowed: the rule for views adds it without a change of its own.
const WIDE_MODULE = 100;
function directTests(cwd, roots, graph, base) {
  const blob = (commit, file) => spawnSync('git', ['cat-file', 'blob', `${commit}:${file}`], { cwd, encoding: 'utf8', maxBuffer: 2 ** 28, windowsHide: true });
  const tests = new Set();
  const narrowed = [];
  for (const root of new Set(roots)) {
    const importers = [...graph.get(root) ?? []].filter((f) => testFile(f) && fs.statSync(path.join(cwd, f), { throwIfNoEntry: false })?.isFile());
    let kept = importers;
    if (importers.length > WIDE_MODULE && root !== 'src/ui.mjs') {
      const [before, after] = [blob(base, root), blob('HEAD', root)];
      const touched = before.status === 0 && after.status === 0 ? changedNames(before.stdout, after.stdout) : null;
      if (touched) kept = importers.filter((f) => usesNames(fs.readFileSync(path.join(cwd, f), 'utf8'), f, root, touched));
      if (kept.length < importers.length) narrowed.push({ module: root, importers });
    }
    for (const file of kept) tests.add(file);
  }
  return { tests, narrowed };
}

// The changed suite files and affected text readers (DH-931, DH-1070) plus the direct importers of changed source modules
// (DH-1204, DH-1239). null runs the whole suite when the base or diff is unusable. The union is those files and the quick
// tier's own files, each once, except that a proven quick pass on this tree drops them (DH-1239); past two thirds of the
// suite's test files the whole suite runs instead. The graph is built once, and only when the diff holds a src/, bin/ or
// components/ `.mjs` file; a deleted module is such a root, and its importers still name it.
// DH-2175: a test that runs a script as a process imports none of it, so a test whose text names `scripts/<name>.mjs` is
// selected when that script changes or the graph shows the script importing a changed root directly.
// The base is the gate's HB_FULL_PASS_HEAD (the head of a proven whole-suite pass of the run), else its HB_CHANGED_BASE (the
// run's last passing changed-tier head, else the newest merged integration commit, else the claim baseline the gate checked
// against the host's launch record, DH-969, DH-1239): a base is never the run's start, which a resumed build is past.
// HB_QUICK_PASS_TREE is the tree whose quick tier passed in the stop check, so a repeat of those files costs nothing here.
export function changedSelection(base, cwd = process.cwd(), quickPassTree = null) {
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (!base) return null;
  const commit = git('rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`);
  if (commit.status !== 0) return null;
  // Treat a move as a deletion and an addition so both names can select readers, regardless of Git's rename settings.
  const diff = git('diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--diff-filter=ADMT', commit.stdout.trim(), 'HEAD', '--');
  if (diff.status !== 0) return null;
  const fields = diff.stdout.split('\0');
  const selected = new Set();
  const roots = [];
  const scripts = new Set();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const status = fields[i];
    const file = fields[i + 1];
    if (status !== 'D') selected.add(file);
    if (/^(?:src|bin|components)\/.+\.mjs$/.test(file)) roots.push(file);
    if (/^scripts\/[^/]+\.mjs$/.test(file)) scripts.add(file);
    for (const [input, names] of TEXT_READERS) {
      if (typeof input === 'string' ? input === file : input.test(file)) {
        for (const name of names.split(' ')) selected.add(`test/${name}.test.mjs`);
      }
    }
  }
  // DH-1501: tests that start the UI reach every view through src/ui.mjs or the startUi helper, not the view module.
  const viewChanged = roots.some((f) => /^src\/ui(?:-[^/]+)?\.mjs$/.test(f));
  if (viewChanged) roots.push('src/ui.mjs');
  const graph = roots.length ? importersOf(cwd) : null;
  const direct = roots.length ? directTests(cwd, roots, graph, commit.stdout.trim()) : { tests: [], narrowed: [] };
  const imported = [...direct.tests].sort();
  for (const file of imported) selected.add(file);
  for (const root of roots) for (const importer of graph.get(root) ?? []) if (/^scripts\/[^/]+\.mjs$/.test(importer)) scripts.add(importer);
  if (scripts.size) {
    for (const file of mjsFiles(cwd, 'test').filter(testFile)) {
      const text = fs.readFileSync(path.join(cwd, file), 'utf8');
      if ([...scripts].some((script) => text.includes(script))) selected.add(file);
    }
  }
  if (viewChanged) {
    for (const file of mjsFiles(cwd, 'test').filter(testFile)) {
      if (/\bstartUi\(/.test(fs.readFileSync(path.join(cwd, file), 'utf8'))) selected.add(file);
    }
  }
  const files = [...selected].filter((f) => testFile(f) && fs.statSync(path.join(cwd, f), { throwIfNoEntry: false })?.isFile()).sort();
  const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
  const skippedQuick = Boolean(quickPassTree && quickPassTree === tree);
  const quickTier = quickFiles(cwd);
  const union = [...new Set([...(skippedQuick ? [] : quickTier), ...files])].sort();
  // A quick-tier file that already passed on this tree counts as run.
  const runs = new Set([...quickTier, ...files]);
  const narrowed = direct.narrowed.map(({ module, importers }) => ({ module, importers: importers.length, run: importers.filter((f) => runs.has(f)).length }));
  const suite = mjsFiles(cwd, 'test').filter(testFile).length;
  // 3 * union > 2 * suite is "the whole selection exceeds two thirds", in whole numbers so an exact two thirds is not capped.
  return { files, union, imported, narrowed, suite, skippedQuick, capped: union.length * 3 > suite * 2 };
}

// Whether --changed runs the whole suite for a changedSelection value: an unusable base or diff, or a capped selection.
export const ranWholeSuite = (selection) => !selection || selection.capped;

// The changed suite files alone; null keeps the whole-suite fallback for an unusable base.
export function changedTests(base, cwd = process.cwd()) {
  return changedSelection(base, cwd)?.files ?? null;
}

// The most test files a model step may name in one run: naming every file one by one is the whole suite again.
export const MAX_NAMED = 12;
export const REFUSAL = `npm test did not run: this is a model step of a workflow run. The workflow gate runs the project's checks once after your step, in a shared check slot, and names each failing test to you: with this repository's afterFix tier (npm run test:changed) the quick tier (unless its pass is proven on this tree) plus ${CHANGED_FILES}, using the run's last proven whole-suite head, else its last passing changed-tier head, else the newest merged integration commit, else the claim baseline, and the whole suite when the whole selection is more than two thirds of it, which landing runs again on the integrated result.\nRun only the test files of your change, at most ${MAX_NAMED} in one run, for example: ${FORM}`;

// Whether this run asks for a short heavy-check slot (DH-2364): a builder's run of 1 to MAX_NAMED named test files may take
// the top slot kept for short checks (DH-1667), or a small place (below); the whole suite, --quick and --changed keep a long slot.
export const shortRun = (args) => args.length > 0 && args.length <= MAX_NAMED && !args.includes(QUICK_OPTION) && !args.includes(CHANGED_OPTION);

// A run of 1 to MAX_SMALL named files takes a small place instead of a slot (DH-2808): one place per four processor threads.
// The places are a slot folder of their own in the user's store, so waiting, release and taking back a killed run's place are the slots' code.
const MAX_SMALL = 4;
const smallPlaces = (cores) => ({ ...process.env, HB_HOME: path.join(storeDir(), 'named-tests'), HB_HEAVY_CHECKS: String(Math.max(1, Math.floor(cores / 4))) });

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

// The start of a run clears what killed runs left on its root, and on the disk root as well when the root is in memory
// (DH-2318): every entry over a day old, except the suite's own records and the reusable backlog fixture cache, and in the
// stand-in folder every day-old entry other than the current binary's copy (old copies under other keys and temporary files
// of interrupted copies). Fresh entries belong to runs still going. A root the caller names in HB_TEST_TMP is never cleared.
const DAY_MS = 86400000;
const KEPT = new Set(['running-suites', 'stall-dumps', 'test-durations', STAND_INS, 'backlog-fixtures']);
export const scratchRoots = (env, root, home) => (env.HB_TEST_TMP ? [] : [...new Set([root, diskRoot(home)])]);
export function clearOldScratch(root, now, current) {
  const old = (p) => { try { return fs.lstatSync(p).mtimeMs < now - DAY_MS; } catch { return false; } };
  const clear = (dir, keep) => {
    let names;
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      const p = path.join(dir, name);
      if (!keep(name) && old(p)) try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 3 }); } catch {}
    }
  };
  clear(root, (name) => KEPT.has(name));
  clear(path.join(root, STAND_INS), (name) => name === current);
}

// Removes one entry. A failure is ignored: a leftover entry stops counting when its process ends.
export function removeSuite(file) {
  try { fs.rmSync(file, { force: true }); } catch {}
}

// The shipped admission module, or null in a copy of this runner without it (a probe project), which runs unadmitted.
async function loadAdmission() {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'components', 'backlog', 'lib', 'heavy-checks.mjs');
  if (!fs.existsSync(file)) return null;
  return import(pathToFileURL(file).href);
}

const IDENTITY = { GIT_AUTHOR_NAME: 'hb tests', GIT_AUTHOR_EMAIL: 'tests@example.invalid', GIT_COMMITTER_NAME: 'hb tests', GIT_COMMITTER_EMAIL: 'tests@example.invalid' };

// The launching shell's hb, Claude and provider settings do not reach a test process (DH-1183): only every HB_* name and the
// Claude and provider variables below, except the suite's own HB_TEST_* protocol, which carries its results, stall folder and
// temp root. A test's own documented opt-in flag is a test setting, not a launcher setting, so it passes too (DH-1152: the
// two-engine rehearsal's flag is in the acceptance command). A build's checks depend on the code, not on the shell that
// started its run.
const TEST_OPT_INS = new Set(['HB_DH1131_REAL_ARCHON_TEST']);
const LAUNCHER_NAMES = new Set(['PI_CODING_AGENT_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY']);
const launcherVariable = (k) => ((k.startsWith('HB_') && !k.startsWith('HB_TEST_')) && !TEST_OPT_INS.has(k)) || k.startsWith('ANTHROPIC_') || LAUNCHER_NAMES.has(k);

// The environment of a test process: its own home, XDG and hb folders and a global Git config with only maintenance off, all under dir, without
// the launching shell's hb, Claude and provider settings. HB_TEST_REAL_HOME is the account's profile: os.homedir() follows an
// overridden HOME, the account's home does not.
export const GIT_NO_MAINTENANCE = '[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n';
export function isolatedEnv(env, dir) {
  const home = path.join(dir, 'iso-home');
  const xdg = path.join(dir, 'iso-xdg');
  const hbHome = path.join(dir, 'iso-hb-home');
  const gitConfig = path.join(dir, 'iso-gitconfig');
  // os.tmpdir() follows TMPDIR (TMP and TEMP on Windows), so lane worktrees and other temporary folders go with dir (DH-1254).
  const tmp = path.join(dir, 'iso-tmp');
  for (const d of [home, xdg, hbHome, tmp]) fs.mkdirSync(d, { recursive: true });
  // Git's automatic maintenance and gc run in the background and leave .git/objects/maintenance.lock, which a test comparing
  // a repository's files before and after then finds (DH-2395).
  fs.writeFileSync(gitConfig, GIT_NO_MAINTENANCE);
  // A template with only these empty folders keeps the sample hooks out of every test repository; a fully empty template
  // makes Git create neither folder, and tests append to .git/info/exclude and write hooks.
  const gitTemplate = path.join(dir, 'git-template');
  for (const d of ['hooks', 'info']) fs.mkdirSync(path.join(gitTemplate, d), { recursive: true });
  const out = {
    ...Object.fromEntries(Object.entries(env).filter(([k]) => !launcherVariable(k))),
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: xdg, TMPDIR: tmp, TMP: tmp, TEMP: tmp, HB_HOME: hbHome, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TEMPLATE_DIR: gitTemplate,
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
    // A launch checks the Claude Code executable Archon starts (DH-1626). Node prints a version on every platform, so a launch
    // test passes the check whatever the caller's Claude setup; a test of the check sets its own.
    CLAUDE_BIN_PATH: process.execPath,
    HB_TEST_TMP: path.dirname(dir), HB_TEST_REAL_HOME: env.HB_TEST_REAL_HOME || realHome(),
    // Marks a test process, so a wrapper a test starts is not taken for a model step's own run (agentOwnRun).
    HB_TEST_IN_SUITE: '1',
    // From the input env, before the filter: the store the launching HB_HOME names, and the one a nested call keeps (DH-1183).
    HB_TEST_SOURCE_STORE: env.HB_TEST_SOURCE_STORE ?? storeDir(env),
  };
  // The provider folders belong to the person; a test that needs one names it itself, so no test reads this machine's
  // real subscription quota or Claude configuration.
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'HB_CLAUDE_CONFIG_DIR']) delete out[key];
  return out;
}

function realHome() {
  try { return os.userInfo().homedir; } catch { return os.homedir(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // npm test -- test/<file>.test.mjs runs only the files it names (DH-364); with no argument it runs the whole suite.
  const args = process.argv.slice(2);
  const quick = args[0] === QUICK_OPTION;
  // --changed: the quick tier (unless it already passed on this tree), changed test files, direct importers of changed
  // source modules and mapped text readers, or the whole suite when the base or diff is unusable or the whole union
  // exceeds two thirds of the suite (DH-1239).
  const base = process.env.HB_FULL_PASS_HEAD || process.env.HB_CHANGED_BASE;
  const changed = args.length === 1 && args[0] === CHANGED_OPTION;
  // Only a lane check sets HB_CHANGED_WHOLE_SUITE: it gets the whole suite here, before any selection or the "nothing
  // changed" exit, so it never runs fewer files and the lane does not run the suite a second time (DH-1782).
  const laneWhole = changed && Boolean(process.env.HB_CHANGED_WHOLE_SUITE);
  const selection = !changed ? undefined : laneWhole ? null : changedSelection(base, process.cwd(), process.env.HB_QUICK_PASS_TREE);
  if (selection !== undefined) {
    if (laneWhole) console.log(`${CHANGED_OPTION}: HB_CHANGED_WHOLE_SUITE is set (a lane check), so the whole suite runs`);
    else if (!selection) console.log(`${CHANGED_OPTION}: HB_FULL_PASS_HEAD and HB_CHANGED_BASE are unset, not a commit or have no readable diff, so the whole suite runs`);
    else if (selection.capped) console.log(`${CHANGED_OPTION}: the whole selection is ${selection.union.length} of ${selection.suite} test files, more than two thirds of the suite, so the whole suite runs since ${base}`);
    else if (selection.skippedQuick) console.log(`${CHANGED_OPTION}: the quick tier already passed on this tree, so it is not run again; ${selection.files.length} selected test file(s) (${CHANGED_FILES}) since ${base}`);
    else console.log(`${CHANGED_OPTION}: the quick tier plus ${selection.files.length} selected test file(s) (${CHANGED_FILES}) since ${base}`);
    for (const { module, importers, run } of selection && !selection.capped ? selection.narrowed : []) {
      console.log(`${CHANGED_OPTION}: ${module}: ${run} of the ${importers} test files that import it run; ${importers - run} are left to the landing, which runs the whole suite`);
    }
  }
  const files = quick ? quickFiles(process.cwd()) : selection === undefined ? args : ranWholeSuite(selection) ? [] : selection.union;
  const problem = argumentProblem(args);
  // The tree is the base's own last proven result and its quick tier already passed: there is nothing to run, and the
  // whole-suite pattern must not stand in for an empty changed run (DH-1239).
  if (!problem && selection && !selection.capped && !files.length) {
    console.log(`${CHANGED_OPTION}: ${selection.narrowed.length ? 'no test is selected' : 'nothing changed'} since ${base} and the quick tier already passed on this tree, so no test runs`);
    if (process.env.HB_TEST_RESULTS) fs.writeFileSync(process.env.HB_TEST_RESULTS, '[]');
    process.exit(0);
  }
  if (problem || agentOwnRun({ env: process.env, ancestors: ancestorCommands(), files })) {
    console.error(problem ?? REFUSAL);
    process.exit(2);
  }
  // The lane's sign that this run is the whole suite, so it does not run it again when this run passes (DH-1455, DH-1782).
  if (selection !== undefined && ranWholeSuite(selection) && process.env.HB_CHANGED_WHOLE_SUITE) fs.writeFileSync(process.env.HB_CHANGED_WHOLE_SUITE, 'the whole suite ran\n');
  const cores = os.availableParallelism();
  // The worker budget of the admitted check this run belongs to, if any (DH-1644); the test process does not get it.
  let workers = process.env.HB_HEAVY_WORKERS;
  // One slot of the machine-wide heavy-check limit (or one small place) for the whole run, unless an admitted check already runs this one (DH-1241).
  const admission = await loadAdmission();
  let limit;
  let slot = null;
  let admitted = false;
  if (admission) {
    try { limit = admission.heavyCheckSettings(process.env, process.cwd()).limit; } catch { limit = admission.DEFAULT_HEAVY_CHECKS; }
    admitted = Boolean(process.env[admission.ADMITTED_ENV] || process.env[admission.CUSTODY_ENV]);
    if (!admitted && limit > 0) {
      const small = shortRun(args) && args.length <= MAX_SMALL;
      if (small) workers = 1;
      try { slot = admission.acquireHeavyCheckSync({ project: process.cwd(), run: process.env.WORKFLOW_ID || `test-${process.pid}`, env: small ? smallPlaces(cores) : process.env, kind: 'test-command', short: shortRun(args) }); }
      catch (e) { console.error(`heavy checks: cannot use the slot store: ${e.message}; running without a slot`); }
    }
  }
  // The coverage run's scratch goes on disk: set before the fixture cache and the root are named from HB_TEST_TMP (DH-2328).
  const coverage = coverageRun({ env: process.env, files, home: os.homedir() });
  if (coverage) process.env.HB_TEST_TMP = coverage.root;
  // The fixture cache is named before the root replaces HB_TEST_TMP, and the root is made before anything under it (DH-1726).
  process.env.HB_TEST_FIXTURES ||= fixturesFolder(process.env, os.homedir());
  const root = prepareTestRoot(process.env, os.homedir());
  for (const scratch of scratchRoots(process.env, root, os.homedir())) {
    try { clearOldScratch(scratch, Date.now(), standInKey(process.execPath)); } catch (e) { console.error(`cannot clear old scratch in ${scratch}: ${e.message}`); }
  }
  const dir = path.join(root, 'running-suites');
  // This run's entry: its own reservation until the test process is started, then that process's entry.
  let held = null;
  let active = 1;
  try {
    held = registerSuite(dir, process.pid);
    active = runningSuites(dir);
  } catch (e) {
    console.error(`cannot count the test runs in ${dir}: ${e.message}`);
  }
  console.log(`${RECORD}${JSON.stringify({ value: testConcurrency({ cores, active, limit, workers }), runningSuites: active, cores })}`);
  // The test process runs in an isolated environment of its own, in a folder removed when it ends.
  const runDir = fs.mkdtempSync(path.join(root, 'run-'));
  const registry = path.join(runDir, 'processes');
  fs.mkdirSync(registry);
  const env = isolatedEnv(process.env, runDir);
  delete env.NODE_COMPILE_CACHE;
  if (env.HB_TEST_COMPILE_CACHE === '1' && Module.enableCompileCache && !coverage && !env.NODE_V8_COVERAGE && env.NODE_DISABLE_COMPILE_CACHE !== '1') {
    const cache = path.join(runDir, 'compile-cache');
    try {
      fs.mkdirSync(cache);
      env.NODE_COMPILE_CACHE = cache;
    } catch { /* Compilation without a cache still works. */ }
  }
  // The results and durations files are the reporters' destinations; the tests, and the nested runs they start, must not write them too.
  const durations = durationsFile({ env, args, root, now: new Date(), pid: process.pid });
  const results = env.HB_TEST_RESULTS && path.resolve(env.HB_TEST_RESULTS);
  const pending = results && results + '.pending';
  const reporters = resultsReporters({ ...env, HB_TEST_RESULTS: pending }, durations, coverage?.args);
  if (coverage) coverageStart(coverage);
  if (results) {
    for (const file of [results, pending]) fs.rmSync(file, { force: true });
    fs.writeFileSync(results + '.live', '[]');
  }
  // The lane supervisor signals the whole group. Stay alive to drain registered detached descendants.
  const draining = results && process.env.HB_LANE_WATCH && results + '.running';
  let interrupted = false;
  if (draining) {
    fs.writeFileSync(draining, registry);
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => { interrupted = true; });
  }
  const stallDir = stallDumpDir(env);
  if (stallDir) env.HB_TEST_STALL_DIR = stallDir;
  delete env.HB_TEST_RESULTS;
  delete env.HB_TEST_COVERAGE;
  delete env.CLAUDE_PROJECT_DIR;
  env.HB_TEST_PROCESS_REGISTRY = registry;
  // After the isolation filter, which drops HB_* names: the test process runs under the slot, so a test command it starts takes none.
  if (admission && (admitted || slot?.slot != null)) {
    env[admission.ADMITTED_ENV] = '1';
    const custody = slot?.custody ?? process.env[admission.CUSTODY_ENV];
    if (custody) env[admission.CUSTODY_ENV] = custody;
  }
  delete env.HB_TEST_PROCESS_OWNER;
  const preload = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'process-leaks.mjs')).href;
  env.NODE_OPTIONS = [env.NODE_OPTIONS, '--import=' + preload].filter(Boolean).join(' ');
  // The whole suite runs its quick scans first, and prints them only when one fails: the run then stops there (DH-409).
  const scans = files.length ? [] : SCANS.filter((f) => fs.existsSync(f));
  let result = scans.length ? spawnSync(process.execPath, suiteArgs({ cores, active, limit, workers, files: scans }), { encoding: 'utf8', env, windowsHide: true }) : null;
  if (result && exitCodeOf(result) !== 0) {
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    console.error(`npm test stopped: a quick scan of the source failed (${scans.join(', ')}), and the other tests did not run.`);
  } else {
    // Node opens a reporter's destination without making its folder; a copy of this runner without the reporter file makes none.
    if (durations && reporters.includes('--test-reporter-destination=' + durations)) fs.mkdirSync(path.dirname(durations), { recursive: true });
    const unwatch = coverage ? keepCoverageReadable(env.TMPDIR) : () => {};
    const child = spawn(process.execPath, suiteArgs({ cores, active, limit, workers, files: files.length ? files : [PATTERN], reporters }), { stdio: 'inherit', env, windowsHide: true });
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
    unwatch();
  }
  if (held) removeSuite(held);
  const leaks = await collectLeaks(registry);
  for (const leak of leaks) console.error('leaked Node process from ' + leak.owner + ' (pid ' + leak.pid + (leak.stopped ? ', stopped)' : ', could not stop safely)'));
  const stopped = leaks.every(leak => leak.stopped);
  if (draining && stopped) fs.unlinkSync(draining);
  if (pending && fs.existsSync(pending)) {
    if (!interrupted && result.status != null && !leaks.length) fs.renameSync(pending, results);
    else fs.unlinkSync(pending);
  }
  if (coverage) coverageSettle(coverage, process.env.HB_TEST_COVERAGE, !interrupted && !leaks.length && exitCodeOf(result) === 0);
  // A folder that stays locked is named, and does not fail a run that passed (removeSuite does the same for an entry).
  if (stopped) try { fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 10 }); } catch (e) { console.error(`cannot remove ${runDir}: ${e.message}`); }
  // Released once the test process and what it left are ended; a tree that cannot be confirmed stopped keeps the slot.
  try { await slot?.release(); } catch (e) { console.error(`heavy checks: slot ${slot.slot ?? '?'} could not be released: ${e.message}`); }
  process.exitCode = interrupted || leaks.length ? 1 : exitCodeOf(result);
}
