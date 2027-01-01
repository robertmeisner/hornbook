// npm test for this repository: node --test on the test files, with the cap on the files run at once (DH-1241). The test
// process gets an isolated home, XDG and hb folders and a global Git config with only maintenance, gc and https off (DH-156, DH-2395, DH-2811), so no test reads the person's, and
// the launching shell's hb, Claude and provider settings do not reach it (DH-1183), so a build's checks depend on the code.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { changedNames, usesNames } from './changed-names.mjs';
import { collectLeaks } from './process-leaks.mjs';
import { overBudget, readSeconds } from './test-seconds.mjs';
import { diskRoot, fixturesFolder, madeHere, makerEnded, prepareTestRoot, STAND_INS, standInKey, testRoot } from './test-root.mjs';
import { RUNNER, worldTests } from './world-tests.mjs';
import { isMain, storeDir } from '../src/util.mjs';

export { testRoot };
// Every test may run for TEST_TIMEOUT_MS (DH-169): one that does not settle fails, and its file's other tests still run.
const TEST_TIMEOUT_MS = 1800000;

// The start of the line that names the cap and the cores, which stays in a check's log.
const RECORD = '# hb-test-concurrency ';
// The start of the line after the tests that says how busy the processor was meanwhile.
const CPU = '# hb-test-cpu ';

// null: no cap, Node's default. Every run gets the fixed share floor(cores / limit) of the heavy-check limit (DH-1241), never
// below 2, because admission keeps at most that many suites on the machine; limit 0 disables admission and the cap, and a
// copy of this runner without the admission module beside it has no limit and no cap. `workers` is the raw HB_HEAVY_WORKERS
// of an admitted check (DH-1644): a positive integer is the number of test files at once (DH-1990); any other value is ignored.
export function testConcurrency({ cores, limit, workers }) {
  const cap = limit > 0 ? Math.max(2, Math.floor(cores / limit)) : null;
  const budget = /^\d+$/.test(String(workers ?? '').trim()) ? Number(String(workers).trim()) : 0;
  return budget > 0 ? budget : cap;
}

const PATTERN = 'test/**/*.test.mjs';

// The source of a pattern that matches the text itself. The slash too: Node reads a pattern that starts with one as /<pattern>/<flags>.
// shortcut: RegExp.escape does this from Node 24 on, use it when package.json no longer allows Node 22.
const literal = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

// Every run gets the time limit right after --test, then the cap when there is one, then any reporters, before the files: the named ones, or the pattern.
export function suiteArgs({ cores, limit, workers, timeoutMs = TEST_TIMEOUT_MS, files = [PATTERN], reporters = [], caseText }) {
  const cap = testConcurrency({ cores, limit, workers });
  return ['--test', `--test-timeout=${timeoutMs}`, ...(cap === null ? [] : [`--test-concurrency=${cap}`]), ...(caseText ? [`--test-name-pattern=${literal(caseText)}`] : []), ...reporters, ...files];
}

// The test files of one part of the suite, such as 2/5: the longest first, each to the part with the least time so far, by the
// `seconds` of test/test-seconds.json; a file without a time counts as one second (DH-3090). Every computer deals the same way,
// because equal times go by name, so each file falls into exactly one part whatever the table holds.
export function partFiles(files, seconds, part) {
  const [i, n] = part.split('/').map(Number);
  const time = (file) => seconds?.[file] ?? 1;
  const parts = Array.from({ length: n }, () => ({ time: 0, files: [] }));
  for (const file of files.toSorted((a, b) => time(b) - time(a) || (a < b ? -1 : 1))) {
    const least = parts.reduce((x, y) => (y.time < x.time ? y : x));
    least.time += time(file);
    least.files.push(file);
  }
  return parts[i - 1].files;
}

// One pattern per folder that finds exactly these files, because a Windows command line holds 32,767 characters and the names of
// all test files in full are longer. A name with a pattern character would not be found; test/suite-files.test.mjs sees that.
export const filePatterns = (files) => [...Map.groupBy(files, (f) => path.posix.dirname(f))]
  .map(([dir, own]) => `${dir}/@(${own.map((f) => path.posix.basename(f, '.test.mjs')).join('|')}).test.mjs`);

// How busy the processor was between two readings of os.cpus(), from 0 to 1 over all its cores; null when the system gives none.
export function busyShare(before, after) {
  const sum = (cpus, of) => cpus.reduce((total, { times }) => total + of(times), 0);
  const between = (of) => sum(after, of) - sum(before, of);
  const all = between((times) => Object.values(times).reduce((a, b) => a + b));
  return all > 0 ? Math.round(100 * (all - between((times) => times.idle)) / all) / 100 : null;
}

// The quick tier (DH-824): the names below and the files of test/scan/, so a groom or an implement check runs
// them instead of the whole suite. The whole suite still runs at landing, and at verify and the final gate unless the
// afterFix tier (npm run test:changed) stands in for it. test/check-tier-quick.test.mjs checks that each entry exists.
// DH-2796: these files check what this project's own documents, prompts, skills or source say, which no single changed file
// selects. The list takes no new entry and may only get shorter (test/changed-tier-send-backs.test.mjs): a new check of that
// kind that starts no program goes into test/scan/. Every other test runs when its program or text changes, by its imports or
// a line in TEXT_READERS, and in every landing. The list once took every file that was fast alone, and the
// stage grew to 137 files, which took each build about seven minutes on a busy machine before its own tests ran.
const QUICK_NAMES = [
  'agent-guide-commands', 'backlog', 'changed-guide-quick', 'ci-workflow', 'dh-1432-central-files',
  'dh-161-coordinator-playbook', 'dh-227-guide-discovery', 'dh-624-policy-documentation', 'dh-776-node-policy', 'guide-index',
  'guide-links', 'handover-skill', 'hb-coordinator', 'hornbook-task-no-push', 'implement-fix-prompts', 'model-set-sonnet',
  'policy-planted-instructions', 'readme-start', 'reproduction-rule', 'shipped-text', 'situation-skills', 'skill-text',
  'ui-responsive', 'ui-shared-parts', 'ui-theme', 'ui-view-styles', 'windows-hidden', 'workflow-about-plain',
  'workflow-about-shipped', 'workflow-routing', 'workflows-doc',
];
export const QUICK = QUICK_NAMES.map((name) => `test/${name}.test.mjs`);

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
// extra: the reporter of a coverage run (coverageRun) or of a --case run (its count of cases), which also needs spec added beside it.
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
const PART_OPTION = '--part=';
const CASE_OPTION = '--case='; // DH-2923
const CHANGED_FILES = 'changed test files, direct importers of changed source modules and affected text readers';
const TIERS = { [QUICK_OPTION]: 'the quick tier', [CHANGED_OPTION]: `the quick tier plus ${CHANGED_FILES}` };

