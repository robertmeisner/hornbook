import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { ACTIVE, activeRelease, archonEnv, archonJson, forgottenRun, goneNext, installTools, runHomeFor, staleRuns } from '../src/archon.mjs';
import { confirmedTryout, groomCheckLine, proposalRouteLine } from '../src/run-proposal.mjs';
import { answerRun, untilStarted } from '../src/run-answer.mjs';
import { staleReport, waitRun } from '../src/run-wait.mjs';
import { updateCostRecord } from '../src/run-costs.mjs';
import { cutOffLoss, retireSettledRun } from '../src/run-cancel.mjs';
import { TERMINAL_RUN } from '../src/run-resume.mjs';
import { groomRunTarget, positionalTaskHint, refuseObsoleteWorkflow } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { recordedFullMessage } from '../src/run-preflight.mjs';
import { reviewContract, runArtifacts, runArtifactsOf } from '../src/run-verify.mjs';
import { allRunsJson } from '../src/run-listings.mjs';
import { operatorStopResult, operatorStops } from '../src/run-stops.mjs';
import { quotaLine } from '../src/quota-stop.mjs';
import { readHostLoad } from '../src/host-load.mjs';
import { readPump } from '../src/ui-pump.mjs';
import { inspectCommand } from '../src/ui-inspect.mjs';
import { deliver, deliverBatch } from '../src/deliver.mjs';
import { LANE_MAX, laneSizeOk, listRuns, NOT_MEASURED_LINE, REVIEW_SKIP } from '../src/pump.mjs';
import { continuousPump } from '../src/pump-continuous.mjs';
import { limitedPump, parseSession } from '../src/pump-handoff.mjs';
import { handoffRun, releaseCustody } from '../src/quota-handoff.mjs';
import { clearHold } from '../src/route-hold.mjs';
import { parkers, recordPark } from '../src/run-park.mjs';
import { readIssues } from '../src/brief-issues.mjs';
import { brief, briefMonitor, briefText, noHarnessProject, NO_HARNESS_TEXT, NO_START, OLDER_RELEASE, POINTER_LINES, prefetchedArchon, recentRuns, recentText } from '../src/brief.mjs';
import { uiState } from '../src/ui-state.mjs';
import { watch, watchAll } from '../src/waiting.mjs';
import { readEvents, waitEvents } from '../src/project-events.mjs';
import { monitorStatus, monitorStatusText, probePump, startMonitor, stopMonitor } from '../src/pump-monitor.mjs';
import { makeActor } from '../components/backlog/lib/state.mjs';
import { quotaWays } from '../components/backlog/lib/continuation.mjs';
import { clearNote, markNoteRead, noteLines, noteList, saveNote } from '../src/coordinator-note.mjs';
import { answerNote, clearProject, connectProject, projectNoteLines, projectNoteList, readProjectNote, sendNote } from '../src/project-notes.mjs';
import { CAP, OUTPUT_LIMIT, changesText, countLine, hbId, projectsList, projectsText, readingList, releaseChanges, startChanges, startScreen, thisHb, versionsOf } from '../src/changes.mjs';
import { agentSession, cutOffFromChat, integrationBranch, integrationRelease, lastMark, liveSessionLines, liveSessions, markable, markOriented, readSession, releaseGate, REMINDED_BY } from '../src/session.mjs';
import { finishingLine, runsHolding, runsInProgress } from '../src/activation.mjs';
import { deferredLaunch } from '../src/task-launch.mjs';
import { cancelDetached, launchDetached, recoverRun } from '../src/detach.mjs';
import { taskScript, notStartedLine, runRoute } from '../src/task-branch.mjs';
import { checkRun, checkTimingLine, recordedHere, journalLines, runBillings, settledRunLine, storedRunVerdict, withRecordLock, conflictAnchor, protectedControl, protectedLaunchOf } from '../src/verdict-recording.mjs';
import { launchFailureOf, recordLaunchFailure } from '../src/launch-failure.mjs';
import { INTEGRATE, askRecordedHome, beforeIntent, blocking, endPaused, forgottenAnswer, landingOf, recoverLaunch } from '../src/integrate.mjs';
import { laneCheck, laneDrop, laneLand, lanePrep, laneRecheck, laneRefresh, laneSplit, laneStatus } from '../src/lane.mjs';
import { laneHostNotice } from '../src/lane-host-notice.mjs';
import { promote } from '../src/promote.mjs';
import { soak, soakLines } from '../src/soak.mjs';
import { cut } from '../src/cut.mjs';
import { stepTable } from '../src/costs.mjs';
import { buildReceipts } from '../src/run-receipts.mjs';
import { report, formatReport } from '../src/runs.mjs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { flowPerTask, formatFlowPerTask } from '../src/metrics-flow.mjs';
import { buildRelease, builderIdentity, builderRoot, dryRunBuild, recoverRelease as putReleaseBack, versionLine } from '../src/build.mjs';
import { startEnv } from '../src/identity.mjs';
import { hbOrigin, originLine } from '../src/cli-origin.mjs';
import { comparisonLine, releaseComparison } from '../src/release-target.mjs';
import { setupStep } from '../src/setup-saved.mjs';
import { refuseShared } from '../src/source-release.mjs';
import { installRefTools, platformLine } from '../src/tools.mjs';
import { activationLimitsLine, capsLine, releaseLimits, stopNext, stopNotice } from '../src/limits.mjs';
import { landPump } from '../src/brief-moves.mjs';
import { modelPlanLines, startWithPump, stoppedPumpLine } from '../src/start-models.mjs';
import { cleanFinished } from '../src/clean-finished.mjs';
import { cleanPlan, cleanRemove, formatClean, retireRun } from '../src/clean.mjs';
import { noteWarnings } from '../src/doctor-warnings.mjs';
import { diffReleases, printDiff } from '../src/diff.mjs';
import { extractRoute } from '../src/extract.mjs';
import { extractIntoRoute } from '../src/extract-into.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { activate, inStateScripts, install, readActive, readRelease, releasePath, rollback, syncLocal, uninstall, verifyScripts } from '../src/project.mjs';
import { readGuide, readGuidePage } from '../src/guide.mjs';
import { LANE_WORDS } from '../src/wrong-turns.mjs';
import { nearest } from '../components/backlog/lib/nearest.mjs';
import { hostPath, hostRelease, importHost, recoveryBinding, releaseFacts, releaseTools, retainedToolsRefusal, verifyHost } from '../src/host.mjs';
import { MODELS_FILE } from '../src/models.mjs';
import { listDeliverables, protectReference } from '../src/deliverables.mjs';
import { storeGet, storePrune, storePut, storeVerify } from '../src/store.mjs';
import { createContext, printRecord, probeAfterUpgrade, probeExit, registry, runProbes, selectProbes } from '../src/probe.mjs';
import { readQueue } from '../src/suggestions.mjs';
import { waitingLines, waitingReports } from '../src/retro-due.mjs';
import { decisionText, retroDecide, retroFile, retroList, retroText } from '../src/retro-file.mjs';
import { acceptanceLookup, acceptanceOutput } from '../src/acceptance-checks.mjs';
import { report as buildReport, render as renderReport, flowOf, flowText } from '../src/report.mjs';
import { manifestName, manifestPath, statePath, stateRel, currentWorkflow, workflowFile } from '../src/names.mjs';
import { economyOptions } from '../src/pump-economy.mjs';
import { TRYOUT, tryoutHint, tryoutLines } from '../src/tryout.mjs';
import { STATE_GIT_FILES, exists, run } from '../src/util.mjs';
import { closeCommittedMemo, openCommittedMemo } from '../src/committed-state.mjs';
import { validateRelease } from '../src/validate.mjs';
import { validateDomain } from '../src/domain-validate.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { guardWorkflowWrite, hasFixedRoute, NO_FIXED_ROUTE, remoteRoles, resolveWorkflowRoute, splitRoutingRefusal, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { HELP } from '../src/help-text.mjs';
import { guestOf, guestScreen } from '../src/guest-start.mjs';
import { guardProject, withLocalGit } from './hb-gates.mjs';
import { guardStagedGitContext, guardStagedWorkflow, localOrientationGate, noTaskScript } from './hb-project.mjs';

export async function beforeProject(cmd, args, opts) {
  // One hb run command, its orientation gate included, asks git once for each committed release-state read it repeats;
  // dispatch closes the memo when the command ends or waits (DH-2324).
  if (cmd === 'run' && !opts.help) openCommittedMemo();
  if (cmd === 'ui' && process.env.HB_UI_SNAPSHOT_ID !== undefined) {
    try {
      const { runSnapshot } = await import('../src/ui-run-snapshot.mjs');
      const report = runSnapshot(args, opts);
      await new Promise(resolve => process.stdout.write(JSON.stringify(report) + '\n', resolve));
      process.exit(0);
    } catch {
      console.error('hb: cannot export run snapshot');
      process.exit(1);
    }
  }
  // hb ui inspect reads no project, page server or ledger, so it runs in any folder (DH-1943).
  if (cmd === 'ui' && args[0] === 'inspect') {
    const port = opts.port ?? '3090';
    if (args.length !== 2 || !/^\d+$/.test(port) || !(Number(port) >= 1 && Number(port) <= 65535) || opts.project !== undefined || opts['legacy-console']) {
      console.error('hb: usage: hb ui inspect <address> [--port <n>] [--out <dir>] [--tap <selector>] [--json], <n> a port from 1 to 65535');
      process.exit(2);
    }
    const code = await inspectCommand(args[1], { port: Number(port), out: opts.out, tap: opts.tap, json: Boolean(opts.json) });
    await new Promise((resolve) => process.stdout.write('', resolve));
    process.exit(code);
  }
  // Nor does hb world: who makes a 3D world needs no project (DH-2936).
  if (cmd === 'world') process.exit(await (await import('../src/world-look.mjs')).worldCommand(args, opts));
  // A command whose one folder argument is missing says how to call it, before any project or release is read.
  if (cmd === 'validate' && opts.domain && args.length !== 1) { console.error('hb: usage: hb validate --domain <folder>'); process.exit(2); }
  if ((cmd === 'validate' || cmd === 'install' || cmd === 'trust') && !args.length) { console.error(`hb: usage: ${HELP[cmd]}`); process.exit(2); }
  if (cmd === 'deliver' && opts.batch === true && (args.length < 2 || opts.digest !== undefined)) {
    console.error(`hb: hb deliver --batch needs two or more task ids${opts.digest !== undefined ? ' and takes no --digest (confirm a weighing with hb deliver <task> --digest)' : ''}; usage: hb deliver --batch <task> <task>... --as host:name`);
    process.exit(2);
  }
}

