// Node test reporter for run-suite.mjs (DH-2328): from the test:coverage event of a whole-suite coverage run it writes one JSON
// summary to its destination, which run-suite.mjs publishes at HB_TEST_COVERAGE when the run passed: the totals and one entry per
// module, paths relative to the run's folder, least covered lines first. Keep it out of run-suite's imports.
import path from 'node:path';

import { moduleCoverage } from '../src/test-coverage.mjs';

export default async function* testCoverage(source) {
  let summary = null;
  for await (const { type, data } of source) if (type === 'test:coverage') summary = data.summary;
  if (!summary) return;
  const root = summary.workingDirectory ?? process.cwd();
  const rows = summary.files.map(f => ({
    path: path.relative(root, f.path).replaceAll('\\', '/'),
    lines: f.totalLineCount, coveredLines: f.coveredLineCount, details: f.lines,
    branches: f.totalBranchCount, coveredBranches: f.coveredBranchCount,
  }));
  yield JSON.stringify({ at: new Date().toISOString(), ...moduleCoverage(rows) });
}
