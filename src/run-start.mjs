// Starts a run and follows it until Archon has it.
import { EFFORT_HINT, operatorCli, STORAGE_HINT } from './archon-cli.mjs';
import { HOLD_ADVICE } from './ended-hold.mjs';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dropUnrunBranch } from '../components/backlog/lib/run-refs.mjs';
import { restoreBaseView } from './archon-gitconfig.mjs';
import { DETACHED, STOP_SIGNALS, endTree } from '../components/backlog/lib/process-tree.mjs';
import { UNFINISHED_RUN, bindLaunch, cancelLaunch, finishIntegrate, settleLaunch } from './integrate.mjs';
import { withArchonHome } from './archon-home.mjs';
import { statePath } from './names.mjs';
import { ACTIVE, RUN_ID, beginTaskAttempt, inspectTaskLaunch, launchTaskId, repositoryOf, spawnTaskArchon } from './task-launch.mjs';
import { markTempOwner } from './util.mjs';
import { memoryTmpFor } from './run-memory-tmp.mjs';
import { appendRunsLine, deliveryLines, settle, verifyAndRecord, writeDeliveryLine } from './verdict-recording.mjs';
import { quotaWatcher } from './run-stops.mjs';
import { sleepWatch } from './run-sleep.mjs';
import { ledgerChanges } from './task-branch.mjs';
import { removeMessageFile, removeTempDir } from './run-preflight.mjs';
import { completeRunListing, prepareRun } from './run-prepare.mjs';
import { archonJson, archonTry, stopMessage } from './archon.mjs';
import { statusAsker } from './run-wait.mjs';
import { homeCommand } from './engine-command.mjs';
import { checkSpend } from './run-costs.mjs';
import { noteRunOwner } from './run-owner-note.mjs';
import { appendAdvice, cancelRun, cleanupResult, unconfirmedCleanup } from './run-cancel.mjs';

export function settleFailedLaunch(project, launch, workflow, error) {
  try {
    if (launch.started === false || error?.syscall?.startsWith('spawn')) return settleLaunch(project, launch, null, 0, true);
    const ids = archonJson(project, ['workflow', 'runs', '--limit', '1000']).runs
      .filter((r) => r.workflow_name === workflow && String(r.user_message ?? '').trim() === launch.message).map((r) => r.id);
    settleLaunch(project, launch, ids.length === 1 ? ids[0] : null, ids.length);
  } catch { /* preserve the original error */ }
}

// Publish the usual delivery proof once the common launch attempt identifies its run.
export function resolveTaskLaunch(project, task, actor, inventory, options = {}) {
  return inspectTaskLaunch(project, task, actor, inventory, { ...options, settle: (attempt, row) => {
    if (!attempt.deliveryLaunch || !row) return;
    const entry = { workflow: attempt.workflow, deliveryLaunch: attempt.deliveryLaunch, run: row.id };
    const save = (dir) => {
      if (!deliveryLines(dir, task).some((known) => known.run === row.id)) writeDeliveryLine(dir, entry);
    };
    if (repositoryOf(attempt.project) === repositoryOf(path.resolve(project))) save(attempt.project);
    if (options.adopt && project !== attempt.project && attempt.deliveryLaunch.actor === actor) save(project);
  } });
}

