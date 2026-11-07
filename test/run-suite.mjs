// npm test for this repository: node --test on the test files, with the cap for the active builds (DH-143).
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { activeBuilds, testConcurrency } from '../components/workflows/.shared/test-concurrency.mjs';

// Every test may run for TEST_TIMEOUT_MS (DH-169): one that does not settle fails, and its file's other tests still run.
const TEST_TIMEOUT_MS = 2400000;

// Every build gets the limit right after --test; several builds add the cap before the file pattern.
export function suiteArgs({ cores, active }) {
  const cap = testConcurrency({ cores, active });
  return ['--test', `--test-timeout=${TEST_TIMEOUT_MS}`, ...(cap === null ? [] : [`--test-concurrency=${cap}`]), 'test/**/*.test.mjs'];
}

// A suite killed by a signal, or one that cannot start, fails the run.
export const exitCodeOf = (result) => (result.error || result.status === null ? 1 : result.status);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let active;
  try {
    active = activeBuilds(process.env, '.');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
  if (active !== undefined) {
    const res = spawnSync(process.execPath, suiteArgs({ cores: os.availableParallelism(), active }), { stdio: 'inherit' });
    process.exitCode = exitCodeOf(res);
  }
}
