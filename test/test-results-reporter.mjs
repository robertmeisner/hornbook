// Node test reporter for run-suite.mjs: writes one {id, status} per test file as a JSON array to its destination, which
// run-suite.mjs publishes at HB_TEST_RESULTS after cleanup (the list the gate reads as baseline evidence). Node built-ins only; keep
// it out of run-suite's imports.
import fs from 'node:fs';
import path from 'node:path';

export default async function* testResults(source) {
  const status = new Map(), live = new Map();
  const index = process.execArgv.indexOf('--test-reporter=' + import.meta.url);
  const destination = index < 0 ? null : process.execArgv[index + 1].slice('--test-reporter-destination='.length);
  const encode = map => JSON.stringify([...map].map(([id, status]) => ({ id, status })));
  for await (const { type, data } of source) {
    if (!data.file) continue;
    const id = path.relative(process.cwd(), data.file).replaceAll('\\', '/');
    // File wrappers complete in execution order even when Node buffers the ordered pass/fail stream.
    if (type === 'test:complete' && !data.entryFile && data.nesting === 0 && path.resolve(data.name) === data.file) {
      // DH-3165: an error outside every test may show only here, a failed after hook of the whole file only as test:fail; either fails it.
      if (!data.details.passed) status.set(id, 'failed');
      if (destination) {
        live.set(id, data.details.passed ? 'passed' : 'failed');
        fs.writeFileSync(destination.replace(/\.pending$/, '') + '.live', encode(live));
      }
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    // DH-3151: a failure Node marks todo or skipped fails no run, so it fails no file; the mark is true or the test's own text.
    const failed = type === 'test:fail' && data.todo === undefined && data.skip === undefined;
    status.set(id, failed || status.get(id) === 'failed' ? 'failed' : 'passed');
  }
  yield encode(status);
}
