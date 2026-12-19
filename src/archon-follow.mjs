// The gated child stays alive for the lifetime of the background run so hb can supervise it.
import { spawnSync } from 'node:child_process';
import { registeredProject, refusal, workflowArgs } from './archon-cli.mjs';

delete process.env.BUN_BE_BUN;
const [bin, version, ...args] = process.argv.slice(2);
function call(argv) {
  const result = spawnSync(bin, argv, { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  if (result.status !== 0) {
    console.error(refusal(result) ?? result.error?.message ?? result.stderr);
    process.exit(result.status ?? 1);
  }
  return JSON.parse(result.stdout);
}

const resume = args[1] === 'resume';
const project = resume ? null : registeredProject(call, process.cwd());
const argv = workflowArgs(version, args, project);
const answer = call(resume ? argv : [...argv, '--json']);
const id = resume ? answer.runs?.find(row => row.runId === args[2])?.runId : answer.runId;
if (!answer.ok || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new Error('Archon did not confirm a run id');
console.log('hb archon run ' + id);
const wait = spawnSync(bin, ['workflow', 'wait', id, '--json'], { encoding: 'utf8', windowsHide: true });
if (wait.status !== 0) {
  console.error(wait.error?.message ?? wait.stderr);
  process.exit(wait.status ?? 1);
}
const result = JSON.parse(wait.stdout);
if (!result.ok || result.runId !== id) throw new Error('Archon did not confirm the requested wait');
process.exitCode = ['failed', 'cancelled'].includes(result.attention?.status) || result.result === 'owner_lost' ? 1 : 0;
