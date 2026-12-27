// DH-3022: the tests that draw or load the 3D worlds, and when a landing check may leave them out: when no file they depend on has
// changed since they last passed. A doubt runs them. test/run-suite.mjs asks this only in a lane check; every other run has them all.
// It gets importersOf as an argument: an import of the runner from here would leave the runner waiting for itself.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { findBrowser, findFullBrowser } from './find-browser.mjs';

const tests = (names) => names.split(' ').map((name) => `test/${name}.test.mjs`);
export const GROUPS = {
  // The stage that draws a world, and each world on it.
  stage: tests('fun-stage-drawn fun-stage-handbook fun-stage-kit fun-stage-labels fun-stage-library fun-world-card-name fun-world-city ' +
    'fun-world-city-drawn fun-world-first-light fun-world-first-light-drawn fun-world-marbles fun-world-marbles-drawn fun-world-planet ' +
    'fun-world-planet-drawn fun-world-popup fun-world-popup-drawn fun-world-popup-limit fun-world-popup-replay fun-world-reef ' +
    'fun-world-reef-drawn fun-world-sound fun-worlds-check fun-worlds-door fun-worlds-frame fun-worlds-page fun-worlds-state'),
  // The worlds inside the pages of hb ui, which any module of the program can change.
  panel: tests('fun-worlds-all fun-worlds-own ui-fun-frame ui-fun-sound ui-fun-worlds'),
};
const BOTH = Object.keys(GROUPS);

// The runner's own modules: they start every test, and some of them by path.
export const RUNNER = /^test\/(?:(?:run-suite|world-tests|find-browser|runner-copy|test-root|temp-root|changed-names|test-seconds|ps-stat|process-leaks|stall-dump|stand-in-binary|test-results-reporter|test-durations-reporter|case-count-reporter)\.mjs|test-seconds\.json)$/;
// What the tests of both groups read as a file, so the import graph does not show it, and the helper that shows the shared stage.
const READ = /^(?:components\/fun-worlds\/|test\/fixtures\/fun-(?:stage|world)\/|test\/fun-stage-page\.mjs$|src\/ui-assets\/fun\/[^/]+\.css$|THIRD-PARTY-NOTICES\.md$)/;
// The texts test/fun-worlds-own.test.mjs copies.
const PANEL_READS = /^(?:LICENSE|docs\/(?:guide\.md|agent-guide\.md|model-guidance\.json))$/;
const NO_WORLD = /^(?:(?:docs|site|\.github|\.archon|\.hornbook|\.claude|\.agents)\/|[^/]+\.md$)/;
const PROGRAM = /^(?:src|bin|components)\/.+\.mjs$/;

// The groups one changed file concerns. `graph` is importersOf's map from a module to the files that import it.
export function groupsOf(file, graph) {
  if (RUNNER.test(file) || READ.test(file)) return BOTH;
  if (PANEL_READS.test(file)) return ['panel'];
  if (NO_WORLD.test(file)) return [];
  if (!file.endsWith('.mjs')) return BOTH;
  // A helper that no file imports is started by its path, and nothing says by which test.
  if (file.startsWith('test/') && !file.endsWith('.test.mjs') && !graph.get(file)?.size) return BOTH;
  const reached = new Set([file]);
  for (const module of reached) for (const importer of graph.get(module) ?? []) reached.add(importer);
  if ([...reached].some((f) => f.startsWith('components/fun-worlds/'))) return BOTH;
  return BOTH.filter((name) => (name === 'panel' && PROGRAM.test(file)) || GROUPS[name].some((f) => reached.has(f)));
}

// The lines a release activation writes. A change of nothing else in these files is no change to a world.
const RELEASE_LINES = {
  'package.json': /^  "version": "[^"]*",?$/gm,
  'hornbook.json': /^  "version": "[^"]*",?$/gm,
  'hornbook.lock.json': /^\s+"(?:version|fingerprint|treeSha256)": "[^"]*",?$/gm,
};

// The file a browser is, with what changes when it is updated; null when there is none.
function stamp(binary) {
  if (!binary) return null;
  const file = fs.realpathSync(binary);
  const { size, mtimeMs } = fs.statSync(file);
  return { path: file, size, mtimeMs };
}

