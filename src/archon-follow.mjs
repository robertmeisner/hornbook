// The gated child stays alive for the lifetime of the background run so hb can supervise it.
import { setTimeout as delay } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { registeredProject, refusal, workflowArgs } from './archon-cli.mjs';

delete process.env.BUN_BE_BUN;
const [bin, version, ...args] = process.argv.slice(2);
function call(argv, timeout = 120000) {
  const result = spawnSync(bin, argv, { encoding: 'utf8', windowsHide: true, timeout });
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
// A pending start owns a receipt, not yet a run. Inspect only that receipt, never retry the start.
async function preparedRun(receiptId) {
  const end = performance.now() + 300000;
  for (;;) {
    const remaining = Math.floor(end - performance.now());
    if (remaining <= 0) throw new Error(`Timed out waiting for Archon start receipt ${receiptId}`);
    const receipt = call(['trigger', 'inspect', receiptId], Math.min(remaining, 120000));
    if (receipt.receiptId !== receiptId || receipt.bindings?.length !== 1)
      throw new Error('Archon did not confirm the requested start receipt');
    const { disposition, refusal: rejected } = receipt.bindings[0];
    if (rejected || disposition?.status === 'refused') {
      console.error('Archon refused: ' + (rejected?.reason ?? disposition?.reason ?? 'unknown'));
      process.exit(2);
    }
    if (disposition?.status === 'admitted') return disposition.runId;
    await delay(1000);
  }
}

let id = resume ? answer.runs?.find(row => row.runId === args[2])?.runId : answer.runId;
if (!resume && answer.ok && !id && answer.status === 'pending' && answer.receiptId)
  id = await preparedRun(answer.receiptId);
if (!answer.ok || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new Error('Archon did not confirm a run id');
console.log('hb archon run ' + id);
let stalled = false;
for (;;) {
  const result = call(['workflow', 'wait', id, '--json'], 0);
  if (!result.ok || result.runId !== id) throw new Error('Archon did not confirm the requested wait');
  if (result.attention?.kind !== 'stalled_tool_calls') {
    process.exitCode = ['failed', 'cancelled'].includes(result.attention?.status) || result.result === 'owner_lost' ? 1 : 0;
    break;
  }
  // An unchanged advisory can wake wait immediately until the tool returns.
  if (stalled) await delay(5000);
  stalled = true;
}
