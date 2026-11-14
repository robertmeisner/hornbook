// Node test reporter for run-suite.mjs: writes one {id, status} per test file as a JSON array to its destination, which
// run-suite.mjs sets to the HB_TEST_RESULTS file (the list the gate reads as baseline evidence). Node built-ins only; keep
// it out of run-suite's imports.
import path from 'node:path';

export default async function* testResults(source) {
  const status = new Map();
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (!data.file) continue;
    const id = path.relative(process.cwd(), data.file).replaceAll('\\', '/');
    status.set(id, type === 'test:fail' || status.get(id) === 'failed' ? 'failed' : 'passed');
  }
  yield JSON.stringify([...status].map(([id, s]) => ({ id, status: s })));
}