export async function dispatch({ cmd, args, opts, project, namedProjects, invocationGate, invocationStarted,
  USAGE, WORKFLOW_PUSH_GUARD, DELIVER_PROFILE, validateOptions, printVersion }) {
  const retryArgs = () => [
    ...Object.entries(opts).filter(([key]) => key !== 'project').map(([key, value]) => value === true ? `--${key}` : `--${key}=${value}`),
    ...(args.length ? ['--', ...args] : []),
  ];
  // --message-file replaces the message words: its UTF-8 text, without the leading byte-order mark and trailing carriage
  // returns and newlines. It is read and checked here, before the release is recovered and before any Archon process
  // starts, so a bad file or a conflicting command line refuses the run with nothing done.
  let fileMessage;
  function readMessageFile() {
    if (opts['message-file'] === undefined) return;
    if (opts['require-step-boundary']) throw new Error('--require-step-boundary does not take --message-file');
    if (opts.check !== undefined) throw new Error('--message-file goes with a new run; --check reads the message Archon recorded');
    if (args.length > 1) throw new Error('give the message as words or with --message-file, not both');
    if (['wait', 'cancel', 'resume', 'adopt', 'recover-launch', 'retire', 'park'].some((k) => opts[k] !== undefined)) throw new Error('--message-file goes with a new run; it does not go with reading or continuing a run');
    try {
      fileMessage = fs.readFileSync(opts['message-file'], 'utf8').replace(/^\uFEFF/, '').replace(/[\r\n]+$/, '');
    } catch (e) {
      throw new Error(`cannot read --message-file ${opts['message-file']}: ${e.message}`);
    }
  }
  const show = (o) => console.log(JSON.stringify(o, null, 2));
  // The dispatch puts the release back before it chooses a host, and the handler asks again: one proof serves both.
  let back;
  const recoverRelease = (dir) => (back ??= putReleaseBack(dir));
  // A positive number option, or its fallback when absent (hb watch, hb events wait).
  const positive = (flag, fallback) => {
    if (opts[flag] === undefined) return fallback;
    const n = Number(opts[flag]);
    if (!/^\d*\.?\d+$/.test(opts[flag]) || !(n > 0)) throw new Error(`--${flag} needs a positive number, not "${opts[flag]}"`);
    return n;
  };
  function showOperatorStop(r) {
    const references = [{ kind: 'run', value: `${r.run}:run-record.json` }];
    show({ ...r, actionable: { blockers: r.problems.map((message) => ({ message, references })), next_action: r.nextAction, references } });
    if (!opts.json) console.error(`hb: blocked: ${r.reason}\nnext: ${r.nextAction}`);
    process.exitCode = 1;
  }
  // Every end of hb deliver (DH-3065): the one document on stdout, then the outcome and the next step on stderr.
  async function showDelivery(result) {
    const { deliverLines, shortResult } = await import('../src/deliver-answer.mjs');
    const actor = opts.as ?? process.env.HB_ACTOR;
    show(opts.json ? result : shortResult(result));
    for (const l of result.left ?? []) console.error(`hb: left out ${l.task}: ${l.reason}${l.nextAction ? `; next: ${l.nextAction}` : ''}`);
    if (result.outcome === 'blocked') {
      process.exitCode = 1;
      result.nextAction ??= `run hb deliver ${args[0]} --as <host>:name again from a terminal that can see the stop`;
    }
    // At acceptance the start screen and this stop give one command: hb task next-step is asked for the same actor.
    let step;
    if (result.outcome === 'acceptance-required') try { step = taskScript(project, ['next-step', result.task, '--no-fetch', '--as', actor, '--json']).steps?.[0]; } catch { /* the document's own next action */ }
    for (const line of deliverLines(result, { actor, step })) console.error(line);
  }
  const toStderr = (line) => console.error(line);
  const unreadOk = opts['ignore-unreadable-runs'] === true;

  // hb start --as <actor>: what changed since this agent session last ran hb start here with the files to read in full, the
  // role card (the essential rules of each role the actor holds, from the role skills the project has installed) for the
  // roles whose skill file is not among them, and the mark that this session now knows this hb and release.
  // write: stdout, or stderr under --json, where stdout holds the start screen's JSON; mark: what markStart recorded.
  // printed: how many characters stand above the card, for the limit on the whole output (OUTPUT_LIMIT, DH-2871).
  // guest: the screen above was the guest's (src/guest-start.mjs), who holds no role, so no role is asked for or shown.
  // Who coordinates open tasks, by field or delegation, first reads how to start a stopped pump (DH-3132).
  // named: the screen above gives that command already (DH-3136).
  async function roleCard(script, write, plan, mark, printed, guest, named) {
    const active = readActive(project);
    let required = ['hb-guide'], held;
    const lines = [];
    if (!guest) {
      const env = { ...process.env, HB_PROJECT: project };
      const start = spawnSync(process.execPath, [script, 'start', '--as', opts.as, '--no-fetch', '--json'], { cwd: project, encoding: 'utf8', env, ...startEnv(env), windowsHide: true });
      try { ({ required = required, roles: held } = JSON.parse(start.stdout)); } catch { /* the screen above names them */ }
      const pump = held?.coordinator > 0 || held?.delegations?.includes('coordinator') ? await stoppedPumpLine(project, opts.as, named) : null;
      if (pump) lines.push(pump);
    }
    // The copy of a skill the project really has, on either surface; the state folder's releases/ is absent in worktrees and fresh clones.
    const pathOf = (skill) => (skill === 'hb-guide' ? ['.claude/skills/hb-guide/SKILL.md', '.agents/skills/hb-guide/SKILL.md'] : [`.claude/skills/hb-delivery/skills/${skill}/SKILL.md`, `.agents/skills/${skill}/SKILL.md`, `.claude/skills/${skill}/SKILL.md`]).find((r) => exists(path.join(project, r)));
    const { session, me } = mark;
    if (!session && !opts.json && opts.as.startsWith('human:')) {
      const others = liveSessionLines(liveSessions({ project, actor: opts.as, own: null }));
      if (lines.length || others.length) write([...lines, ...others].join('\n'));
      return;
    }
    const before = plan?.before;
    // What changed and the reading list, with at most `cap` characters of changed text; nothing without a plan.
    const screen = (cap) => {
      if (plan?.change) {
        const { lines: rest, read } = startScreen(plan.change, { required, pathOf, hbChanged: !!before && before.hb !== me, newActor: !!before && before.actor !== opts.as, cap });
        return { read, lines: [before ? `what changed since ${before.release}, which this session knew${plan.change.noSnapshot ? " (the project's history holds no install record of it, so all of it counts as new)" : ''}:` : `this session has not run hb start in this project, so release ${active.release} is all new to it:`, ...rest] };
      }
      const list = plan ? [...new Set(['hb-guide', ...required])].map(pathOf).filter(Boolean) : [];
      return { read: new Set(list), lines: plan ? [`what changed since ${before?.release ?? 'none'} cannot be listed (${plan.error}); run hb changes`, ...readingList(list)] : [] };
    };
    // Each rule once: a role whose skill file is listed or printed whole below gets no card. The cap moves a file only between the two.
    const { read } = screen(0);
    const roles = required.filter((s) => s !== 'hb-guide');
    const below = roles.filter((s) => read.has(pathOf(s)));
    const cards = roles.filter((s) => !below.includes(s));
    if (below.length) lines.push(`the rules of ${below.join(', ')} stand in the skill files below, so they are not printed here`);
    if (!guest && (cards.length || !below.length)) lines.push('role card: the rules of your roles in this release (read them; the skills named hold the detail)');
    for (const skill of cards) {
      const rel = pathOf(skill);
      if (!rel) { lines.push(`--- ${skill}: this project's release ${active.release} does not have it yet; the coordinator gets it with hb upgrade --bump patch`); continue; }
      const body = fs.readFileSync(path.join(project, rel), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split('\n## Where the detail lives')[0];
      lines.push(`--- ${skill} (${rel})`, ...body.split('\n').filter((l) => l.trim() && !l.startsWith('# ')));
    }
    if (markable(session)) {
      lines.push(mark.error
        ? `hb cannot record that this agent session knows hb ${me} at ${active.release} (${mark.error}); commands that write print the notice instead of refusing`
        : `this agent session now knows hb ${me} at ${active.release}; after an hb update or a lost context, run hb start --as ${opts.as} again${session.pseudo ? ' (an agent reaching hb through a relay is kept per project: a lost context is not seen, so run it again yourself)' : session.chat ? ' (this computer has no process table, so hb knows this chat by its program\'s id: a lost context is not seen, so run it again yourself)' : ''}`);
    } else lines.push('no agent session found for this command, so nothing was marked (hb asks hb start only of a session it finds; an agent runs it from its own session)');
    // DH-2273: another live chat that already acts as this actor here, so the person chooses which goes on.
    const others = liveSessionLines(liveSessions({ project, actor: opts.as, own: session?.pid ? session : null }));
    // The changed text gets the room that everything else leaves, its reading list at its longest (nothing printed) included.
    const text = (cap) => [...lines, ...screen(cap).lines, ...others].join('\n');
    write(text(Math.min(CAP, OUTPUT_LIMIT - printed - text(0).length - 2)));
  }

  // DH-2373: hb start marks this agent session as knowing this hb and release before it prints anything, so a start cut
  // short after its first line (a closed pipe, a time limit, a kill) still counts. Returns { session, me, error }.
  function markStart() {
    const session = agentSession();
    if (!markable(session)) return { session };
    const me = hbId(thisHb()), release = readActive(project).release;
    const marked = markOriented(session, { project, hb: me, release, actor: opts.as });
    // An agent inside WSL leaves a command in the background (nohup hb ... &); its shell exits and the relay adopts it,
    // so that command finds the project's relay session, not this one: mark that too (relay callers share it).
    if (session.pid) markOriented({ pseudo: true }, { project, hb: me, release, actor: opts.as });
    return { session, me, error: marked.error };
  }

  // What this agent session's hb start has to tell it: null for the short screen (no agent session found, or one that
  // already knows this release); else the mark it last made and the changes since it, or why they cannot be listed.
  function changesPlan() {
    const session = agentSession();
    if (!markable(session)) return null;
    const before = lastMark(readSession(session, project), project);
    if (before?.release === readActive(project).release) return null;
    try { return { before, change: startChanges(project, { since: before?.release ?? null }) }; } catch (e) { return { before, error: e.message.split('\n')[0] }; }
  }

  // After an activation: what the release changed for agents (hb changes prints it again), how many runs still finish
  // on the release they started on (nothing when none, or when Archon's run list cannot be read), and which runs in
  // progress take a raised money cap or keep the higher old value when one is lowered (DH-1180).
  function afterActivation(write) {
    try {
      const changes = releaseChanges(project);
      // Nothing to compare with, so every rule and skill would be listed (DH-2853).
      if (changes.previousMissing) write(`release ${changes.release}: the project's history holds no earlier release to compare with. \`hb start --as <host>:<name>\` gives an agent its reading list; \`hb changes\` prints every rule and skill`);
      else for (const line of changesText(changes).split('\n')) write(line);
    }
    catch (e) { write(`hb: what this release changed cannot be listed (${e.message.split('\n')[0]}); run hb changes`); }
    const n = runsInProgress(project);
    if (n > 0) write(finishingLine(n, readActive(project).release));
    limitsAfterActivation(write);
  }

  // After hb rollback and hb activate: the setup files to save. A list that fails never fails the switch, which is done.
  async function saveAfterSwitch() {
    try {
      const { switchSetupLines } = await import('../src/apply.mjs');
      for (const line of switchSetupLines(project)) toStderr(line);
    } catch (e) { toStderr(`hb: the setup files to save cannot be listed (${e.message.split('\n')[0]}); git status shows what changed`); }
  }

  // One line when a limit changed: the runs whose supervisor records its charge mode take a raise at their next spend
  // check, those started before this release keep the old limit. Nothing when no limit changed, or a limits record or the
  // run list cannot be read.
  function limitsAfterActivation(write) {
    try {
      const active = readActive(project);
      if (!active.previous || !active.release) return;
      const before = releaseLimits(releasePath(project, active.previous));
      const after = releaseLimits(releasePath(project, active.release));
      if (!activationLimitsLine(before, after, [])) return;
      // Only this checkout's own runs: a run of another checkout keeps that checkout's limits.
      const billings = runBillings(project, journalLines(project));
      const { ids, unreadable } = runsHolding(project);
      if (unreadable) return;
      const line = activationLimitsLine(before, after, ids.map((id) => ({ id, live: billings.has(id) })));
      if (line) write(line);
    } catch { /* a limits record or the run list cannot be read: print nothing */ }
  }

  // The written parts must be the parsed ones, so a rolled-over date (Feb 30) is refused.
  const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
  function isoTime(flag, value) {
    if (value === undefined) return undefined;
    const bad = () => new Error(`${flag} must be an ISO 8601 time`);
    const m = typeof value === 'string' ? ISO.exec(value) : null;
    const d = m && new Date(value);
    if (!m || Number.isNaN(d.getTime())) throw bad();
    const [, y, mo, da, hh, mm, ss, zone] = m;
    // A date alone is UTC, as ECMAScript reads it; a time without a zone is local, as it reads it; any written zone is
    // compared in UTC after shifting its offset, so the parts checked are the parts the caller wrote.
    const zoned = zone !== undefined || hh === undefined;
    const off = zone && zone !== 'Z' ? (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6))) : 0;
    const t = new Date(d.getTime() + off * 60000);
    const parts = zoned ? [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds()]
      : [t.getFullYear(), t.getMonth() + 1, t.getDate(), t.getHours(), t.getMinutes(), t.getSeconds()];
    if ([y, mo, da, hh ?? 0, mm ?? 0, ss ?? 0].map(Number).some((v, i) => v !== parts[i])) throw bad();
    return value;
  }

  function hostForRun(id) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('invalid run id; no host selected');
    const launch = protectedLaunchOf(project, id);
    if (launch) {
      const provenance = protectedControl(launch, id);
      return { bound: hostRelease(project, { baseline: provenance.baseline, provenance }), provenance };
    }
    // Use the committed baseline's verified engine to discover the run, independent of the active release. The strict
    // recovery binding is built only for the ordinary terminal failed-run recovery; every other older run keeps the
    // historical route: the host recorded for its own release.
    const query = hostRelease(project, { query: true });
    releaseTools(query.release, query.dir);
    if (cmd === 'run') askRecordedHome(project, id);
    // A pre-cutover run stays in the legacy home, so its owning home is found before the run is read (DH-1152). Without
    // one, the selected route answers and its refusal stands, as before.
    const found = runHomeFor(project, id);
    // The release and baseline a landing's own journal pinned, held against the activation committed at its target (DH-3159).
    const pinned = (j) => hostRelease(project, { baseline: j.target, query: true });
    // `here` marks what this hb does itself, because the release that started the landing may lack the rule or be gone, as its
    // target commit may be: a close before the update intent, and the final refusal of a landing without a record whose run
    // failed or was cancelled. A landing whose run completed is finished by its own release, also without that record.
    const closing = opts.close && landingOf(project, id);
    const here = cmd === 'run' && closing && beforeIntent(closing);
    let detail;
    try { detail = found ? found.detail : archonJson(project, ['workflow', 'get', id, '--verbose'], undefined, query.release); }
    catch (e) {
      if (here) return { here };
      if (closing) return { bound: pinned(closing), detail: { id, workflow_name: INTEGRATE, status: null }, query };
      throw forgottenRun(project, id).forgotten ? new Error(forgottenAnswer(project, id, opts.as ?? process.env.HB_ACTOR)) : e;
    }
    if (here && !launchFailureOf(detail)) return { here };
    const artifacts = runArtifactsOf(detail, id);
    const file = artifacts && path.join(artifacts, 'provenance.json');
    let provenance;
    try { if (!file) throw new Error('no artifacts folder'); provenance = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch {
      // An ended landing that never reached its update has its journal for the missing record; the check then refuses it for
      // good, or finishes it when its run completed.
      const j = !launchFailureOf(detail) && landingOf(project, id);
      const actor = opts.as ?? process.env.HB_ACTOR;
      let close = '';
      if (j && beforeIntent(j) && TERMINAL_RUN.includes(detail.status)) {
        // Where neither rule below settles it and the record cannot be restored, closing is the one way out (DH-3170).
        if (blocking(j)) close = `. Where they cannot be restored, close the landing, so that a new one of ${j.task} can start; ${j.integration} was not changed: hb run --check ${id} --close --as ${actor ?? '<you>'}`;
        const completed = detail.status === 'completed';
        try { const bound = pinned(j); if (bound.release.id === j.release) return completed ? { bound, detail, query } : { bound, here: true }; }
        catch (gone) { if (gone.retirable && !completed) return { gone, here: true }; /* else the refusal below stands */ }
      }
      // A run Archon still reports active may not have written it yet; only hb run --wait polls for it (untilStarted).
      // The starting error carries the run's detail and, only when Archon named an absolute transcript path, its file.
      // An ended run's error carries the detail too, so --check and --wait can record a launch failure (DH-1128).
      throw Object.assign(new Error(`run ${id} has no readable provenance; restore its recorded artifacts and retry${close}${j ? endPaused(id, detail.status, actor) : ''}`), ACTIVE.includes(detail.status) ? { starting: file, detail } : { detail });
    }
    const baseline = detail.checkout_baseline?.commit;
    if (!baseline || provenance.baseline !== baseline) throw new Error(`run ${id} has missing or mismatched baseline evidence; restore its recorded artifacts and retry`);
    // A hornbook-conflict run on a branch one release behind is bound to the integration head it merged (DH-1701).
    let bound;
    try { bound = hostRelease(project, { baseline, provenance, ...conflictAnchor(project, id, detail) }); }
    catch (e) {
      // An ended run whose release or baseline commit is gone is settled by retiring it (DH-1532, DH-2201). Only the text
      // changes: no detail is attached, so --check records nothing.
      if (e.retirable && TERMINAL_RUN.includes(detail.status)) e.message += `; run ${id} is ${detail.status}, so it can be settled without its release: hb run --retire ${id} --reason "<why>" --as <you>`;
      throw e;
    }
    return { bound, detail, provenance, query };
  }

  // The usage refusals of hb run --wait, read by the dispatcher too so that a call refused here never polls for a starting run.
  function waitRefusal(actor) {
    const bad = ['check', 'digest', 'reverify', 'subject', 'head', 'task', 'branch', 'no-worktree', 'reconcile', 'close'].filter((k) => opts[k] !== undefined);
    if (bad.length) return `--wait <run-id> does not go with ${bad.map((k) => `--${k}`).join(', ')}`;
    if (!actor) return '--wait <run-id> needs --as host:name: the actor its receipts are recorded as';
    return null;
  }

  // Every read of the supported recording path uses the run's verified engine and home, and each read rechecks the binding first.
  function boundReader(binding) {
    return { ...binding, read: (args, timeout = 120000) => {
      binding.verify();
      return JSON.parse(run(binding.bin, [...args, '--json'], { cwd: project, env: { ...archonEnv(), ARCHON_HOME: binding.home }, timeout, killSignal: 'SIGKILL' }).stdout);
    } };
  }

  // The parser of the host recorded for the release, so an older release is read the way its own builder wrote it. The
  // snapshot is verified before its code is loaded, so what parses is the code the release names.
  async function hostParser(snapshot, release) {
    try {
      const models = await import(pathToFileURL(path.join(snapshot, 'src/models.mjs')).href);
      // A copy kept by an older hb has the rules only in its builder, which brings nearly the whole copy with it.
      const rules = models.checkGateRules ? models : await import(pathToFileURL(path.join(snapshot, 'src/build.mjs')).href);
      return { checkGateRules: rules.checkGateRules, checkSessionRules: rules.checkSessionRules, parseNodes: models.parseNodes };
    } catch (e) {
      throw new Error(`host ${snapshot} cannot read the rendered workflows of release ${release} (${e.message}); restore the recorded host snapshot with hb host import`);
    }
  }

  async function verifiedHost(bound) {
    const snapshot = importHost(builderRoot, bound.builder);
    releaseFacts(bound.release, bound.dir, await hostParser(snapshot, bound.release.id));
    return snapshot;
  }

  async function selectedHost(runId) {
    if (!runId) return verifiedHost(hostRelease(project));
    return verifiedHost(hostForRun(runId).bound);
  }

  // The push guard of DH-1073 and the split-routing marker of DH-1076, both read as text: the host is not run to ask.
  function hasWorkflowPushGuard(snapshot) {
    return fs.readFileSync(path.join(snapshot, 'bin/hb.mjs'), 'utf8').split(/\r?\n/).includes(`const WORKFLOW_PUSH_GUARD = ${WORKFLOW_PUSH_GUARD};`)
      && !splitRoutingRefusal(path.join(snapshot, 'components/backlog/lib/remotes.mjs'), 'the retained host');
  }

  function hostForwardsProfile(snapshot) {
    return fs.readFileSync(path.join(snapshot, 'bin/hb.mjs'), 'utf8').split(/\r?\n/).includes(`const DELIVER_PROFILE = ${DELIVER_PROFILE};`);
  }

  // Only a private route needs the guard; a default-origin project hands off to its recorded host as before DH-1073.
  function requireSplitHost(snapshot, config = workflowConfig(project, routeGit)) {
    if (config.alias !== 'origin' && !hasWorkflowPushGuard(snapshot)) throw new Error('workflowRemote routing refused: the retained host lacks the workflow push guard or the split-routing marker; use a current release for operations on a private workflow route');
  }

  function requireWorkflowPushGuard(snapshot, config = workflowConfig(project, routeGit)) {
    guardWorkflowWrite(config);
    requireSplitHost(snapshot, config);
  }

  async function runHost(snapshot) {
    // DH-2616: older code would ignore the route a pump is bound to, so the pump's commands never reach it.
    if (process.env.HB_PUMP_ROUTE && !hasFixedRoute(path.join(snapshot, 'components/backlog/lib/remotes.mjs'))) {
      throw new Error(`workflowRemote routing refused: the hb version recorded for this command ${NO_FIXED_ROUTE}; run the command by hand`);
    }
    // The host reads the release state itself; this process forgets its reads before it waits (DH-2324).
    closeCommittedMemo();
    const env = { ...process.env, [REMINDED_BY]: String(process.pid) };
    const child = spawn(process.execPath, [path.join(snapshot, 'bin/hb.mjs'), ...process.argv.slice(2)], { stdio: 'inherit', env, ...startEnv(env), windowsHide: true });
    const handlers = new Map();
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])]) {
      const forward = () => { if (!child.killed) child.kill(signal); };
      handlers.set(signal, forward);
      process.on(signal, forward);
    }
    try {
      return await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => resolve(code ?? 128 + (os.constants.signals[signal] ?? 1)));
      });
    } finally { for (const [signal, handler] of handlers) process.off(signal, handler); }
  }

  async function runRetainedCheck(snapshot, detail) {
    const config = workflowConfig(project, routeGit);
    if (config.manifestError || (config.alias !== 'origin' && !hasWorkflowPushGuard(snapshot))) {
      let readOnly;
      if (detail) {
        const id = opts.check ?? opts.wait;
        const stored = storedRunVerdict(detail, id, opts);
        if (stored) return commands.run(stored);
        if (opts.check && ACTIVE.includes(detail.status) && !opts.close && !opts.reconcile && opts.digest === undefined) {
          return commands.run({ run: id, status: detail.status, workflow: detail.workflow_name, verdict: 'running', problems: [], recorded: null });
        }
        const workflow = currentWorkflow(detail.workflow_name);
        // The retained host still validates the proposal or checks that closing only changes its local journal.
        const localClose = opts.check && !opts.wait && opts.close && workflow === 'hornbook-integrate';
        const proposalRead = !opts.close && ['hornbook-adjudicate', 'hornbook-recheck'].includes(workflow);
        readOnly = detail.id === id && !opts.reconcile && opts.digest === undefined && (localClose || proposalRead);
      } else {
        // A protected recheck without confirmation only inspects its proposal.
        readOnly = opts.digest === undefined && !opts.reconcile && !opts.close;
      }
      // A private route needs the marked host even for a read: the host's own reads assume its routing (DH-1076).
      if (!readOnly || config.alias !== 'origin') requireWorkflowPushGuard(snapshot, config);
    }
    const before = costsFileState();
    process.exitCode = await runHost(snapshot);
    refreshProfileCosts(before);
  }

  // DH-3019: a kept copy without src/unsaved-files.mjs does not name every file a cut-off run would lose, so this hb does,
  // on stderr: for one run after that copy has answered, else for every cut-off run before that copy takes over.
  function tellCutOffLoss(snapshot, runId) {
    if (exists(path.join(snapshot, 'src/unsaved-files.mjs'))) return;
    let ids = [runId];
    if (!runId) try { ids = staleRuns(project, { env: archonEnv(activeRelease(project)) }).map((r) => r.id); } catch { return; } // the older copy names a missing Archon
    for (const id of ids) {
      const text = cutOffLoss(project, id, { before: !runId, checked: opts.check !== undefined });
      if (text) console.error(text);
    }
  }

  // The state of docs/costs.md (whether it exists, its inode and its digest), to see whether a retained host rewrote it.
  function costsFileState() {
    const file = path.join(project, 'docs/costs.md');
    try { return { ino: fs.statSync(file, { bigint: true }).ino, digest: createHash('sha256').update(fs.readFileSync(file)).digest('hex') }; }
    catch { return null; }
  }

  // A retained host knows only docs/costs.md. When its check rewrote that file, refresh the marked docs/costs-profiles.md
  // under the cost lock; a failure is one stderr line and never changes the check's exit code.
  function refreshProfileCosts(before) {
    try {
      const after = costsFileState();
      if (before?.digest === after?.digest && before?.ino === after?.ino) return;
      const c = updateCostRecord(project, undefined, undefined, undefined, undefined, undefined, { only: 'profiles' });
      if (c.error) console.error(`docs/costs-profiles.md was not refreshed: ${c.error}`);
    } catch (e) { console.error(`docs/costs-profiles.md was not refreshed: ${e.message.split('\n')[0]}`); }
  }

  // DH-1503: the milliseconds of an `hb run --check` by phase, printed as one stderr line under HB_CHECK_TIMING=1.
  let checkTiming = null;
  function timed(phase, fn) {
    const start = performance.now();
    try { return fn(); } finally { if (checkTiming) checkTiming[phase] += performance.now() - start; }
  }

  // DH-688: a run whose verdict was just recorded gives back its worktree, branch and baseline checkouts, unless something
  // unpushed or uncommitted is in them; one stderr line per item, and the exit code stays the check's.
  function retire(r) {
    if (r?.leftToSupervisor) return;
    if (!['passed', 'blocked'].includes(r?.verdict) || typeof r.run !== 'string') return;
    // The check leaves these to hb clean: a blocked task run (for hb run --resume or --adopt), a blocked groom, a groom
    // Archon failed only for refused proposals a later round repaired (passed, but still failed in Archon), and a run
    // whose proposal still waits (an unconfirmed adjudication or recheck, a tryout, a groom proposal that was not applied). hb clean
    // --yes can retire recorded failures but keeps a current claim's coordinator stop while recovery is outstanding.
    if ((r.verdict === 'blocked' && ['hornbook-task', 'hornbook-groom'].includes(currentWorkflow(r.workflow))) || r.outcome === 'refusal-repaired') return;
    if (r.proposal || r.recorded?.refused || currentWorkflow(r.workflow) === TRYOUT) return;
    try { for (const line of retireRun(project, r.run, r.workingPath)) console.error(`run ${r.run.slice(0, 8)}: ${line}`); }
    catch (e) { console.error(`run ${r.run.slice(0, 8)}: its worktree was not retired (${e.message.split('\n')[0]}); hb clean lists it`); }
  }

  // DH-897: what the record says beside its verdict, only when it has it: a groom Archon failed for a refused proposal that a later round repaired
  // is recorded passed, and these keys show Archon's own status and the refused rounds.
  const recordNotes = (r) => ({ ...(r.outcome && { outcome: r.outcome }), ...(r.archonStatus && { archonStatus: r.archonStatus }), ...(r.refusals && { refusals: r.refusals }), ...(r.quotaStops?.length && { quotaStops: r.quotaStops }) });
  // The newest provider usage-limit stop the run recorded (DH-1172), as one plain line beside the JSON `quotaStops`.
  const quotaNote = (r) => {
    if (r.quotaStops?.length) console.error(quotaLine(r.quotaStops.at(-1)));
    if (r.quotaPaused) console.error(quotaWays(r.run, r.workflow));
  };
  const taskRecordFailure = (r) => { if (r.taskRecord?.error) console.error(`task record: failed: ${r.taskRecord.error}`); };
  // An inspected adjudication a receipt already names (DH-1632): a set-aside receipt cannot be confirmed again by --digest.
  const adjudicatedLine = (a) => `already recorded in ${a.receipt}${a.counted ? '' : `; a later reject or reopen set it aside, so a new --digest is refused as stale: groom ${a.task} again with hb run hornbook-groom --task ${a.task} --as <coordinator>`}`;
  // Each declared deliverable hb could not keep, with its recovery (DH-1635); it never changes the exit code.
  const deliverablesNote = (r) => {
    if (r.deliverables?.status !== 'incomplete') return;
    for (const i of r.deliverables.items) if (i.recovery) console.error(`deliverables: incomplete: ${i.path}: ${i.status}; ${i.recovery}`);
  };
  const STORED_VERDICT = (run) => `recorded verdict shown as it stands; not reverified or re-recorded (the worktree was given back after the pass); this check may note a pending or changed build record on the task; verify it again with: hb run --check ${run} --reverify --as <you>`;
  // After a groom: the check that shows it again, and where its proposal and split drafts are (the final round's folder in the run's artifacts).
  function groomNext(r, actor) {
    if (currentWorkflow(r.workflow) !== 'hornbook-groom' || r.verdict !== 'passed' || !r.artifacts) return;
    const rounds = path.join(r.artifacts, 'rounds');
    const last = (exists(rounds) ? fs.readdirSync(rounds).filter((n) => /^[1-9]\d*$/.test(n) && exists(path.join(rounds, n, 'round.json'))).map(Number).sort((a, b) => a - b).at(-1) : null) ?? null;
    console.error(groomCheckLine(r, actor));
    console.error(`next: its proposal.md and split/ drafts are in ${last === null ? path.join(r.artifacts, 'rounds') : path.join(rounds, String(last))}`);
  }

  let recovery = null;

  // A handler loads the large parts only it uses before it does any work, so an hb update during a long command does not
  // mix two versions (DH-2789).
  const commands = {
    host() {
      if (args.length !== 1 || args[0] !== 'import') throw new Error('usage: hb host import [--path source] [--check run-id]');
      const { bound, gone } = opts.check ? hostForRun(opts.check) : { bound: hostRelease(project) };
      if (gone) throw gone;
      show({ host: importHost(path.resolve(opts.path ?? builderRoot), bound.builder) });
    },
    async metrics() {
      // Loaded before withLocalGit, which puts the environment back as soon as its action awaits.
      const { compareReport, formatChange, parseChange } = await import('../src/metrics-compare.mjs');
      const { formatView, parseView, viewReport } = await import('../src/metrics-cohorts.mjs');
      const { formatMetrics, iso, metricsReport, metricWindows, readMetricActivations, readMetricSources } = await import('../src/metrics.mjs');
      return withLocalGit(() => {
        if (args.length || Object.keys(opts).some(key => !['since', 'until', 'by', 'project', 'json', 'change', 'window-days', 'view', 'step', 'class', 'model', 'size'].includes(key))) throw new Error(`usage: ${HELP.metrics}`);
        const spec = parseView(opts);
        const named = opts.change !== undefined;
        if (!named && opts['window-days'] !== undefined) throw new Error('--window-days needs --change');
        if (named && (opts.since !== undefined || opts.until !== undefined)) throw new Error('--change cannot be combined with --since or --until');
        if (named && opts.by !== undefined && !['day', 'week', 'release'].includes(opts.by)) throw new Error('--by must be day, week or release');
        const change = named ? parseChange(opts.change, opts['window-days']) : null;
        const windows = named ? null : metricWindows(opts, invocationStarted);
        const projects = new Map();
        let me;
        const identity = () => me ??= thisHb({ writeCache: false });
        guardStagedGitContext();
        for (const dir of namedProjects.length ? namedProjects : ['.']) {
          let checkout;
          try {
            if (!dir) throw new Error();
            checkout = fs.realpathSync.native(dir);
            if (!fs.statSync(checkout).isDirectory()) throw new Error();
          } catch { throw new Error(`invalid project directory ${JSON.stringify(dir)}`); }
          if (projects.has(checkout)) continue;
          guardProject(checkout);
          if (noHarnessProject(checkout) && !exists(statePath(checkout, 'runs.jsonl'))) {
            throw new Error(`no Hornbook project or retained run journal in ${JSON.stringify(checkout)}`);
          }
          const activation = readMetricActivations(checkout);
          localOrientationGate(checkout, cmd, args, opts, process.argv.slice(2), false, { active: activation.active, identity });
          guardStagedWorkflow(checkout, cmd);
          projects.set(checkout, activation);
        }
        // Wait for piped output before the executable exits. hb.mjs handles stdout errors.
        const print = (result, format) => new Promise(resolve => {
          const text = opts.json ? JSON.stringify(result, null, 2) : format(result);
          process.stdout.write(text + '\n', resolve);
        });
        if (named) {
          const result = compareReport([...projects].map(([project, activation]) => ({ project, activation })), change, opts.by, invocationStarted);
          return print(result, formatChange);
        }
        // DH-1331: include older builds for completions in either report window; progress goes to stderr, never stdout.
        // DH-2885: a line every so many reads and at least every few seconds, which the Metrics page of hb ui reads too.
        const since = windows.previous[0];
        const teller = (every, what) => {
          let last = Date.now();
          return (read, total) => {
            if (!read || (read % every && Date.now() - last < 3000)) return;
            last = Date.now();
            console.error(`hb metrics: read ${read} of ${total} ${what}`);
          };
        };
        const ledgerProgress = teller(500, 'ledger changes'), runProgress = teller(100, 'runs');
        const progress = (read, total) => {
          if (!read) console.error(`hb metrics: reading ${total} runs finished since ${iso(since)}`);
          runProgress(read, total);
        };
        const sources = [...projects].map(([project, activation]) => ({ project, sources: readMetricSources(project, activation, { since, progress, ledgerProgress, until: spec ? undefined : windows.current[1] }) }));
        if (spec) {
          const result = viewReport(sources, windows, spec);
          return print(result, formatView);
        }
        const result = metricsReport(sources, windows, opts.by);
        return print(result, formatMetrics);
      }, true);
    },
    async profile() {
      const { formatProfile, formatSince, profileSince, profileTask } = await import('../src/profile.mjs');
      const { NS_PER_MS, readMetricActivations, readMetricSources, timestamp } = await import('../src/metrics.mjs');
      return withLocalGit(() => {
        if (Object.keys(opts).some((key) => !['since', 'project', 'json'].includes(key)) || namedProjects.length > 1
          || args.length !== (opts.since === undefined ? 1 : 0)) throw new Error(`usage: ${HELP.profile}`);
        const since = opts.since === undefined ? null : timestamp(opts.since);
        if (opts.since !== undefined && since === null) throw new Error('--since must be a UTC date or an ISO timestamp with a zone and up to nine fractional digits');
        guardStagedGitContext();
        guardProject(project);
        if (noHarnessProject(project) && !exists(statePath(project, 'runs.jsonl'))) throw new Error(`no Hornbook project or retained run journal in ${JSON.stringify(project)}`);
        const activation = readMetricActivations(project);
        localOrientationGate(project, cmd, args, opts, process.argv.slice(2), false, { active: activation.active, identity: () => thisHb({ writeCache: false }) });
        guardStagedWorkflow(project, cmd);
        const sources = readMetricSources(project, activation);
        const now = BigInt(invocationStarted) * NS_PER_MS;
        const result = since === null ? profileTask(sources, args[0], now) : profileSince(sources, since, now);
        if (opts.json) show(result);
        else console.log(since === null ? formatProfile(result) : formatSince(result));
      }, true);
    },
    async shape() {
      const { formatShape, shapeReport } = await import('../src/shape.mjs');
      return withLocalGit(() => {
        if (args.length || Object.keys(opts).some((key) => key !== 'project')) throw new Error(`usage: ${HELP.shape}`);
        // Progress goes to stderr, as hb metrics writes it: 30 days of run records can take minutes to read.
        const progress = (read, total) => { if (!read) console.error(`hb shape: reading ${total} runs of the last 30 days`); else if (read % 100 === 0) console.error(`hb shape: read ${read} of ${total} runs`); };
        console.log(formatShape(shapeReport(project, { now: invocationStarted, progress })));
      }, true);
    },
    runs: () => {
      if (args.length === 1 && args[0] === 'recent') {
        if (opts.limit !== undefined && !/^[1-9]\d*$/.test(opts.limit)) throw new Error(`--limit needs a positive whole number, not "${opts.limit}"`);
        const result = recentRuns(project, { limit: Number(opts.limit ?? 20) });
        if (opts.json) show(result); else console.log(recentText(result));
        return;
      }
      if (args.length !== 1 || args[0] !== 'report') throw new Error('usage: hb runs report [--days <n>] [--end <date>] [--json]');
      const result = report(project, { days: opts.days, end: opts.end, readReceipts: (first) => buildReceipts(project, first) });
      if (opts.json) show(result); else console.log(formatReport(result));
    },
    replay: async () => {
      if (args.length) throw new Error(`usage: ${HELP.replay}`);
      if (opts.limit !== undefined && !/^[1-9]\d*$/.test(opts.limit)) throw new Error(`--limit needs a positive whole number, not "${opts.limit}"`);
      const { replayRuns, replayText } = await import('../src/replay.mjs');
      const result = replayRuns(project, { limit: Number(opts.limit ?? 20), release: opts.release });
      if (opts.json) show(result); else console.log(replayText(result));
      if (!result.ok) process.exitCode = 1;
    },
    ablate: async () => {
      const { ablationItems, ablationListText, ablationPlanText, ablationReport, ablationText, writeVariants } = await import('../src/ablation.mjs');
      if (args.length !== 1 || !['list', 'plan', 'report'].includes(args[0])) throw new Error(`usage: ${HELP.ablate}`);
      if (args[0] === 'list') {
        const items = ablationItems(project);
        return opts.json ? show({ items }) : console.log(ablationListText(items));
      }
      if (args[0] === 'plan') {
        const r = writeVariants(project, opts.out);
        return opts.json ? show(r) : console.log(ablationPlanText(r));
      }
      const r = ablationReport({ full: opts.full, variants: opts.variants, arm: opts.arm });
      return opts.json ? show(r) : console.log(ablationText(r));
    },
    async init() {
      const { hasUnmanagedOriginPushTarget, initProject, localBareOriginFolders, modelsLine, newProjectLimitsLine } = await import('../src/edit.mjs');
      const { nextSteps, printNextSteps } = await import('../src/doctor.mjs');
      const { initNextSteps } = await import('../src/init-next-steps.mjs');
      const result = initProject(project, { localRemote: opts['local-remote'], as: opts.as });
      const { items, note } = nextSteps(project, { manifestOnly: true });
      // A validated private route gets its setup steps; the default route keeps the warning about a public origin.
      let route = null, routeWarning = null;
      try { const config = workflowConfig(project, routeGit); route = config.alias === 'origin' ? null : resolveWorkflowRoute(project, config, routeGit); }
      catch (e) { routeWarning = `warn: ${e.message}; fix the remote or workflowRemote before hb apply`; route = false; }
      const own = initNextSteps({ manifest: result.manifest, checks: result.checks, route, manifestFile: manifestName(project) });
      if (opts.json) show({ ...result, nextSteps: [...items, ...own], nextStepsNote: note });
      else console.log(`hb init: ${result.manifest === 'created' ? `wrote ${manifestName(project)}` : `${manifestName(project)} exists already and stays as it is`}`);
      if (routeWarning) toStderr(routeWarning);
      const printStep = (i) => toStderr(`next: ${i.step}`);
      if (route) {
        toStderr(`private workflow route: ${remoteRoles(route).map((r) => `${r.alias}: ${r.role}`).join('; ')}.`);
        own.filter((i) => i.id === 'init-route').forEach(printStep);
      } else if (route === null && !result.remote && hasUnmanagedOriginPushTarget(project)) {
        // A bare only this machine reaches cannot be public (DH-2253).
        const folders = localBareOriginFolders(project);
        toStderr(folders
          ? `origin is a bare repository on this machine: ${folders.join(', ')}. Hornbook keeps the hb/backlog ledger and hb/task/* branches there, as on any origin.`
          : 'warn: origin could be public. Hornbook uses origin for the hb/backlog ledger and hb/task/* branches. Check access to its push destinations before hb apply or ledger setup. To keep the tasks private, set up a second, private remote before hb apply: see hb guide getting-started#a-private-workflow-remote.');
      }
      if (typeof result.checksNote === 'string') toStderr(result.checksNote);
      if (result.lfsNote) toStderr(result.lfsNote);
      toStderr(platformLine(result.platforms));
      if (result.models) toStderr(modelsLine(result.models, manifestName(project)));
      if (result.manifest === 'created') {
        toStderr(newProjectLimitsLine(project));
      }
      if (opts.json) printNextSteps(items, note, toStderr);
      else {
        if (note) toStderr(note);
        for (const i of items) toStderr(`${i.actor === 'person' ? 'you' : 'next'}: ${i.step}`);
      }
      // Last, so a clipped screen still shows them.
      own.filter((i) => i.id !== 'init-route').forEach(printStep);
    },
    extract() {
      const into = opts.into !== undefined;
      if (into ? args.length : args.length !== 1 || opts.component || opts.key || opts.policy) throw Object.assign(new Error(`usage: ${HELP.extract}`), { exitCode: 2 });
      const r = into
        ? extractIntoRoute(project, opts.into, { components: opts.component, keys: opts.key, policy: opts.policy }, process.cwd())
        : extractRoute(project, args[0], process.cwd());
      if (r.causes) { for (const cause of r.causes) toStderr(`hb: ${cause}`); process.exitCode = 1; return; }
      console.log(r.text);
    },
    async apply() {
      const { applyNext, applyProject, printApply } = await import('../src/apply.mjs');
      const { printNextSteps } = await import('../src/doctor.mjs');
      refuseShared(project, 'apply', retryArgs());
      const result = await applyProject(project, { force: opts.force, actor: opts.as, ignoreUnreadableRuns: unreadOk });
      const write = opts.json ? toStderr : (line) => console.log(line);
      if (opts.json) { show(result); printNextSteps(result.nextSteps, result.nextStepsNote, toStderr); } else printApply(result);
      if (!result.noop) afterActivation(write);
      for (const line of applyNext(result)) write(line);
      // DH-2403: the release is active and its setup printed above; a failed backlog init still fails the command.
      if (result.backlog?.error) { toStderr(`hb: ${result.backlog.error}`); process.exitCode = 1; }
    },
    async build() {
      refuseShared(project, 'build', retryArgs());
      const b = opts['dry-run'] ? await dryRunBuild(project) : await buildRelease(project, { bump: opts.bump });
      if (b.modelSetIgnored) console.error(`modelSet ${b.modelSetIgnored} ignored: ${MODELS_FILE} takes precedence`);
      if (opts['dry-run']) return show({ dryRun: true, release: b.id, startupRules: b.startupRules, setup: b.setup.lines, ...(b.setup.refused.length && { refused: b.setup.refused }) });
      if (b.guideDiffers) console.error(`hb: ${b.id} is already built and keeps its guide; its guide documents differ. Bump the version (hb build --bump patch) to ship them.`);
      show({ release: b.id, dir: b.dir, unchanged: b.unchanged, modelSource: b.modelSource, sessionFallbacks: b.sessionFallbacks, startupRules: b.startupRules, lockDiff: b.diff });
    },
    async upgrade() {
      const { formatUpgrade, upgrade, upgradeExitCode } = await import('../src/upgrade.mjs');
      refuseShared(project, 'upgrade', retryArgs());
      const given = (fingerprint) => ({ fingerprint, reason: opts.reason });
      const acceptReplay = opts['accept-replay'] !== undefined ? given(opts['accept-replay']) : null;
      const accept = opts.accept !== undefined || (opts.reason !== undefined && !acceptReplay) ? given(opts.accept) : null;
      const r = await upgrade(project, { only: args, bump: opts.bump ?? 'minor', activateNow: !opts['no-activate'], locked: opts.locked, ignoreUnreadableRuns: unreadOk, actor: opts.as ?? process.env.HB_ACTOR, acceptReplay, accept });
      const print = opts.json ? toStderr : (line) => console.log(line);
      const failed = upgradeExitCode(r);
      // What the release changed comes first, so the result ends the output with the next step; it is printed in any case.
      try { if (!failed && r.activated) afterActivation(print); } finally {
        if (opts.json) show(r);
        else console.log(formatUpgrade(r));
      }
      if (failed) process.exitCode = 1;
      // A release whose Archon version was never probed re-checks the Archon findings once. The upgrade's result and
      // --no-activate say whether it got that far; a probe error never changes the upgrade's outcome, and under --json
      // its lines go to stderr so stdout stays valid JSON.
      const results = await probeAfterUpgrade(project, { noProbe: opts['no-probe'], noActivate: opts['no-activate'], result: r, print });
      for (const result of results) printRecord(result, print);
    },
    async release() {
      const { formatRelease, release: releaseProject } = await import('../src/release.mjs');
      refuseShared(project, 'release', retryArgs());
      // The shared parser accepts these for other commands; ignored here, --no-activate would still release and push.
      if (args.length) throw new Error('hb release takes no arguments; nothing written');
      for (const key of ['no-activate', 'locked', 'no-probe', 'force', 'to', 'accept', 'accept-replay', 'reason']) if (opts[key] !== undefined) throw new Error(`--${key} does not apply to hb release; nothing written`);
      const steps = await releaseProject(project, { actor: opts.as, bump: opts.bump ?? 'patch', push: !opts['no-push'], acceptReleaseCommands: opts['accept-release-commands'] === true });
      const failed = steps.some((s) => s.status === 'failed');
      if (opts.json) show({ ok: !failed, steps }); else console.log(formatRelease(steps));
      if (failed) process.exitCode = 1;
    },
    async update() {
      const { updateReport } = await import('../src/upgrade.mjs');
      show(await updateReport(project, { only: args }));
    },
    diff() {
      if (args.length !== 2) throw new Error('diff requires two release directories');
      // Each argument is a release directory path, else a bare release id under the project's releases folder.
      const dirs = args.map((arg) => {
        const dir = path.resolve(arg);
        if (exists(path.join(dir, 'release.json'))) return dir;
        const id = path.basename(arg) === arg && arg !== '.' && arg !== '..' ? releasePath(project, arg) : null;
        if (id && exists(path.join(id, 'release.json'))) return id;
        const releases = stateRel(project, 'releases');
        throw new Error(`${arg} is neither a release id nor a release directory: hb diff takes a release id from ${releases} or a release directory path, for example hb diff ${releases}/<old> ${releases}/<new>; read the current hb guide and available history`);
      });
      const result = diffReleases(dirs[0], dirs[1], readActive(project).history ?? []);
      if (opts.json) show(result);
      else printDiff(result);
    },
    async validate() {
      const r = opts.domain ? await validateDomain(args[0]) : await validateRelease(path.resolve(args[0]));
      show(r);
      if (!r.ok) process.exitCode = 1;
    },
    // Each activation says, on stderr after its JSON, what the release changed for agents.
    install: () => { show(install(project, path.resolve(args[0]), { activateNow: !opts['no-activate'], force: opts.force, ignoreUnreadableRuns: unreadOk })); if (!opts['no-activate']) afterActivation(toStderr); },
    activate: async () => { show(activate(project, args[0], { force: opts.force, ignoreUnreadableRuns: unreadOk })); await saveAfterSwitch(); afterActivation(toStderr); },
    rollback: async () => { show(rollback(project, { to: opts.to, force: opts.force, ignoreUnreadableRuns: unreadOk })); toStderr(`Rollback changes active state and release-owned files, including ${Object.keys(STATE_GIT_FILES).map((f) => stateRel(project, f)).join(' and ')}; the manifest and the lock remain as they were. Inspect git status and git diff, including your edits, before deciding what to keep.`); await saveAfterSwitch(); afterActivation(toStderr); },
    async uninstall() {
      if (opts.yes && !opts.all) throw new Error('--yes goes with --all: hb uninstall --all lists what it would remove, hb uninstall --all --yes removes it; nothing was changed');
      if (opts.all) {
        const { apply: applyAll, format: formatAll, plan: planAll } = await import('../src/uninstall-all.mjs');
        const p = planAll(project);
        console.log(formatAll(p));
        if (!opts.yes) return;
        if (applyAll(project, p, { print: (s) => console.log(s) }).failed) process.exitCode = 1;
        return;
      }
      const res = uninstall(project, { removeRecords: opts['remove-records'] });
      show(res);
      if (res.records.kept.length) toStderr(`Kept in ${stateRel(project)}: ${res.records.kept.join(', ')}. hb uninstall --remove-records removes them (hb uninstall --help says more).`);
    },
    async doctor() {
      // Read only: the lines to append to AGENTS.md, and nothing else, so they can be redirected into the file.
      if (opts.pointer) return console.log(POINTER_LINES.join('\n'));
      const { checkForceTaken, doctor, printDoctor } = await import('../src/doctor.mjs');
      let recovery;
      try {
        const recovered = await recoverRelease(project);
        if (recovered) recovery = recovered === 'history' ? "active release put back from the project's Git history" : 'active release rebuilt successfully';
      }
      // A changed file is no failed rebuild: the report names it with its step (src/release-damage.mjs).
      catch (err) { if (!err.altered) recovery = `active release rebuild failed: ${err.message}`; }
      // DH-2355: the pump lock's holder, so the priority warning names only the pump that holds the lock, as hb brief does.
      const r = doctor(project, { records: true, external: { pumpHolder: await probePump(project) } });
      if (recovery) r.warnings.push(recovery);
      await checkForceTaken(project, r);
      const unsaved = noteWarnings(project, r, { json: opts.json });
      if (opts.json) show(r);
      else if (opts.all) printDoctor(r);
      else for (const line of (await import('../src/doctor-short.mjs')).shortDoctorLines(r)) console.log(line);
      if (unsaved) console.log(`warnings record not saved: ${unsaved}`);
      if (r.drift.length) process.exitCode = 1;
    },
    // Read only: the trust steps a person takes in each named project folder, and the Claude config folder they apply to.
    // It prints them and performs none: no prompt, no setting, no process.
    async trust() {
      const { trustReport } = await import('../src/trust.mjs');
      const { text, refused } = trustReport(args);
      if (text) console.log(text);
      for (const { folder, reason } of refused) console.error(`hb: ${folder} ${reason}`);
      if (refused.length) process.exitCode = 1;
    },
    // Re-check the findings about the outside services. Free probes unless --paid or --only; one history line per
    // attempt; a changed finding exits 0 and names how to file it, an error or refusal exits 1.
    async probe() {
      if (opts.list) {
        if (opts.json) return show(registry());
        for (const probe of registry().probes) console.log(`${probe.id} ${probe.service} ${probe.paid ? 'paid' : 'free'} ${probe.findings.join(',')} ${probe.expected}`);
        return;
      }
      const probes = selectProbes({ only: opts.only, paid: opts.paid });
      if (!probes.length) {
        console.error(`hb: no paid probe among --only ${opts.only}; run: hb probe --list`);
        process.exitCode = 1;
        return;
      }
      const ctx = createContext(project, { print: opts.json ? toStderr : (line) => console.log(line) });
      const results = await runProbes(probes, ctx);
      for (const result of results) printRecord(result, ctx.print);
      if (opts.json) show(results.map((r) => ({ ...r.record, checks: r.checks })));
      process.exitCode = probeExit(results);
    },
    async outdated() {
      const { formatOutdated, hornbookSource, outdatedReport } = await import('../src/outdated.mjs');
      const result = await outdatedReport(project, { hornbook: hornbookSource() });
      if (opts.json) show(result);
      else console.log(formatOutdated(result));
    },
    deliverables() {
      const [sub, ...rest] = args;
      if (sub === 'protect' && rest.length === 1 && opts.task) {
        const actor = opts.as ?? process.env.HB_ACTOR;
        if (!actor) throw new Error('hb deliverables protect needs --as host:name');
        const r = protectReference(project, rest[0], { task: opts.task, actor, show: taskScript(project, ['show', opts.task, '--json']) });
        if (opts.json) show(r);
        else console.log(`${r.added ? 'protected' : 'already protected'}: ${r.item.file} (sha256 ${r.item.sha256}) for ${opts.task}`);
      } else if (sub === 'list' && !rest.length) {
        const items = listDeliverables(project, { task: opts.task });
        if (opts.json) show(items);
        else for (const i of items) console.log([i.kind, i.path ?? '-', i.sha256 ?? '-', i.task, ...(i.kind === 'output' ? [i.run, i.status] : [])].join(' '));
      } else throw new Error(`usage: ${HELP.deliverables}`);
    },
    // The artifact store (DH-1648); file, dest, list and --folder paths are read from the folder hb runs in.
    async store() {
      const [sub, ...rest] = args;
      if (sub === 'put' && rest.length === 1) console.log(`sha256:${storePut(project, rest[0])}`);
      else if (sub === 'get' && rest.length === 2) storeGet(project, rest[0], rest[1]);
      else if (sub === 'verify') {
        const results = storeVerify(project, rest);
        for (const r of results) {
          if (r.ok) console.log(`ok ${r.hash}`);
          else console.error(`hb: damaged ${r.hash}: its content hashes to ${r.actual}`);
        }
        if (results.some((r) => !r.ok)) process.exitCode = 1;
      } else if (sub === 'prune' && !rest.length) storePrune(project, { yes: !!opts.yes, print: (line) => console.log(line) });
      else if (sub === 'sources' && rest.length === 1) {
        const { resultSources } = await import('../src/result-sources.mjs');
        const report = resultSources(project, rest[0], opts.folder);
        console.log(report.lines.join('\n'));
        if (!report.ok) process.exitCode = 1;
      } else throw new Error(`usage: ${HELP.store}`);
    },
    async bench() {
      const { bench } = await import('../src/bench.mjs');
      const result = bench(project, {
        dataset: opts.dataset, datasetFile: opts['dataset-file'], instances: opts.instances, sample: opts.sample,
        resume: opts.resume, batch: opts.batch, seed: opts.seed,
        work: opts.work, model: opts.model, effort: opts.effort, hb: opts.hb, print: toStderr,
      });
      console.log(result.report);
    },
    async 'bench-replay'() {
      const { replaySetText, selectReplaySet } = await import('../src/bench-replay-select.mjs');
      const { gradeAttempt, gradeText, validateSet, validateText } = await import('../src/bench-replay-grade.mjs');
      const { replayRun, replayRunText } = await import('../src/bench-replay-run.mjs');
      const { replayPlan, replayPlanText } = await import('../src/bench-replay-plan.mjs');
      const { replayReport } = await import('../src/bench-replay-report.mjs');
      if (args.length !== 1 || !['select', 'validate', 'grade', 'run', 'report'].includes(args[0]) || (opts.plan && args[0] !== 'run')) throw new Error(`usage: ${HELP['bench-replay']}`);
      if (args[0] === 'report') {
        const { text, ...r } = replayReport({ work: opts.work });
        return opts.json ? show(r) : console.log(`${text}\nWrote ${r.report} and ${r.scorecard}`);
      }
      if (args[0] === 'run' && opts.plan) {
        const p = replayPlan(project, { set: opts.set, arms: opts.arms, model: opts.model, effort: opts.effort, crossClass: opts['cross-class'] });
        return opts.json ? show(p) : console.log(replayPlanText(p));
      }
      if (args[0] === 'run') {
        const r = replayRun(project, {
          set: opts.set, work: opts.work, arms: opts.arms, model: opts.model, effort: opts.effort, crossClass: opts['cross-class'], batch: opts.batch, resume: opts.resume, approved: opts.approved, print: toStderr,
        });
        return opts.json ? show(r) : console.log(replayRunText(r));
      }
      if (args[0] === 'validate') {
        const r = validateSet(project, { set: opts.set, task: opts.task });
        return opts.json ? show(r) : console.log(validateText(r));
      }
      if (args[0] === 'grade') {
        const r = gradeAttempt(project, { set: opts.set, task: opts.task, worktree: opts.worktree });
        return opts.json ? show(r) : console.log(gradeText(r));
      }
      const { out, ...set } = selectReplaySet(project, { classes: opts.classes, limit: opts.limit, seed: opts.seed, source: opts.source, out: opts.out });
      if (opts.json) show(set); else console.log(replaySetText({ ...set, out }));
    },
    // The status panel. Read only, except the DeepSeek balance snapshot the report itself replaces after a good read.
    async report() {
      if (opts['per-task'] && !opts.flow) throw new Error(`usage: ${HELP.report}`);
      const now = isoTime('--now', opts.now) ?? new Date().toISOString();
      const since = isoTime('--since', opts.since) ?? new Date(Date.parse(now) - 86400000).toISOString();
      if (!exists(statePath(project, 'bin/task.mjs'))) {
        let release;
        try { release = readActive(project)?.release; } catch { /* An unreadable record names no current release. */ }
        if (!release) throw new Error('no backlog and no active harness in this project');
      }
      if (opts['per-task']) {
        // guardStagedGitContext, guardProject and guardStagedWorkflow already ran above for report, as hb profile runs them.
        const f = flowPerTask(readLedgerHistory(project), since, now);
        return opts.json ? show(f) : console.log(formatFlowPerTask(f));
      }
      if (opts.flow) { const f = flowOf(project, { since }); return opts.json ? show(f) : console.log(flowText(f)); }
      const data = await buildReport(project, { since, now });
      if (opts.json) show(data);
      else process.stdout.write(renderReport(data));
    },
    async clean() {
      if (opts.records) {
        if (opts.yes && process.env.HB_READONLY) throw new Error('hb clean --records --yes cannot run inside a workflow run (HB_READONLY is set)');
        const { archiveRecords, formatRecords, publicRuns, recordsPlan } = await import('../src/records-archive.mjs');
        const o = { olderThan: Number(opts['older-than']) };
        const r = opts.yes ? archiveRecords(project, o) : recordsPlan(project, o);
        if (opts.json) show(publicRuns(r)); else console.log(formatRecords(r));
        if (r.failed?.length) process.exitCode = 1;
        return;
      }
      // Phase lines go to stderr; per-item remove lines only under --json, as plain --yes prints each item on stdout.
      const progress = (s, item) => { if (!item || opts.json) process.stderr.write(`${s}\n`); };
      const options = { archive: opts.archive, completedWorktreesOnly: opts['completed-worktrees-only'], progress };
      const r = opts.yes ? cleanRemove(project, { ...options, print: opts.json ? undefined : (s) => console.log(s) })
        : { ...cleanPlan(project, options), removed: [], failed: [] };
      if (opts['save-preview']) (await import('../src/clean-preview.mjs')).savePreview(project, r.estimates);
      if (opts.json) show(r);
      else if (!opts.yes) console.log(formatClean(r));
      if (r.failed.length) process.exitCode = 1;
    },
    async tools() {
      await recoverRelease(project);
      if (opts['validation-only']) {
        const tools = await installTools(project, { validationOnly: true });
        return show({ mode: 'validation-only', providers: 'skipped', tools });
      }
      // --ref: the tool versions a ref's lock pins, for a pin upgrade that waits for its download (DH-1901); activates nothing.
      show(opts.ref === undefined ? await installTools(project) : await installRefTools(project, opts.ref, { release: activeRelease(project) }));
    },
    async sync() {
      const { adoptBacklog, syncNext } = await import('../src/apply.mjs');
      await recoverRelease(project);
      const tools = await installTools(project);
      const backlog = adoptBacklog(project);
      show({ tools, ...syncLocal(project), backlog });
      for (const line of syncNext(backlog)) toStderr(line);
    },
    // What the active release changed for agents against the release before it (or --since).
    changes() {
      const c = releaseChanges(project, { since: opts.since });
      if (opts.json) show(c); else console.log(changesText(c));
    },
    // The local queue of harness suggestions; a person publishes an item. Read only.
    suggestions() {
      const rows = readQueue();
      if (opts.json) return show({ suggestions: rows });
      console.log(rows.length ? rows.map((q) => `${q.public ? 'public' : `private (${(q.blocked ?? []).join(', ')})`}  ${q.kind}  ${q.change}\n  evidence: ${q.evidence}\n  run ${q.run}, step ${q.step}, project ${q.project}`).join('\n\n')
        : 'no queued suggestions');
    },
    // Every project this hb has run in, its active release and whether the hb it last used is this one.
    // Outside events: only the GitHub reader so far; it files through hb task intake and starts no run.
    async intake() {
      if (args[0] !== 'github' || args.length !== 1) throw Object.assign(new Error(`usage: ${HELP.intake}`), { exitCode: 2 });
      const { intakeGithub } = await import('../src/intake.mjs');
      const r = intakeGithub(project, { label: opts.label, actor: opts.as ?? process.env.HB_ACTOR });
      if (opts.json) return show(r);
      for (const f of r.filed) console.log(`filed ${f.task} from ${f.source}`);
      for (const d of r.duplicates) console.log(`duplicate of ${d.task}: ${d.source}`);
      for (const i of r.invalid) console.log(`invalid event ${i.index}: ${i.reason}`);
      console.log(`read ${r.read} issues; ${r.left} left for the next call`);
    },
    // A retrospective's proposals (DH-1460): listed, one filed as an idea task, or one decided without a task (DH-3017); nothing
    // is published.
    retro() {
      if (args.length !== 1) throw Object.assign(new Error(`usage: ${HELP.retro}`), { exitCode: 2 });
      const actor = opts.as ?? process.env.HB_ACTOR;
      if (opts.file !== undefined && opts.decide !== undefined) throw new Error('retro: give --file or --decide, not both');
      if (opts.decide === undefined && ['covered-by', 'not-wanted', 'reason'].some((k) => opts[k] !== undefined)) throw new Error('retro: --covered-by, --not-wanted and --reason go with --decide <n>');
      if (opts.decide !== undefined) {
        const d = retroDecide(project, args[0], opts.decide, { coveredBy: opts['covered-by'], notWanted: opts['not-wanted'], reason: opts.reason, actor });
        return opts.json ? show(d) : console.log(`decided proposal ${d.proposal} (${d.kind}): ${decisionText(d)}`);
      }
      if (opts.file === undefined) {
        const list = retroList(project, args[0]);
        return opts.json ? show(list) : console.log(retroText(list));
      }
      const r = retroFile(project, args[0], opts.file, { actor });
      if (opts.json) return show(r);
      console.log(`filed proposal ${r.proposal} (${r.kind}) as ${r.task}${r.labels.length ? `, labelled ${r.labels.join(', ')}` : ''}: ${r.title}`);
      if (r.kind === 'bug') toStderr(`next: offer ${r.task} to a person in chat; file the GitHub issue only on their approval and record the link and their words in ${r.task}`);
    },
    // The optimisation log's due entries measured and settled, and a new drop's action filed (DH-1742).
    async optimise() {
      const { optimiseReview, reviewText } = await import('../src/optimise-review.mjs');
      if (args.length !== 1 || args[0] !== 'review') throw Object.assign(new Error(`usage: ${HELP.optimise}`), { exitCode: 2 });
      // The pump's own review (DH-3017): the entries it leaves out, and each one found not measured told on stderr at once.
      const skip = process.env[REVIEW_SKIP];
      const pumped = skip === undefined ? {} : { skip: skip.split(','), found: (id) => fs.writeSync(2, `${NOT_MEASURED_LINE}${id}\n`) };
      const r = optimiseReview(project, { actor: opts.as ?? process.env.HB_ACTOR, ...pumped });
      if (opts.json) show(r); else console.log(reviewText(r));
    },
    // The judge's agreement trial (DH-1975): judge runs on accepted tasks of known outcome; never a gate, no ledger write.
    async judge() {
      const { calibrate, calibrateText } = await import('../src/judge.mjs');
      if (args.length !== 1 || args[0] !== 'calibrate') throw Object.assign(new Error(`usage: ${HELP.judge}`), { exitCode: 2 });
      const r = await calibrate(project, { count: opts.count, profile: opts.profile, sameModel: Boolean(opts['same-model']), actor: opts.as ?? process.env.HB_ACTOR }, { print: toStderr });
      if (opts.json) show(r); else console.log(calibrateText(r));
    },
    // The acceptance packet's test commands for a delivered task (DH-2212); takes no lock, writes nothing, runs no test.
    acceptance() {
      if (args.length !== 1) throw Object.assign(new Error(`usage: ${HELP.acceptance}`), { exitCode: 2 });
      const out = acceptanceOutput(acceptanceLookup(project, args[0]), { json: !!opts.json });
      process.stdout.write(out.stdout);
      process.stderr.write(out.stderr);
      if (out.code) process.exitCode = out.code;
    },
    projects() {
      const rows = projectsList();
      if (opts.json) show({ projects: rows }); else console.log(projectsText(rows));
    },
    async component() {
      const { addComponent, setComponent } = await import('../src/edit.mjs');
      const { componentNext, componentOf } = await import('../src/component-next.mjs');
      const [sub, id, ...rest] = args;
      const before = sub === 'remove' ? componentOf(project, id) : null;
      if (sub === 'add') addComponent(project, id, rest[0], { git: opts.git, local: opts.local, path: opts.path });
      else if (sub === 'remove') setComponent(project, id, null);
      else if (sub === 'enable') setComponent(project, id, { enabled: true });
      else if (sub === 'disable') setComponent(project, id, { enabled: false });
      else if (sub === 'set') setComponent(project, id, { [rest[0]]: JSON.parse(rest[1]) });
      else throw new Error(USAGE);
      // Setting `enabled` is switching on or off in other words.
      const action = sub === 'set' && rest[0] === 'enabled' ? (JSON.parse(rest[1]) ? 'enable' : 'disable') : sub;
      console.log(componentNext(action, id, before ?? componentOf(project, id), manifestName(project)).join('\n'));
    },
    async recover() {
      if (args.length === 1 && args[0] === 'run-journal' && Object.keys(opts).every(k =>
        ['project', 'as', 'expect-journal', 'confirm-reconciled', 'confirm-inactive-everywhere', 'json'].includes(k))) {
        const { recoverRunJournal } = await import('../src/run-journal-recovery.mjs');
        return show(recoverRunJournal(project, opts));
      }
      if (args.length !== 1 || args[0] !== 'delivery-lock' || Object.keys(opts).some(k => !['project', 'as', 'expect-lock', 'confirm-inactive-everywhere', 'json'].includes(k)))
        throw new Error(`usage: ${HELP.recover}`);
      const { recoverDeliveryLock } = await import('../src/delivery-lock-recovery.mjs');
      const result = recoverDeliveryLock(project, opts.as, opts['expect-lock'], opts['confirm-inactive-everywhere']);
      show(result);
      if (result.eligible === false) throw new Error(`${result.lock} is ineligible. ${result.reason}. ${result.checks}`);
    },
    async deliver() {
      if (!opts.batch && args.length !== 1) throw new Error('usage: hb deliver <task> --as host:name');
      // DH-1715: stdout holds only the result document; any line written on the way (an in-process integration's node
      // lines included) goes to stderr until the delivery returns.
      const onStderr = async (fn) => {
        const write = process.stdout.write;
        process.stdout.write = process.stderr.write.bind(process.stderr);
        try { return await fn(); } finally { process.stdout.write = write; }
      };
      await onStderr(() => recoverRelease(project));
      const drift = verifyScripts(project);
      if (drift.length) throw new Error(`the task script differs from the active release: ${drift.join(', ')}`);
      const actor = opts.as ?? process.env.HB_ACTOR;
      const options = { admission: opts.admission, overrideQuota: opts['override-quota'], profile: opts.profile };
      const result = await onStderr(() => (opts.batch ? deliverBatch(project, args, actor, options) : deliver(project, args[0], actor, { ...options, digest: opts.digest })));
      await showDelivery(result);
    },
    // A batch of reviewed tasks: merged in order, checked once, landed together (src/lane.mjs).
    async lane(host = null) {
      const [sub, ...tasks] = args;
      if ((opts.detach && sub !== 'check') || !LANE_WORDS.includes(sub) || (!['prep', 'split'].includes(sub) && tasks.length) || (opts['give-up'] !== undefined && sub !== 'drop') || (opts['bootstrap-merge-suffix'] !== undefined && sub !== 'prep') || (opts['by-pump'] !== undefined && sub !== 'prep') || (opts['before-yes'] !== undefined && !(sub === 'drop' || (sub === 'prep' && opts['by-pump'])))) throw Object.assign(new Error(`usage: ${HELP.lane}`), { exitCode: 2 });
      // A recheck changes no lane state, so it needs no release recovery: it only starts hb run hornbook-recheck.
      if (!['status', 'recheck'].includes(sub)) {
        await (host ? host.recoverRelease : recoverRelease)(project);
        const drift = (host ? host.verifyScripts : verifyScripts)(project);
        if (drift.length) throw new Error(`the task script differs from the active release: ${drift.join(', ')}`);
      }
      if (host) await host.revalidate();
      const r = opts.detach ? await (await import('../src/lane-check-detach.mjs')).startLaneCheck(project)
        : sub === 'recheck' ? await laneRecheck(project, { actor: opts.as ?? process.env.HB_ACTOR, profile: opts.profile }) : sub === 'prep' ? lanePrep(project, tasks, { bootstrapSuffix: opts['bootstrap-merge-suffix'] ?? null, byPump: opts['by-pump'] === true, beforeYes: opts['before-yes'] === true }) : sub === 'check' ? laneCheck(project) : sub === 'status' ? laneStatus(project) : sub === 'drop' ? laneDrop(project, { beforeYes: opts['before-yes'] === true, giveUp: opts['give-up'] ?? null, actor: opts.as ?? process.env.HB_ACTOR })
        : sub === 'split' ? laneSplit(project, tasks) : sub === 'refresh' ? laneRefresh(project) : (host ? host.laneLand : laneLand)(project, { actor: opts.as ?? process.env.HB_ACTOR });
      // The JSON keeps the lines, so hb pump --land can show what a lane command said.
      if (opts.json) show(r); else for (const line of r.lines) console.log(line);
      if (r.ok === false) process.exitCode = 1;
    },
    // The pull request that carries accepted tasks from their integration branch to another branch; prints, opens nothing.
    promote() {
      if (!args.length || !opts.to) throw Object.assign(new Error(`usage: ${HELP.promote}`), { exitCode: 2 });
      const r = promote(project, { tasks: args, to: opts.to });
      if (!r.ok) throw new Error(`cannot promote ${args.join(' ')} to ${opts.to}; nothing to run:\n${r.causes.map((c) => `  ${c}`).join('\n')}`);
      for (const line of r.lines) console.log(line);
    },
    // Whether a release has soaked; reads only, and exits 1 while a condition is not met.
    soak() {
      if (args.length > 1) throw Object.assign(new Error(`usage: ${HELP.soak}`), { exitCode: 2 });
      const workFault = (opts['work-fault'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const r = soak(project, { release: args[0], workFault });
      for (const line of soakLines(r)) console.log(line);
      if (!r.ok) process.exitCode = 1;
    },
    // The commands and notes that publish a soaked version; prints, tags and publishes nothing.
    cut() {
      if (args.length !== 1) throw Object.assign(new Error(`usage: ${HELP.cut}`), { exitCode: 2 });
      const workFault = (opts['work-fault'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const r = cut(project, { commit: args[0], release: opts.release, since: opts.since, workFault, urgent: opts.urgent });
      if (!r.ok) throw new Error(`cannot cut ${args[0]}; nothing to run:\n${r.causes.map((c) => `  ${c}`).join('\n')}`);
      for (const line of r.lines) console.log(line);
    },
    // Keeps the places full between a coordinator's decisions; it starts runs through hb run and decides nothing itself.
    async startup() {
      const { startup } = await import('../src/startup.mjs');
      return withLocalGit(() => startup(project, args, opts), true);
    },
    async pump() {
      if (args.length) throw new Error(`usage: ${HELP.pump}`);
      const count = (flag, least) => {
        if (opts[flag] === undefined) return undefined;
        if (!/^\d+$/.test(opts[flag]) || Number(opts[flag]) < least) throw new Error(`--${flag} needs a whole number${least ? ` of at least ${least}` : ''}, not "${opts[flag]}"`);
        return Number(opts[flag]);
      };
      const limits = { builds: count('builds', 0), grooms: count('grooms', 0), total: count('total', 1), cycles: count('cycles', 1), once: opts.once };
      if (limits.total !== undefined && opts.land) throw new Error("--total cannot go with --land: a lane's rechecks start runs the pump does not count");
      // DH-2144: --economy reads agentPool here at start; the running pump re-executes when its caps change (DH-2254).
      if (opts.economy) {
        let pool;
        try { pool = JSON.parse(fs.readFileSync(manifestPath(project), 'utf8')).agentPool; } catch { /* no readable setting */ }
        limits.economy = economyOptions(opts, pool);
      }
      for (const flag of ['cycles', 'once']) if (opts.continuous && opts[flag] !== undefined) throw new Error(`--continuous cannot go with --${flag}: a continuous pump has no cycle limit`);
      // DH-1725: --lane sets the landing batch size for this pump, over pump.lane in hornbook.json.
      const lane = opts.lane === undefined ? undefined : /^\d+$/.test(opts.lane) ? Number(opts.lane) : NaN;
      if (lane !== undefined && opts.land !== true) throw new Error('--lane goes only with --land: it sets how many tasks one landing batch takes');
      if (lane !== undefined && !laneSizeOk(lane)) throw new Error(`--lane needs a whole number from 1 to ${LANE_MAX}, not "${opts.lane}"`);
      const actor = opts.as ?? process.env.HB_ACTOR;
      const { admitPump } = await import('../src/pump-route.mjs');
      const route = admitPump(project, opts, actor, () => { const dir = hostPath(hostRelease(project).builder); return exists(dir) ? dir : builderRoot; });
      await recoverRelease(project);
      const drift = verifyScripts(project);
      if (drift.length) throw new Error(`the task script differs from the active release: ${drift.join(', ')}`);
      // DH-2268: every check above and the CLI's gates have run here; the same pump starts detached from this chat.
      if (opts.detach) {
        const { startPump } = await import('../src/pump-detach.mjs');
        const r = await startPump(project, opts, { session: opts.continuous ? agentSession() : null });
        (r.code ? console.error : console.log)(r.line);
        process.exitCode = r.code;
        return;
      }
      if (opts.continuous) {
        // The chain's first pump carries its own agent session; a successor carries the one it was given (DH-1606).
        const own = opts['carry-session'] === undefined && agentSession();
        const carried = opts['carry-session'] !== undefined ? parseSession(opts['carry-session']) : own?.pid || own?.pseudo ? own : null;
        await continuousPump(project, actor, { builds: limits.builds, grooms: limits.grooms, total: limits.total, economy: limits.economy, profile: opts.profile, land: opts.land === true, lane,
          startup: opts.startup, carried, expectRelease: opts['expect-release'], expectHb: opts['expect-hb'] });
      }
      else if ((await limitedPump(project, actor, { ...limits, profile: opts.profile, land: opts.land === true, lane,
        expectRelease: opts['expect-release'], expectHb: opts['expect-hb'], ...(route && { route }) }))?.routeStopped) process.exitCode = 1;
    },
    async run(readOnlyResult) {
      const actor = opts.as ?? process.env.HB_ACTOR;
      const given = (k) => opts[k] !== undefined;
      if (opts['override-quota'] && (!args.length || given('handoff') || given('release-custody'))) throw new Error('--override-quota applies only to a fresh run or its --preflight');
      // --profile selects the provider profile of a fresh run or its preflight; a continuation keeps the account it was
      // admitted on, and no other mode selects one (DH-1170).
      if (opts.profile !== undefined && ['cancel', 'retire', 'park', 'answer', 'wait', 'check', 'recover-launch', 'clear-route-hold', 'resume', 'adopt', 'digest', 'reconcile', 'close', 'reverify'].some(given)) {
        throw new Error('--profile selects the provider profile of a fresh run or its --preflight; it goes with no --check, --wait, --resume, --adopt, --cancel, --retire, --park, --answer or --recover-launch');
      }
      // Continue a quota-stopped run on the next allowed same-class profile (DH-1173). It is a fresh launch, so the ordinary actor,
      // route and spend checks apply; --release-custody instead gives a held run back to its own recovery.
      if (given('handoff')) {
        if (args.length || ['detach', 'check', 'wait', 'digest', 'subject', 'head', 'task', 'branch', 'no-worktree', 'reconcile', 'reverify', 'close', 'recover-launch', 'preflight', 'resume', 'adopt', 'retire', 'park', 'cancel', 'answer', 'profile', 'require-step-boundary', 'message-file'].some(given)) {
          throw new Error('--handoff takes only a run id, --as host:name and optionally --release-custody');
        }
        if (!/^[a-z]+:\S+$/.test(actor ?? '')) throw new Error('--handoff needs --as host:name');
        if (opts['release-custody']) return show(releaseCustody(project, opts.handoff, actor));
        await recoverRelease(project);
        const out = await handoffRun(project, opts.handoff, { actor });
        if (opts.json) return show(out);
        console.log(`${out.state}: ${out.reason}${out.successor ? ` (run ${out.successor})` : ''}`);
        if (out.state === 'held') process.exitCode = 1;
        return;
      }
      if (opts['release-custody']) throw new Error('--release-custody goes with --handoff <run-id>');
      // Clearing a stored hold writes only the project state folder, so it needs neither an active release nor Archon.
      if (given('clear-route-hold')) {
        if (args.length || ['detach', 'check', 'wait', 'digest', 'subject', 'head', 'task', 'branch', 'no-worktree', 'reconcile', 'reverify', 'close', 'recover-launch', 'preflight', 'resume', 'adopt', 'retire', 'park', 'reason', 'cancel', 'require-step-boundary'].some(given)) {
          throw new Error('--clear-route-hold takes only a provider route and --as host:name');
        }
        if (!actor) throw new Error('--clear-route-hold <route> needs --as host:name: the actor clearing the hold');
        const route = String(opts['clear-route-hold']);
        if (!/^[^/\s]+\/\S+$/.test(route)) throw new Error(`--clear-route-hold needs a provider route such as claude/claude-sonnet-5-5, not ${JSON.stringify(route)}`);
        console.log(clearHold(project, route) ? `cleared ${route}` : `nothing was held on ${route} in the stored holds; a paused run, or a run that failed on a limit in the last five minutes, can still hold it`);
        return;
      }
      const requireStepBoundary = opts['require-step-boundary'];
      if (requireStepBoundary && ['cancel', 'retire', 'resume', 'adopt', 'check', 'wait', 'recover-launch', 'message-file'].some(given)) {
        throw new Error('--require-step-boundary applies only to fresh protected code rechecks and their preflight');
      }
      if (opts.cancel !== undefined) {
        if (args.length || ['detach', 'check', 'wait', 'digest', 'subject', 'head', 'task', 'branch', 'no-worktree', 'reconcile', 'reverify', 'close', 'recover-launch', 'preflight', 'resume', 'adopt', 'retire', 'reason'].some(given)) throw new Error('--cancel takes only a run id');
        return show(await cancelDetached(project, opts.cancel, { actor }));
      }
      if (opts.reason !== undefined && opts.retire === undefined && opts.park === undefined) throw new Error('--reason goes with --retire <run-id> or --park <run-id>');
      // A park writes one line to the state folder; it reads Archon's run list and the task's roles and changes neither.
      if (opts.park !== undefined) {
        if (args.length || ['detach', 'check', 'wait', 'digest', 'subject', 'head', 'task', 'branch', 'no-worktree', 'reconcile', 'reverify', 'close', 'recover-launch', 'preflight', 'resume', 'adopt', 'cancel', 'retire', 'answer', 'require-step-boundary', 'message-file'].some(given)) throw new Error('--park takes only a run id, --reason and --as');
        if (!actor) throw new Error('--park <run-id> needs --as host:name: the coordinator parking the run');
        await recoverRelease(project);
        const line = recordPark(project, { runId: opts.park, actor, reason: opts.reason, runs: listRuns(project), coordinators: (r) => parkers(project, r) });
        return console.log(`hb: run ${line.run} parked by ${line.by} at ${line.at}: ${line.reason}`);
      }
      if (opts.retire !== undefined) {
        if (args.length || ['detach', 'check', 'wait', 'digest', 'subject', 'head', 'task', 'branch', 'no-worktree', 'reconcile', 'reverify', 'close', 'recover-launch', 'preflight', 'resume', 'adopt', 'cancel'].some(given)) throw new Error('--retire takes only a run id, --as and --reason');
        if (!actor) throw new Error('--retire <run-id> needs --as host:name: the actor deciding the retirement');
        await recoverRelease(project);
        const line = retireSettledRun(project, { runId: opts.retire, actor, reason: opts.reason, runs: listRuns(project) });
        return console.log(`hb: run ${line.run} retired by ${line.by} at ${line.retiredAt}: ${line.reason}`);
      }
      if (opts.answer !== undefined) {
        if (args.length || ['detach', 'check', 'wait', 'digest', 'subject', 'head', 'task', 'branch', 'no-worktree', 'reconcile', 'reverify', 'close', 'recover-launch', 'preflight', 'resume', 'adopt', 'retire', 'reason', 'message-file'].some(given)) {
          throw new Error('--answer takes only a run id and --as');
        }
        if (!actor) throw new Error('--answer <run-id> needs --as host:name: the actor recording the answer');
        await recoverRelease(project);
        return show(await answerRun(project, opts.answer, actor));
      }
      if (opts.resume !== undefined && opts.adopt !== undefined) throw new Error('--resume and --adopt are different recoveries; give one');
      const resumeMode = opts.resume !== undefined ? 'resume' : opts.adopt !== undefined ? 'adopt' : null;
      if (resumeMode) {
        const runId = opts[resumeMode];
        if (args.length || ['detach', 'check', 'wait', 'digest', 'subject', 'task', 'branch', 'no-worktree', 'reconcile', 'reverify', 'close', 'recover-launch', 'preflight', resumeMode === 'resume' ? 'adopt' : 'resume'].some(given)) {
          throw new Error(`--${resumeMode} takes only a run id and --as, not a workflow or another run flag`);
        }
        if (!actor) throw new Error(`--${resumeMode} <run-id> needs --as host:name: the active claimant whose run is continued`);
        // The active release validates the recovery; prepareRecovery refuses when it is not the release the run started on.
        await recoverRelease(project);
        const result = await recoverRun(project, { mode: resumeMode, runId, actor });
        if (result.error) { console.error(`hb: ${result.error}`); process.exitCode = 1; return; }
        const { supervisorPid, ...started } = result.started;
        return show(started);
      }
      // Refusals come before any work: a run is started, checked or waited for, never two of these at once.
      if (opts.detach && ['check', 'wait', 'digest', 'preflight'].some(given)) throw new Error('--detach starts a new run; it goes with neither --check, --wait, --digest nor --preflight');
      if (opts.preflight && ['check', 'wait', 'digest'].some(given)) throw new Error('--preflight reports before a run starts; it goes with none of --check, --wait or --digest');
      if (opts.wait !== undefined) {
        const refusal = waitRefusal(actor);
        if (refusal) throw new Error(refusal);
      }
      if (opts.digest !== undefined && !opts.check) throw new Error('--digest goes with --check <run-id>');
      if (opts['set-aside'] && opts.digest === undefined) throw new Error('--set-aside goes with --check <run-id> --digest <sha256>: it is part of confirming a tryout');
      if (opts.reconcile && !opts.check) throw new Error('--reconcile goes with --check <run-id>');
      if (opts.close && !opts.check) throw new Error('--close goes with --check <run-id>');
      if (opts.reverify && !opts.check) throw new Error('--reverify goes with --check <run-id>');
      if (opts.subject !== undefined && opts.check) throw new Error('--subject goes with a new run; --check takes the subject from the run');
      if (opts.head !== undefined && opts.check) throw new Error('--head goes with a new run; --check takes the captured head from the run');
      if (opts['recover-launch'] !== undefined) {
        if (args.length || ['detach', 'check', 'wait', 'digest', 'subject', 'head', 'task', 'branch', 'no-worktree', 'reconcile', 'reverify', 'close', 'preflight'].some(given)) throw new Error('--recover-launch takes only a launch id and --as');
        return show(recoverLaunch(project, opts['recover-launch'], actor, (limit) => allRunsJson(project, ['workflow', 'runs', '--limit', String(limit)])));
      }
      // A groom named by a plain word launches as its --task groom, the rest of the message its notes (DH-2251).
      const target = groomRunTarget(args[0], opts.task, fileMessage ?? args.slice(1).join(' '));
      if (opts.preflight) {
        const { agentAuth } = await import('../src/doctor.mjs');
        // Read only: the release's rendered workflows and shipped estimate, the injected sign-in probe and the same
        // launch checks a real run makes. No Archon process, run record or model call is started here. A release folder
        // missing from this checkout (a worktree holds tracked files only) is rebuilt locally, as a run would rebuild it.
        if (!args.length) throw Object.assign(new Error('usage: hb run <workflow> --preflight [--task ID --as host:name]'), { exitCode: 2 });
        await recoverRelease(project);
        const report = preflightReport(project, args[0], {
          task: target.task, actor, subject: opts.subject, head: opts.head, branch: opts.branch, message: target.message, noWorktree: opts['no-worktree'], claimed: opts.claimed, env: process.env, auth: agentAuth, requireStepBoundary, overrideQuota: opts['override-quota'], profile: opts.profile,
        });
        // Compare the checkout separately, ahead of the task source and any multi-line refusal.
        const at = report.lines.findIndex((l) => /^(?:groom source|build source|unmet): /.test(l));
        const insert = (line) => report.lines.splice(at < 0 ? report.lines.length : at, 0, line);
        try {
          const { behind, line } = integrationRelease(project, integrationBranch(project), readActive(project).release, invocationGate?.identity ?? thisHb(), runRoute(project));
          if (line) insert(line);
          if (behind) report.ok = false;
        } catch (err) { insert(`unmet: integration release: ${err.message}`); report.ok = false; }
        if (opts.json) console.log(JSON.stringify(report));
        else for (const line of report.lines) console.log(line);
        if (!report.ok) process.exitCode = 1;
        return;
      }
      if (!readOnlyResult && !protectedLaunchOf(project, opts.check ?? opts.wait)) await recoverRelease(project);
      if (opts.wait === undefined && !opts.check) {
        const revalidate = async () => {
          const active = readActive(project);
          if (invocationGate?.active && invocationGate.active !== JSON.stringify(active))
            throw deferredLaunch('active release changed during launch selection; retry after activation is committed');
          const host = await selectedHost();
          if (fs.realpathSync(builderRoot) !== fs.realpathSync(host)) throw new Error('active host changed; retry on the verified release');
          const me = invocationGate?.identity ?? thisHb();
          const gate = releaseGate({ project, active, cmd, args, opts, me, as: actor, origin: () => hbOrigin(project) });
          if (gate.refuse) throw new Error(gate.lines.join('\n'));
          // On a private workflow route the integration branch is the route's, not origin's (DH-2420).
          const { behind } = integrationRelease(project, integrationBranch(project), active.release, me, runRoute(project));
          if (behind) throw new Error(behind);
        };
        const d = await launchDetached(project, args[0], target.message, { revalidate, branch: opts.branch, noWorktree: opts['no-worktree'], task: target.task, actor, subject: opts.subject, head: opts.head, claimed: opts.claimed, requireStepBoundary, overrideQuota: opts['override-quota'], profile: opts.profile });
        if (d.error) {
          console.error(`hb: ${d.deferred ? 'launch deferred: ' : ''}${d.error}`);
          // Not "hb: ": the pump reads the last "hb: " line as the deferral reason. Manual-inspection stops (; preserve ) get no hint (DH-1346).
          if (d.deferred && d.error.startsWith('delivery lock held by process ') && !d.error.includes('; preserve ')) console.error('next: the project delivery lock is held only while a launch is admitted or named (up to five minutes) or a landing is named, never while a build or groom runs; retry this launch shortly');
          process.exitCode = 1; return;
        }
        if (d.noWork) return opts.json ? show(d.noWork) : console.log(d.noWork.message);
        const { supervisorPid, ...started } = d.started;
        return show(started);
      }
      if (opts.check) checkTiming = { record: 0, verify: 0, receipt: 0, filing: 0, costRecord: 0, taskSizes: 0, retire: 0 };
      const recordStart = performance.now();
      // --wait waits for the workflow to finish: no read after it may come from before it (DH-2324).
      if (opts.wait !== undefined) closeCommittedMemo();
      const r = readOnlyResult ?? (opts.wait !== undefined ? (recovery ? await checkRun(project, opts.wait, actor, { recovery }) : await waitRun(project, opts.wait, actor))
        : await checkRun(project, opts.check, actor, { digest: opts.digest, setAside: opts['set-aside'], reconcile: opts.reconcile, close: opts.close, reverify: opts.reverify, recovery, timing: checkTiming }));
      if (checkTiming) checkTiming.record = performance.now() - recordStart;
      if (r.operatorStop) return showOperatorStop(r);
      const confirmed = confirmedTryout(project, r);
      if (confirmed) r.adjudicated = confirmed;
      // DH-1820: the page is built from every known home's list, as an ordinary check builds it, never from the run's own
      // home alone; the bound reader's verify still stops the write when the run's recorded evidence changed.
      const recoveryCosts = recovery && r.tokens ? timed('costRecord', () => updateCostRecord(project, undefined, undefined, recovery.verify, undefined, undefined, { timing: checkTiming })) : null;
      const costLine = (c) => {
        if (c?.updated !== undefined) console.error(`cost record updated: ${c.updated} runs`);
        else if (c?.error) console.error(`cost record not updated: ${c.error}`);
      };
      if (opts.check && opts.json && opts.close) return show({ ...r, actionable: { blockers: [], next_action: null, references: r.run ? [{ kind: 'run', value: r.run }] : [] } });
      if (opts.check && opts.json) {
        const reference = { kind: 'run', value: r.artifacts && exists(path.join(r.artifacts, 'run-record.json')) ? `${r.run}:run-record.json` : r.run };
        const references = r.run ? [reference] : [];
        const tryout = tryoutLines(r);
        if ((r.proposal || tryout) && r.artifacts && exists(path.join(r.artifacts, 'proposal.json'))) references.push({ kind: 'run', value: `${r.run}:proposal.json` });
        const delivery = r.recorded?.delivery;
        const blockers = (r.problems ?? []).map((message) => ({ message, references }));
        if (['failed', 'blocked'].includes(r.verdict) && !blockers.length) blockers.push({ message: `Run status is ${r.status}; no problem details recorded`, references });
        if (r.ownerGone) blockers.push({ message: r.message, references });
        if (r.verdict === 'paused') blockers.push({ message: r.decisionWait ? `Paused for a coordinator decision${r.decisionWait.items?.length ? `: ${r.decisionWait.items.join('; ')}` : ''}` : 'Run is paused', references });
        if (r.recorded?.refused) blockers.push({ message: `Recording refused (run ${r.run}, verdict ${r.verdict}): ${r.recorded.refused}`, references });
        if (delivery?.outcome === 'refused') blockers.push({ message: `Delivery refused: ${delivery.reason}`, references });
        const check = `hb run --check ${r.run} --as <you>`;
        const next_action = r.ownerGone ? goneNext(r.run, r.workflow, actor ?? '<you>')
          : r.verdict === 'running' ? `Check again later: ${check}`
          : r.verdict === 'paused' && r.decisionWait ? `Answer the paused decision once every item is recorded: hb run --answer ${r.run} --as ${actor ?? '<you>'}`
          : r.quotaPaused ? quotaWays(r.run, r.workflow)
          : r.verdict === 'paused' ? `Resolve the pause in the run, then check again: ${check}`
            : r.recorded?.refused ? `Fix the recording refusal and retry: ${check}`
            : delivery?.outcome === 'refused' ? `Inspect the delivery refusal and retry: ${check}`
              : r.proposal && r.adjudicated ? `Nothing to confirm: ${adjudicatedLine(r.adjudicated)}`
              : r.proposal ? `Inspect the proposal and confirm it: ${check} --digest ${r.proposal.digest}`
                : r.verdict === 'passed' ? null : `Inspect the run evidence, then check again: ${check}`;
        const summary = { run: r.run, status: r.status, verdict: r.verdict, ...recordNotes(r), problems: r.problems, failedChecks: r.failedChecks, baselineFailures: r.baselineFailures, gates: r.gates,
          ...(r.decisionWait && { decisionWait: r.decisionWait }),
          ...(r.claudeConfig && { claudeConfig: r.claudeConfig }),
          ...(r.stepBoundary && { stepBoundary: true, release: r.release }),
          ...(r.tokens && { tokens: { total: r.tokens.total, run: r.tokens.run } }),
          ...(r.spend !== undefined && { spend: r.spend && { usd: r.spend.usd, tokens: r.spend.tokens } }),
          stopped: r.stopped, recorded: r.recorded, retrospective: r.retrospective ? { line: r.retrospective.line, findings: r.retrospective.findings, filed: r.retrospective.filed, alreadyOpen: r.retrospective.alreadyOpen, upstream: r.retrospective.upstream } : null,
          suggestions: r.suggestions ?? null,
          taskRecord: r.taskRecord ?? null,
          deliverables: r.deliverables ?? null,
          ...(r.proposal && { proposal: { text: r.proposal.bytes.toString('utf8'), digest: r.proposal.digest, ...(r.proposal.by && { by: r.proposal.by }) } }),
          ...(r.adjudicated && { adjudicated: r.adjudicated }),
          ...(tryout && { tryout }),
          actionable: { blockers, next_action, references } };
        show(summary);
        taskRecordFailure(r);
        deliverablesNote(r);
        quotaNote(r);
        if (stopNotice(r)) console.error(stopNotice(r));
        // The step caps the run's release was built with (DH-1051); a release built before derived caps prints no line.
        const caps = capsLine(r.workflow, r.limits?.stepCaps);
        if (caps) console.error(caps);
        // A recovery check updates the page even when it shows a stored verdict, so it says how that went.
        if (r.readOnly) { costLine(recoveryCosts); return console.error(STORED_VERDICT(r.run)); }
        if (r.verdict !== 'running' && r.tokens && !r.stepBoundary) {
          console.error(stepTable(r.tokens));
          if (r.retrospective?.line) console.error(r.retrospective.line);
          const c = recoveryCosts ?? timed('costRecord', () => updateCostRecord(project, undefined, undefined, undefined, undefined, undefined, { timing: checkTiming }));
          costLine(c);
        }
        timed('retire', () => retire(r));
        if (r.ownerGone) { console.error(`hb: ${r.message}`); process.exitCode = 1; }
        if (r.recorded?.refused || delivery?.outcome === 'refused' || !['passed', 'paused', 'running'].includes(r.verdict)) process.exitCode = r.exitCode ?? 1;
        return;
      }
      if (opts.close) return show(r);
      if (r.status === 'no-work') return opts.json ? show(r) : console.log(r.message);
      // A run stopped by a signal was cancelled in Archon, or is left running by a wait; its receipts are not recorded.
      if (r.verdict === 'cancelled' || r.verdict === 'interrupted') { console.error(r.message); process.exitCode = r.exitCode; return; }
      if (r.verdict === 'stale') { console.error(r.message); process.exitCode = 1; return; }
      if (r.verdict === 'running') {
        show({ run: r.run, status: r.status, verdict: 'running', ...(r.claudeConfig && { claudeConfig: r.claudeConfig }), ...(r.ownerGone && { ownerGone: true }), recorded: null });
        if (r.ownerGone) { console.error(`hb: ${r.message}`); process.exitCode = 1; return; }
        console.error(`hb: run ${r.run} is ${r.status}; nothing is recorded yet; check it again later with: hb run --check ${r.run} --as <you>`);
        return;
      }
      const summary = {
        run: r.run, status: r.status, verdict: r.verdict, ...recordNotes(r), problems: r.problems, failedChecks: r.failedChecks, baselineFailures: r.baselineFailures, gates: r.gates, tokens: { total: r.tokens.total, run: r.tokens.run },
        ...(r.claudeConfig && { claudeConfig: r.claudeConfig }),
        spend: r.spend && { usd: r.spend.usd, tokens: r.spend.tokens }, stopped: r.stopped, recorded: r.recorded,
        // What the run's retrospective found and filed; it never changes the exit code.
        retrospective: r.retrospective ? { line: r.retrospective.line, findings: r.retrospective.findings, filed: r.retrospective.filed, alreadyOpen: r.retrospective.alreadyOpen, upstream: r.retrospective.upstream } : null,
        // What the run's steps suggested; its failure never changes the exit code either.
        suggestions: r.suggestions ?? null,
        // The build's record noted on the run's task; a failed note never changes the exit code either.
        taskRecord: r.taskRecord ?? null,
        // The run's declared deliverables kept in the project; one that could not be kept never changes the exit code.
        deliverables: r.deliverables ?? null,
      };
      if (r.spend?.unmetered.length) console.error(`unmetered steps: ${r.spend.unmetered.join(', ')}`);
      quotaNote(r);
      const suggestionsTo = (print) => {
        // The sentinel is in the summary only; printing it would put a line after every run's JSON.
        if (r.suggestions?.line && r.suggestions.line !== 'no suggestions') print(`suggestions: ${r.suggestions.line}`);
        else if (r.suggestions?.error) console.error(`suggestions: failed: ${r.suggestions.error}`);
      };
      // The step table and the cost-record outcome go to stderr after the summary; neither changes the exit code.
      const costs = () => {
        if (r.stepBoundary) return;
        // The step caps the run's release was built with (DH-1051); a release built before derived caps prints no line.
        const caps = capsLine(r.workflow, r.limits?.stepCaps);
        if (caps) console.error(caps);
        console.error(stepTable(r.tokens));
        if (r.retrospective?.line) console.error(r.retrospective.line);
        const c = recoveryCosts ?? timed('costRecord', () => updateCostRecord(project, undefined, undefined, undefined, undefined, undefined, { timing: checkTiming }));
        costLine(c);
      };
      if (r.proposal) {
        // stdout carries exactly the proposal bytes that were hashed; everything else goes to stderr.
        console.error(JSON.stringify(summary, null, 2));
        process.stdout.write(r.proposal.bytes);
        console.error(`proposal ${r.proposal.file}\nsha256 ${r.proposal.digest}\n${r.adjudicated ? adjudicatedLine(r.adjudicated) : `nothing recorded; to confirm: hb run --check ${r.run} --as <coordinator> --digest ${r.proposal.digest}`}`);
        if (r.proposal.by) console.error(proposalRouteLine(r.proposal.by));
        suggestionsTo((line) => console.error(line));
        costs();
        return;
      }
      show(summary);
      for (const line of tryoutLines(r) ?? []) console.log(line);
      taskRecordFailure(r);
      deliverablesNote(r);
      if (stopNotice(r)) console.error(stopNotice(r));
      if (r.readOnly) { costLine(recoveryCosts); console.error(STORED_VERDICT(r.run)); return groomNext(r, actor); }
      suggestionsTo(opts.json ? console.error : console.log);
      if (r.recorded?.unchanged) console.error(`already recorded: run ${r.run} was recorded before; this call added nothing`);
      costs();
      timed('retire', () => retire(r));
      const delivery = r.recorded?.delivery;
      if (r.recorded?.refused) {
        console.error(`run ${r.run} recording refused (verdict ${r.verdict}): ${r.recorded.refused}\nfix the cause and retry: hb run --check ${r.run} --as <you>`);
        process.exitCode = 1;
      }
      if (delivery?.outcome === 'refused') {
        console.error(`task branch not delivered: ${delivery.reason}`);
        process.exitCode = 1;
      }
      for (const w of r.ledgerWrites ?? []) console.log(`ledger written during the run: ${w}`);
      if (r.verdict === 'paused' && r.decisionWait) {
        // The check also records the paused run's artifacts, so the coordinator can record each answer here and continue.
        const task = String(r.provenance?.task ?? '').match(/^(?:Backlog task )?([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1];
        console.log(`paused for a coordinator decision${r.decisionWait.items?.length ? `: ${r.decisionWait.items.join('; ')}` : ''}; record each answer with hb task interpret ${task ?? '<ID>'} --run ${r.run} --question '<item>' --as <po> (then --criterion N --answer '<decision>' --widen-scope no, or --done '<what was done>'), then continue with: hb run --answer ${r.run} --as ${actor ?? '<you>'}`);
      }
      // A pause on a usage limit has its next step from quotaNote already (DH-2860).
      else if (r.verdict === 'paused') { if (!r.quotaPaused) console.log(`paused: open the run in hb ui, then run hb run --check ${r.run} --as <you>`); }
      else if (r.verdict !== 'passed') process.exitCode = 1;
      // The recorded task's next step for this actor, as every write words it; on stderr, so stdout keeps the run's JSON.
      groomNext(r, actor);
      if (stopNext(r, actor)) console.error(stopNext(r, actor));
      if (r.recorded?.task && actor) {
        if (r.verdict === 'passed' && currentWorkflow(r.workflow) === 'hornbook-task') {
          try {
            const read = (command) => taskScript(project, [command, r.recorded.task, '--no-fetch', '--json']);
            const hint = tryoutHint(project, { status: read('status'), show: read('show'), journal: () => journalLines(project), ref: (branch) => runRoute(project).ref(branch), actor });
            if (hint) console.error(hint);
          } catch { /* advice only */ }
        }
        try { for (const s of taskScript(project, ['next-step', r.recorded.task, '--no-fetch', '--as', actor, '--json']).steps) for (const l of s.lines) console.error(`next: ${l}`); } catch { /* advice only */ }
      }
    },
    // Prints the agent guide the active release carries: the release's copy, not the builder's. With a page it prints that page of
    // this hb's own user guide, rebuilds nothing, and says so when another hb built the release and the gate did not say it.
    async guide() {
      if (!args.length && noHarnessProject(project)) {
        console.log([
          'Start in a Git project with your work saved. Check who can read the remote before sharing tasks.',
          '1. Run hb init to propose checks, or hb init --local-remote if there is no remote.',
          '2. Review the checks, model costs and integration branch in hornbook.json.',
          '3. Run hb apply --as <host>:<name>, then hb doctor.',
          'Full setup instructions: hb guide getting-started. After setup, read the project rules with hb guide.',
        ].join('\n'));
        return;
      }
      if (args.length) {
        const page = readGuidePage(args[0]);
        const v = invocationGate?.told ? null : versionsOf(project, invocationGate?.identity);
        if (v?.differs) console.error(`hb: this page describes the hb you called, ${v.hb}; this project's release ${v.release} ${readActive(project).builder ? `was built by hb ${v.built}` : 'does not record which hb built it'}, so the page can differ from what the project has`);
        process.stdout.write(page);
        return;
      }
      await recoverRelease(project);
      const id = readActive(project).release;
      if (!id) throw new Error('no active release in this project; run hb apply first. Setup instructions: hb guide getting-started');
      const found = readRelease(project, id);
      if (found.missing) throw new Error(`release ${id} is not installed in ${project}; run hb apply`);
      // A damaged folder is repaired by moving it aside and rebuilding it: install never replaces a stored release with the same id.
      if (found.mismatch) throw new Error(`release ${id} fails its content hash: a file in ${releasePath(project, id)} no longer matches the hash it was built with. Move that folder out of ${stateRel(project, 'releases')} (keep it for review), then run hb sync: it rebuilds the release for the current commit from the manifest and the lock, and checks it against the active release.`);
      process.stdout.write(readGuide(found.dir));
    },
    async ui() {
      const { openUi } = await import('../src/ui.mjs');
      // DH-1599: the restart facts let the page's Restart dashboard button replace this process with the same hb program.
      const restart = { execve: process.execve, execPath: process.execPath, execArgv: process.execArgv, entry: process.argv[1] };
      process.exitCode = await openUi(namedProjects, { remotes: opts.remote, port: opts.port === undefined ? 3090 : Number(opts.port), legacyConsole: Boolean(opts['legacy-console']), restart, startWaitMs: 1000, hostLoad: readHostLoad, pump: readPump });
    },
    // Read only: the state a new session needs. Every part either answers or says why it could not.
    async brief() {
      const now = isoTime('--now', opts.now) ?? new Date().toISOString();
      const harness = !noHarnessProject(project);
      // DH-1386: Archon's run list is read from now on, beside the ui read and the task script inside brief().
      const archon = harness ? prefetchedArchon(project) : undefined;
      // DH-2158: the open GitHub issues, read beside the whole brief and awaited after it (none under --no-fetch).
      const issues = harness ? readIssues(project, { fetch: !opts['no-fetch'] }) : null;
      const ui = harness ? await uiState(project) : undefined;
      // DH-1597: the pump monitor's line, read like ui; it reuses the brief's Archon client for the runs.
      const monitor = harness ? await briefMonitor(project, { archon }) : undefined;
      const result = brief(project, { fetch: !opts['no-fetch'], now, as: opts.as ?? (process.env.HB_ACTOR || null), ui, monitor, archon, issues });
      if (result.issues) result.issues = await result.issues;
      if (!result.issues) delete result.issues;
      if (opts.json) show(result);
      else {
        console.log(briefText(result, now));
        if (harness) for (const line of [...noteLines(project), ...projectNoteLines(project, { as: opts.as })]) console.log(line);
      }
    },
    // The coordinator's one local note (DH-2614), its read mark and the notes before it (DH-2914), and with a project or a
    // note's id the notes between two projects (DH-3175).
    note() {
      const [sub, ...rest] = args;
      const values = { save: [1], send: [2], connect: [1], answer: [2], read: [0, 1], clear: [0, 1], list: [0] };
      if (!Object.hasOwn(values, sub ?? '') || !values[sub].includes(rest.length) || (opts.all && (sub !== 'clear' || rest.length)) || Object.keys(opts).some((k) => !['project', 'as', 'all'].includes(k))) throw new Error(`usage: ${HELP.note}`);
      if (sub === 'list') return console.log([...noteList(project), ...projectNoteList(project, { as: opts.as })].join('\n'));
      const by = { as: opts.as, all: opts.all, roles: (id) => taskScript(project, ['start', '--as', id, '--json', '--no-fetch']).roles };
      const between = { send: sendNote, connect: connectProject, answer: answerNote, read: readProjectNote, clear: clearProject }[sub];
      if (between && rest.length) return console.log(between(project, ...rest, by));
      if (sub === 'save') {
        const reset = saveNote(project, rest[0], by);
        console.log(`coordinator note saved on this computer; hb start and hb brief show it in every worktree of this repository${reset ? '; the earlier notes could not be used and are no longer listed' : ''}`);
      } else if (sub === 'read') {
        const read = markNoteRead(project, by);
        console.log(!read ? 'there is no coordinator note to mark as read' : read.already ? `coordinator note already read by ${read.actor} at ${read.at}` : 'coordinator note marked as read; hb note list shows it again');
      } else {
        const { removed, unsure } = clearNote(project, by);
        console.log(!removed ? 'there is no coordinator note to clear' : opts.all ? 'coordinator note and its history cleared'
          : `coordinator note cleared${unsure ? '; the history of earlier notes cannot be read and may still hold its text: hb note clear --all removes it' : ''}`);
      }
    },
    // Read only: waits for the next thing that needs the coordinator and exits, so a host waking on a finished command wakes it.
    async watch() {
      if (args.length) throw new Error(`usage: ${HELP.watch}`);
      const actor = makeActor({ as: opts.as }).id;
      process.exitCode = await (opts.all ? watchAll : watch)(project, { actor, maxMinutes: positive('max', 30), everySeconds: positive('every', 60) });
    },
    // DH-1595: the project event feed, read from this consumer's own bookmark; writes only that bookmark.
    async events() {
      const [sub, ...rest] = args;
      if (sub === 'listen') {
        if (rest.length !== 1 || !opts.as || Object.keys(opts).some(k => !['project', 'as', 'json'].includes(k)))
          throw new Error(`usage: ${HELP.events}`);
        const { listenerControl } = await import('../src/event-listener.mjs');
        return show(await listenerControl(project, opts.as, rest[0]));
      }
      if (!['read', 'wait', 'wake'].includes(sub) || rest.length) throw new Error(`usage: ${HELP.events}`);
      // The bookmark moves only once stdout has taken the page, so a closed chat or a failed write leaves it unread.
      const out = (text) => new Promise((resolve, reject) => process.stdout.write(text, (e) => (e ? reject(e) : resolve())));
      if (sub === 'read') {
        if (opts.max !== undefined || opts.every !== undefined) throw new Error('--max and --every apply only to hb events wait');
        await readEvents(project, opts.consumer, { emit: (r) => out(opts.json
          ? `${JSON.stringify({ events: r.events, more: r.more, bookmark: r.bookmark }, null, 2)}\n`
          : r.lines.map((line) => `${line}\n`).join('')) });
        return;
      }
      if (opts.json) throw new Error('--json applies only to hb events read');
      if (sub === 'wake') {
        const allowed = opts.simulate ? ['project', 'simulate'] : ['project', 'consumer', 'max', 'every'];
        if (Object.keys(opts).some(key => !allowed.includes(key))) throw new Error(`usage: ${HELP.events}`);
        const { localWake, NOTICE } = await import('../src/event-wake.mjs');
        const result = opts.simulate ? 'SIMULATED: ' + NOTICE : await localWake({
          project, consumer: opts.consumer, maxMinutes: positive('max', 30), everySeconds: positive('every', 10),
        });
        return out(result + '\n');
      }
      await waitEvents(project, opts.consumer, { maxMinutes: positive('max', 30), everySeconds: positive('every', 10), say: (line) => out(`${line}\n`) });
    },
    // DH-1596: the project's one pump monitor; it only reads, and writes only under monitor/.
    async monitor() {
      const [sub, ...rest] = args;
      if (!['start', 'status', 'stop'].includes(sub) || rest.length) throw new Error(`usage: ${HELP.monitor}`);
      if (sub !== 'status' && opts.json) throw new Error('--json applies only to hb monitor status');
      if (sub !== 'start' && (opts.every !== undefined || opts.wait !== undefined)) throw new Error('--every and --wait apply only to hb monitor start');
      if (sub === 'status') {
        const r = await monitorStatus(project);
        return opts.json ? show(r) : console.log(monitorStatusText(r));
      }
      const actor = makeActor({ as: opts.as }).id;
      const r = sub === 'start'
        ? await startMonitor(project, { actor, every: positive('every', 60) * 1000, waitMs: positive('wait', 15) * 1000 })
        : await stopMonitor(project);
      (r.code ? console.error : console.log)(r.line);
      process.exitCode = r.code;
    },
    // Read only: the one screen that starts work, printed by the release's own task script (hb task start).
    async start() {
      // What leads on from a failed start, by the cause the task script printed (noLedger in task.mjs, configured in remotes.mjs; DH-2703).
      const startWayOut = (cause) => {
        const again = `run hb start --as ${opts.as} again`;
        if (/^.*no ledger: .*; run hb task init$/m.test(cause)) return `; there is no backlog yet: run hb apply --as ${opts.as}, which creates or adopts it and finishes the setup, then ${again}`;
        const remote = cause.match(/workflowRemote routing refused: configure the (\S+) remote with readable fetch and push destinations/)?.[1];
        if (remote && remote !== 'origin') return `; the backlog is kept on the private remote ${remote}, which this clone lacks: with access to it, run git remote add ${remote} <URL>, then hb sync, then ${again}; hb guide, hb changes and the project's own files and tests work without it`;
        return `${opts['no-fetch'] ? '' : '; offline, add --no-fetch'}; ${again}`;
      };
      if (noHarnessProject(project)) return console.log(NO_HARNESS_TEXT);
      const script = statePath(project, 'bin/task.mjs');
      if (!exists(script)) throw new Error(noTaskScript(project));
      const person = opts.as?.startsWith('human:') && !agentSession();
      const env = { ...process.env, HB_PROJECT: project, HB_START_PERSON: person && !opts.json ? opts.as : '' };
      const res = spawnSync(process.execPath, [script, 'start', ...(opts.as ? ['--as', opts.as] : []), ...(opts['no-fetch'] ? ['--no-fetch'] : []), ...(opts.json ? ['--json'] : [])],
        { cwd: project, encoding: 'utf8', env, ...startEnv(env), windowsHide: true });
      // An agent's start that no session can be recorded for says so first and ends as a failure (DH-2960).
      const cut = opts.as && cutOffFromChat(agentSession())
        ? `hb: nothing was recorded: this command runs cut off from the chat that its environment names, so hb finds no agent session to record; run hb start --as ${opts.as} in the chat itself, not from a script or a detached background command` : null;
      const legacyHelp = fs.readFileSync(script, 'utf8').match(/const HELP = `(usage: task\.mjs <command> \[args\][^`]*?)`;/)?.[1];
      if (res.status === 1 && !res.signal && !res.error && !res.stderr && legacyHelp && res.stdout === `${legacyHelp.replace(/\r\n?/g, '\n')}\n`) {
        const release = readActive(project).release;
        if (!release) throw new Error('active release is unavailable');
        const found = readRelease(project, release);
        if (!found.release) throw new Error(`${NO_START}; active release ${release} is missing or damaged`);
        const guidance = readGuide(found.dir);
        if (!guidance.trim()) throw new Error(`${NO_START}; release hb-guide is empty`);
        const message = `active release: ${release}\nThis release has no start screen; read its stored guidance:\n${guidance}`;
        // The first line says which hb ran, as the start screen below does (DH-1126).
        const origin = hbOrigin(project);
        if (cut) { (opts.json ? toStderr : console.log)(cut); process.exitCode = 1; }
        if (opts.json) show({ release, origin: originLine(origin), ...(origin.warning && { warning: origin.warning }), guidance: message });
        else console.log(`${versionLine(builderIdentity())}; ${originLine(origin)}${origin.warning ? `\nwarning: ${origin.warning}` : ''}\n${message}\n${modelPlanLines(project, { person }).join('\n')}`);
        if (opts.as) {
          const session = agentSession();
          if (markable(session)) {
            const mark = markOriented(session, { project, hb: hbId(thisHb()), release, actor: opts.as });
            if (session.pid) markOriented({ pseudo: true }, { project, hb: hbId(thisHb()), release, actor: opts.as });
            if (mark.error) toStderr(`hb cannot record orientation: ${mark.error}`);
          }
        }
        return;
      }
      // A clone that never had the private remote: its guest's screen takes the place of the start screen and counts as shown.
      const guest = res.status === 1 ? guestOf(project, res.stderr) : null;
      // An agent session that knew another release (or none) is told what changed, counted on the first line and listed at the end.
      const plan = opts.as ? changesPlan() : null;
      const mark = opts.as && (res.status === 0 || guest) ? markStart() : null;
      const count = plan?.change ? countLine(plan.change) : null;
      // The first line says which hb ran: the project's own or the shared one, and which the project chose.
      const origin = hbOrigin(project);
      let printed = 0;
      const say = (text) => { printed += text.length + 1; console.log(text); };
      // A failed start screen has its own reason and way out, on its last line.
      if (cut && (res.status === 0 || guest)) { (opts.json ? toStderr : say)(cut); process.exitCode = 1; }
      if (!opts.json) say(`${versionLine(builderIdentity())}; ${originLine(origin)}${count ? `; ${count}` : ''}${origin.warning ? `\nwarning: ${origin.warning}` : ''}`);
      else if (count) toStderr(count);
      if (guest) {
        const guidance = guestScreen(guest, opts.as);
        if (opts.json) show({ release: readActive(project).release, backlog: { reachable: false, remote: guest }, guidance });
        else say(guidance.join('\n'));
        if (opts.as) await roleCard(script, opts.json ? toStderr : (text) => console.log(text), plan, mark, printed, true);
        return;
      }
      const actor = opts.as ?? process.env.HB_ACTOR;
      const screen = opts.json || res.status !== 0 ? res.stdout ?? '' : await startWithPump(project, res.stdout, actor);
      process.stdout.write(screen);
      printed += `${screen}${res.stderr ?? ''}`.length;
      if (!opts.json && res.status === 0) {
        const active = readActive(project).release;
        if (active) say(comparisonLine({ ...releaseComparison(project, active), setup: setupStep(project) }));
        for (const line of [...noteLines(project), ...projectNoteLines(project, { as: opts.as })]) say(line);
        // DH-3017: the delivery reports whose proposals wait for a decision, as hb brief says them.
        let waiting;
        try { waiting = waitingReports(project, Date.now()); } catch (e) { waiting = { unavailable: e.message.split('\n')[0] }; }
        for (const line of waitingLines(waiting)) say(line);
      }
      // A script older than this hb does not check which role skills its release installed: say so, with the update.
      // Since DH-2298 the start command sits in commands/reading.mjs, which the script imports.
      const source = fs.readFileSync(script, 'utf8'), reading = path.join(path.dirname(script), 'commands', 'reading.mjs');
      const namesSkills = source.includes('missingSkills') || (source.includes("from './commands/reading.mjs'") && fs.existsSync(reading) && fs.readFileSync(reading, 'utf8').includes('missingSkills'));
      if (!opts.json && res.status === 0 && !namesSkills) say(OLDER_RELEASE);
      // The planned models, on the plain screen only: the JSON of the start screen stays the task script's own.
      if (!opts.json && res.status === 0) say(modelPlanLines(project, { person }).join('\n'));
      process.stderr.write(res.stderr ?? '');
      if (res.status !== 0) process.exitCode = res.status ?? 1;
      if (!opts.as) return;
      if (res.status === 0) await roleCard(script, opts.json ? toStderr : (text) => console.log(text), plan, mark, printed, false, !opts.json && screen.includes(landPump(actor)));
      else toStderr(`hb: this session was NOT marked as knowing release ${readActive(project).release}: the start screen failed (exit ${res.status ?? 'none'}, above)${startWayOut(res.stderr ?? '')}`);
    },
    version: () => show({ builder: builderIdentity({ writeCache: false }), activeHarness: readActive(project).release }),
  };

  const handler = opts.version ? printVersion : Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!handler) {
    if (cmd === 'status') {
      console.error("hb: unknown command 'status'. Use hb report for the summary, hb brief for next steps or hb task status <id> for one task.");
      process.exitCode = 2;
      return;
    }
    const near = nearest(cmd, Object.keys(HELP));
    console.error(`hb: unknown command '${cmd}'${near ? `; did you mean ${near}?` : ''}; run: hb --help`);
    process.exitCode = 2;
  } else {
    let freshRun = false, delivering = false;
    try {
      validateOptions();
      delivering = cmd === 'deliver' && (opts.batch || args.length === 1);
      const dispatchRun = handler === commands.run;
      let positionalHint;
      // The message file is read before the release is recovered: a bad file refuses the run with nothing checked or started.
      if (dispatchRun) {
        if (opts.check !== undefined && opts.wait !== undefined) throw new Error(waitRefusal(opts.as ?? process.env.HB_ACTOR));
        readMessageFile();
        if (args[0] && opts.check === undefined && opts.wait === undefined) refuseObsoleteWorkflow(project, args[0]);
        // Check command-line words before delegating to a retained host that may predate this check.
        if (args.length > 1 && ['task', 'check', 'wait', 'cancel', 'recover-launch', 'resume', 'adopt', 'retire', 'park'].every((key) => opts[key] === undefined)) {
          positionalHint = positionalTaskHint(args[0], args.slice(1).join(' '));
        }
      }
      // The run guard itself is in activate() (src/project.mjs), which every activating command ends in.
      if (unreadOk && !['apply', 'upgrade', 'install', 'activate', 'rollback'].includes(cmd)) throw new Error('--ignore-unreadable-runs applies only to hb apply, upgrade, install, activate and rollback');
      if (positionalHint) {
        if (!opts.preflight) throw new Error(positionalHint);
        console.log(`preflight ${args[0]}\nunmet: ${positionalHint}`);
        process.exitCode = 1;
      } else if (dispatchRun && (opts.check || opts.wait) && protectedLaunchOf(project, opts.check ?? opts.wait)) {
        const snapshot = await selectedHost(opts.check ?? opts.wait);
        if (fs.realpathSync(builderRoot) === fs.realpathSync(snapshot)) await handler();
        else await runRetainedCheck(snapshot);
      } else if (cmd === 'deliver' || cmd === 'lane' || (dispatchRun && !opts.preflight && opts.cancel === undefined && opts['recover-launch'] === undefined && opts.resume === undefined && opts.adopt === undefined && opts.retire === undefined && opts.park === undefined && opts['clear-route-hold'] === undefined)) {
        // An active release that is missing or lost files is put back before a host is chosen, as the run and deliver
        // handlers did before selecting a host; the copy is accepted only at the recorded content hash.
        await recoverRelease(project);
        let snapshot;
        let retainedDetail;
        if (cmd === 'run' && (opts.check || opts.wait)) {
          const runId = opts.check ?? opts.wait;
          const actor = opts.as ?? process.env.HB_ACTOR;
          // A refused --wait goes out before the run is read, so a call it does not take never polls.
          const refusal = opts.wait !== undefined ? waitRefusal(actor) : null;
          if (refusal) throw new Error(refusal);
          // A valid --wait on a run that has not written its provenance yet waits for it; --check and --detach do not.
          let selected;
          try {
            if (opts.wait !== undefined && !opts.detach) closeCommittedMemo();
            selected = opts.wait !== undefined && !opts.detach ? await untilStarted(() => hostForRun(runId), { runId, actor, onStale: (detail) => staleReport(project, runId, detail) }) : hostForRun(runId);
          } catch (err) {
            const hold = operatorStops(project).get(runId);
            if (hold && !hold.operatorStopResolution && !args.length && opts.digest === undefined && !opts.close && !opts.reconcile && !opts.reverify) {
              throw Object.assign(err, { operatorStopResult: operatorStopResult(project, hold, actor) });
            }
            // A run Archon failed at launch is recorded once and reported; every other run keeps the refusal.
            const report = err.detail && err.starting === undefined && await recordLaunchFailure(project, runId, err.detail, actor);
            if (report) throw Object.assign(new Error(report), { exitCode: 1 });
            // An ended run with no provenance whose verdict is already recorded is reported as recorded, and nothing is written (DH-1702).
            const settled = opts.check !== undefined && err.detail && err.starting === undefined
              && await withRecordLock(project, runId, () => journalLines(project).filter((row) => row.run === runId).map(settledRunLine).filter(Boolean).at(-1));
            if (settled) throw Object.assign(err, { recordedResult: { run: runId, status: err.detail.status ?? null, verdict: settled.verdict, problems: [], recorded: { unchanged: true } } });
            throw err;
          }
          if (selected.here) return await handler();
          retainedDetail = selected.detail;
          snapshot = await verifiedHost(selected.bound);
          // Finished historical grooms, ordinary failed-task checks and ended task runs whose retained host refuses the
          // committed active release's tools (DH-1712; failed or cancelled ones and a plain --wait too, DH-2152) use the
          // verified reader. Other older runs keep their recorded host; unqualified engine or inconsistent historical
          // evidence refuses before recording.
          const ordinary = !args.length && !['digest', 'reconcile', 'close', 'reverify', 'detach', 'preflight', 'task', 'branch', 'no-worktree', 'subject', 'head'].some((k) => opts[k] !== undefined);
          const taskRun = selected.detail.id === runId && currentWorkflow(selected.detail.workflow_name) === 'hornbook-task' && selected.provenance.run === runId && selected.provenance.workflow === selected.detail.workflow_name;
          const refused = async () => selected.bound.release.id !== readActive(project).release && await retainedToolsRefusal(snapshot, selected.query) !== null;
          const { status } = selected.detail;
          // A plain --wait takes this route only when the retained host refuses; --check keeps a failed run's own route.
          const recoverTask = taskRun && (opts.wait !== undefined
            ? ordinary && ['completed', 'failed', 'cancelled'].includes(status) && await refused()
            : status === 'failed' || (['completed', 'cancelled'].includes(status) && await refused()));
          if (selected.bound.release.id !== readActive(project).release && currentWorkflow(selected.detail.workflow_name) === 'hornbook-groom' && (selected.detail.id !== runId || selected.provenance.run !== runId || selected.provenance.workflow !== selected.detail.workflow_name)) throw new Error(`run ${runId} has inconsistent provenance; restore its recorded artifacts and retry`);
          const finishedGroom = selected.detail.id === runId && currentWorkflow(selected.detail.workflow_name) === 'hornbook-groom' && ['completed', 'failed'].includes(selected.detail.status) && selected.provenance.run === runId && selected.provenance.workflow === selected.detail.workflow_name;
          if (finishedGroom && selected.bound.release.id !== readActive(project).release) {
            const active = readActive(project);
            const found = readRelease(project, active.release);
            if (found.missing || found.mismatch || found.release.id !== active.release || found.release.content !== active.content || found.release.lockFingerprint !== active.lockFingerprint) throw new Error('active query engine release is missing or changed');
            const binding = recoveryBinding(project, selected.query, found, selected.bound);
            const file = path.join(runArtifacts(selected.detail, runId), 'provenance.json');
            const expected = fs.readFileSync(file, 'utf8');
            const verify = () => {
              binding.verify();
              try {
                if (fs.readFileSync(file, 'utf8') !== expected) throw new Error('changed');
              } catch { throw Object.assign(new Error('historical run provenance changed or is unavailable; stop recording and inspect any completed writes'), { recoveryBinding: true }); }
            };
            recovery = { ...boundReader({ ...binding, verify }), workflow: selected.detail.workflow_name, status: selected.detail.status };
          } else if (recoverTask && selected.bound.release.id !== readActive(project).release) {
            if (!ordinary) throw new Error('historical recovery supports only ordinary --check, --wait and --as');
            const active = readActive(project);
            const found = readRelease(project, active.release);
            if (found.missing || found.mismatch || found.release.id !== active.release || found.release.content !== active.content || found.release.lockFingerprint !== active.lockFingerprint) throw new Error('active query engine release is missing or changed');
            const reader = boundReader(recoveryBinding(project, selected.query, found, selected.bound));
            const detail = reader.read(['workflow', 'get', runId, '--verbose']);
            if (detail.id !== runId || detail.workflow_name !== selected.detail.workflow_name || detail.status !== selected.detail.status || selected.provenance.run !== runId || selected.provenance.workflow !== selected.detail.workflow_name) throw new Error('historical run evidence changed before recording');
            const workflow = workflowFile(selected.bound.dir, detail.workflow_name);
            if (!exists(workflow)) throw new Error('historical recovery cannot verify the recorded workflow contract');
            const workflowText = fs.readFileSync(workflow, 'utf8');
            if (!reviewContract(workflowText)) throw new Error('historical recovery cannot verify the recorded workflow contract');
            const message = String(detail.user_message ?? '');
            const task = message.match(/^Backlog task (\S+) /)?.[1];
            const journal = statePath(project, 'runs.jsonl');
            const launches = exists(journal) ? fs.readFileSync(journal, 'utf8').split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }) : [];
            const proof = launches.filter((row) => row.run === runId && row.workflow === detail.workflow_name && row.deliveryLaunch).at(-1)?.deliveryLaunch;
            if (!opts.as && !process.env.HB_ACTOR) throw new Error('historical recovery needs --as host:name');
            const fullMessage = workflowText.includes('gate.mjs run-message') ? recordedFullMessage(runArtifacts(detail, runId), message) : message;
            // Name each launch-evidence field that differs, with its recorded and proof values. An adoption proof carries
            // the source run's baseline, so only an ordinary proof's baseline must equal the run's own provenance baseline.
            const shown = (value) => (value === undefined ? 'nothing' : JSON.stringify(value));
            const differs = [];
            const note = (field, recorded, proofValue, same = recorded === proofValue) => {
              if (!same) differs.push(`${field}: the run records ${shown(recorded)}; the launch proof records ${shown(proofValue)}`);
            };
            const adoption = proof?.continuation?.mode === 'adopt';
            if (!task) differs.push('task: the run message names no task');
            note('task', selected.provenance.task, message, !task || selected.provenance.task === message);
            note('task', task, proof?.task);
            note('branch', selected.provenance.branch, proof?.branch);
            note('release', selected.provenance.release, proof?.release);
            if (adoption) {
              if (!/^[a-f0-9]{7,64}$/.test(selected.provenance.baseline ?? '')) differs.push(`baseline: the adopted run records ${shown(selected.provenance.baseline)}, not its own start commit; the launch proof records ${shown(proof?.baseline)}`);
            } else note('baseline', selected.provenance.baseline, proof?.baseline);
            note('claim baseline', selected.provenance.claimBaseline, proof?.claimBaseline);
            note('task version', selected.provenance.criteriaSnapshot?.version, String(proof?.version ?? '').slice(0, 12));
            if (!/^[a-f0-9]{64}$/.test(proof?.version ?? '')) differs.push(`task version: the launch proof records ${shown(proof?.version)}, not a full task version`);
            note('criteria task', selected.provenance.criteriaSnapshot?.id, task);
            if (!proof?.actor) differs.push('actor: the launch proof records no launch actor');
            if (!fullMessage) differs.push('message: the run has no full message to hash');
            else note('message hash', createHash('sha256').update(fullMessage).digest('hex'), proof?.messageHash);
            if (differs.length) throw Object.assign(new Error(`historical recovery requires matching original task and project launch evidence: ${differs.join('; ')}`), { problems: differs.map((text) => `historical recovery: ${text}`) });
            recovery = { ...reader, workflow: detail.workflow_name, status: detail.status };
          }
        } else {
          freshRun = dispatchRun;
          snapshot = await selectedHost(opts.wait ?? opts.check);
        }
        // A lane command handed to the active release's hb says when this hb holds changes that release lacks (DH-1918).
        if (cmd === 'lane' && fs.realpathSync(builderRoot) !== fs.realpathSync(snapshot)) {
          let line = null;
          try { line = laneHostNotice(versionsOf(project)); } catch { /* the versions cannot be read: print nothing */ }
          if (line) console.error(line);
        }
        if (recovery) await handler();
        else if (invocationGate?.state === 'landing' && cmd === 'lane' && args[0] === 'land') {
          // The caller has passed its own orientation gate. Invoke only the verified active host's landing API;
          // entering its CLI would ask the same session for an incompatible second hb identity.
          const revalidate = async () => {
            if (JSON.stringify(readActive(project)) !== invocationGate.active) throw new Error('active release changed since orientation; retry');
            const bound = hostRelease(project);
            if (fs.realpathSync(hostPath(bound.builder)) !== fs.realpathSync(snapshot)) throw new Error('active host changed since selection; retry');
            verifyHost(snapshot, bound.builder);
            releaseFacts(bound.release, bound.dir, await hostParser(snapshot, bound.release.id));
          };
          await revalidate();
          requireWorkflowPushGuard(snapshot);
          const lane = await import(pathToFileURL(path.join(snapshot, 'src/lane.mjs')).href);
          const build = await import(pathToFileURL(path.join(snapshot, 'src/build.mjs')).href);
          const installed = await import(pathToFileURL(path.join(snapshot, 'src/project.mjs')).href);
          if (typeof lane.laneLand !== 'function' || typeof build.recoverRelease !== 'function' || typeof installed.verify !== 'function') throw new Error('the active release host does not support verified lane landing');
          // A release from before verifyScripts (DH-3186) looks at every installed file.
          const narrow = installed.verifyScripts ?? ((dir) => installed.verify(dir).filter(inStateScripts));
          await handler({ laneLand: lane.laneLand, recoverRelease: build.recoverRelease, verifyScripts: narrow, revalidate });
        }
        else if (fs.realpathSync(builderRoot) !== fs.realpathSync(snapshot)) {
          // A release built before hb lane existed has a host without it; that host would only print the usage text.
          if (cmd === 'lane' && !exists(path.join(snapshot, 'src/lane.mjs'))) throw new Error('the active release was built by a builder without hb lane; build and activate a release with a current builder (hb upgrade), then run hb lane again');
          if (cmd === 'lane' && opts.detach && !exists(path.join(snapshot, 'src/lane-check-detach.mjs'))) throw new Error('the active host lacks hb lane check --detach. Build and activate a current release with hb upgrade');
          if (retainedDetail) {
            await runRetainedCheck(snapshot, retainedDetail);
            if (!TERMINAL_RUN.includes(retainedDetail.status)) tellCutOffLoss(snapshot, opts.check ?? opts.wait);
          } else {
            if (cmd === 'deliver' && opts.profile !== undefined && !hostForwardsProfile(snapshot)) throw new Error('the active release host cannot forward --profile to its deliveries; build and activate a release with a current builder (hb upgrade), or run hb deliver without --profile. Nothing was claimed or launched');
            if (cmd !== 'lane' || args[0] === 'land') requireWorkflowPushGuard(snapshot);
            else requireSplitHost(snapshot);
            if (cmd !== 'lane') tellCutOffLoss(snapshot);
            process.exitCode = await runHost(snapshot);
          }
        } else await handler();
      } else await handler();
    } catch (err) {
      if (err.operatorStopResult) showOperatorStop(err.operatorStopResult);
      else if (err.recordedResult) {
        if (opts.json) show(err.recordedResult);
        else console.log(`run ${err.recordedResult.run}: ${err.recordedResult.status}, verdict ${err.recordedResult.verdict}`);
        console.error(`already recorded: run ${err.recordedResult.run} has no readable provenance; its recorded verdict is ${err.recordedResult.verdict}; this call added nothing`);
      } else if (delivering) {
        // A refusal before the delivery could return a result, such as a setup nobody committed or an unknown task, ends the same way.
        const again = `run hb deliver ${args.join(' ')}${opts.batch ? ' --batch' : ''} --as ${opts.as ?? process.env.HB_ACTOR ?? '<host>:<name>'} again`;
        await showDelivery({ outcome: 'blocked', ...(!opts.batch && { task: args[0] }), reason: err.message, nextAction: `${err.step ?? 'correct what the line above names'}, then ${again}` });
        process.exitCode = err.exitCode ?? 1;
      } else {
        if (err.stageChanges && opts.json) show({ activated: false, stageChanges: err.stageChanges, fingerprint: err.fingerprint, replay: err.replay });
        if (err.acceptance && opts.json) show({ activated: false, acceptance: err.acceptance, reason: err.message });
        if (err.quotaRefusal && opts.json) show({ outcome: 'blocked', reason: err.message });
        if (cmd === 'run' && opts.check && opts.json) show({ run: opts.check, status: null, verdict: 'blocked', problems: err.problems ?? [err.message], recorded: null, actionable: { blockers: [{ message: err.message, references: [] }], next_action: `Inspect run ${opts.check} and its available evidence.`, references: [] } });
        const deferred = freshRun && err.launchDeferred;
        console.error(`hb: ${deferred ? 'launch deferred: ' : ''}${err.message}`);
        if (freshRun && notStartedLine(err)) console.error(notStartedLine(err));
        process.exitCode = err.exitCode ?? 1;
      }
    } finally {
      closeCommittedMemo();
      // DH-2910: after any verdict this call recorded, a refused landing's too, whether or not the run gave back its own folder.
      const checked = cmd === 'run' && (opts.check ?? opts.wait);
      if (recordedHere.has(checked)) timed('retire', () => cleanFinished(project, checked));
      const line = checkTiming && checkTimingLine(checkTiming);
      if (line) console.error(line);
    }
  }
}
