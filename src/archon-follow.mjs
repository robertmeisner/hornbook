// The gated child stays alive for the lifetime of the background run so hb can supervise it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { failure, oneLine, registeredProject, refusal, refusalOf, startReason, STORAGE_HINT, workflowArgs } from './archon-cli.mjs';
import { endedHold, endedHolder } from './ended-hold.mjs';

delete process.env.BUN_BE_BUN;
const [bin, version, ...args] = process.argv.slice(2);
function call(argv, timeout = 120000) {
  const ask = () => spawnSync(bin, argv, { encoding: 'utf8', windowsHide: true, timeout });
  let result = ask();
  // A registration loses when another start registers the same checkout meanwhile, as a refusal or as an error; the
  // engine finds the project when asked again. A time limit or a signal leaves no exit code and is not repeated.
  if (argv[0] === 'project' && result.status > 0) result = ask();
  if (result.status === 3 && argv[1] === 'wait') {
    const reply = JSON.parse(result.stdout);
    if (reply.ok && reply.runId === argv[2] && reply.result === 'deadline') return reply;
  }
  if (result.status !== 0) {
    let reason = argv[0] === 'workflow' && ['run', 'try'].includes(argv[1]) ? startReason : oneLine;
    const read = (words) => { try { return JSON.parse(spawnSync(bin, words, { encoding: 'utf8', windowsHide: true, timeout: 30000 }).stdout); } catch { return null; } };
    const holder = argv[0] === 'workflow' && endedHolder(read, argv, refusalOf(result), process.cwd());
    if (holder) reason = () => endedHold(holder, 'this checkout', bin, process.env.ARCHON_HOME);
    const refused = refusal(result, reason);
    // The log keeps the whole error output; the launcher reads the one line after it.
    if (!refused && result.stderr) console.error(result.stderr);
    console.error(refused ?? failure(result, reason));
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
  // The host can hold an accepted start indefinitely. Bound each read, not the hold.
  console.log('hb archon pending');
  let interval = 1000;
  for (;;) {
    const receipt = call(['trigger', 'inspect', receiptId]);
    // Archon 0.21 names the receipt `id`.
    if ((receipt.receiptId ?? receipt.id) !== receiptId || receipt.bindings?.length !== 1)
      throw new Error('Archon did not confirm the requested start receipt');
    const { status, error, disposition, refusal: rejected, withdrawn, requestStatus } = receipt.bindings[0];
    if (rejected || status === 'rejected' || disposition?.status === 'refused') {
      // Archon 0.21.2 keeps the words in the refusal's `problem` or, without one, in `error`, which else repeats a code. The
      // code comes first, as in any refusal.
      const reason = startReason(rejected?.problem ?? (error || disposition?.reason));
      const code = reason === STORAGE_HINT ? 'EXDEV' : rejected?.reason ?? (error ? 'refused' : null);
      console.error('Archon refused: ' + ([...new Set([code, reason])].filter(Boolean).join(': ') || 'unknown'));
      process.exit(2);
    }
    if (disposition?.status === 'admitted') return disposition.runId;
    // Archon never decides on a start somebody withdrew (DH-3135); 0.20 said so in the request's status.
    if (withdrawn === true || requestStatus === 'withdrawn') {
      console.error('Archon refused: withdrawn: the start was withdrawn while it waited, so no run was started');
      process.exit(2);
    }
    await delay(interval);
    interval = Math.min(interval * 2, 15000);
  }
}

let id = resume ? answer.runs?.find(row => row.runId === args[2])?.runId : answer.runId;
if (!resume && answer.ok && !id && answer.status === 'pending' && answer.receiptId)
  id = await preparedRun(answer.receiptId);
if (!answer.ok || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new Error('Archon did not confirm a run id');
console.log('hb archon run ' + id);
// The engine runs the workflow in a session of its own, so that session gets this lowered process's niceness too, on
// Linux with session groups. The run names its process when it leaves pending; a failed read or write changes nothing.
async function lowerRunSession() {
  const proc = process.env.HB_TEST_PROC_ROOT || '/proc';
  if (!fs.existsSync(path.join(proc, 'self', 'autogroup'))) return;
  for (const end = performance.now() + 300000; performance.now() < end; await delay(1000)) {
    try {
      const run = JSON.parse(spawnSync(bin, ['workflow', 'get', id, '--json'], { encoding: 'utf8', windowsHide: true, timeout: 30000 }).stdout);
      if (run.status === 'pending') continue;
      const owner = run.metadata?.execution_owner;
      if (owner?.host === os.hostname()) fs.writeFileSync(path.join(proc, String(owner.pid), 'autogroup'), String(os.getPriority()), { flag: 'r+' });
    } catch { /* the run keeps its share */ }
    return;
  }
}
await lowerRunSession();
let stalled = false;
for (;;) {
  // Without a deadline the 0.20.2 binary can exit before it writes a wait result.
  const result = call(['workflow', 'wait', id, '--timeout', '3600', '--json'], 0);
  if (!result.ok || result.runId !== id) throw new Error('Archon did not confirm the requested wait');
  if (result.result === 'deadline') continue;
  if (result.attention?.kind !== 'stalled_tool_calls') {
    process.exitCode = ['failed', 'cancelled'].includes(result.attention?.status) || result.result === 'owner_lost' ? 1 : 0;
    break;
  }
  // An unchanged advisory can wake wait immediately until the tool returns.
  if (stalled) await delay(5000);
  stalled = true;
}
