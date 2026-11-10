// hb run --detach: starts a run under a supervisor process that outlives the command, confirms the run and prints its id.
// The supervisor runs `archon workflow run`, appends one launch line to .harness/runs.jsonl once Archon names the run,
// writes a heartbeat and a spend-check line to its log while the run goes, and enforces the spend limits. Nothing here
// records receipts: a later hb run --wait or --check does that.
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIVE, RUN_ID, appendRunsLine, archonEnv, archonTry, cancelRun, checkSpend, launchLine, prepareRun } from './archon.mjs';
import { settleLaunch } from './integrate.mjs';
import { DETACHED, endTree } from '../components/backlog/lib/process-tree.mjs';

const HERE = fileURLToPath(import.meta.url);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CONFIRM_MS = 60000;
const endpoint = (token) => process.platform === 'win32' ? `\\\\.\\pipe\\hb-${token}` : process.platform === 'linux' ? `\0hb-${token}` : path.join(os.tmpdir(), `hb-${token}.sock`);
const proof = (token, challenge, status) => createHmac('sha256', token).update(`${challenge}:${status}`).digest('hex');

// A live connection, rather than a PID, identifies the supervisor even if an old PID has been reused.
export async function cancelDetached(project, run) {
  let lines;
  try { lines = fs.readFileSync(path.join(project, '.harness', 'runs.jsonl'), 'utf8').split('\n').map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter((line) => line?.launch && line.run === run); }
  catch { throw new Error('no launch journal for this run'); }
  if (lines.length !== 1 || lines[0].host !== os.hostname() || !/^[a-f0-9]{24}$/.test(lines[0].token)) throw new Error('supervisor ownership is missing, ambiguous or remote');
  const { token } = lines[0];
  const challenge = randomBytes(24).toString('hex');
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint(token));
    let response = '';
    const timer = setTimeout(() => socket.destroy(new Error('supervisor acknowledgement timed out')), 45000);
    socket.on('connect', () => socket.write(JSON.stringify({ run, challenge }) + '\n'));
    socket.on('data', (data) => { response += data; if (response.length > 4096) socket.destroy(new Error('invalid supervisor acknowledgement')); });
    socket.on('error', (err) => { clearTimeout(timer); reject(new Error(`cannot confirm supervisor cancellation: ${err.message}`)); });
    socket.on('end', () => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(response);
        if (result.proof !== proof(token, challenge, result.status)) throw new Error('cancellation was not confirmed');
        if (result.status !== 'cancelled') throw new Error(`Archon reports ${result.status ?? 'no status'}; process cleanup unconfirmed; check run ${run}`);
        resolve({ run, status: result.status, cleanup: 'unknown' });
      } catch (err) { reject(new Error(`cannot confirm supervisor cancellation: ${err.message}`)); }
    });
  });
}
// The timing of the supervisor and the confirmation; the tests shorten them.
const TIMING = { confirmMs: CONFIRM_MS, pollMs: 250, heartbeatMs: 30000, spendMs: 15000, readMs: 10000 };

// Whether a status read names the task the launch asked for: the message begins with the task id, or with "Backlog task".
function namesTask(detail, task) {
  if (task === undefined) return true;
  const words = String(detail.user_message ?? '').trim().split(/\s+/);
  return (words[0] === 'Backlog' && words[1] === 'task' ? words[2] : words[0]) === task;
}

// The run id Archon printed into this launch's log, when the log has one; it is named in failure messages.
function idInLog(log) {
  try { return fs.readFileSync(log, 'utf8').match(RUN_ID)?.[1] ?? null; } catch { return null; }
}