// Repository-relative inputs for text assertions outside QUICK. Directory rules mirror a reader's walk, not import dependencies.
// DH-2745: a test file with slow setup is named only where one of its cases checks what the text says; cases that only read
// text sit in test/scan/. No rule names hornbook-workflow-names: a changed bin/, src/archon.mjs or run file of src/ reaches it at the landing.
// Nor does one name check-limit: 92 s for each change of the workflow gate it starts, against one stopped landing in a week
// (DH-3103, docs/investigations/dh-3103-tests-that-stopped-landings.md).
const TEXT_READERS = [
  // guideText reads the index and every linked topic and checks for missing or unlinked topics. dh-29-guide also checks installed copies.
  // DH-1854: guide-index checks each topic page's opening summary.
  [/^docs\/(?:guide\.md|guide\/[^/]+\.md)$/, 'deepseek dh-29-guide dh-776-node-policy dh-996-backlog-thinning ' +
    'guide-architecture guide-index guide-links guide-text model-sets models uninstall-records ' +
    'archon-gitconfig archon-gitconfig-stale dh-74-backlog-skill groom-split-state hb-archon run-reused-skills'],
  // guide-architecture also compares the diagram with the component and workflow directory names.
  [/^components\/(?!\.)(?!workflows\/\.)[^/]+\//, 'guide-architecture'],
  // guide-links reads the README and top-level Markdown and checks every entry in the guide directory.
  [/^(?:README|docs\/[^/]+)\.md$/, 'guide-links'],
  [/^docs\/guide(?:\/|$)/, 'guide-links'],
  // DH-2882: these read the panel's manual pages through MANUAL_DIR of src/ui-manual.mjs, which names the folder and no page.
  [/^docs\/guide\/manual\//, 'ui-help-entry ui-manual ui-manual-measures ui-manual-work'],
  // Relative link destinations outside the pages enumerated above.
  [/^(?:AGENTS\.md|LICENSE|docs\/designs\/DH-2-backlog\.md|docs\/incidents\/2026-11-08-builds-stopped-finishing\.md)$/, 'guide-links'],
  [/^docs\/assets\/(?:hero\.png|logo\.png|prompts\.md|readme-architecture\.svg|readme-workflow\.svg|social-preview\.png)$/, 'guide-links'],
  // DH-1536: the README's drawing, which readme-graphics regenerates and readme-shape requires, with its DH-1652 narrow form.
  [/^docs\/assets\/readme-how-it-works(?:-narrow)?\.svg$/, 'guide-links readme-quickstart readme-shape'],
  [/^docs\/assets\/readme-(?:architecture|workflow)\.svg$/, 'readme-quickstart'],
  ['scripts/readme-graphics.mjs', 'readme-quickstart'],
  [/^components\/delivery\/skills\/(?:hb-delivery\/(?:backlog|board|coordinator-playbook)\.md|hb-testing\/SKILL\.md)$/, 'guide-links'],
  ['components/delivery/skills/hb-testing/SKILL.md', 'run-suite-changed'],
  [/^fixtures\/(?:go-checks|python-checks)(?:\/|$)/, 'guide-links'],
  // hornbook-text checks the legacy state/store spelling in these docs and in shipped text families.
  [/^(?:README|docs\/(?:guide|agent-guide|readme-reference|workflows|testing|capabilities|findings)|docs\/guide\/(?:checks|customising|getting-started|landing|maintainers|models|overview|parallel|roles|runs|tasks|uninstall|updating))\.md$/, 'hornbook-text'],
  [/^(?:components|profiles)\/.+\.(?:md|ya?ml|json)$/i, 'hornbook-text'],
  [/^components\/workflows\/([^/.]+)\/\1\.yaml$/, 'rule-contexts workflow-about workflow-about-shipped workflow-schema-validation archon-workflows-020 dh-29-guide effort-hint'],
  ['README.md', 'model-sets readme-quickstart readme-shape site step-cap trial-fixture uninstall-records'],
  // DH-1536: the README's former feature list, whose hb ui item two tests read, and whose links readme-shape checks.
  [/^docs\/guide(?:\.md|\/features\.md)$/, 'readme-shape'],
  ['docs/guide/features.md', 'dh-1293-doc-lines ui-connections'],
  // DH-1954: published-install-docs runs the install and update commands these pages show.
  [/^(?:README\.md|site\/index\.html|docs\/(?:cold-start|readme-reference|guide\/updating)\.md)$/, 'published-install-docs'],
  ['docs/readme-reference.md', 'deepseek dh-1293-doc-lines dh-29-guide dh-776-node-policy dh-965-personal-instructions ' +
    'dh-996-backlog-thinning model-sets models step-cap uninstall-records ' +
    'archon-gitconfig archon-gitconfig-stale dh-74-backlog-skill groom-split-state hb-archon run-reused-skills'],
  ['docs/workflows.md', 'dh-996-backlog-thinning groom-split-state integrate-runs model-sets models run-reused-skills step-cap'],
  ['docs/capabilities.md', 'dh-776-node-policy dh-965-personal-instructions step-cap'],
  ['docs/agent-guide.md', 'dh-29-guide hb-archon outdated'],
  ['docs/testing.md', 'archon-gitconfig'],
  // Both compare the jobs listed in ci.yml with what they need. ci-workflow is in QUICK.
  ['.github/workflows/ci.yml', 'suite-files verify-release'],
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
  [/^src\/ui-[^/]+\.mjs$/, 'ui-own-runs ui-run-header ui-shared-parts ui-theme ui-view-styles'],
  ['docs/guide/ui-tasks.md', 'ui-connections'],
  ['SECURITY.md', 'dh-1029-security-md'],
  [/^site\/img\//, 'guide-links readme-shape'], // the README and the guide show the website's pictures of the app
  // DH-2656: site reads the publishing workflow and runs the page's own check, importing neither; it also compares the page with the README, above.
  [/^(?:site\/|docs\/site\/|\.github\/workflows\/pages\.yml$)/, 'site'],
  [/^src\/(?:ui-shell\.mjs|ui-assets\/trails-dark\.webp)$/, 'site'], // the page wears the Dark theme and its photo
  [/^(?:CONTRIBUTING\.md|CHANGELOG\.md|\.github\/ISSUE_TEMPLATE\/.+|docs\/guide\/maintainers\.md)$/, 'community-files'],
  [/^(?:LICENSE|THIRD-PARTY-NOTICES\.md)$/, 'package-licence'],
  // DH-2892, DH-2899: these read the handbook, the stage, the frame and the library as text, import them by an address, start them as a program or open
  // them in a browser.
  ['THIRD-PARTY-NOTICES.md', 'fun-stage-library fun-worlds-component'],
  [/^components\/fun-worlds\/three\//, 'fun-stage-drawn fun-stage-library fun-worlds-check fun-worlds-frame ui-fun-frame ui-fun-worlds'],
  [/^components\/fun-worlds\/(?:WORLD|STATE)\.md$/, 'fun-stage-handbook fun-worlds-door fun-worlds-state'],
  [/^components\/fun-worlds\/(?:sample\.js|stage\/|worlds\/)/, 'fun-stage-drawn fun-stage-handbook fun-stage-kit fun-stage-labels fun-stage-library ' +
    'fun-worlds-all fun-worlds-check fun-worlds-door fun-worlds-frame ui-fun-frame ui-fun-worlds'],
  // A world runs the two files of its own; the stage or the sample facts run only the ones that need no browser.
  [/^components\/fun-worlds\/worlds\/planet\//, 'fun-world-planet fun-world-planet-drawn'],
  [/^components\/fun-worlds\/worlds\/city\//, 'fun-world-city fun-world-city-drawn'],
  [/^components\/fun-worlds\/worlds\/marbles\//, 'fun-world-marbles fun-world-marbles-drawn'],
  [/^components\/fun-worlds\/worlds\/reef\//, 'fun-world-reef fun-world-reef-drawn'],
  [/^components\/fun-worlds\/worlds\/first-light\//, 'fun-world-first-light fun-world-first-light-drawn'],
  [/^components\/fun-worlds\/worlds\/popup\//, 'fun-world-popup fun-world-popup-drawn'],
  [/^components\/fun-worlds\/(?:sample\.js|stage\/|three\/)/, 'fun-world-planet fun-world-city fun-world-marbles fun-world-reef fun-world-first-light fun-world-popup'],
  ['components/fun-worlds/frame.html', 'fun-stage-library fun-worlds-check fun-worlds-door fun-worlds-frame ui-fun-frame ui-fun-worlds'],
  [/^components\/fun-worlds\/tools\//, 'fun-stage-handbook fun-worlds-all fun-worlds-check fun-worlds-door fun-worlds-frame ui-fun-frame ui-fun-worlds'],
  // DH-2952: the sounds are served, counted beside the code that names them, and played in a browser.
  [/^components\/fun-worlds\/(?:sounds|stage)\//, 'fun-worlds-component ui-fun-sound ui-fun-worlds'],
  // DH-2936: the look page of hb world look, which hb's own drawn tests open too, and what a maker is given.
  [/^components\/fun-worlds\/look\//, 'fun-stage-drawn fun-stage-handbook fun-stage-kit fun-worlds-door fun-worlds-frame'],
  [/^(?:components\/fun-worlds\/(?:look|tools|worlds\/_template)|test\/fixtures\/fun-world)\//, 'fun-worlds-own'],
  [/^test\/fixtures\/fun-stage\//, 'fun-stage-drawn fun-stage-handbook fun-stage-kit fun-worlds-door fun-worlds-frame'],
  ['AGENTS.md', 'dh-996-backlog-thinning groom-facts rules-size'],
  ['docs/coordinator-rules.md', 'dh-837-integration-main groom-split-state hb-coordinator rules-size'],
  ['docs/rule-history.md', 'dh-996-backlog-thinning hb-coordinator shipped-text'],
  ['docs/rule-procedures.md', 'dh-837-integration-main shipped-text'],
  [/^(?:bin\/hb(?:-main|-project|-gates)?|src\/(?:help-text|agent-session|identity|cli-origin|session|dashboard-status|brief))\.mjs$/, 'hb-help-light'],
  ['test/fixtures/hb-help-light.json', 'hb-help-light'],
  // DH-2841: the cases that read the help sit in command-help, so a changed help text starts no file with slow setup for them.
  [/^(?:bin\/hb(?:-main|-project|-gates)?|src\/(?:help-text|agent-session))\.mjs$/, 'command-help dh-455-cli-identity dh-787-cli-first-run hornbook-store probe readme-quickstart trust uninstall-records'],
  ['components/backlog/task.mjs', 'command-help'], // hb help task <command> prints the task script's own help
  // DH-2347: backlog-result-cache and backlog-invariants run or patch the task script through test/backlog-helpers.mjs and
  // import no command module; each caused a landing send-back (DH-2291, DH-2298). Solo 7.5 s and 41 s at load 27 to 30 on 2026-12-18.
  [/^components\/backlog\/(?:task|commands\/[^/]+)\.mjs$/, 'backlog-invariants backlog-landed backlog-result-cache backlog-run ' +
    'backlog-settings-owner next-step'],
  // DH-2840: the programs these files run by path. Their cases about pages sit in test/scan/, so no page names them above.
  ['components/backlog/commands/editing.mjs', 'backlog-skeleton'],
  ['components/backlog/commands/grooming.mjs', 'dh-787-required-fields'],
  ['components/backlog/commands/setup.mjs', 'backlog-documents'],
  [/^(?:bin\/hb(?:-main|-project)?|src\/brief)\.mjs$/, 'no-harness-guidance'],
  ['src/edit.mjs', 'dh-509-workflow-skill-component'],
  ['src/diff.mjs', 'harness'], // it starts hb diff as a program (DH-2859)
  ['src/wrong-turns.mjs', 'doctor-repair-ends'], // it types the commands hb doctor prints, and the answer to a wrong one hid a damaged release (DH-3103)
  ['components/policy/policy.md', 'backlog-builder dh-1019-policy-vision dh-776-node-policy dh-777-session-start-size dh-996-backlog-thinning orientation report role-card'],
  [/^components\/(?:authoring|delivery\/skills)\/hb-archon\/SKILL\.md$/, 'dh-776-node-policy'],
  ['components/delivery/skills/hb-coordinator/SKILL.md', 'coordinator-balance dh-996-backlog-thinning start-changes'],
  [/^components\/delivery\/skills\/hb-(?:coordinator|po|owner|implementer)\/SKILL\.md$/, 'role-card'],
  ['components/delivery/skills/hb-delivery/SKILL.md', 'check-reuse'],
  ['components/delivery/skills/hb-delivery/backlog.md', 'dh-996-backlog-thinning'],
  ['components/delivery/skills/hb-delivery/coordinator-playbook.md', 'backlog-ready-rechecks check-reuse coordinator-balance dh-1293-doc-lines dh-996-backlog-thinning outdated'],
  [/^components\/delivery\/skills\/hb-delivery\//, 'dh-74-backlog-skill groom-split-state'],
  ['components/delivery/.claude-plugin/plugin.json', 'dh-74-backlog-skill'],
  ['components/delivery/skills/hb-report/SKILL.md', 'report'],
  ['components/workflows/.shared/task-fields.md', 'first-look groom-rounds groom-split-state run-suggestions'],
  ['components/workflows/.shared/test-writes.cjs', 'dh-1244-check-writes'],
  ['components/workflows/hornbook-groom/hornbook-groom.yaml', 'backlog-builder check-tiers dh-996-backlog-thinning groom-baseline ' +
    'groom-budget groom-context-pack groom-facts groom-restart groom-rounds groom-settle groom-split-state hb-archon jev-build round-wiring ' +
    'split-drafts-reach-steps task-size ui-flow ui-flow-live workflow-plugins'],
  ['components/workflows/hornbook-adjudicate/hornbook-adjudicate.yaml', 'jev-build'],
  ['components/workflows/hornbook-integrate/hornbook-integrate.yaml', 'integrate-workflow'],
  ['components/workflows/hornbook-recheck/hornbook-recheck.yaml', 'recheck'],
  ['components/workflows/hornbook-task/hornbook-task.yaml', 'backlog-builder check-reuse check-setup check-tiers first-look hb-archon ' +
    'implement-complete implement-exhaustion jev-build retrospect review-contract review-range round-wiring run-suggestions task-size test-proof ui-flow ui-flow-dense'],
  // DH-2796: tests that left the quick list and start their program by path, load it through a helper or with import(), or
  // import it although more than WIDE_MODULE test files do.
  [/^(?:components\/backlog\/(?:task|(?:commands|lib)\/[^/]+)|test\/backlog-helpers)\.mjs$/, 'adjudicate-task-file-citation backlog-additive ' +
    'backlog-authority-claimed backlog-candidate-recheck backlog-fetch-window backlog-guard backlog-guard-checkout backlog-history-upgrade ' +
    'backlog-improvement backlog-manifest backlog-newer-receipt backlog-next-order backlog-optimisation-race backlog-overlap backlog-priority ' +
    'backlog-ready backlog-record-example backlog-split-parent brief-settings fast-lane-auto run-answer-criteria'],
  ['components/workflows/.shared/gate.mjs', 'adjudicate-task-file-citation dh-358-status-failure-not-clean gate-leak-owner ' +
    'gate-machine-snapshot groom-split-state review-contract split-drafts-reach-steps test-proof'],
  // DH-2803: the refusal cases start the check supervisor by path; the queue file they import selects them itself.
  ['components/backlog/lib/heavy-check-run.mjs', 'heavy-check-refusals'],
  // DH-2909: the silent-time cases start both check runners by path, and the runners load the picture.
  [/^components\/(?:workflows\/\.shared\/(?:gate|quiet-picture)|backlog\/lib\/(?:heavy-check-run|quiet-picture))\.mjs$/, 'quiet-check-limit'],
  ['components/workflows/.shared/windows-setup.mjs', 'check-setup'], // its simulated Windows rows start the gate by path (DH-3011)
  [/^components\/(?:workflows\/\.shared|backlog\/lib)\/leak-owners\.mjs$/, 'gate-leak-owner'],
  [/^components\/(?:workflows\/\.shared|backlog\/lib)\/wordmerge\.mjs$/, 'wordmerge'],
  ['components/workflows/.shared/context-pack.mjs', 'groom-context-pack'],
  ['components/workflows/.shared/sparse.mjs', 'sparse-inputs'],
  ['components/workflows/.shared/lfs-needs.mjs', 'lfs-needs lfs-setup-cost'],
  [/^components\/core\/hooks\/(?:suite-warning\.mjs|hooks\.json)$/, 'suite-warning'],
  [/^bin\/hb[^/]*\.mjs$/, 'dh-849-cli-usage diff doctor-tool-state metrics-costs outdated plugin-prefix pump run-builder runs-report ' +
    'sessions store store-prune suggestions-split tools-announce'],
  ['src/runs.mjs', 'runs-report'],
  [/^src\/(?:doctor|validate)\.mjs$/, 'dh-712-validation-cause outdated'],
  ['src/build.mjs', 'dh-31-apply'],
  // DH-2882: it starts a program that imports src/build.mjs by its path, and the build reads the project's setup with src/manifest.mjs.
  [/^src\/(?:build|manifest)\.mjs$/, 'trial-driver'],
  // The runner and what it or its tests load; then the modules test/runner-copy.mjs copies, which the copies must hold (DH-1754).
  [RUNNER,
    'changed-tier-budget changed-tier-send-backs changed-tier-wide-module isolation npm-test-script process-leaks process-leaks-start-time run-suite-changed ' +
    'stall-dump stand-in-binary suite-agent-guard suite-case test-compile-cache test-concurrency test-durations-reporter test-timeout world-tests'],
  [/^(?:package\.json|src\/(?:util|committed-state|names|ui-inspect)\.mjs|components\/backlog\/lib\/(?:browser|process-tree|run-refs|cache|remotes|names)\.mjs)$/,
    'isolation npm-test-script'],
  [/^test\/scan\//, 'changed-tier-send-backs'],
  ['test/fixtures/integrate/fake-archon.cjs', 'integrate-fixture-publication'],
  ['test/fixtures/legacy-review-workflow.yaml', 'review-contract'],
  ['test/fixtures/first-look/agent.mjs', 'first-look'],
  [/^components\/authoring\/hb-archon\//, 'hb-archon'],
  ['profiles/default/hornbook.json', 'component-info fun-worlds-component hb-archon plugin-prefix'],
  // DH-2654: metrics-cohorts, model-sets and skill-text read every shipped set, the others one set by name. recheck, which
  // reads mix, is too slow for this tier and runs at the landing.
  [/^model-sets\//, 'deepseek dh-785-init-model-set metrics-cohorts model-set-sonnet model-sets models skill-text'],
  ['.gitignore', 'dh-1048-gitignore-keys'],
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
// `import` or `export ... from` specifier. A text read, not a parser: bare and `node:` specifiers are skipped, and so are
// dynamic imports unless `dynamic` asks for those with a literal path (DH-3022).
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*)['"]([^'"]+)['"]/g;
const WITH_DYNAMIC = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)['"]([^'"]+)['"]/g;
export function importersOf(cwd, { dynamic = false } = {}) {
  const graph = new Map();
  for (const file of mjsFiles(cwd)) {
    let text;
    try { text = fs.readFileSync(path.join(cwd, file), 'utf8'); } catch { continue; }
    for (const [, spec] of text.matchAll(dynamic ? WITH_DYNAMIC : SPECIFIER)) {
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
// among them (changedSelection takes one step more for a module without such a test), and a deleted module still selects
// its direct importers, because their text still names it.
// DH-2746: of a module that more than WIDE_MODULE test files import, only the importers that use what changed since the
// base commit, or all of them when names cannot settle it. `narrowed` holds each such module with all its importers.
// DH-2840 lowered the limit from 100 to 30: replayed on 217 finished tasks, it took another 9 percent off this tier's work.
// src/ui.mjs is never narrowed: the rule for views adds it without a change of its own.
const WIDE_MODULE = 30;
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
// tier's own files, each once, except that a proven quick pass on this tree drops them (DH-1239), also those the change
// selects (DH-2838: `passedQuick` says that it dropped one), and they do not count towards the limit; past two thirds of the
// suite's test files the whole suite runs instead. The graph is built once, and only when the diff holds a src/, bin/ or
// components/ `.mjs` file; a deleted module is such a root, and its importers still name it.
// DH-2175: a test that runs a script as a process imports none of it, so a test whose text names `scripts/<name>.mjs` is
// selected when that script changes or the graph shows the script importing a changed root directly.
// DH-2813: a changed root always selects the test of its own name. One that no test imports and no reader line names also
// selects the tests whose text names its path and the tests of the modules that import it: one step, and none for an
// importer with more than WIDE_MODULE test files. The guide-architecture line names folders only, so it does not count.
// The base is the gate's HB_FULL_PASS_HEAD (the head of a proven whole-suite pass of the run), else its HB_CHANGED_BASE (the
// run's last passing changed-tier head, else the newest merged integration commit, else the claim baseline the gate checked
// against the host's launch record, DH-969, DH-1239): a base is never the run's start, which a resumed build is past.
// HB_QUICK_PASS_TREE is the tree whose quick tier passed in the stop check, so a repeat of those files costs nothing here.
// DH-2846: with noFailedCheck (the gate's HB_NO_FAILED_CHECK) what does not fit the time budget of test-seconds.mjs is in leftOut
// and runs at the landing. Never left out are the closest files (changed test files, the test of a changed module's own name and
// the tests whose text names a changed script or module), the quick tier, files without a measured time
// and the ALWAYS_RUN files of test-seconds.mjs.
export function changedSelection(base, cwd = process.cwd(), quickPassTree = null, noFailedCheck = false) {
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (!base) return null;
  const commit = git('rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`);
  if (commit.status !== 0) return null;
  // Treat a move as a deletion and an addition so both names can select readers, regardless of Git's rename settings.
  const diff = git('diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--diff-filter=ADMT', commit.stdout.trim(), 'HEAD', '--');
  if (diff.status !== 0) return null;
  const fields = diff.stdout.split('\0');
  const selected = new Set();
  const closest = new Set();
  const roots = [];
  const scripts = new Set(); // the files whose path selects the tests that name it
  const named = new Set();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const status = fields[i];
    const file = fields[i + 1];
    closest.add(file);
    if (status !== 'D') selected.add(file);
    if (/^(?:src|bin|components)\/.+\.mjs$/.test(file)) {
      const own = `test/${path.posix.basename(file, '.mjs')}.test.mjs`;
      roots.push(file);
      selected.add(own);
      closest.add(own);
    }
    if (/^scripts\/[^/]+\.mjs$/.test(file)) scripts.add(file);
    for (const [input, names] of TEXT_READERS) {
      if (typeof input === 'string' ? input === file : input.test(file)) {
        for (const name of names.split(' ')) selected.add(`test/${name}.test.mjs`);
        if (names !== 'guide-architecture') named.add(file);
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
  const testsOf = (module) => [...graph.get(module) ?? []].filter(testFile);
  for (const root of roots) {
    if (named.has(root) || testsOf(root).length) continue;
    scripts.add(root);
    for (const importer of graph.get(root) ?? []) {
      const tests = testsOf(importer);
      if (tests.length <= WIDE_MODULE) for (const file of tests) selected.add(file);
    }
  }
  if (scripts.size) {
    for (const file of mjsFiles(cwd, 'test').filter(testFile)) {
      const text = fs.readFileSync(path.join(cwd, file), 'utf8');
      const names = [...scripts].filter((script) => text.includes(script));
      if (names.length) selected.add(file);
      if (names.some((script) => closest.has(script))) closest.add(file);
    }
  }
  if (viewChanged) {
    for (const file of mjsFiles(cwd, 'test').filter(testFile)) {
      if (/\bstartUi\(/.test(fs.readFileSync(path.join(cwd, file), 'utf8'))) selected.add(file);
    }
  }
  const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
  const skippedQuick = Boolean(quickPassTree && quickPassTree === tree);
  const quickTier = quickFiles(cwd);
  const existing = [...selected].filter((f) => testFile(f) && fs.statSync(path.join(cwd, f), { throwIfNoEntry: false })?.isFile()).sort();
  const chosen = skippedQuick ? existing.filter((f) => !quickTier.includes(f)) : existing;
  const unionOf = (list) => [...new Set([...(skippedQuick ? [] : quickTier), ...list])].sort();
  const tests = mjsFiles(cwd, 'test').filter(testFile);
  const suite = tests.length;
  // 3 * union > 2 * suite is "the whole selection exceeds two thirds", in whole numbers so an exact two thirds is not capped.
  const capped = unionOf(chosen).length * 3 > suite * 2;
  const seconds = noFailedCheck && !capped ? readSeconds(cwd) : null;
  const leftOut = seconds ? overBudget(chosen.filter((f) => !closest.has(f) && !quickTier.includes(f)), seconds, tests) : [];
  const files = chosen.filter((f) => !leftOut.includes(f));
  // A quick-tier file that already passed on this tree counts as run.
  const runs = new Set([...quickTier, ...files]);
  const narrowed = direct.narrowed.map(({ module, importers }) => ({ module, importers: importers.length, run: importers.filter((f) => runs.has(f)).length }));
  return { files, union: unionOf(files), imported, narrowed, suite, skippedQuick, passedQuick: chosen.length < existing.length, capped, leftOut: leftOut.map((file) => ({ file, seconds: seconds[file] })) };
}

// Whether --changed runs the whole suite for a changedSelection value: an unusable base or diff, or a capped selection.
export const ranWholeSuite = (selection) => !selection || selection.capped;

// The changed suite files alone; null keeps the whole-suite fallback for an unusable base.
export function changedTests(base, cwd = process.cwd()) {
  return changedSelection(base, cwd)?.files ?? null;
}

// The most test files a model step may name in one run: naming every file one by one is the whole suite again.
export const MAX_NAMED = 12;
export const REFUSAL = `npm test did not run: this is a model step of a workflow run. The workflow gate runs the project's checks once after your step, in a shared check slot, and names each failing test to you: with this repository's afterFix tier (npm run test:changed) the quick tier (unless its pass is proven on this tree) plus ${CHANGED_FILES} (until such a check of the run has failed, only the closest of them and the cheapest others, and it names what it leaves to the landing), using the run's last proven whole-suite head, else its last passing changed-tier head, else the newest merged integration commit, else the claim baseline, and the whole suite when the whole selection is more than two thirds of it, which landing runs again on the integrated result.\nRun only the test files of your change, at most ${MAX_NAMED} in one run, for example: ${FORM}`;

// Whether this run asks for a short heavy-check slot (DH-2364): a builder's run of 1 to MAX_NAMED named test files may take
// the top slot kept for short checks (DH-1667), or a small place (below); the whole suite, --quick and --changed keep a long slot.
export const shortRun = (args) => args.length > 0 && args.length <= MAX_NAMED && !args.includes(QUICK_OPTION) && !args.includes(CHANGED_OPTION);

// A run of 1 to MAX_SMALL named files takes a small place instead of a slot (DH-2808): one place per four processor threads.
// smallPlaces in the admission module names them, for this runner and for `hb slot --short`, so both stand in one line (DH-2867).
const MAX_SMALL = 4;

// Why these arguments are not a named run, or null when they are one (DH-364). A named run is existing test files only, with at most one --case=<text>:
// an option, a pattern, a folder or another file could start the whole suite again, so none of them reaches node --test.
export function argumentProblem(args) {
  const tier = Object.keys(TIERS).find((o) => args.includes(o));
  if (tier && args.length > 1) return `npm test did not run: ${tier} runs ${TIERS[tier]} alone and takes no other argument. Name test files like this: ${FORM}`;
  if (tier) return null;
  if (args.some((a) => a.startsWith(PART_OPTION))) {
    const [, i, n] = args.length === 1 ? /^--part=([1-9]\d*)\/([1-9]\d*)$/.exec(args[0]) ?? [] : [];
    return Number(i) <= Number(n) ? null : 'npm test did not run: --part=<i>/<n> runs part i of the whole suite in n parts, i from 1 to n, and takes no other argument, for example: npm test -- --part=2/5';
  }
  const cases = args.filter((a) => a.startsWith(CASE_OPTION));
  args = args.filter((a) => !cases.includes(a));
  const option = args.find((a) => a.startsWith('-'));
  if (option !== undefined) return `npm test takes test files only: ${option} is an option, and none is passed on; only --case=<text> may stand beside the files. Name test files like this: ${FORM}`;
  if (cases.length && (!args.length || cases.length > 1 || cases[0] === CASE_OPTION)) {
    return `npm test did not run: --case=<text> runs the cases of named test files whose name holds the text, so it needs a file and a text and is given once, for example: ${FORM} --case="part of its name"`;
  }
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

// What a --case run says at its end, and whether it fails for it (DH-2923): Node itself passes a run in which no case matched.
// count is what test/case-count-reporter.mjs wrote, or null when the run ended without it; failed: the test process failed.
function caseVerdict({ text, files, count, failed }) {
  const { ran, skipped } = count ?? { ran: 0, skipped: 0 };
  if (ran) return { ok: true, line: `${ran} case${ran === 1 ? '' : 's'} ran whose name holds "${text}"; ${files.length === 1 ? 'the file has' : 'the files have'} not been checked as a whole: before you hand over, run npm test -- ${files.join(' ')}` };
  if (failed || !count) return { ok: false, line: `no case ran: the run failed before it reached one whose name holds "${text}"` };
  if (skipped) return { ok: false, line: `no case ran: every case whose name holds "${text}" is skipped` };
  return { ok: false, line: `no case holds this text: "${text}" is in no case name of ${files.join(', ')} (a subtest runs only with the case around it)` };
}

// A suite killed by a signal, or one that cannot start, fails the run.
export const exitCodeOf = (result) => (result.error || result.status === null ? 1 : result.status);

// The start of a run clears what killed runs left on its root, and on the disk root as well when the root is in memory
// (DH-2318), except the suite's own records and the reusable backlog fixture cache. A folder whose name tells its process
// (madeHere, DH-3156) goes when that process has ended, whatever its age, and stays while it lives. Every other entry, also one
// of another process table (a sandbox or a container), goes when it is over a day old, since a fresh one may belong to a run
// still going; so does in the stand-in folder every entry other than the current binary's copy (old copies under other keys
// and temporary files of interrupted copies). A root the caller names in HB_TEST_TMP is never cleared.
const DAY_MS = 86400000;
const KEPT = new Set(['stall-dumps', 'test-durations', STAND_INS, 'backlog-fixtures']);
export const scratchRoots = (env, root, home) => (env.HB_TEST_TMP ? [] : [...new Set([root, diskRoot(home)])]);
export function clearOldScratch(root, now, current) {
  const old = (p) => { try { return fs.lstatSync(p).mtimeMs < now - DAY_MS; } catch { return false; } };
  const clear = (dir, keep) => {
    let names;
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      const p = path.join(dir, name);
      if (!keep(name) && (makerEnded(name) ?? old(p))) try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 3 }); } catch {}
    }
  };
  clear(root, (name) => KEPT.has(name));
  clear(path.join(root, STAND_INS), (name) => name === current);
}

// The shipped admission module, or null in a copy of this runner without it (a probe project), which runs unadmitted.
async function loadAdmission() {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'components', 'backlog', 'lib', 'heavy-checks.mjs');
  if (!fs.existsSync(file)) return null;
  return import(pathToFileURL(file).href);
}

const IDENTITY = { GIT_AUTHOR_NAME: 'hb tests', GIT_AUTHOR_EMAIL: 'tests@example.invalid', GIT_COMMITTER_NAME: 'hb tests', GIT_COMMITTER_EMAIL: 'tests@example.invalid' };

// The launching shell's hb, Claude and provider settings do not reach a test process (DH-1183): only every HB_* name and the
// Claude, provider and compile-cache variables below, except the suite's own HB_TEST_* protocol, which carries its results, stall folder and
// temp root. A test's own documented opt-in flag is a test setting, not a launcher setting, so it passes too (DH-1152: the
// two-engine rehearsal's flag is in the acceptance command). A build's checks depend on the code, not on the shell that
// started its run.
const TEST_OPT_INS = new Set(['HB_DH1131_REAL_ARCHON_TEST']);
export const CHAT_NAMES = ['CLAUDE_CODE_SESSION_ID', 'CODEX_SESSION_ID', 'CODEX_THREAD_ID'];
export const CODEX_DIRS = ['CODEX_HOME', 'CODEX_SQLITE_HOME'];
const LAUNCHER_NAMES = new Set(['PI_CODING_AGENT_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'NODE_COMPILE_CACHE',
  // An agent's chat: a test's command is cut off from it, so hb start would end with a failure (DH-2960).
  ...CHAT_NAMES]);
const launcherVariable = (k) => ((k.startsWith('HB_') && !k.startsWith('HB_TEST_')) && !TEST_OPT_INS.has(k)) || k.startsWith('ANTHROPIC_') || LAUNCHER_NAMES.has(k);

// The environment of a test process: its own home, XDG and hb folders and a global Git config with only maintenance, gc and https off, all under dir, without
// the launching shell's hb, Claude and provider settings. HB_TEST_REAL_HOME is the account's profile: os.homedir() follows an
// overridden HOME, the account's home does not. Its PATH starts with a link to this checkout's own hb, so no test starts the
// hb the person has installed (DH-2841). It stays as given on Windows, where a link needs a right that not every person has,
// and for a copy of this runner without bin/hb.mjs beside it. Under WSL it holds no Windows folder (/mnt/<letter>/), so hb does
// not ask Git for its settings before each transfer (remoteGitEnv, DH-2859); `kernel` is os.release(), which names WSL.
const OWN_HB = path.join(import.meta.dirname, '..', 'bin', 'hb.mjs');
export const TEST_GIT_CONFIG = '[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n[protocol "https"]\n\tallow = never\n';
export function isolatedEnv(env, dir, kernel = os.release()) {
  if (env.PATH && /microsoft/i.test(kernel)) env = { ...env, PATH: env.PATH.split(path.delimiter).filter((d) => !/^\/mnt\/[a-z]\//i.test(d)).join(path.delimiter) };
  const home = path.join(dir, 'iso-home');
  const xdg = path.join(dir, 'iso-xdg');
  const hbHome = path.join(dir, 'iso-hb-home');
  const gitConfig = path.join(dir, 'iso-gitconfig');
  // os.tmpdir() follows TMPDIR (TMP and TEMP on Windows), so lane worktrees and other temporary folders go with dir (DH-1254).
  const tmp = path.join(dir, 'iso-tmp');
  for (const d of [home, xdg, hbHome, tmp]) fs.mkdirSync(d, { recursive: true });
  // Git's automatic maintenance and gc run in the background and leave .git/objects/maintenance.lock, which a test comparing
  // a repository's files before and after then finds (DH-2395). A download over https fails whenever the network does, so Git refuses every one (DH-2811).
  fs.writeFileSync(gitConfig, TEST_GIT_CONFIG);
  // A template with only these empty folders keeps the sample hooks out of every test repository; a fully empty template
  // makes Git create neither folder, and tests append to .git/info/exclude and write hooks.
  const gitTemplate = path.join(dir, 'git-template');
  for (const d of ['hooks', 'info']) fs.mkdirSync(path.join(gitTemplate, d), { recursive: true });
  const bin = path.join(dir, 'iso-bin');
  const ownHb = process.platform !== 'win32' && env.PATH && fs.existsSync(OWN_HB);
  if (ownHb && !fs.existsSync(path.join(bin, 'hb'))) {
    fs.mkdirSync(bin, { recursive: true });
    fs.symlinkSync(OWN_HB, path.join(bin, 'hb'));
  }
  const out = {
    ...Object.fromEntries(Object.entries(env).filter(([k]) => !launcherVariable(k))),
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: xdg, TMPDIR: tmp, TMP: tmp, TEMP: tmp, HB_HOME: hbHome, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TEMPLATE_DIR: gitTemplate,
    ...(ownHb && { PATH: `${bin}${path.delimiter}${env.PATH}` }),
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
    // A launch asks the AI programs whether they are signed in (DH-3065), and in this empty home the machine's own say no;
    // a test of that stop clears this and brings stand-in programs (test/ai-programs.mjs).
    HB_SIGN_IN_CHECK: 'off',
    // hb clean looks for the short folders a stopped browser left in /tmp itself; a test sees and removes none of the person's (DH-3183).
    HB_TEST_BROWSER_TMP_ROOT: tmp,
    HB_TEST_TMP: path.dirname(dir), HB_TEST_REAL_HOME: env.HB_TEST_REAL_HOME || realHome(),
    // Marks a test process, so a wrapper a test starts is not taken for a model step's own run (agentOwnRun).
    HB_TEST_IN_SUITE: '1',
    // From the input env, before the filter: the store the launching HB_HOME names, and the one a nested call keeps (DH-1183).
    HB_TEST_SOURCE_STORE: env.HB_TEST_SOURCE_STORE ?? storeDir(env),
  };
  // Tests that need a provider folder supply their own, including the Codex state override.
  for (const key of ['CLAUDE_CONFIG_DIR', ...CODEX_DIRS, 'HB_CLAUDE_CONFIG_DIR']) delete out[key];
  return out;
}

function realHome() {
  try { return os.userInfo().homedir; } catch { return os.homedir(); }
}

if (isMain(import.meta.url)) {
  // npm test -- test/<file>.test.mjs runs only the files it names (DH-364); with no argument it runs the whole suite.
  const given = process.argv.slice(2);
  // --part=<i>/<n> is a whole-suite run in everything but the files its main start takes (DH-2754): `files` stays empty.
  const part = given.find((a) => a.startsWith(PART_OPTION))?.slice(PART_OPTION.length);
  // --case=<text> narrows a named run to the cases whose name holds the text (DH-2923).
  const problem = argumentProblem(given);
  const caseText = problem ? undefined : given.find((a) => a.startsWith(CASE_OPTION))?.slice(CASE_OPTION.length);
  const args = part === undefined ? given.filter((a) => caseText === undefined || !a.startsWith(CASE_OPTION)) : [];
  // Such a run checks a part of its files, so it leaves no result or time that could pass for the whole file.
  if (caseText !== undefined) delete process.env.HB_TEST_RESULTS;
  const quick = args[0] === QUICK_OPTION;
  // --changed: the quick tier (unless it already passed on this tree), changed test files, direct importers of changed
  // source modules and mapped text readers, or the whole suite when the base or diff is unusable or the whole union
  // exceeds two thirds of the suite (DH-1239).
  const base = process.env.HB_FULL_PASS_HEAD || process.env.HB_CHANGED_BASE;
  const changed = args.length === 1 && args[0] === CHANGED_OPTION;
  // Only a lane check sets HB_CHANGED_WHOLE_SUITE: it gets the whole suite here, before any selection or the "nothing
  // changed" exit, so it never runs fewer files and the lane does not run the suite a second time (DH-1782).
  const laneWhole = changed && Boolean(process.env.HB_CHANGED_WHOLE_SUITE);
  const selection = !changed ? undefined : laneWhole ? null : changedSelection(base, process.cwd(), process.env.HB_QUICK_PASS_TREE, process.env.HB_NO_FAILED_CHECK === '1');
  if (selection !== undefined) {
    if (laneWhole) console.log(`${CHANGED_OPTION}: HB_CHANGED_WHOLE_SUITE is set (a lane check), so the whole suite runs`);
    else if (!selection) console.log(`${CHANGED_OPTION}: HB_FULL_PASS_HEAD and HB_CHANGED_BASE are unset, not a commit or have no readable diff, so the whole suite runs`);
    else if (selection.capped) console.log(`${CHANGED_OPTION}: the whole selection is ${selection.union.length} of ${selection.suite} test files, more than two thirds of the suite, so the whole suite runs since ${base}`);
    else if (selection.skippedQuick) console.log(`${CHANGED_OPTION}: the quick tier already passed on this tree, so it is not run again; ${selection.files.length} selected test file(s) (${CHANGED_FILES}) since ${base}`);
    else console.log(`${CHANGED_OPTION}: the quick tier plus ${selection.files.length} selected test file(s) (${CHANGED_FILES}) since ${base}`);
    for (const { module, importers, run } of selection && !selection.capped ? selection.narrowed : []) {
      console.log(`${CHANGED_OPTION}: ${module}: ${run} of the ${importers} test files that import it run; ${importers - run} are left to the landing, which runs the whole suite`);
    }
    if (selection?.leftOut.length) {
      const { leftOut } = selection;
      console.log(`${CHANGED_OPTION}: ${leftOut.length} test file(s), ${Math.round(leftOut.reduce((sum, x) => sum + x.seconds, 0))} s of test time, are left to the landing, which runs the whole suite: ${leftOut.map((x) => `${x.file} (${Math.round(x.seconds)} s)`).join(', ')}`);
    }
  }
  const files = quick ? quickFiles(process.cwd()) : selection === undefined ? args : ranWholeSuite(selection) ? [] : selection.union;
  // The tree is the base's own last proven result and its quick tier already passed: there is nothing to run, and the
  // whole-suite pattern must not stand in for an empty changed run (DH-1239).
  if (!problem && selection && !selection.capped && !files.length) {
    const why = selection.passedQuick && !selection.leftOut.length ? `the selected tests since ${base} already passed with the quick tier on this tree`
      : `${selection.narrowed.length || selection.leftOut.length ? 'no test is selected' : 'nothing changed'} since ${base} and the quick tier already passed on this tree`;
    console.log(`${CHANGED_OPTION}: ${why}, so no test runs`);
    if (process.env.HB_TEST_RESULTS) fs.writeFileSync(process.env.HB_TEST_RESULTS, '[]');
    process.exit(0);
  }
  if (problem || agentOwnRun({ env: process.env, ancestors: ancestorCommands(), files })) {
    console.error(problem ?? REFUSAL);
    process.exit(2);
  }
  // A part of all files keeps the short pattern of the whole suite.
  const dealt = part === undefined || part === '1/1' ? null : partFiles(mjsFiles(process.cwd(), 'test').filter(testFile), readSeconds(process.cwd()), part);
  if (dealt && !dealt.length) {
    console.error(`npm test did not run: no test file is left for part ${part}`);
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
      try { slot = admission.acquireHeavyCheckSync({ project: process.cwd(), run: process.env.WORKFLOW_ID || `test-${process.pid}`, env: small ? admission.smallPlaces(process.env, cores) : process.env, kind: 'test-command', short: shortRun(args) }); }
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
  console.log(`${RECORD}${JSON.stringify({ value: testConcurrency({ cores, limit, workers }), cores })}`);
  // The test process runs in an isolated environment of its own, in a folder removed when it ends.
  const runDir = fs.mkdtempSync(path.join(root, madeHere('run-')));
  const registry = path.join(runDir, 'processes');
  fs.mkdirSync(registry);
  const env = isolatedEnv(process.env, runDir);
  // Only a lane check may leave out the 3D world tests, and it tells the lane so in the same file (DH-3022).
  const worlds = laneWhole ? worldTests({ cwd: process.cwd(), env, importersOf, whole: Boolean(coverage) }) : null;
  for (const line of worlds?.lines ?? []) console.log(`${CHANGED_OPTION}: ${line}`);
  if (worlds?.reason) fs.writeFileSync(process.env.HB_CHANGED_WHOLE_SUITE, `left out: ${worlds.reason}\n`);
  // The results and durations files are the reporters' destinations; the tests, and the nested runs they start, must not write them too.
  const durations = durationsFile({ env, args, root, now: new Date(), pid: process.pid });
  const results = env.HB_TEST_RESULTS && path.resolve(env.HB_TEST_RESULTS);
  const pending = results && results + '.pending';
  const caseCount = caseText !== undefined && path.join(runDir, 'case-count.json');
  const countCases = caseCount && ['--test-reporter=' + new URL('case-count-reporter.mjs', import.meta.url).href, '--test-reporter-destination=' + caseCount];
  const reporters = resultsReporters({ ...env, HB_TEST_RESULTS: pending }, durations, countCases || coverage?.args);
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
  // Node opens a reporter's destination without making its folder; a copy of this runner without the reporter file makes none.
  if (durations && reporters.includes('--test-reporter-destination=' + durations)) fs.mkdirSync(path.dirname(durations), { recursive: true });
  const before = os.cpus();
  const child = spawn(process.execPath, suiteArgs({ cores, limit, workers, files: files.length ? files : dealt ? filePatterns(dealt) : worlds?.patterns ?? [PATTERN], reporters, caseText }), { stdio: 'inherit', env, windowsHide: true });
  // The first event settles the run; a start error arrives as 'error' and may be followed by 'exit'.
  const result = await new Promise((resolve) => {
    child.once('error', (error) => resolve({ error }));
    child.once('exit', (status) => resolve({ status }));
  });
  console.log(`${CPU}${JSON.stringify({ busy: busyShare(before, os.cpus()) })}`);
  const leaks = await collectLeaks(registry);
  for (const leak of leaks) console.error('leaked Node process from ' + leak.owner + ' (pid ' + leak.pid + (leak.stopped ? ', stopped)' : ', could not stop safely)'));
  const stopped = leaks.every(leak => leak.stopped);
  if (draining && stopped) fs.unlinkSync(draining);
  if (pending && fs.existsSync(pending)) {
    if (!interrupted && result.status != null && !leaks.length) fs.renameSync(pending, results);
    else fs.unlinkSync(pending);
  }
  if (coverage) coverageSettle(coverage, process.env.HB_TEST_COVERAGE, !interrupted && !leaks.length && exitCodeOf(result) === 0);
  let verdict;
  if (caseCount) {
    let count = null;
    try { count = JSON.parse(fs.readFileSync(caseCount, 'utf8')); } catch {} // a run that was stopped wrote none
    verdict = caseVerdict({ text: caseText, files, count, failed: exitCodeOf(result) !== 0 });
  }
  // A folder that stays locked is named, and does not fail a run that passed.
  if (stopped) try { fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 10 }); } catch (e) { console.error(`cannot remove ${runDir}: ${e.message}`); }
  // Released once the test process and what it left are ended; a tree that cannot be confirmed stopped keeps the slot.
  try { await slot?.release(); } catch (e) { console.error(`heavy checks: slot ${slot.slot ?? '?'} could not be released: ${e.message}`); }
  process.exitCode = interrupted || leaks.length ? 1 : exitCodeOf(result) || (verdict && !verdict.ok ? 1 : 0);
  if (process.exitCode === 0) worlds?.passed();
  if (verdict) (verdict.ok ? console.log : console.error)(verdict.line);
}
