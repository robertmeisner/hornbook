import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';

function fail(operation) {
  console.error(`ci-fixture-check failed at ${operation}. Check Git and rerun node scripts/ci-fixture-check.mjs after preparation.`);
  process.exitCode = 1;
}

export async function checkFixture(build) {
  let operation = 'prepare isolated Git environment';
  try {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('GIT_')) delete process.env[key];
    }
    const { TEST_TMP } = await import('../test/temp-root.mjs');
    process.env.HB_TEST_FIXTURES = path.join(TEST_TMP, 'fixtures');
    const { setup, taskPath } = await import('../test/backlog-helpers.mjs');
    operation = 'copy linked backlog snapshot';
    const { root, project } = (build ?? setup)(1);
    operation = 'verify backlog pointer';
    const cwd = path.join(project, 'backlog');
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
    const admin = fs.realpathSync(git('rev-parse', '--absolute-git-dir'));
    if (!fs.lstatSync(path.join(cwd, '.git')).isFile() ||
        path.relative(fs.realpathSync(root), admin) !== path.join('p', '.git', 'worktrees', 'backlog')) {
      throw new Error(operation);
    }
    operation = 'read DH-1 from copied backlog';
    const file = path.basename(taskPath(project, 'DH-1'));
    if (!/^id: DH-1\r?$/m.test(git('show', 'HEAD:tasks/' + file))) throw new Error(operation);
    return null;
  } catch {
    return operation;
  }
}

export function runProbe(entry) {
  // Only the operation label crosses the boundary. Git and cleanup errors can contain private paths.
  const worker = new Worker(entry, { stdout: true, stderr: true });
  let failure = 'start isolated probe';
  worker.on('message', operation => { failure = operation; });
  worker.on('error', () => { failure ??= 'clean up snapshot'; });
  worker.on('exit', code => {
    if (failure || code) fail(failure ?? 'clean up snapshot');
    else console.log('ci-fixture-check passed: read DH-1 through the copied backlog.');
  });
}

if (import.meta.main) {
  if (isMainThread) runProbe(import.meta.filename);
  else parentPort.postMessage(await checkFixture());
}