// Starts the supervisor with the spec on its stdin and waits for the run to be confirmed, without retrying. Returns
// { noWork } when nothing launches, { error } with one reason when the launch is not confirmed, or { started } with the
// run's id. The spawn environment carries the provider token; the spec does not.
export async function launchDetached(project, workflow, message, opts = {}) {
  const timing = { ...TIMING, ...opts.timing };
  const prep = prepareRun(project, workflow, message, opts);
  if (prep.noWork) return { noWork: prep.noWork };
  const launch = `${Date.now()}-${process.pid}-${randomBytes(4).toString('hex')}`;
  const token = randomBytes(12).toString('hex');
  const log = path.join(project, '.harness', `last-run-${launch}.log`);
  const spec = {
    launch, token, host: os.hostname(), project, bin: prep.bin, workflow, args: [...prep.where, prep.message],
    limits: prep.limits, dayBefore: prep.dayBefore, ledgerBefore: prep.ledgerBefore, deliveryLaunch: prep.deliveryLaunch, log, timing,
  };
  const fd = fs.openSync(log, 'a');
  // The supervisor's own queries keep the person's GIT_CONFIG_GLOBAL; only its run child gets the harness (runEnvOf).
  const child = spawn(process.execPath, [HERE, '--supervise'], { cwd: project, env: { ...prep.env, HB_RUN_GIT_CONFIG_GLOBAL: prep.gitConfig }, detached: true, windowsHide: true, stdio: ['pipe', fd, fd] });
  fs.closeSync(fd);
  let exit = null;
  child.on('exit', (code, signal) => { exit = { code, signal }; });
  child.on('error', (e) => { exit = { error: e.message }; });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(spec));
  // The pipe must not keep this command alive once the run is confirmed.
  child.stdin.unref();
  child.unref();
  const fail = (reason, id = idInLog(log)) => ({
    error: `${reason}; the run may have started; log: ${log}${id ? `; once it is confirmed, wait for it with: hb run --wait ${id} --as ${opts.actor ?? '<you>'}` : ''}${prep.launch ? `; recover the integration launch with: hb run --recover-launch ${prep.launch.launch} --as ${opts.actor ?? '<you>'}` : ''}`,
    supervisorPid: child.pid,
  });
  // The deadline bounds every wait and read: none starts after it, and none runs past it.
  const deadline = performance.now() + timing.confirmMs;
  let line;
  for (;;) {
    line = launchLine(project, (r) => r.launch === launch);
    if (line) break;
    if (exit) return fail('Archon exited before naming a run');
    if (performance.now() >= deadline) return fail('no confirmation within 60 seconds');
    await sleep(Math.min(timing.pollMs, Math.max(0, deadline - performance.now())));
  }
  for (;;) {
    const remaining = deadline - performance.now();
    const timeout = Math.floor(Math.min(timing.readMs, remaining));
    if (timeout < 1) return fail(`no confirmation within 60 seconds: run ${line.run} was named but its status was not read in time`, line.run);
    const detail = archonTry(prep.bin, project, ['workflow', 'get', line.run, '--json'], timeout, prep.plain);
    if (detail) {
      if (detail.workflow_name !== workflow) return fail(`the run named is a different workflow (${detail.workflow_name}, not ${workflow})`, line.run);
      if (prep.launch && detail.user_message !== prep.message) return fail('the integration run does not carry the pinned launch message', line.run);
      if (!namesTask(detail, opts.task)) return fail(`the run named does not carry task ${opts.task}`, line.run);
      if (prep.launch) settleLaunch(project, prep.launch, line.run);
      return { started: { run: line.run, workflow, status: detail.status, launch, log, wait: `hb run --wait ${line.run} --as ${opts.actor ?? '<you>'}` }, supervisorPid: child.pid };
    }
    await sleep(Math.min(1000, Math.max(0, deadline - performance.now())));
  }
}

// The Archon reads in flight; the supervisor ends them when it exits (DH-154).
const reads = new Set();
// An Archon read that does not block the supervisor, so its heartbeats go on while a read is slow. At its timeout its tree is
// ended and its output let go, so a descendant that keeps the output open does not hold the read. Null when it fails or its
// output is not JSON.
function readAsync(bin, args, env, timeout) {
  return new Promise((resolve) => {
    let text = '';
    let timer;
    const c = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, detached: DETACHED });
    reads.add(c);
    const done = (value) => { clearTimeout(timer); reads.delete(c); resolve(value); };
    timer = setTimeout(() => { c.stdout.destroy(); endTree(c, { graceMs: 0 }); done(null); }, timeout);
    c.stdout.on('data', (d) => { text += d; });
    c.on('error', () => done(null));
    c.on('close', (code) => {
      try { done(code === 0 ? JSON.parse(text) : null); } catch { done(null); }
    });
  });
}

// The environment of the run child: GIT_CONFIG_GLOBAL is the harness the launch named, and the helper name is dropped.
export function runEnvOf(env) {
  const { HB_RUN_GIT_CONFIG_GLOBAL: gitConfig, ...rest } = env;
  return gitConfig ? { ...rest, GIT_CONFIG_GLOBAL: gitConfig } : rest;
}

