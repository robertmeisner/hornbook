// Node test reporter for run-suite.mjs (DH-997): writes the tests that took MIN_MS or more as one JSON array to its destination,
// beside the HB_TEST_RESULTS file or under the test root (see durationsFile). A separate file, because the gate accepts the results
// file only with exactly {id, status} per row. A watcher that stops a stuck test needs these times. Node built-ins only; keep it
// out of run-suite's imports.
import path from 'node:path';

// A test below this is known fast by its absence from the file.
export const MIN_MS = 1000;

export default async function* testDurations(source) {
  const rows = [];
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (!data.file || !(data.details?.duration_ms >= MIN_MS)) continue;
    rows.push({
      file: path.relative(process.cwd(), data.file).replaceAll('\\', '/'),
      name: data.name, nesting: data.nesting, line: data.line,
      durationMs: Math.round(data.details.duration_ms),
      status: type === 'test:pass' ? 'passed' : 'failed',
    });
  }
  yield JSON.stringify(rows);
}
