// The helper process of ownTestsTogether (src/own-tests.mjs): runs the lane's own test files side by side while the
// synchronous lane check waits, and writes one result per file (DH-2558). A stop signal, or the end of the lane check that
// started it, ends every test process before this one ends.
import fs from 'node:fs';
import { STOP_SIGNALS } from '../components/backlog/lib/process-tree.mjs';
import { WORKERS_ENV } from '../components/backlog/lib/heavy-checks.mjs';
import { keepOutput } from './integrate.mjs';
import { ownVerdict } from './own-tests.mjs';
import { soloAttempt, soloRunAsync } from './rerun-alone.mjs';

// Bun's switch (DH-1112) was for this script only: a Bun-compiled program a test command starts must not inherit it.
delete process.env.BUN_BE_BUN;
const [jobFile, parentPid] = process.argv.slice(2), parent = Number(parentPid);
const { project, run, files, together, workers, budget, settings, report } = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
const controller = new AbortController(), { signal } = controller;
for (const name of STOP_SIGNALS) process.on(name, () => controller.abort());
// The lane check waits in spawnSync and can be killed without a word, so its end shows only in the process table.
const parentGone = () => { try { process.kill(parent, 0); return process.ppid !== parent; } catch (e) { return e.code === 'ESRCH'; } };
setInterval(() => { if (parentGone()) controller.abort(); }, 200).unref();

async function attempt(file, share) {
  const state = {};
  const env = share === null ? process.env : { ...process.env, [WORKERS_ENV]: String(share) };
  try {
    const result = await soloRunAsync(soloAttempt(project, run, file, { ...settings, keepOutput, env }), signal, state, { graceMs: 10000, endGroup: true });
    return { ...result, unconfirmed: !!state.retryUnconfirmed };
  } catch (error) {
    console.error(`${file}: ${error.message}`);
    return { timedOut: true, exitCode: null, durationMs: 0, output: 'none', unconfirmed: true };
  }
}

const first = files.map(() => null), again = files.map(() => null);
const queue = files.entries();
await Promise.all(Array.from({ length: together }, async () => {
  for (const [i, file] of queue) {
    if (signal.aborted) return;
    first[i] = await attempt(file, workers);
  }
}));
// Beside a process that may still run, no file would run alone.
if (!first.some((r) => r?.unconfirmed)) {
  for (const [i, file] of files.entries()) {
    if (signal.aborted) break;
    if (ownVerdict(first[i]) !== 'failed') continue;
    again[i] = await attempt(file, budget);
    if (again[i].unconfirmed || ownVerdict(again[i]) === 'failed') break;
  }
}
fs.writeFileSync(report, JSON.stringify({ first, again }));
process.exit(0);