const readStdin = () => new Promise((resolve, reject) => {
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { text += d; });
  process.stdin.on('end', () => resolve(text));
  process.stdin.on('error', reject);
});

// The supervisor: runs the workflow, names it in the launch line, keeps its log alive and enforces the spend limits. It
// exits when Archon exits. Its log is the only place the wait reads from; nothing here writes a verdict.
export async function supervise() {
  const spec = JSON.parse(await readStdin());
  const { project, bin, token, launch, workflow, args, log, limits, dayBefore, ledgerBefore, deliveryLaunch, timing } = spec;
  const out = (text) => fs.writeSync(1, text);
  const env = runEnvOf(process.env);
  delete process.env.HB_RUN_GIT_CONFIG_GLOBAL;
  const plain = archonEnv();
  let runId = null;
  let limited = null;
  let ending = null;
  let finishing = false;
  let carry = '';
  const clients = [];
  const server = net.createServer((socket) => {
    let input = '';
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      input += chunk;
      if (input.length > 4096) return socket.destroy();
      if (!input.includes('\n')) return;
      try {
        const request = JSON.parse(input);
        if (finishing || child.exitCode !== null || child.signalCode !== null || !runId || request.run !== runId || !/^[a-f0-9]{48}$/.test(request.challenge)) return socket.destroy();
        socket.removeAllListeners('data');
        socket.setTimeout(0);
        clients.push({ socket, challenge: request.challenge });
        ending ??= endTree(child);
      } catch { socket.destroy(); }
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(endpoint(token), resolve); });
  const beat = () => out(`heartbeat ${token} ${new Date().toISOString()}\n`);
  out(`supervisor-pid ${process.pid}\n`);
  beat();
  const beatTimer = setInterval(beat, timing.heartbeatMs);
  const child = spawn(bin, ['workflow', 'run', workflow, ...args], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: DETACHED });
  const onData = (d) => {
    out(d);
    if (runId) return;
    const seen = carry + d.toString();
    carry = seen.slice(-120);
    runId = seen.match(RUN_ID)?.[1] ?? null;
    if (runId) appendRunsLine(project, { launch, run: runId, workflow, host: os.hostname(), token, log, ledger: ledgerBefore, ...(deliveryLaunch && { deliveryLaunch }), at: new Date().toISOString() });
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  // A failed status read writes no spend line, so the wait sees the limit as not enforced.
  let reading = false;
  const spendTimer = setInterval(async () => {
    if (!runId || limited || reading) return;
    reading = true;
    try {
      const detail = await readAsync(bin, ['workflow', 'get', runId, '--verbose', '--json'], plain, timing.readMs);
      if (!detail) return;
      out(`spend ${token} ${new Date().toISOString()}\n`);
      if (!ACTIVE.includes(detail.status)) return;
      limited = checkSpend(project, { runId, workflow, detail, limits, dayBefore });
      if (!limited) return;
      out(`hb: stopped: ${limited}\n`);
      ending ??= endTree(child);
    } finally { reading = false; }
  }, timing.spendMs);
  const finish = async (code) => {
    if (finishing) return;
    finishing = true;
    clearInterval(beatTimer);
    clearInterval(spendTimer);
    for (const c of reads) endTree(c, { graceMs: 0 });
    // The run is cancelled once the Archon process tree has ended, so Archon never sees a live process of this run's.
    await ending;
    const status = (limited || clients.length) && runId ? cancelRun(bin, project, runId, plain, timing.readMs) : null;
    if (limited) out(`hb: spend stop requested for run ${runId}; Archon reports it ${status ?? 'without a status'}; process cleanup unconfirmed\n`);
    server.close();
    if (!['win32', 'linux'].includes(process.platform)) { try { fs.unlinkSync(endpoint(token)); } catch {} }
    const deadline = setTimeout(() => process.exit(code ?? 1), 2000);
    await Promise.all(clients.map(({ socket, challenge }) => new Promise((resolve) => socket.end(JSON.stringify({ status, proof: proof(token, challenge, status) }), resolve))));
    clearTimeout(deadline);
    process.exit(code ?? 1);
  };
  child.on('error', (e) => { out(`hb: cannot start Archon: ${e.message}\n`); finish(1); });
  child.on('exit', (code) => setTimeout(() => finish(code), 200));
}

if (process.argv[2] === '--supervise' && path.resolve(process.argv[1] ?? '') === HERE) {
  supervise();
}