// What a landing check leaves out in the project at `cwd`: { leftOut, patterns, reason, lines, passed }, or null when the project
// has no such test file. `patterns` are node --test's file patterns, undefined when nothing is left out; `lines` say for each group
// what happens and why. Call passed() when the run ended clean: it records the head for the groups that ran. `whole` (a coverage run)
// leaves nothing out. The record is one file in the common Git folder, so every worktree of the repository shares it.
export function worldTests({ cwd, env, importersOf, whole = false }) {
  const groups = BOTH.map((name) => ({ name, files: GROUPS[name].filter((f) => fs.existsSync(path.join(cwd, f))) })).filter((g) => g.files.length);
  if (!groups.length) return null;
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 2 ** 28, windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed`);
    return r.stdout;
  };
  const headIfClean = () => (git('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none') ? null : git('rev-parse', 'HEAD').trim());
  const readRecord = () => { try { return JSON.parse(fs.readFileSync(record, 'utf8')) ?? {}; } catch { return {}; } };
  let record, kept, head, machine, doubt;
  try {
    record = path.join(path.resolve(cwd, git('rev-parse', '--git-common-dir').trim()), 'hornbook-world-tests.json');
    kept = readRecord();
    head = headIfClean();
    machine = { node: process.version, shell: stamp(findBrowser(env).binary), full: stamp(findFullBrowser(env).binary) };
    if (!head) doubt = 'the checkout has changes that are not committed';
  } catch (e) { doubt = e.message; }
  if (whole) doubt ??= 'a coverage run leaves nothing out';
  let graph;
  const changedSince = (from) => git('diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-relative', from, head, '--').split('\0').filter(Boolean)
    .filter((file) => {
      const lines = RELEASE_LINES[file];
      const at = (commit) => git('show', `${commit}:${file}`).replace(lines, '');
      try { return !lines || at(from) !== at(head); } catch { return true; } // a file that is new or gone
    });
  const whyRun = ({ name }) => {
    if (doubt) return doubt;
    const entry = kept[name];
    if (!/^[0-9a-f]{40,64}$/.test(entry?.head)) return 'there is no readable record of a landing check they passed';
    for (const [key, what] of [['node', 'Node'], ['shell', 'the headless browser'], ['full', 'the full browser']]) {
      if (!isDeepStrictEqual(entry[key], machine[key])) return `${what} is not the one they passed with`;
    }
    try {
      const file = changedSince(entry.head).find((f) => groupsOf(f, graph ??= importersOf(cwd, { dynamic: true })).includes(name));
      return file ? `${file} has changed since they passed at ${entry.head.slice(0, 10)}` : null;
    } catch { return `the commit they passed at, ${entry.head.slice(0, 10)}, cannot be compared`; }
  };
  for (const group of groups) group.why = whyRun(group);
  const out = groups.filter((g) => !g.why);
  const since = (g) => kept[g.name].head.slice(0, 10);
  const leftOut = out.flatMap((g) => g.files);
  const names = leftOut.map((f) => path.posix.basename(f, '.test.mjs'));
  return {
    leftOut,
    // Short, because a Windows command line has a limit: the named files at the top of test/, then every file in its folders.
    patterns: leftOut.length ? [`test/!(${names.join('|')}).test.mjs`, 'test/!(node_modules)/**/*.test.mjs'] : undefined,
    reason: leftOut.length ? `${leftOut.length} test files of the 3D worlds, because nothing they depend on has changed since they passed at ${[...new Set(out.map(since))].join(' and ')}` : undefined,
    lines: groups.map((g) => `3D world tests, ${g.name} group (${g.files.length} files): ${g.why ? `run, because ${g.why}` : `left out, because nothing they depend on has changed since they passed at ${since(g)}`}`),
    passed() {
      const ran = groups.filter((g) => g.why);
      try {
        if (!head || !machine || !ran.length || headIfClean() !== head) return;
        const next = { ...readRecord(), ...Object.fromEntries(ran.map((g) => [g.name, { head, ...machine }])) };
        const part = `${record}.${process.pid}`;
        fs.writeFileSync(part, `${JSON.stringify(next, null, 2)}\n`);
        fs.renameSync(part, record);
      } catch (e) { console.error(`cannot record that the 3D world tests passed: ${e.message}`); }
    },
  };
}
