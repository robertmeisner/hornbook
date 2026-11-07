// npm test for this repository: node --test on the test files, with the cap for the test runs going at once (DH-155).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testRoot } from './test-root.mjs';

// Every test may run for TEST_TIMEOUT_MS (DH-169): one that does not settle fails, and its file's other tests still run.
const TEST_TIMEOUT_MS = 2400000;

// The line the gate reads from this run's output; test/running-suites.test.mjs and the gate read it too.
const RECORD = '# hb-test-concurrency ';

// null: no cap, Node's default. Otherwise the cores shared out among the test runs going, and never below 2.
export function testConcurrency({ cores, active }) {
  return active <= 1 ? null : Math.max(2, Math.floor(cores / active));
}

// Every run gets the limit right after --test; several runs add the cap before the file pattern.
export function suiteArgs({ cores, active }) {
  const cap = testConcurrency({ cores, active });
  return ['--test', `--test-timeout=${TEST_TIMEOUT_MS}`, ...(cap === null ? [] : [`--test-concurrency=${cap}`]), 'test/**/*.test.mjs'];
}

// A suite killed by a signal, or one that cannot start, fails the run.
export const exitCodeOf = (result) => (result.error || result.status === null ? 1 : result.status);

// An entry is an empty file named by the pid of the process it stands for, and counts while that process exists.
// shortcut: a reused pid keeps a dead entry counted until the pid is free; that lowers a cap and never raises it.
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

// Writes the entry for process pid under dir, which it creates; throws when it cannot.
export function registerSuite(dir, pid) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, String(pid));
  fs.writeFileSync(file, '');
  return file;
}

// The live entries in dir: a dead one is deleted and not counted, and a folder that cannot be deleted is not counted either.
// 0 when dir does not exist; any other failure to list it throws.
export function runningSuites(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return 0; throw e; }
  let live = 0;
  for (const name of names) {
    const pid = Number(name);
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) live++;
    else try { fs.rmSync(path.join(dir, name), { force: true }); } catch {}
  }
  return live;
}

// Removes one entry. A failure is ignored: a leftover entry stops counting when its process ends.
export function removeSuite(file) {
  try { fs.rmSync(file, { force: true }); } catch {}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cores = os.availableParallelism();
  const dir = path.join(testRoot(process.env, os.homedir()), 'running-suites');
  // This run's entry: its own reservation until the test process is started, then that process's entry.
  let held = null;
  let active = 1;
  try {
    held = registerSuite(dir, process.pid);
    active = runningSuites(dir);
  } catch (e) {
    console.error(`cannot count the test runs in ${dir}: ${e.message}`);
  }
  console.log(`${RECORD}${JSON.stringify({ value: testConcurrency({ cores, active }), runningSuites: active, cores })}`);
  const child = spawn(process.execPath, suiteArgs({ cores, active }), { stdio: 'inherit', windowsHide: true });
  if (held && child.pid !== undefined) {
    try {
      const entry = registerSuite(dir, child.pid);
      removeSuite(held);
      held = entry;
    } catch (e) {
      console.error(`cannot register the test process in ${dir}: ${e.message}`);
    }
  }
  // The first event settles the run; a start error arrives as 'error' and may be followed by 'exit'.
  new Promise((resolve) => {
    child.once('error', (error) => resolve({ error }));
    child.once('exit', (status) => resolve({ status }));
  }).then((result) => {
    if (held) removeSuite(held);
    process.exitCode = exitCodeOf(result);
  });
}
