// DH-2328: how much of each module the tests ran, recorded by at most one landing check a UTC week and read by hb brief.
// The lane only passes HB_TEST_COVERAGE to one test command; this repository's runner (test/run-suite.mjs) honours it on a
// whole-suite run and its reporter (test/test-coverage-reporter.mjs) writes the summary. It only reports: nothing gates on it.
import fs from 'node:fs';
import path from 'node:path';
import { statePath } from './names.mjs';

const SHOWN = 5;
const folder = (project) => path.resolve(statePath(project, 'integration', 'coverage'));
const summaryFile = (project) => path.join(folder(project), 'latest.json');

// The env for the first afterFix or full command a landing check runs: { HB_TEST_COVERAGE } when this call made the
// marker of this UTC week (Monday to Sunday), else {} (another check already asked this week). An exclusive create, so two landing checks never both ask.
// Coverage only reports, so a marker that cannot be made skips it and never fails the check.
export function coverageEnv(project, { now = Date.now() } = {}) {
  const monday = new Date(now);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  const dir = folder(project), marker = `started-${monday.toISOString().slice(0, 10)}`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, marker), '', { flag: 'wx' });
  } catch { return {}; }
  for (const name of fs.readdirSync(dir)) if (name.startsWith('started-') && name !== marker) fs.rmSync(path.join(dir, name), { force: true });
  return { HB_TEST_COVERAGE: summaryFile(project) };
}

// After the command coverageEnv asked ends with the check passed: a summary the command left pending (its suite exited
// non-zero, and the lane's reruns of the failed files alone turned the check into a pass) is published. Only a non-empty
// pending file written since the week's marker counts, so an older run's leftover is never shown as this week's.
export function coveragePublish(project, coverage) {
  const file = coverage?.HB_TEST_COVERAGE;
  if (!file) return false;
  try {
    const dir = folder(project), marker = fs.readdirSync(dir).find((name) => name.startsWith('started-'));
    const pending = fs.statSync(`${file}.pending`, { throwIfNoEntry: false });
    if (!marker || !pending?.size || pending.mtimeMs < fs.statSync(path.join(dir, marker)).mtimeMs) return false;
    fs.renameSync(`${file}.pending`, file);
    return true;
  } catch { return false; }
}

// After the command coverageEnv asked ends: when it wrote neither the summary nor its pending file since the week's marker
// was made (it ran named files, was interrupted, or ignores the variable), the marker is removed, so a later landing check
// the same week asks again. A command that wrote either keeps the week spent. Returns whether the week was given back.
export function coverageGiveBack(project, coverage) {
  const file = coverage?.HB_TEST_COVERAGE;
  if (!file) return false;
  const dir = folder(project), mtime = (f) => fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? -1;
  const marker = fs.readdirSync(dir).find((name) => name.startsWith('started-'));
  if (!marker) return false;
  const since = mtime(path.join(dir, marker));
  if ([file, `${file}.pending`].some((f) => mtime(f) >= since)) return false;
  fs.rmSync(path.join(dir, marker), { force: true });
  return true;
}

const lineShare = (f) => f.lines ? f.coveredLines / f.lines : 1;

// Node can report several loads of one path. Counts alone cannot tell which hits overlap.
export function moduleCoverage(rows, savedTotals) {
  const groups = Map.groupBy(rows, row => row.path);
  if (savedTotals && groups.size === rows.length) return { files: rows, totals: savedTotals };
  const totals = { lines: 0, coveredLines: 0, branches: 0, coveredBranches: 0 };
  const files = [];
  for (const [path, loads] of groups) {
    const file = { path };
    for (const key of Object.keys(totals)) file[key] = Math.max(...loads.map(load => load[key]));
    if (loads.length > 1) {
      const hits = new Set();
      let ignored = 0;
      for (const load of loads) {
        if (!load.details?.length) continue;
        let reported = 0;
        for (const { line, count } of load.details) if (count > 0) {
          hits.add(line);
          reported++;
        }
        // Node omits ignored lines from the details but includes them in coveredLines.
        if (reported + load.lines - load.details.length === load.coveredLines) ignored = Math.max(ignored, load.lines - load.details.length);
      }
      file.coveredLines = Math.max(file.coveredLines, Math.min(file.lines, hits.size + ignored));
    }
    for (const key of Object.keys(totals)) totals[key] += file[key];
    files.push(file);
  }
  files.sort((a, b) => lineShare(a) - lineShare(b) || a.path.localeCompare(b.path));
  return { files, totals };
}

// The brief's `coverage` part, or null when no summary is saved; an unreadable summary throws for the brief to name.
export function coveragePart(project) {
  const file = summaryFile(project);
  if (!fs.existsSync(file)) return null;
  const { at, totals: savedTotals, files: rows } = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!savedTotals || !Array.isArray(rows)) throw new Error(`${path.relative(project, file)} holds no coverage summary`);
  const { files, totals } = moduleCoverage(rows, savedTotals);
  return { at, totals, modules: files.length, least: files.slice(0, SHOWN), path: path.relative(project, file) };
}

const share = (covered, total) => `${(total ? (100 * covered) / total : 100).toFixed(1)}%`;

// The rows of the brief's `test coverage` section.
export function coverageLines(part) {
  const { at, totals: t, modules, least } = part;
  return [`  ${String(at).slice(0, 10)}: lines ${share(t.coveredLines, t.lines)}, branches ${share(t.coveredBranches, t.branches)} of ${modules} modules`,
    ...least.map((f) => `  least covered: ${f.path} lines ${share(f.coveredLines, f.lines)}, branches ${share(f.coveredBranches, f.branches)}`),
    `  summary: ${part.path}`];
}
