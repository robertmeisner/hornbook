// Several read-only task-script commands for one hb command: one `reads` process on one ledger model (DH-1369). A
// project whose script is older than `reads`, or a reply that is not a batch, gets the same reads as separate processes.
import { statePath } from './names.mjs';
import { startEnv } from './identity.mjs';
import { run } from './util.mjs';

// Each read's { status, stdout, stderr } (and `error` when a separate process could not start), in the order asked.
export function taskReads(project, reads, { env = process.env } = {}) {
  const script = statePath(project, 'bin/task.mjs');
  const one = (args) => {
    const { status, stdout, stderr, error } = run(process.execPath, [script, ...args], { cwd: project, allowFail: true, env, ...startEnv(env) });
    return { status, stdout, stderr, ...(error && { error }) };
  };
  const batch = one(['reads', '--json', ...reads.flatMap((args) => ['--', ...args])]);
  let results = null;
  try { results = JSON.parse(batch.stdout).results; } catch { /* not a batch: an older script prints its usage */ }
  const valid = batch.status === 0 && Array.isArray(results) && results.length === reads.length && results.every((r, i) => r
    && Number.isInteger(r.status) && typeof r.stdout === 'string' && typeof r.stderr === 'string' && JSON.stringify(r.args) === JSON.stringify(reads[i]));
  return valid ? results.map(({ status, stdout, stderr }) => ({ status, stdout, stderr })) : reads.map(one);
}
