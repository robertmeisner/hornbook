// Node test reporter for run-suite.mjs: when HB_TEST_RESULTS names a file, writes one {id, status} per test file there
// (the list the gate reads as baseline evidence). Prints nothing. Node built-ins only; keep it out of run-suite's imports.
import fs from 'node:fs';
import path from 'node:path';

export default async function* testResults(source) {
  const out = process.env.HB_TEST_RESULTS;
  const status = new Map();
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (!data.file) continue;
    const id = path.relative(process.cwd(), data.file).replaceAll('\\', '/');
    status.set(id, type === 'test:fail' || status.get(id) === 'failed' ? 'failed' : 'passed');
  }
  if (out) fs.writeFileSync(out, JSON.stringify([...status].map(([id, s]) => ({ id, status: s }))));
}