// namingMs bounds the wait for Archon to name the run (a launch that holds a lock until then); namingTimer is how the bound
// is set, injected by tests the way signals is. Neither applies to a launch that does not pass namingMs.
export async function runWorkflow(project, workflow, message, { branch, noWorktree, task, actor, subject, head, claimed, signals = process, queryTimeout = 180000, pollMs = 15000, lock, onNamed, namingMs, guardedTaskLaunch, namingTimer = setTimeout, profile, quotaSource } = {}) {
  const prep = prepareRun(project, workflow, message, { branch, noWorktree, task, actor, subject, head, claimed, queryTimeout, namingMs, guardedTaskLaunch, profile, quotaSource });
  if (prep.noWork) return prep.noWork;
  const { bin, plain, env, gitConfig, limits, dayBefore, where, before, ledgerBefore, launch } = prep;
  message = prep.message;
  // Every read and write of this run goes through the engine home it was launched in, including its settlement.
  const engine = { home: plain.ARCHON_HOME, bin };
  // DH-1731: this process waits for the Archon process, so it owns the run's temp folder in memory and removes it below.
  let memory = null;
  // The named run no status has shown ended: it keeps that folder, marked with the run's own process when Archon names one.
  let goingOn = null;
  const leaveMemory = () => {
    if (!memory) return;
    const { host, pid } = archonTry(bin, project, ['workflow', 'get', goingOn, '--verbose', '--json'], queryTimeout, plain)?.metadata?.execution_owner ?? {};
    if (host !== os.hostname() || !Number.isInteger(pid) || pid <= 0) return;
    try { markTempOwner(memory.dir, pid); } catch { /* the folder keeps hb's own mark */ }
  };
  let splitStorage = false;
  try {
    memory = memoryTmpFor(project);
    return await withArchonHome(engine, startRun);
  } catch (e) {
    if (launch) await withArchonHome(engine, () => settleFailedLaunch(project, launch, workflow, e));
    if (splitStorage && e.code === 'ambiguous-launch') e.message = appendAdvice(e.message, STORAGE_HINT);
    throw e;
  } finally {
    if (goingOn) leaveMemory(); else removeTempDir(memory?.dir);
    // The full message stays readable, and the per-run workflow source stays readable to Archon, until the Archon workflow
    // process has exited; the run settles above first.
    removeMessageFile(prep.messageFile?.dir);
    removeTempDir(prep.workflowSourceDir);
    restoreBaseView(project, prep.view, null, true);
  }
  async function startRun() {
  const log = statePath(project, `last-run-${process.pid}${guardedTaskLaunch ? `-${randomBytes(8).toString('hex')}` : ''}.log`);
  const guardedId = guardedTaskLaunch && launchTaskId(workflow, task, message);
  const attempt = guardedId && beginTaskAttempt(project, guardedId, workflow, message, guardedTaskLaunch.rows, log, prep.deliveryLaunch);
  let runId = null;
  let bindingError = null;
  let namedError = null;
  let stop = null;
  let limited = null;
  let poller;
  let namingBound;
  let visibilityTimer;
  let viewTimer;
  let visible = false;
  const handlers = {};
  let code;
  const quota = quotaWatcher(project);
  // Every line of a foreground run names its Claude config folder.
  const sleep = sleepWatch({ append: (row) => appendRunsLine(project, { ...row, ...(prep.claudeConfig && { claudeConfig: prep.claudeConfig }) }), say: (m) => console.error(m) });
  // A launch that ended before Archon recorded its run leaves no branch hb named for it (DH-1754).
  const dropBranch = () => {
    const line = !branch && where[0] === '--branch' ? dropUnrunBranch(project, where[1]) : null;
    if (line) console.error(line);
  };
  if (launch) launch.started = true;
  // The run's launch line, written once its id is known by whichever route finds it; the folder rides on it, so every
  // run of an applying release records its Claude config folder, found from the output or from the run list alike.
  const writeFoundRunLine = (id) => {
    // DH-1693: the Archon home the run runs under, so hb ui reads its runs from there too.
    const folder = { quotaDomain: prep.quotaDomain ?? null, ...(plain.ARCHON_HOME && { archonHome: plain.ARCHON_HOME }), ...(prep.claudeConfig && { claudeConfig: prep.claudeConfig }), ...(prep.billing && { billing: prep.billing }), ...(prep.profile && { profile: prep.profile }), ...(prep.deepseek && { deepseek: true }), ...(quotaSource && { quotaSource }), ...sleep.begun(id) };
    if (prep.deliveryLaunch) writeDeliveryLine(project, { run: id, workflow, deliveryLaunch: prep.deliveryLaunch, ...folder });
    // Any other run given a task says so too, so the task counts as having a run until its verdict is recorded (DH-383).
    else if (task && !launch) writeDeliveryLine(project, { run: id, workflow, task, ...folder });
    else if (Object.keys(folder).length) writeDeliveryLine(project, { run: id, workflow, ...folder });
  };
  // Called once, with the run's id, when the run is named (by the output, by the run list at the naming bound, else by the run
  // list after the process ended). An error it throws is kept like bindingError and rethrown when the run ends, never raised
  // inside the stream handler.
  const named = (id) => { try { onNamed?.(id); } catch (e) { namedError ??= e; } };
  // Names the run while it goes, from the output or at the naming bound: whichever finds the id first, once, so the run is
  // spend-polled and its exit adds no second launch line or onNamed call.
  const nameRun = (id) => {
    runId = id;
    // The delivery lock can be inspected before buffered Archon output reaches disk.
    if (attempt) fs.appendFileSync(log, `run log logs/${id}.jsonl\n`);
    if (launch) { try { bindLaunch(project, launch, runId); } catch (e) { bindingError = e; } }
    // The folder is recorded at launch, on the line that names the run; a run that gets no other line gets its own.
    writeFoundRunLine(runId);
    // Archon 0.20 names the run before it cuts the branch, so the view is tried again until then. A failed try, such as a
    // file Windows still holds open, never ends the run: the next one or the forced removal at the end takes it.
    const giveUpView = () => {
      try { restoreBaseView(project, prep.view, where[1]); } catch { return; }
      if (prep.view.restored) clearInterval(viewTimer);
    };
    if (prep.view) {
      viewTimer = setInterval(giveUpView, 1000);
      giveUpView();
    }
    if (!attempt) named(runId);
    console.error(`hb: run ${runId} started`);
  };
  const confirmVisibility = () => {
    if (!attempt || visible) return;
    let result;
    try { result = resolveTaskLaunch(project, guardedId, actor, guardedTaskLaunch.inventory, { named: runId }); }
    catch { return; } // The attempt remains durable when Archon is unavailable.
    if (!result.settled) return;
    visible = true;
    clearInterval(visibilityTimer);
    if (result.row) {
      if (!runId) nameRun(result.row.id);
      named(result.row.id);
    }
  };
  let refused;
  try {
    code = await new Promise((resolve, reject) => {
      const child = spawnTaskArchon(attempt, bin, ['workflow', 'run', workflow, ...where, prep.message],
        { cwd: project, engine: prep.engine, env: { ...env, ...prep.view?.env, GIT_CONFIG_GLOBAL: gitConfig, ...memory?.env }, detached: DETACHED });
      const out = fs.createWriteStream(log, attempt ? { flags: 'a' } : undefined);
      const carry = { stdout: '', stderr: '' };
      const tail = (name) => (d) => {
        out.write(d);
        // This process's own run id, so concurrent runs of one workflow are never confused. The carry finds an id split across chunks.
        const text = carry[name] + d.toString();
        carry[name] = text.slice(-2000);
        // An accepted receipt can outlive the naming bound while its host holds it.
        if (operatorCli(prep.engine) && name === 'stdout' && /^hb archon pending$/m.test(text)) clearTimeout(namingBound);
        if (operatorCli(prep.engine)) {
          refused = text.match(/Archon refused: [\w-]+/)?.[0] ?? refused;
          // A refused effort and an ended run's hold are told whole: what to do needs the level or the command.
          const told = text.match(/^Archon refused: .+$/m)?.[0];
          if (told && [EFFORT_HINT, HOLD_ADVICE].some((advice) => told.includes(advice))) refused = told;
          // Only repeat the fixed advice. The rest of the diagnostic can contain private paths.
          if (name === 'stderr' && text.includes(STORAGE_HINT)) splitStorage = true;
        }
        const id = runId ? null : text.match(RUN_ID)?.[1];
        if (id) { nameRun(id); confirmVisibility(); }
        for (const line of d.toString().split('\n')) if (/^\[[\w-]+\] (Started|Completed|Failed|Skipped)/.test(line)) console.log(line);
      };
      const exited = () => child.exitCode !== null || child.signalCode !== null;
      // After a stop the wait ends when the process exits: a descendant may keep its pipes open, so they are let go here.
      const finish = () => { out.end(); child.stdout.destroy(); child.stderr.destroy(); resolve(child.exitCode); };
      let ended = null;
      // Archon names the run's owner { host, pid } of this process; a run is cancelled only when it is proven to be this one.
      const own = () => {
        let runs;
        try {
          runs = attempt ? guardedTaskLaunch.inventory() : namingMs > 0
            ? completeRunListing((limit) => archonTry(bin, project, ['workflow', 'runs', '--limit', String(limit), '--json'], queryTimeout, plain))
            : archonTry(bin, project, ['workflow', 'runs', '--json'], queryTimeout, plain)?.runs;
        } catch { /* an incomplete inventory cannot prove ownership */ }
        const mine = Array.isArray(runs) ? runs.filter((r) => !before.has(r?.id) && r.metadata?.execution_owner?.host === os.hostname() && r.metadata.execution_owner.pid === child.pid) : [];
        return mine.length === 1 ? mine[0].id : null;
      };
      const cancel = (id) => cancelRun(bin, project, id, plain, queryTimeout);
      // Ends the process tree of this Archon process once, then cancels the run (a stop) or records the cancel (a spend
      // stop), and only then lets the wait end. The tree goes first, so the run is never cancelled under a live process.
      const end = () => {
        ended ??= endTree(child).then(() => {
          if (stop) {
            stop.id = runId ?? own();
            if (!runId && stop.id) writeFoundRunLine(stop.id);
            if (stop.id) Object.assign(stop, cancel(stop.id));
          } else if (limited) cancelStopped();
          finish();
        });
      };
      // A stop with a reason (the naming bound) says it in place of a received signal; the signal then only sets the exit code.
      const onSignal = (signal, reason) => {
        if (stop) return;
        clearTimeout(namingBound);
        stop = { signal, id: null, status: null, text: '', reason };
        console.error(reason ? `hb: ${reason}; ending the launch` : `hb: ${signal} received; cancelling run ${runId ?? 'not yet named'}`);
        end();
      };
      // The bound on the wait for a name (DH-938): a run of this process's own is named and goes on; with none, the launch ends
      // through the stop route. A named run, a stop begun or an exited process is left alone.
      const onNamingBound = () => {
        if (runId || stop || exited()) return;
        const id = own();
        if (id) { nameRun(id); confirmVisibility(); }
        else onSignal('SIGTERM', `no run was named within ${namingMs / 1000} s`);
      };
      // The spend of the run's finished steps, read while it goes; the first limit reached cancels it in Archon.
      // The reason goes to runs.jsonl first, so the verdict (and hb run --check) reads it from there.
      const status = statusAsker();
      const poll = () => {
        sleep.look();
        if (stop || limited || exited() || !runId) return;
        const detail = status(runId, () => archonTry(bin, project, ['workflow', 'get', runId, '--verbose', '--json'], queryTimeout, plain));
        noteRunOwner(runId, detail);
        // A quota pause is recorded while Archon's process waits for the reset, once per pause (DH-1172).
        quota.watch(runId, detail, { failed: false });
        // A run that has just ended is left to the final check, so a finished run is never cancelled.
        if (!ACTIVE.includes(detail?.status) || stop || exited()) return;
        limited = checkSpend(project, { runId, workflow, detail, limits, dayBefore, billing: prep.billing, sessions: prep.sessions, claudeConfig: prep.claudeConfig });
        if (!limited) return;
        console.error(`hb: stopped: ${limited}`);
        // Archon stops a foreground run only from its own process, which cannot be interrupted from here on Windows,
        // so that process ends first and the run is cancelled in Archon when it has exited.
        end();
      };
      const cancelStopped = () => {
        const { status, text } = cancel(runId);
        if (status === null || ACTIVE.includes(status)) console.error(appendAdvice(`hb: could not stop run ${runId}: Archon reports it ${status ?? 'without a status'}; check it with: ${homeCommand(bin, plain.ARCHON_HOME)} workflow get ${runId}`, text));
      };
      poller = setInterval(poll, pollMs);
      if (attempt) visibilityTimer = setInterval(confirmVisibility, 1000);
      if (namingMs > 0) namingBound = namingTimer(onNamingBound, namingMs);
      for (const s of STOP_SIGNALS) signals.on(s, (handlers[s] = () => onSignal(s)));
      child.stdout.on('data', tail('stdout'));
      child.stderr.on('data', tail('stderr'));
      child.on('error', reject);
      child.on('exit', () => {
        clearInterval(poller);
        clearTimeout(namingBound);
        if (stop || limited) end();
      });
      // A stop or spend stop settles through end(), after the tree has ended and the run is cancelled.
      child.on('close', (code) => { if (stop || limited) end(); else resolve(code); });
    });
  } finally {
    sleep.look();
    clearInterval(poller);
    clearInterval(visibilityTimer);
    clearInterval(viewTimer);
    clearTimeout(namingBound);
    for (const s of STOP_SIGNALS) if (handlers[s]) signals.off(s, handlers[s]);
  }
  confirmVisibility();
  goingOn = runId;
  if (bindingError ?? namedError) throw bindingError ?? namedError;
  if (stop) {
    const { signal } = stop;
    goingOn = !stop.status || UNFINISHED_RUN.includes(stop.status) ? stop.id : null;
    if (launch) cancelLaunch(project, launch, stop.id, stop.status);
    if (!stop.id) dropBranch();
    return { run: stop.id, status: stop.status, verdict: stop.status === 'cancelled' ? 'cancelled' : 'interrupted', cleanup: 'unknown', signal, exitCode: 128 + os.constants.signals[signal], problems: [], recorded: null, message: appendAdvice(`${stopMessage(stop, bin, log, plain)}; ${stop.id ? cleanupResult(bin, project, stop.id, plain, queryTimeout) : unconfirmedCleanup()}`, stop.text) };
  }
  // Archon has exited: its fetch is over, so origin's tracking ref goes back whether or not the worktree was cut.
  restoreBaseView(project, prep.view, null, true);
  if (operatorCli(prep.engine) && !runId && code === 2) {
    if (launch) launch.started = false;
    dropBranch();
    throw new Error((refused ?? 'Archon refused the start') + (splitStorage ? ': ' + STORAGE_HINT : ''));
  }
  const candidates = archonJson(project, ['workflow', 'runs']).runs.filter((r) => !before.has(r.id) && r.workflow_name === workflow && (!(launch || prep.deliveryLaunch) || String(r.user_message ?? '').trim() === message));
  const id = runId ?? (candidates.length === 1 ? candidates[0].id : null);
  if (!runId && id) { writeFoundRunLine(id); if (!attempt) named(id); }
  if (launch) settleLaunch(project, launch, id, candidates.length);
  if (namedError) throw namedError;
  if (!id) {
    dropBranch();
    throw new Error(appendAdvice(`cannot tell which run this was (${candidates.length} new runs); see ${log}`, splitStorage && STORAGE_HINT));
  }
  goingOn = id;
  const status = await settle(project, id);
  if (!ACTIVE.includes(status)) { goingOn = null; sleep.end(); }
  await quota.done();
  if (launch) {
    const ledgerWrites = ledgerChanges(project, ledgerBefore, prep.route);
    return { ...finishIntegrate(project, id, actor), exitCode: code, ledgerWrites };
  }
  const ledgerWrites = ledgerChanges(project, ledgerBefore, prep.route);
  // A run that outlives the wait has no result yet; hb run --check records it, with a spend stop's reason, once it has ended.
  if (goingOn) return { run: id, status, workflow, verdict: 'running', problems: [], recorded: null, exitCode: code, ledgerWrites };
  const record = await verifyAndRecord(project, id, workflow, { actor, trustedId: task, message, records: !!task, lock });
  return { ...record, exitCode: code, ledgerWrites };
  }
}
