// Node test reporter for run-suite.mjs (DH-2328): from the test:coverage event of a whole-suite coverage run it writes one JSON
// summary to its destination, which run-suite.mjs publishes at HB_TEST_COVERAGE when the run passed: the totals and one entry per
// module, paths relative to the run's folder, least covered lines first. Node built-ins only; keep it out of run-suite's imports.
import path from 'node:path';

const counts = (c) => ({ lines: c.totalLineCount, coveredLines: c.coveredLineCount, branches: c.totalBranchCount, coveredBranches: c.coveredBranchCount });
const lineShare = (f) => (f.lines ? f.coveredLines / f.lines : 1);

export default async function* testCoverage(source) {
  let summary = null;
  for await (const { type, data } of source) if (type === 'test:coverage') summary = data.summary;
  if (!summary) return;
  const root = summary.workingDirectory ?? process.cwd();
  const files = summary.files.map((f) => ({ path: path.relative(root, f.path).replaceAll('\\', '/'), ...counts(f) }))
    .sort((a, b) => lineShare(a) - lineShare(b) || a.path.localeCompare(b.path));
  yield JSON.stringify({ at: new Date().toISOString(), totals: counts(summary.totals), files });
}
