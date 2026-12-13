#!/usr/bin/env node
import { adoptBacklog, applyNext, applyProject, printApply } from '../src/apply.mjs';
import { bench } from '../src/bench.mjs';
import { replaySetText, selectReplaySet } from '../src/bench-replay-select.mjs';
import { gradeAttempt, gradeText, validateSet, validateText } from '../src/bench-replay-grade.mjs';
import { replayRun, replayRunText } from '../src/bench-replay-run.mjs';
import { replayPlan, replayPlanText } from '../src/bench-replay-plan.mjs';
import { replayReport } from '../src/bench-replay-report.mjs';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { ACTIVE, activeRelease, allRunsJson, answerRun, archonEnv, archonJson, checkRun, checkTimingLine, groomCheckLine, installTools, positionalTaskHint, preflightReport, proposalRouteLine, recordedFullMessage, refuseObsoleteWorkflow, retireSettledRun, reviewContract, runArtifacts, runArtifactsOf, runHomeFor, staleReport, taskScript, untilStarted, updateCostRecord, waitCommand, waitRun } from '../src/archon.mjs';
import { journalLines, operatorStopResult, operatorStops, runBillings, settledRunLine, storedRunVerdict, withRecordLock } from '../src/archon.mjs';
import { quotaLine } from '../src/quota-stop.mjs';
import { openUi } from '../src/ui.mjs';
import { readHostLoad } from '../src/host-load.mjs';
import { inspectCommand } from '../src/ui-inspect.mjs';
import { deliver, deliverBatch } from '../src/deliver.mjs';
import { LANE_MAX, laneSizeOk, listRuns } from '../src/pump.mjs';
import { observePump } from '../src/pump-status.mjs';
import { continuousPump } from '../src/pump-continuous.mjs';
import { parseSession } from '../src/pump-handoff.mjs';
import { handoffRun, releaseCustody } from '../src/quota-handoff.mjs';
import { clearHold } from '../src/route-hold.mjs';
import { parkers, recordPark } from '../src/run-park.mjs';
import { brief, briefMonitor, briefText, noHarnessProject, NO_HARNESS_LINE, NO_HARNESS_TEXT, NO_START, OLDER_RELEASE, POINTER_LINES, prefetchedArchon, recentRuns, recentText } from '../src/brief.mjs';
import { uiState } from '../src/ui-state.mjs';
import { watch, watchAll } from '../src/waiting.mjs';
import { readEvents, waitEvents } from '../src/project-events.mjs';
import { monitorStatus, monitorStatusText, startMonitor, stopMonitor } from '../src/pump-monitor.mjs';
import { makeActor } from '../components/backlog/lib/state.mjs';
import { changesText, countLine, hbId, projectsList, projectsText, readingList, releaseOrder, releaseChanges, startChanges, startScreen, thisHb, touchProject, versionsOf } from '../src/changes.mjs';
import { integrationBranch, upstreamReleases, activatedAt, agentSession, coordinatorOf, lastMark, markOriented, orientation, personNameRefusal, readSession, readsOnly, releaseGate, wayOut } from '../src/session.mjs';
import { finishingLine, runsHolding, runsInProgress } from '../src/activation.mjs';
import { cancelDetached, launchDetached, recoverRun } from '../src/detach.mjs';
import { conflictAnchor, protectedControl, protectedLaunchOf } from '../src/archon.mjs';
import { recordLaunchFailure } from '../src/launch-failure.mjs';
import { recoverLaunch } from '../src/integrate.mjs';
import { laneCheck, laneDrop, laneLand, lanePrep, laneRecheck, laneRefresh, laneSplit, laneStatus } from '../src/lane.mjs';
import { laneHostNotice } from '../src/lane-host-notice.mjs';
import { promote } from '../src/promote.mjs';
import { soak, soakLines } from '../src/soak.mjs';
import { cut } from '../src/cut.mjs';
import { stepTable } from '../src/costs.mjs';
import { report, formatReport } from '../src/runs.mjs';
import { replayRuns, replayText } from '../src/replay.mjs';
import { ablationItems, ablationListText, ablationPlanText, ablationReport, ablationText, writeVariants } from '../src/ablation.mjs';
import { compareReport, formatChange, parseChange } from '../src/metrics-compare.mjs';
import { formatView, parseView, viewReport } from '../src/metrics-cohorts.mjs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { flowPerTask, formatFlowPerTask } from '../src/metrics-flow.mjs';
import { formatMetrics, iso, metricsReport, metricWindows, NS_PER_MS, readMetricActivations, readMetricSources, timestamp } from '../src/metrics.mjs';
import { formatProfile, formatSince, profileSince, profileTask } from '../src/profile.mjs';
import { formatShape, shapeReport } from '../src/shape.mjs';
import { buildRelease, builderIdentity, builderRoot, recoverRelease, versionLine } from '../src/build.mjs';
import { startEnv } from '../src/identity.mjs';
import { refuseShared } from '../src/source-release.mjs';
import { installRefTools, platformLine } from '../src/tools.mjs';
import { addComponent, hasUnmanagedOriginPushTarget, initProject, newProjectLimitsLine, setComponent } from '../src/edit.mjs';
import { activationLimitsLine, capsLine, releaseLimits, stopNext, stopNotice } from '../src/limits.mjs';
import { cleanPlan, cleanRemove, formatClean, retireRun } from '../src/clean.mjs';
import { archiveRecords, formatRecords, publicRuns, recordsPlan } from '../src/records-archive.mjs';
import { CODEX_QUESTION, agentAuth, doctor, hbOrigin, nextSteps, originLine, printDoctor, printNextSteps } from '../src/doctor.mjs';
import { diffReleases, printDiff } from '../src/diff.mjs';
import { extractRoute } from '../src/extract.mjs';
import { extractIntoRoute } from '../src/extract-into.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { activate, install, readActive, readRelease, releasePath, rollback, syncLocal, uninstall, verify } from '../src/project.mjs';
import { apply as applyAll, format as formatAll, plan as planAll } from '../src/uninstall-all.mjs';
import { readGuide } from '../src/guide.mjs';
import { hostPath, hostRelease, importHost, recoveryBinding, releaseFacts, releaseTools, retainedToolsRefusal, verifyHost } from '../src/host.mjs';
import { MODELS_FILE } from '../src/models.mjs';
import { formatOutdated, outdatedReport } from '../src/outdated.mjs';
import { listDeliverables, protectReference } from '../src/deliverables.mjs';
import { storeGet, storePrune, storePut, storeVerify } from '../src/store.mjs';
import { createContext, printRecord, probeAfterUpgrade, probeExit, registry, runProbes, selectProbes } from '../src/probe.mjs';
import { readQueue } from '../src/suggestions.mjs';
import { intakeGithub } from '../src/intake.mjs';
import { retroFile, retroList, retroText } from '../src/retro-file.mjs';
import { optimiseReview, reviewText } from '../src/optimise-review.mjs';
import { calibrate, calibrateText } from '../src/judge.mjs';
import { trustReport } from '../src/trust.mjs';
import { report as buildReport, render as renderReport, flowOf, flowText } from '../src/report.mjs';
import { assertStoreSeparate, MANIFEST_NAMES, manifestName, oldNamesNotice, STATE_DIRS, stateName, statePath, stateRel, currentWorkflow, workflowFile } from '../src/names.mjs';
import { exists, run, userHome } from '../src/util.mjs';
import { formatRelease, release as releaseProject } from '../src/release.mjs';
import { formatUpgrade, updateReport, upgrade, upgradeExitCode } from '../src/upgrade.mjs';
import { validateRelease } from '../src/validate.mjs';
import { validateDomain } from '../src/domain-validate.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { guardSplitRouting, guardWorkflowGitContext, guardWorkflowRemote, guardWorkflowWrite, remoteRoles, resolveWorkflowRoute, splitRoutingRefusal, unroutedCommand, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { taskWritesWorkflowRefs } from '../components/backlog/lib/task-args.mjs';

// The verified host snapshot binds this capability to its CLI and push implementation. 2: hb run routes its launch,
// continuation and delivery to the private workflow route (DH-1074); a host with an older marker is refused for writes.
const WORKFLOW_PUSH_GUARD = 2;
// 1: this CLI's hb deliver forwards an explicit --profile to its fresh AI launches (DH-1171). A retained host without the
// marker may read --profile for hb run only and would drop it here, so hb deliver refuses before handing it over.
const DELIVER_PROFILE = 1;
// On a private workflow route every command runs except the ones that cannot tell the two remotes apart (unroutedCommand
// in components/backlog/lib/remotes.mjs, DH-1076). The commands that only replace or inspect the installed release
// still run when that release is older than the split-routing marker, so a project can be moved onto a current one.
const RELEASE_WAY_OUT = new Set(['apply', 'upgrade', 'install', 'activate', 'rollback', 'build', 'validate', 'diff', 'changes', 'guide', 'doctor', 'host', 'outdated', 'extract', 'init']);

process.stdout.on('error', (e) => {
  if (e.code === 'EPIPE') process.exit(process.exitCode || 0);
  console.error(`hb: stdout: ${e.message.replace(/[\r\n]+/g, ' ')}`);
  process.exit(process.exitCode || 1);
});

const USAGE = `hb <command> [--project dir] [--help]

  init [--local-remote] [--as <host:name>]  write the project's manifest, hornbook.json
  extract <folder>                      print the route that moves this project's own part of hornbook.json into a
    new domain harness folder that the project then extends; read only
  extract --into <folder> [--component <id>]... [--key <name>]... [--policy]
    print the route that moves only the selected local components, whole keys and policy.append lines into the
    domain folder the project already extends by git:<folder>@<range>; read only
  apply                                 install and configure the complete harness
  build [--bump patch|minor|major]      build a candidate release; activates nothing
  upgrade [component...] [--locked] [--bump patch|minor|major] [--no-activate] [--no-probe] [--accept-replay <fingerprint> --reason <text>] [--as host:name]
    update pins, build, validate, replay recent runs, activate; one step; a replay difference stops it unless its fingerprint is accepted with a reason
  release [--bump patch|minor|major] [--no-push] [--accept-release-commands] --as <host:name> [--json]
    in a Hornbook source checkout with its own hb or a downstream project: locked upgrade, release.checks, one commit, one push, then release.after and hb task refresh of claimed task branches; puts the previous release back on a failure before the commit; --accept-release-commands allows commands that differ from the active release's record
  update [component...]                 re-resolve remote versions and show the diff
  diff <release-a> <release-b> [--json] compare two releases
  validate <release-dir>                check a candidate in a disposable project
  validate --domain <folder>            check a domain harness folder before tagging: its tracked *.test.mjs files, a
    build in a scratch project that extends it and the release check of that build; writes nothing in the folder
  install <release-dir> [--no-activate] add a release to the project
  activate <release-id> [--force]       make an installed release active
  rollback [--to <release-id>]          return to the previous release
  --ignore-unreadable-runs              activating commands: go on when Archon cannot list runs
  uninstall [--remove-records]          remove harness-owned content; the run records stay
    removes the files hb installed and its state files (ledger, active, pending, local, ui and providers .json)
    and keeps every other file under ${STATE_DIRS[0]}/ (${STATE_DIRS[1]}/ in a project on the old name): runs.jsonl, last-run*.log, releases/, build/,
    replaced/ and the rest. hb clean also leaves run records and Archon artifacts and logs, except as hb clean --records
    archives them. A saved release no run used may be rebuilt by hb apply. --remove-records removes the kept records
    under the state folder too; it does not separately target an Archon workspace outside the state folder. It is
    refused inside a workflow run
  uninstall --all [--yes]               list what hb keeps outside the project folder; --yes removes it
    lists the project's run worktrees (under Archon's workspaces folder) and local hb/ branches, each with its size,
    uncommitted changes and the commits no other branch holds; Archon's workspace folder for the project; the project
    files and records --remove-records would remove; and each hb/ branch on origin. It changes nothing.
    --yes is refused while a run of the project is running or paused, and removes nothing then. Otherwise it removes,
    in this order: the clean run worktrees (git worktree remove, never forced), the local hb/ branches that are
    checked out nowhere (not hb/backlog or symbolic refs), the workspace folder with its artifacts, logs and state when only empty
    folders are left in its worktrees/, the hb/ branches on origin, the local remote hb init --local-remote made (its folder and the project's origin
    setting), what --remove-records removes, and the project's entry in hb's list of projects. The records sweep can
    still delete a workspace nested inside the state folder even with a kept worktree. On any other origin it only
    prints the git push --delete commands. It then prints what stays: Archon's registration of the project
    (delete it in the Archon Web UI), the shared folders under the store, your own hooks, the backlog/ worktree and
    its local hb/backlog branch. --yes is refused inside a workflow run
  doctor [--json]                       report components, drift and blockers
  trust <folder>...                     print the Claude Code and Codex trust steps for each named project folder;
    performs none of them
  probe [--only <id>[,<id>]] [--paid] [--json] [--list]
    re-check the Jev, DeepSeek and Archon findings; free probes unless --paid or --only
  outdated [--json]                     check pinned components and git bases against newest upstream
  deliverables protect <file> --task <id> --as host:name
    the task's coordinator or PO keeps a fixed copy of one file the task depends on in
    hb-deliverables/<task>/references/ of the main checkout; every later hornbook-task run of the task gets it
  deliverables list [--task <id>] [--json]  protected references and preserved run outputs, with their project paths
  store put <file> | get <hash> <dest> | verify [<hash>...] | prune [--yes]
    keep a large file once by its SHA-256 in <git common dir>/hb-store, shared by every worktree; get and verify rehash it;
    prune lists objects no ref tip cites and that are over 7 days old, and removes them with --yes
  bench [--resume] [--batch <k>] [--work <dir>] [--dataset <name> | --dataset-file <path>]
    [--instances <id>[,<id>] | --sample <n> [--seed <text>]] [--model <provider>/<model>] [--effort <level>] [--hb <path>]
    Start with a dataset and selection. Run both arms, grade each pair and save it. Resume with the saved settings,
    or grow a seeded sample. The report includes regressions, paired results and harness step costs.
    Set HB_CLAUDE_CONFIG_DIR for a Claude subscription login. Costs are list prices on subscriptions.
    docs/guide/benchmark.md
  bench-replay select [--source tests|landed] [--classes M,L] [--limit <n>] [--seed <text>] --out <file> [--json]
    list this project's DONE, landed tasks whose accepted change holds test files (--source tests, the default), or
    every DONE, landed task (--source landed), for a replay benchmark; writes only --out, which must be outside every
    git work tree; read only, no model call
  bench-replay validate --set <replay-set.json> [--task <id>] [--json]
    an instance is valid when its held-back tests fail at the baseline and pass at the accepted commit, and the full
    check passes there; runs in scratch copies with the project's checkTiers, no model call
  bench-replay grade --set <replay-set.json> --task <id> --worktree <dir> [--json]
    solved (the held-back tests pass on the attempt) and regressed (its full check fails where the baseline's passes);
    the worktree is left as it is
  bench-replay run --set <replay-set.json> --work <dir> [--arms <arms.json>] [--model <provider>/<model>] [--effort <level>]
    [--cross-class] [--batch <k>] [--resume] [--approved <text>] [--json]
    attempt each instance from its baseline with the harness (hb run on PATH) and one Claude Code session, on one
    model and effort; grade both and write <work>/cards/<task>-<arm>.json; more than 4 attempts need --approved;
    --arms names 2 to 4 arms {name, kind harness|direct, overlay, profile | models}: an overlay folder (files/ and
    variant.json's removed) goes in after hb apply or as one commit on the baseline and may not change the installed
    harness surface; a harness-kind arm may run on a provider profile of hornbook.json (its launches pass --profile) or
    a workflow-models.yaml file, else on the run's model; where the arms' models for a step differ, their model classes
    must be one known class unless --cross-class; each card's setup names the arm's profile or step models (null on the
    run's model); the provider must be claude only when a direct-kind arm runs; harness-kind arms run first
  bench-replay run --plan --set <replay-set.json> [--arms <arms.json>] [--model <provider>/<model>] [--effort <level>]
    [--cross-class] [--json]
    starts and spends nothing, at any size and without --approved or --work: it prints the tasks and attempts,
    each arm's setup, whether a run needs --approved, and an estimated cost: per harness-kind arm the sum of the
    replayed tasks' recorded run costs (tasks with none are named as unknown), per direct-kind arm its cap per attempt
  bench-replay report --work <dir> [--json]
    compare each arm's cards with the reference arm's (the first --arms arm; direct without --arms) per model and
    effort, overall, per size class and per kind of work; writes <work>/report.md and <work>/scorecard.json and
    changes no card; no model call
    docs/guide/bench-replay.md
  report [--since <iso>] [--now <iso>] [--json]
    the status panel: what needs you, what finished, active runs and claims,
    what is ready and the numbers; read only
  report --flow [--per-task] [--since <iso>] [--now <iso>] [--json]
    each stage with its count and the tasks that moved since, and what waits on a person: the data for a flow picture;
    --per-task gives each task's minutes in each stage and its person wait instead
  clean [--archive] [--yes] [--json]    list merged run branches and finished run worktrees; --yes removes
    them; task branches are always kept, and run records and logs too except as --records archives them. --archive also takes a DONE or CLOSED task's
    worktree kept only for its own commits, changes or an unfinished journal, and a no-run Archon worktree: it saves a
    bundle and a diff in .hornbook/archive/<date>/ before removing the worktree, and leaves its branch
  clean --records --older-than <days> [--yes] [--json]
    list each run of a DONE or CLOSED task whose passed, blocked or interrupted verdict is that old, with its size;
    --yes packs each into .hornbook/records-archive/<run-id>.tar.gz with a line in index.jsonl, then removes its
    Archon artifacts, Archon log and launch log; tar -xzf restores them
  tools [--ref <ref>]                   install pinned tools for the active release, or the versions <ref>'s lock pins
  sync                                  tools plus machine-local entries, for a fresh clone
  component add <id> <kind> (--git owner/repo | --local path) [--path sub]
  component remove|enable|disable <id>
  component set <id> <key> <json>
  host import [--path source] [--check run-id]  retain the recorded local host
  deliver <task> --as host:name [--admission text] [--digest sha256] [--profile <id>]  propose the fast lane or groom an unclaimed task,
    or resume or start delivery; confirms a weighing. Admission defaults to auto below parallel.max; the owner can
    require typed declarations with hb task set admission declared. --profile picks the allowed provider profile of the
    fresh runs this call starts (default: the first); existing runs keep theirs
  deliver --batch <task> <task>... --as host:name [--admission text] [--profile <id>]  build each task to VERIFY one
    after another, then land the built ones through one lane (hb lane prep, check, land) with one suite run
  promote <task>... --to <branch>       print the pull request that carries accepted tasks from their integration branch
    to <branch>: its title and body, the gh command that opens it and the hb task landed line to record it once
    merged. It reads origin and the ledger and changes nothing; a task must be DONE and its commit on origin's
    integration branch and not on <branch>. docs/guide.md, "Landing on a protected branch"
  soak [<release-id>] [--work-fault <run-id>[,<run-id>...]]  say, condition by condition, whether the release (default:
    the active one) has run enough real work since its latest activation to be offered to other projects: a passed
    hornbook-groom run, a passed hornbook-task run, a landed task, five finished runs, no blocked run the harness may
    have caused unless --work-fault names it, no rollback, two hours. It reads and changes nothing; exits 1 while a
    condition is not met. docs/guide/soak.md
  cut <commit> [--release <release-id>] [--since <commit-or-tag>] [--work-fault <run-id>[,<run-id>...]] [--urgent "<reason>"]
    print the tag, push and GitHub release commands and the release notes that publish the release (default: the
    active one) as v<version> at <commit>: the commit is on origin's integration branch and holds the release in its
    active.json, the release has soaked unless --urgent gives the reason, and the notes list the tasks delivered since
    the newest v<x.y.z> tag on origin or --since. It tags, pushes and publishes nothing; exits 1 with every cause.
    docs/guide/cut.md
  pump --as host:name [--builds N] [--grooms M] [--once] [--cycles K] [--profile <id>] [--total N] [--land [--lane N]] [--continuous]  keep build and groom places full;
    --profile picks the allowed provider profile of every fresh run this pump starts (default: the first),
    the lane rechecks of --land included;
    --land (off by default) also records READY for a groom whose only missing gate is the PO approval, when the pump's
    actor is the task's PO or a PO delegate and pumpConfirm is on, and lands the tasks at VERIFY through hb lane prep,
    check and land, waiting for the suite; it never accepts a task;
    --lane N (1 to 30, only with --land) lands at most N tasks in one batch, over hornbook.json's pump.lane (default 5);
    --continuous runs with no cycle limit, not with --cycles or --once, and re-executes as a continuous pump on a
    release or hb change; docs/guide/pump-continuous.md
    --total N starts, claims and hands off nothing while N places are taken by the project's runs and launches,
    whoever started them; not with --land; docs/guide/pump-total.md
  run <workflow> [message] [--task ID --as host:name] [--profile id] [--branch b] [--no-worktree] [--detach]
    starts in the background and prints its run id (--detach is optional)
    pass the task ID with --task ID for hornbook-task, hornbook-integrate, hornbook-adjudicate, hornbook-recheck
    and hornbook-conflict
    hornbook-groom also accepts a positional task ID (hb run hornbook-groom APP-3)
    --profile picks an allowed provider profile on a release that supports runtime selection (default: the first)
  run <workflow> --message-file <path> [same options]  message from a UTF-8 file, not words
  run hornbook-groom --task ID --as host:name --claimed
    groom a claimed task; only its coordinator or PO may, and the result is noted on the task
  run <workflow> --preflight [--task ID --as host:name]
    report requirements, estimate and worktree; starts nothing
    reports a misplaced positional task ID as unmet and shows the --task ID correction
  run --cancel <run-id>                cancel a supervised run and confirm its outcome
  run --retire <run-id> --as host:name --reason "<why>"
    retire a settled run whose artifacts are gone, so the brief stops asking for its check, or
    abandon and retire a pending run that never started (no owner, no step, over 30 minutes old)
  run --park <run-id> --reason "<why>" --as host:name
    park a paused run you coordinate: hb watch --all and hb brief show who and why, and nothing
    in Archon changes; unlike --handoff it moves the run to no other provider profile
  run --clear-route-hold <route> --as host:name
    clear a stored credits hold on a provider route, so launches that use it start again
  run --resume <run-id> --as host:name  continue a failed hornbook-task run in place through
    Archon's resume, keeping its worktree, uncommitted files, release and claim
  run --adopt <run-id> --as host:name   adopt an ownerless terminal hornbook-task run into a new
    Archon run on the same worktree; the original run stays as it was
  run --wait <run-id> --as host:name    wait until the run pauses or ends, then record its receipts
  run --answer <run-id> --as host:name  answer a hornbook-task run paused for a coordinator decision once
    every item has a recorded interpretation or --done answer, then let the same run continue
  run --check <run-id> --as host:name [--reverify]   re-check a paused or finished run and record its receipts;
    a run still going is reported as running and nothing is recorded; an adopted run
    reports its continuation; for an eligible recorded pass whose worktree is gone,
    the verdict is not reverified or re-recorded; the check may note a pending or changed build record on the task;
    --reverify verifies it again
  run hornbook-adjudicate --task ID [--subject task|code] --as host:name
    propose dispositions without recording them
  run hornbook-recheck --task ID --subject task|code [--head SHA] --as host:name
    propose a recheck without recording it. --head applies only to code
  run hornbook-recheck --task ID --subject code --require-step-boundary
    require the Linux x64 Codex boundary for a fresh code recheck
  run --check <run-id> --as host:name [--digest sha256]
    adjudication or recheck: print the proposal; with --digest, confirm it
  run --recover-launch <launch-id> --as host:name
    bind an interrupted integration launch to its unique matching run
  run --handoff <run-id> --as host:name [--release-custody] [--json]
    continue a quota-stopped run held in hb custody on the next allowed profile of the same class
    (only with failover: true); --release-custody gives the held run back to its own recovery
  run hornbook-conflict --task ID --as host:name
    merge the integration branch into a claimed task branch that conflicts with it; an agent
    resolves the conflicted files and the files their code moved into, the finish gate refuses
    markers, other files or failing checks with a coordinator hand-off, and a passed run is
    delivered to hb/task/ID as a build is
  run hornbook-integrate --task ID --as host:name
    merge a VERIFY task in a worktree; the host checks it, updates
    the integration branch and records the verify receipt. Only the
    task's coordinator or PO may launch and finish it
  run --check <run-id> --as host:name [--reconcile | --close]
    integration: finish or retry; --reconcile settles, once, an update
    this clone pushed but the run cannot prove. The candidate is kept
    at refs/hb/integrate/<run>; --close, by the launch actor, ends a run
    that has not pushed, so the task can be launched again. See
    docs/workflows.md for the recovery
  lane prep <task>... | check | land --as host:name | status [--json] | drop
    integrate several VERIFY tasks as one batch: prep merges them in order on a
    temporary worktree (long prose lines word by word), check runs the release's
    checks once on the batch head, land pushes it and records one verify receipt
    per task. Only the coordinator or PO of every task may land; no task is accepted
    and no recheck is recorded: a reviewer records the recheck of a changed merge
  lane prep <task> --bootstrap-merge-suffix <text>
    start a one-task lane whose merge subject ends with <text>, only where the
    manifest at its start sets no integration.mergeMessageSuffix; a set value
    wins. The lane takes no other task and refresh refuses it: hb lane drop
  lane prep <task>... --by-pump
    mark the new lane as one hb pump prepared (preparedBy: pump in hb lane status
    --json); the pump drops such a lane once when its check was interrupted and
    nothing was pushed, then prepares a new one. hb pump --land passes it itself
  lane recheck --as host:name [--profile <id>]
    start hb run hornbook-recheck --head <merge> for every lane merge that has no
    recheck on the ledger, at most 4 at once, while hb lane check runs; waits and
    reports each task. It takes no lane lock, writes no lane state, records no recheck;
    --profile starts each run on that provider profile (default: as hb run does)
  lane split [<task>...]
    rebuild a lane that was not pushed without the named tasks, or with the
    first half of its tasks; a task whose merge conflicts is left out by prep
    with a hand-off file for its claimant
  lane refresh
    rebuild a lane that was not pushed on its branch's new tip when no commit
    the branch gained changes a file of the lane's tasks; run hb lane check again
  lane drop --give-up <task> --as host:name
    give up the verify receipt a lane landed in part owes a task; prints what the
    ledger then needs for it. The lane ends once no receipt is owed
  shape
    which of the project's files keep agents from working at once (lane conflicts, long shared files, slow
    checks) over the last 30 days, each with the hb-project-shape rule it breaks and one action; read only
  runs report [--days <n>] [--end <date>] [--json]
    report past runs by UTC day and workflow
  replay [--limit <n>] [--release <id>] [--json]
    re-derive the newest recorded runs' verdicts under a release's gates; exit 1 when one differs; read only
  ablate list [--json] | ablate plan --out <dir> [--json] | ablate report --full <work> --variants <dir> [--arm <name>] [--json]
    what each AGENTS.md ## section, hb-* skill and skill named by ablate.skills in hornbook.json is worth: list them
    with their size, write one variant per item with it absent (--out outside the project, new or empty), and compare
    one arm's replay cards (--arm, default harness) of the full set and each variant (pass rate, review rounds, wall
    time, cost; overall and per kind of work); cards of different graders are not compared; read only, no model call
  metrics [--since <date or timestamp>] [--until <date or timestamp>] | --change <release:ID|optimisation:O<n>|date:UTC-date-or-timestamp> [--window-days <n>] [--by day|week|release] | --view effort-ladder --step <workflow>.<step> --model <provider>/<model> | --view class-ladder --step <workflow>.<step> | --view provider --step <workflow>.<step> --class frontier|mid|light [--project <path>]... [--json]
    compare recorded runs across two adjacent UTC periods, or the periods either side of a named change, per model cohort and never pooled;
    --view sets cohorts side by side on purpose (cross-cohort comparison)
  profile <task> [--json] | profile --since <date or timestamp> [--json]
    a task's timeline: each stage stay's working, waiting and person-wait time, each run step's wall time, tokens,
    checks and tool-call time by kind; --since gives per-stage medians over tasks first DONE since then; read only
  guide                                 print the hb-guide skill for the active release
  ui [--project <dir>]... [--port <n>] [--legacy-console]  open one page with the named projects' backlog, stable task links and an Archon console link
  ui inspect <address> [--port <n>] [--out <dir>] [--tap <selector>] [--json]
    draw one page of a running hb ui at 1440 and 390 px in Light, Dark and Green, save a screenshot of each and list
    what is cut off, scrolls sideways, overlaps or lies under another element; exit 1 with any finding; read only
  task <command> ...                    backlog commands; hb task help lists them
  brief [--json] [--no-fetch] [--now <iso>] [--as host:name]
    the current state and next steps, and with --as your role here; read only
  watch --as host:name [--all] [--max <minutes>] [--every <seconds>]
    waits until something new needs the coordinator (an ended run, a decision wait, a lane stage, a refused landing),
    prints it as NEEDS COORDINATOR lines and exits 0; after --max minutes (30) with nothing new it exits 0; read only.
    With --all it waits on every run in flight instead: a PENDING: line per ended run not yet recorded and per
    decision wait when it starts, one CHANGED: line per run state change (full run IDs), lane lines as
    NEEDS COORDINATOR, and exits 0 when no run is running, pending or paused, or after --max minutes, always
    ending with RESULT: settled|needs-coordinator <ids>|active <ids>|unreadable; only settled means done;
    a run parked with hb run --park prints PARKED, leaves the wait and ends settled <n> parked
  events read --consumer host:name [--json]
    the project's events this consumer has not seen, oldest first, at most 50 (MORE: <n> unread when more wait);
    a new consumer gets the last 20; moves only this consumer's bookmark
  events wait --consumer host:name [--max <minutes>] [--every <seconds>]
    prints unread events at once; else (a new consumer starts at the feed's end) checks the feed every --every
    seconds (10) until events arrive or --max minutes (30) pass, ending with RESULT: <n> new|none and exit 0
  monitor start --as host:name [--every <seconds>] [--wait <seconds>]
    starts the project's one pump monitor, detached, unless one answers; it reads the pump's status file and lock every
    --every seconds (60), names the pump's state and writes each change to the event feed; it only reads
  monitor status [--json]
    whether a monitor runs, and the pump's state (idle, working, quota-held, stalled, stopped, unavailable) with its reason
  monitor stop --as host:name
    asks the project's monitor to end
  start [--as host:name] [--json] [--no-fetch]
    one screen that starts work: the project's goal, your roles and your next command; read only
  help [<command> | task <command>]     one command's usage and an example
  changes [--since <release>] [--json]  the policy rules and skills the active release changed for agents
  suggestions [--json]                  the harness suggestions queued on this machine; read only
  intake github --label <label> --as host:name [--json]
    file the open GitHub issues that carry the label (read with gh) as IDEA tasks
    labelled intake, through hb task intake: once per issue, at most 5 per call
  retro <run-id> [--file <n> --as host:name] [--json]
    the numbered proposals of a passed hornbook-retro run; --file files a task or bug proposal as an idea task
    (a bug labelled hb-bug, with its whole draft), once each; it never publishes and a workflow step cannot file
  optimise review --as host:name [--json]  measure each due optimisation entry, settle it and file the action for a new drop
  judge calibrate --as host:name [--count <n>] [--profile <id>] [--same-model] [--json]
    run the AI judge on accepted tasks whose outcome people know and report how often it agrees; within the day limit
  projects [--json]                     the projects this hb has run in: active release, last hb used, behind or current
  doctor --pointer                    print only the lines that point an AGENTS.md at hb, to append to it
  version, --version`;

// Gate 1 lets a project behind this hb keep working with a notice. An older hb or a checkout missing its integration
// branch's release made by this hb still refuses. Gate 2 advises on reads and refuses writes until an agent session
// runs hb start on this hb and release. The command also updates the user store's project list (hb projects).
function orientationGate(projectDir, name, rest, flags, called = process.argv.slice(2), personOnly = false) {
  return withLocalGit(() => localOrientationGate(projectDir, name, rest, flags, called, personOnly));
}

function withLocalGit(action, writeFree = false) {
  // The local gates run before route discovery. Even a promisor remote must stay untouched here.
  const local = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };
  if (writeFree) {
    Object.assign(local, { GIT_OPTIONAL_LOCKS: '0', GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' });
    for (const key of Object.keys(process.env)) if (key.toUpperCase().startsWith('GIT_TRACE')) local[key] = '0';
  }
  const saved = Object.keys(local).map((key) => [key, process.env[key]]);
  Object.assign(process.env, local);
  try { return action(); }
  finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function localOrientationGate(projectDir, name, rest, flags, called, personOnly, metricProject) {
  // First, before the release gate and also with no active release: a person's name is not for an agent session.
  const session = agentSession();
  const refusal = personNameRefusal({ actor: process.env.HB_ACTOR, command: called, name, session, project: projectDir });
  if (refusal) { console.error(refusal); process.exit(1); }
  if (personOnly) return;
  let active;
  try { active = metricProject ? metricProject.active : readActive(projectDir); } catch { return; }
  if (!active?.release) return;
  const me = metricProject ? metricProject.identity() : thisHb();
  if (!metricProject) {
    const listError = touchProject(projectDir, { me });
    if (listError) console.error(`hb: ${listError}; the command goes on`);
  }
  let gateIdentity = me;
  if (['run', 'deliver', 'lane'].includes(name)) {
    try {
      const bound = hostRelease(projectDir);
      const snapshot = hostPath(bound.builder);
      if (fs.realpathSync(builderRoot) === fs.realpathSync(snapshot)) {
        verifyHost(snapshot, bound.builder);
        gateIdentity = bound.builder;
      }
    } catch { /* An unverified host keeps the ordinary diagnostic. */ }
  }
  const gate = releaseGate({
    project: projectDir, active, cmd: name, args: rest, opts: flags, me: gateIdentity, as: flags.as,
    origin: () => hbOrigin(projectDir),
    agent: () => !!session && !session.unknown,
    writeFree: !!metricProject,
  });
  for (const line of gate.lines) console.error(line);
  if (gate.refuse) process.exit(1);
  // The way out of gate 1 passes gate 2 too (there the hb run forms that wait for, check or cancel a run count as reads),
  // or an agent could neither update the project nor orient.
  if (name !== 'run' && wayOut(name, rest, flags)) return;
  const check = orientation({ project: projectDir, release: active.release, activated: activatedAt(active), hb: hbId(me), reads: readsOnly(name, rest, flags), as: flags.as, session });
  for (const line of check.lines) console.error(line);
  if (check.refuse) process.exit(1);
  return { state: gate.state, identity: gateIdentity, active: JSON.stringify(active) };
}

// A drift entry (`modified: <path>`) for the task script or a rule: a path under either state folder.
const inStateScripts = (p) => STATE_DIRS.some((d) => p.includes(`${d}/bin/`) || p.includes(`${d}/rules/`));

// A global command in a home that holds no hb project (a settings file or state contents) has no project state to
// protect: a bare .git does not make the folder a project.
function guardProject(project, required = true, inspectStore = false) {
  try {
    const line = oldNamesNotice(project);
    const present = (file) => { try { fs.lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
    const projectFiles = [...MANIFEST_NAMES, STATE_DIRS[1]].some((name) => present(path.join(project, name)));
    const stateFiles = ['active.json', 'ledger.json', 'releases', 'build'].some((name) => present(path.join(project, STATE_DIRS[0], name)));
    if (required || projectFiles || stateFiles) assertStoreSeparate(project, userHome(), { inspectStore });
    if (line) console.error(line);
  } catch (e) { console.error(`hb: ${e.message}`); process.exit(1); }
}

function guardStagedGitContext() {
  try { guardWorkflowGitContext(process.env); }
  catch (e) { console.error(`hb: ${e.message}`); process.exit(1); }
}

// On a private route the installed task script must carry the split-routing marker before hb runs it (DH-1076).
function guardInstalledScript(project, config) {
  if (config.alias === 'origin' || !exists(statePath(project, 'bin/task.mjs'))) return;
  guardSplitRouting(statePath(project, 'bin/lib/remotes.mjs'), `the active release's task script in ${stateRel(project, 'bin')}`);
}

function guardStagedWorkflow(project, command, writesRefs = false) {
  try {
    const config = workflowConfig(project, routeGit);
    if (writesRefs) guardWorkflowWrite(config);
    guardWorkflowRemote(config.alias, command, !unroutedCommand(command));
    // The task script works from the checkout root on a private route; a project below it would get another state folder.
    if (config.alias !== 'origin' && fs.realpathSync(project) !== fs.realpathSync(config.checkout)) {
      throw new Error(`workflowRemote routing refused: hb ${command} runs from the checkout root on a private workflow route; select it with --project ${config.checkout}`);
    }
    if (!RELEASE_WAY_OUT.has(command)) guardInstalledScript(project, config);
  }
  catch (e) { console.error(`hb: ${e.message}`); process.exit(1); }
}

// hb task forwards to the project's pinned script, after checking it against the installed release.
const taskAt = process.argv.indexOf('task');
if (taskAt > 1 && process.argv.slice(2, taskAt).every((a, i, all) => a === '--project' || all[i - 1] === '--project')) {
  // --project may come before or after `task`; it is hb's option, so it is not passed on.
  const called = process.argv.slice(2);
  const flag = process.argv.indexOf('--project');
  const projectDir = path.resolve(flag > 1 ? process.argv[flag + 1] : '.');
  if (flag > taskAt) process.argv.splice(flag, 2);
  guardProject(projectDir);
  const staged = !['help', '--help'].includes(process.argv[taskAt + 1]);
  if (staged) guardStagedGitContext();
  const script = statePath(projectDir, 'bin/task.mjs');
  orientationGate(projectDir, 'task', [], {}, called, true);
  const hasScript = exists(script);
  if (hasScript) {
    // The release gate uses local evidence and can refuse without discovering a route.
    const asAt = process.argv.findIndex((a) => a === '--as' || a.startsWith('--as='));
    const asArg = asAt > 0 ? process.argv[asAt] : '';
    orientationGate(projectDir, 'task', process.argv.slice(taskAt + 1), { help: process.argv.includes('--help'), as: asAt > 0 ? (asArg === '--as' ? process.argv[asAt + 1] : asArg.slice(5)) : undefined }, called);
  }
  if (staged) guardStagedWorkflow(projectDir, 'task', taskWritesWorkflowRefs(process.argv.slice(taskAt + 1)));
  if (!hasScript) {
    if (noHarnessProject(projectDir)) { console.error(NO_HARNESS_LINE); process.exit(1); }
    console.error(`hb: this project has no backlog component; add it to ${manifestName(projectDir)} and activate`); process.exit(1);
  }
  const drift = verify(projectDir).filter(inStateScripts);
  if (drift.length) { console.error(`hb: the task script differs from the active release:\n  ${drift.join('\n  ')}`); process.exit(1); }
  // HB_PROJECT pins the script to the project whose release was just verified.
  const env = { ...process.env, HB_PROJECT: projectDir };
  // hb task direct refuses a task in a run that has not ended, which only Archon knows. The list goes to the verified
  // script in this process, as an option no environment variable can set.
  if (process.argv[taskAt + 1] === 'direct' && !process.argv.includes('--help')) {
    let live;
    try { live = [...new Set(listRuns(projectDir).filter((r) => !['completed', 'failed', 'cancelled'].includes(r.status)).map((r) => r.task).filter(Boolean))]; }
    catch (e) { console.error(`hb: cannot read this project's runs from Archon (${e.message}); nothing recorded`); process.exit(1); }
    const { run: runTask } = await import(pathToFileURL(script).href);
    const res = await runTask(process.argv.slice(taskAt + 1), { project: projectDir, env, cwd: process.cwd(), live, stdout: (s) => process.stdout.write(s), stderr: (s) => process.stderr.write(s) });
    await new Promise((resolve) => process.stdout.write('', () => process.stderr.write('', resolve)));
    process.exit(res.status);
  }
  const res = spawnSync(process.execPath, [script, ...process.argv.slice(taskAt + 1)], { stdio: 'inherit', cwd: projectDir, env, ...startEnv(env), windowsHide: true });
  process.exit(res.status ?? 1);
}

// Usage lines for `hb <command> --help`. Each names its command, so a help request for a handled command answers even
// when the command would refuse to run without arguments.
const HELP = {
  host: 'hb host import [--path source] [--check run-id]',
  runs: 'hb runs report [--days <n>] [--end <date>] [--json] | hb runs recent [--limit <n>] [--json]',
  shape: 'hb shape',
  replay: 'hb replay [--limit <n>] [--release <id>] [--json]',
  ablate: 'hb ablate list [--json] | hb ablate plan --out <dir> [--json] | hb ablate report --full <work> --variants <dir> [--arm <name>] [--json]',
  profile: 'hb profile <task> [--json] | hb profile --since <date or timestamp> [--json]',
  metrics: 'hb metrics [--since <date or timestamp>] [--until <date or timestamp>] | --change <release:ID|optimisation:O<n>|date:UTC-date-or-timestamp> [--window-days <n>] [--by day|week|release] | --view effort-ladder --step <workflow>.<step> --model <provider>/<model> | --view class-ladder --step <workflow>.<step> | --view provider --step <workflow>.<step> --class frontier|mid|light [--project <path>]... [--json]',
  init: 'hb init [--local-remote] [--as <host:name>]',
  extract: 'hb extract <folder> | hb extract --into <folder> [--component <id>]... [--key <name>]... [--policy]',
  apply: 'hb apply [--force] [--as host:name]',
  build: 'hb build [--bump patch|minor|major]',
  upgrade: 'hb upgrade [component...] [--locked] [--bump patch|minor|major] [--no-activate] [--no-probe] [--accept-replay <fingerprint> --reason <text>] [--as <host:name>]',
  release: 'hb release [--bump patch|minor|major] [--no-push] [--accept-release-commands] --as <host:name> [--json]',
  update: 'hb update [component...]',
  diff: 'hb diff <release-a> <release-b> [--json]',
  validate: 'hb validate <release-dir>',
  install: 'hb install <release-dir> [--no-activate]',
  activate: 'hb activate <release-id> [--force]',
  rollback: 'hb rollback [--to <release-id>] [--force]',
  uninstall: 'hb uninstall [--remove-records] | hb uninstall --all [--yes]',
  doctor: 'hb doctor [--json] | hb doctor --pointer',
  trust: 'hb trust <folder>...',
  probe: 'hb probe [--only <id>[,<id>]] [--paid] [--json] [--list]',
  outdated: 'hb outdated [--json]',
  deliverables: 'hb deliverables protect <file> --task <id> --as host:name | hb deliverables list [--task <id>] [--json]',
  store: 'hb store put <file> | hb store get <hash> <dest> | hb store verify [<hash>...] | hb store prune [--yes]',
  bench: 'hb bench [--resume] [--batch <k>] [--work <dir>] [--dataset <name> | --dataset-file <path>] [--instances <id>[,<id>] | --sample <n> [--seed <text>]] [--model <provider>/<model>] [--effort <level>] [--hb <path>] (HB_CLAUDE_CONFIG_DIR selects the Claude subscription login; subscription costs are list prices)',
  'bench-replay': 'hb bench-replay select [--source tests|landed] [--classes M,L] [--limit <n>] [--seed <text>] --out <file> [--json] | hb bench-replay validate --set <replay-set.json> [--task <id>] [--json] | hb bench-replay grade --set <replay-set.json> --task <id> --worktree <dir> [--json] | hb bench-replay run --set <replay-set.json> --work <dir> [--arms <arms.json>] [--model <provider>/<model>] [--effort <level>] [--cross-class] [--batch <k>] [--resume] [--approved <text>] [--json] | hb bench-replay run --plan --set <replay-set.json> [--arms <arms.json>] [--model <provider>/<model>] [--effort <level>] [--cross-class] [--json] (size, setups and estimated cost; starts nothing) | hb bench-replay report --work <dir> [--json]',
  report: 'hb report [--since <iso>] [--now <iso>] [--json] | hb report --flow [--per-task] [--since <iso>] [--now <iso>] [--json]',
  clean: 'hb clean [--archive] [--yes] [--json] | hb clean --records --older-than <days> [--yes] [--json]',
  tools: 'hb tools [--ref <ref>]',
  sync: 'hb sync',
  component: 'hb component add|remove|enable|disable|set ...',
  deliver: 'hb deliver <task> --as host:name [--admission text] [--digest sha256] [--profile <id>] | hb deliver --batch <task> <task>... --as host:name [--admission text] [--profile <id>]',
  lane: 'hb lane prep <task>... [--by-pump] | hb lane prep <task> --bootstrap-merge-suffix <text> | hb lane check | hb lane land --as host:name | hb lane status [--json] | hb lane drop [--give-up <task> --as host:name] | hb lane split [<task>...] | hb lane refresh | hb lane recheck --as host:name [--profile <id>]',
  promote: 'hb promote <task>... --to <branch>',
  soak: 'hb soak [<release-id>] [--work-fault <run-id>[,<run-id>...]]',
  cut: 'hb cut <commit> [--release <release-id>] [--since <commit-or-tag>] [--work-fault <run-id>[,<run-id>...]] [--urgent "<reason>"]',
  pump: 'hb pump --as host:name [--builds N] [--grooms M] [--once] [--cycles K] [--profile <id>] [--total N] [--land [--lane N]] [--continuous]',
  run: 'hb run <workflow> [message | --message-file path] [--task ID --as host:name] [--profile id] [--branch b] [--no-worktree] [--detach] [--preflight] | hb run --resume <run-id> --as host:name | hb run --adopt <run-id> --as host:name | hb run --wait <run-id> --as host:name | hb run --answer <run-id> --as host:name | hb run --check <run-id> --as host:name [--digest sha256 | --reverify] | hb run --cancel <run-id> | hb run --retire <run-id> --as host:name --reason "<why>" | hb run --park <run-id> --reason "<why>" --as host:name | hb run --handoff <run-id> --as host:name [--release-custody] | hb run --clear-route-hold <route> --as host:name',
  guide: 'hb guide',
  ui: 'hb ui [--project <dir>]... [--port <n>] [--legacy-console] | hb ui inspect <address> [--port <n>] [--out <dir>] [--tap <selector>] [--json]',
  brief: 'hb brief [--json] [--no-fetch] [--now <iso>] [--as host:name]',
  watch: 'hb watch --as host:name [--all] [--max <minutes>] [--every <seconds>]',
  events: 'hb events read --consumer host:name [--json] | hb events wait --consumer host:name [--max <minutes>] [--every <seconds>]',
  monitor: 'hb monitor start --as host:name [--every <seconds>] [--wait <seconds>] | hb monitor status [--json] | hb monitor stop --as host:name',
  version: 'hb version',
  changes: 'hb changes [--since <release>] [--json]',
  suggestions: 'hb suggestions [--json]',
  intake: 'hb intake github --label <label> --as host:name [--json]',
  retro: 'hb retro <run-id> [--file <n> --as host:name] [--json]',
  optimise: 'hb optimise review --as host:name [--json]',
  judge: 'hb judge calibrate --as host:name [--count <n>] [--profile <id>] [--same-model] [--json]',
  projects: 'hb projects [--json]',
  start: 'hb start [--as host:name] [--json] [--no-fetch]',
  help: 'hb help [<command> | task <command>]',
  task: 'hb task <command> [args] --as host:name; hb task help lists every backlog command',
};

// One example per command, printed under its usage by `hb help <command>` and `hb <command> --help`.
const EXAMPLE = {
  host: 'hb host import',
  runs: 'hb runs report --days 7',
  shape: 'hb shape (weekly, and after a landing batch that left a task out with a conflict)',
  replay: 'hb replay --release <candidate-release-id> --json',
  ablate: 'hb ablate list, then hb ablate plan --out ../ablation, replay the tasks once per variant, then hb ablate report --full ../replay/work --variants ../ablation [--arm <name>] (own skills via ablate.skills in hornbook.json; cards of different graders are not compared)',
  profile: 'hb profile APP-3; hb profile --since 2026-11-01 --json',
  metrics: 'hb metrics --since 2026-11-01 --until 2026-11-08 --by day; hb metrics --view effort-ladder --step hornbook-task.review --model claude/claude-opus-5-5',
  init: 'hb init --local-remote --as claude:setup',
  extract: 'hb extract ../acme-harness (prints the steps; run them from the project root); hb extract --into ../acme-harness --component review-skill --key checks --policy',
  apply: 'hb apply',
  build: 'hb build --bump patch',
  upgrade: 'hb upgrade --bump patch --as claude:coordinator',
  release: 'hb release --bump patch --as claude:dh-coordinator (a Hornbook source checkout with its own hb, or a downstream project, on its integration branch, level with origin; --no-push stops after the commit)',
  update: 'hb update',
  diff: 'hb diff <release-a> <release-b> (release ids under {state}/releases, or release directory paths)',
  validate: 'hb validate {state}/build/<release-id>, or hb validate --domain ../2d-game before tagging a domain harness',
  install: 'hb install {state}/build/<release-id>',
  activate: 'hb activate <release-id>',
  rollback: 'hb rollback',
  uninstall: 'hb uninstall (keeps the run records; --remove-records removes them; --all lists what hb keeps outside the project, --all --yes removes it)',
  doctor: 'hb doctor',
  trust: 'hb trust /path/to/shop /path/to/lab',
  probe: 'hb probe --list',
  outdated: 'hb outdated',
  deliverables: 'hb deliverables protect ~/Downloads/home-mockup.png --task APP-3 --as claude:coordinator',
  store: 'hb store put renders/intro/attempt-03.mp4 (prints sha256:<hex>), then hb store get sha256:<hex> attempt-03.mp4 in any worktree',
  bench: 'hb bench --dataset SWE-bench/SWE-bench_Verified --sample 10 --seed comparison --batch 2 --work ../bench-work --model claude/claude-haiku-5-5',
  'bench-replay': 'hb bench-replay select --classes M,L --limit 10 --seed first --out ../replay/replay-set.json, then hb bench-replay validate --set ../replay/replay-set.json, then hb bench-replay run --set ../replay/replay-set.json --work ../replay/work --batch 1, then hb bench-replay report --work ../replay/work',
  report: 'hb report --since 2026-11-10',
  clean: 'hb clean (lists; --yes removes; hb clean --archive --yes also archives and removes finished tasks\' stray worktrees)',
  tools: 'hb tools',
  sync: 'hb sync',
  component: 'hb component add my-flows workflows --local components/my-flows',
  deliver: 'hb deliver APP-3 --as claude:coordinator (admission defaults to auto below parallel.max; an authorized owner can require --admission for each launch with hb task set admission declared --channel "<why>" --as <owner>; with findings open delivery weighs them and prints the proposal and one command to confirm it: hb deliver APP-3 --as claude:coordinator --digest <sha256>; for an eligible unclaimed IDEA or REFINING task it returns fast-lane-proposed with the confirmation command; grooming or confirming the lane leads to approval-required when only PO approval is missing)',
  lane: 'hb lane prep APP-3 APP-4, then hb lane recheck --as claude:coordinator beside hb lane check, then hb lane land --as claude:coordinator; hb lane prep APP-5 --bootstrap-merge-suffix "[skip ci]" for the one task that adds integration.mergeMessageSuffix',
  promote: 'hb promote APP-3 APP-4 --to main',
  soak: 'hb soak (the active release), or hb soak hornbook-0.12.40 --work-fault 1a2b3c4d-0000-4000-8000-000000000000 for a blocked run that was the work\'s own fault',
  cut: 'hb cut 8d287a3e3f7d581da5fde6a4fb41cfa618494a4e, or hb cut <commit> --since v0.12.0 --urgent "fixes a data loss in hb clean"',
  pump: 'hb pump --as claude:coordinator --builds 3 --grooms 1',
  run: 'hb run hornbook-task --task APP-3 --as codex:worker-1, then hb run --wait <the run id it printed> --as codex:worker-1; a route held after a credits error is cleared with hb run --clear-route-hold claude/claude-sonnet-5-5 --as claude:coordinator',
  guide: 'hb guide',
  ui: 'hb ui --project /path/to/shop --project /path/to/lab --port 3090; hb ui inspect /p/shop/tasks --tap ".step"',
  brief: 'hb brief --as claude:coordinator',
  watch: 'hb watch --as claude:coordinator --max 30 (run it in the background; the host wakes you when it exits); hb watch --all --as claude:coordinator --max 120 waits on every run in flight',
  events: 'hb events wait --consumer claude:chat-2 (run it in the background; it exits on new output), then hb events read --consumer claude:chat-2 for more',
  monitor: 'hb monitor start --as claude:coordinator, then hb monitor status',
  version: 'hb --version',
  changes: 'hb changes --since hornbook-0.12.110',
  suggestions: 'hb suggestions --json',
  intake: 'hb intake github --label hb-intake --as claude:coordinator',
  retro: 'hb retro <run-id>, then hb retro <run-id> --file 2 --as claude:coordinator (an optimisation proposal goes to hb task optimise; an hb bug reaches GitHub only on a person\'s approval in chat)',
  optimise: 'hb optimise review --as claude:coordinator',
  judge: 'hb judge calibrate --as claude:coordinator --count 10 (prints the task count and estimated cost before the first judge run; docs/guide/judge.md)',
  projects: 'hb projects',
  start: 'hb start --as claude:coordinator',
  help: 'hb help deliver',
  task: 'hb task status APP-3 (hb help task claim shows one backlog command)',
};

// parseArgs throws on a malformed command line. That is a usage error: one line on stderr, no stack trace.
function usageFailure(err) {
  const text = String(err?.message ?? err);
  const unknownOption = /Unknown option '([^']+)'/.exec(text);
  if (unknownOption) return `unknown option '${unknownOption[1]}'`;
  const unexpected = /Unexpected argument '([^']+)'/.exec(text);
  if (unexpected) return `unexpected argument '${unexpected[1]}'`;
  return text.split('\n')[0];
}

const invocationStarted = Math.floor(performance.timeOrigin);
let opts, positionals;
try {
  const options = {
    version: { type: 'boolean' },
    days: { type: 'string' }, end: { type: 'string' }, until: { type: 'string' }, by: { type: 'string' }, change: { type: 'string' }, 'window-days': { type: 'string' }, view: { type: 'string' }, step: { type: 'string' }, class: { type: 'string' }, project: { type: 'string', multiple: true }, bump: { type: 'string' }, json: { type: 'boolean' }, force: { type: 'boolean' },
    locked: { type: 'boolean' }, 'no-activate': { type: 'boolean' }, 'no-push': { type: 'boolean' }, 'accept-release-commands': { type: 'boolean' }, 'accept-replay': { type: 'string' }, 'no-fetch': { type: 'boolean' }, to: { type: 'string' }, branch: { type: 'string' }, 'no-worktree': { type: 'boolean' }, claimed: { type: 'boolean' },
    detach: { type: 'boolean' }, cancel: { type: 'string' }, wait: { type: 'string' }, resume: { type: 'string' }, adopt: { type: 'string' }, answer: { type: 'string' }, 'recover-launch': { type: 'string' }, retire: { type: 'string' }, park: { type: 'string' }, reason: { type: 'string' }, since: { type: 'string' }, now: { type: 'string' }, ref: { type: 'string' },
    port: { type: 'string' }, task: { type: 'string' }, as: { type: 'string' }, admission: { type: 'string' }, check: { type: 'string' }, subject: { type: 'string' }, head: { type: 'string' }, digest: { type: 'string' }, git: { type: 'string' }, local: { type: 'string' }, path: { type: 'string' }, 'local-remote': { type: 'boolean' }, reconcile: { type: 'boolean' }, reverify: { type: 'boolean' }, close: { type: 'boolean' }, yes: { type: 'boolean' }, 'legacy-console': { type: 'boolean' },
    preflight: { type: 'boolean' }, 'require-step-boundary': { type: 'boolean' }, profile: { type: 'string' }, pointer: { type: 'boolean' }, flow: { type: 'boolean' }, 'per-task': { type: 'boolean' }, 'message-file': { type: 'string' }, help: { type: 'boolean', short: 'h' }, 'ignore-unreadable-runs': { type: 'boolean' }, 'clear-route-hold': { type: 'string' },
    batch: { type: 'boolean' }, builds: { type: 'string' }, grooms: { type: 'string' }, total: { type: 'string' }, cycles: { type: 'string' }, once: { type: 'boolean' }, land: { type: 'boolean' }, lane: { type: 'string' }, continuous: { type: 'boolean' },
    // A continuous pump's hand-over (DH-1606), internal and so in no help or usage line.
    'expect-release': { type: 'string' }, 'expect-hb': { type: 'string' }, 'carry-session': { type: 'string' },
    'work-fault': { type: 'string' }, urgent: { type: 'string' }, 'give-up': { type: 'string' }, 'bootstrap-merge-suffix': { type: 'string' }, 'by-pump': { type: 'boolean' }, label: { type: 'string' }, file: { type: 'string' }, handoff: { type: 'string' }, 'release-custody': { type: 'boolean' },
    limit: { type: 'string' }, domain: { type: 'boolean' }, release: { type: 'string' }, 'remove-records': { type: 'boolean' }, all: { type: 'boolean' }, archive: { type: 'boolean' }, records: { type: 'boolean' }, 'older-than': { type: 'string' },
    only: { type: 'string' }, paid: { type: 'boolean' }, list: { type: 'boolean' }, 'no-probe': { type: 'boolean' },
    dataset: { type: 'string' }, 'dataset-file': { type: 'string' }, instances: { type: 'string' }, sample: { type: 'string' },
    work: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' }, hb: { type: 'string' },
    into: { type: 'string' }, component: { type: 'string', multiple: true }, key: { type: 'string', multiple: true }, policy: { type: 'boolean' },
    max: { type: 'string' }, every: { type: 'string' }, consumer: { type: 'string' }, classes: { type: 'string' }, out: { type: 'string' }, tap: { type: 'string' }, full: { type: 'string' }, variants: { type: 'string' }, arm: { type: 'string' }, set: { type: 'string' }, worktree: { type: 'string' }, approved: { type: 'string' },
    count: { type: 'string' }, 'same-model': { type: 'boolean' },
  };
  const argv = process.argv.slice(2);
  // Other commands, including run, still take a run ID after --resume.
  const benchCommand = (argv.includes('bench') || argv.includes('bench-replay'))
    && ['bench', 'bench-replay'].includes(parseArgs({ args: argv, options, strict: false, allowPositionals: true }).positionals[0]);
  if (benchCommand) Object.assign(options, { resume: { type: 'boolean' }, batch: { type: 'string' }, seed: { type: 'string' }, source: { type: 'string' } });
  if (benchCommand && argv.includes('bench-replay')) Object.assign(options, { arms: { type: 'string' }, 'cross-class': { type: 'boolean' }, plan: { type: 'boolean' } });
  ({ values: opts, positionals } = parseArgs({ args: argv, options, allowPositionals: true }));
  const metricsOption = ['until', 'by', 'change', 'window-days', 'view', 'step', 'class'].find(key => Object.hasOwn(opts, key));
  if (metricsOption && positionals[0] !== 'metrics') throw new Error(`unknown option '--${metricsOption}'`);
  if (opts.batch === true && positionals[0] !== 'deliver') throw new Error("unknown option '--batch'");
  if (opts['bootstrap-merge-suffix'] !== undefined && positionals[0] !== 'lane') throw new Error("unknown option '--bootstrap-merge-suffix'");
  if (opts['by-pump'] !== undefined && positionals[0] !== 'lane') throw new Error("unknown option '--by-pump'");
  if (opts['per-task'] && positionals[0] !== 'report') throw new Error("unknown option '--per-task'");
  if (opts.file !== undefined && positionals[0] !== 'retro') throw new Error("unknown option '--file'");
  if (opts['work-fault'] !== undefined && positionals[0] !== 'soak' && positionals[0] !== 'cut') throw new Error("unknown option '--work-fault'");
  if (opts.urgent !== undefined && positionals[0] !== 'cut') throw new Error("unknown option '--urgent'");
  if (opts.tap !== undefined && (positionals[0] !== 'ui' || positionals[1] !== 'inspect')) throw new Error("unknown option '--tap'");
  if (opts.source !== undefined && positionals[0] !== 'bench-replay') throw new Error("unknown option '--source'");
  if (opts.domain && positionals[0] !== 'validate') throw new Error("unknown option '--domain'");
  const judgeOption = ['count', 'same-model'].find((key) => Object.hasOwn(opts, key));
  if (judgeOption && positionals[0] !== 'judge') throw new Error(`unknown option '--${judgeOption}'`);
  const extractOption = ['into', 'component', 'key', 'policy'].find(key => Object.hasOwn(opts, key));
  if (extractOption && positionals[0] !== 'extract') throw new Error(`unknown option '--${extractOption}'`);
  const handoffOption = ['expect-release', 'expect-hb', 'carry-session'].find((key) => opts[key] !== undefined);
  if (handoffOption && (positionals[0] !== 'pump' || !opts.continuous)) throw new Error(`unknown option '--${handoffOption}'`);
  if ((opts.records || opts['older-than'] !== undefined) && (positionals[0] !== 'clean' || !opts.records || opts.archive || !/^[1-9]\d*$/.test(opts['older-than'] ?? ''))) {
    throw new Error('usage: hb clean --records --older-than <days> [--yes] [--json], <days> a positive whole number, without --archive');
  }
} catch (err) {
  console.error(`hb: ${usageFailure(err)}; run: hb --help`);
  process.exit(2);
}
const [cmd, ...args] = positionals;
// `--project` repeats for `hb ui` and `hb metrics`; other commands use the last one given.
const namedProjects = opts.project === undefined ? [] : Array.isArray(opts.project) ? opts.project : [opts.project];
const project = path.resolve(namedProjects.at(-1) ?? '.');
// hb ui inspect reads no project, page server or ledger, so it runs in any folder (DH-1943).
if (!opts.help && cmd === 'ui' && args[0] === 'inspect') {
  const port = opts.port ?? '3090';
  if (args.length !== 2 || !/^\d+$/.test(port) || !(Number(port) >= 1 && Number(port) <= 65535) || opts.project !== undefined || opts['legacy-console']) {
    console.error('hb: usage: hb ui inspect <address> [--port <n>] [--out <dir>] [--tap <selector>] [--json], <n> a port from 1 to 65535');
    process.exit(2);
  }
  const code = await inspectCommand(args[1], { port: Number(port), out: opts.out, tap: opts.tap, json: Boolean(opts.json) });
  await new Promise((resolve) => process.stdout.write('', resolve));
  process.exit(code);
}
const globalCommand = opts.version || !cmd || ['version', 'projects', 'suggestions', 'help', 'trust'].includes(cmd);
const plainHelp = !cmd && opts.help;
// A command whose one folder argument is missing says how to call it, before any project or release is read.
if (!opts.help && cmd === 'validate' && opts.domain && args.length !== 1) { console.error('hb: usage: hb validate --domain <folder>'); process.exit(2); }
if (!opts.help && (cmd === 'validate' || cmd === 'install' || cmd === 'trust') && !args.length) { console.error(`hb: usage: ${HELP[cmd]}`); process.exit(2); }
if (!opts.help && cmd === 'deliver' && opts.batch === true && (args.length < 2 || opts.digest !== undefined)) {
  console.error(`hb: hb deliver --batch needs two or more task ids${opts.digest !== undefined ? ' and takes no --digest (confirm a weighing with hb deliver <task> --digest)' : ''}; usage: hb deliver --batch <task> <task>... --as host:name`);
  process.exit(2);
}
// hb metrics and hb profile only read, so they skip the project-wide gates and run their own per project below.
const metricsRead = cmd === 'metrics' || cmd === 'profile';
if (!plainHelp && !metricsRead) guardProject(project, opts.project !== undefined || !globalCommand, cmd === 'uninstall' && (opts['remove-records'] || (opts.all && opts.yes)));
if (!globalCommand && !opts.help && !metricsRead) guardStagedGitContext();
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
const toStderr = (line) => console.error(line);
const unreadOk = opts['ignore-unreadable-runs'] === true;

// hb start --as <actor>: the role card (the essential rules of every role the actor holds, from the role skills the
// project has installed), what changed since this agent session last ran hb start here, and the mark that this session
// now knows this hb and release. Printing it puts the rules into the agent's context; the skills hold the depth.
// write: stdout, or stderr under --json, where stdout holds the start screen's JSON.
function roleCard(script, write, plan) {
  const active = readActive(project);
  const env = { ...process.env, HB_PROJECT: project };
  const start = spawnSync(process.execPath, [script, 'start', '--as', opts.as, '--no-fetch', '--json'], { cwd: project, encoding: 'utf8', env, ...startEnv(env), windowsHide: true });
  let required = ['hb-guide'];
  try { required = JSON.parse(start.stdout).required ?? required; } catch { /* the screen above names them */ }
  const lines = ['role card: the rules of your roles in this release (read them; the skills named hold the detail)'];
  for (const skill of required.filter((s) => s !== 'hb-guide')) {
    // The copies the project really has, on either surface; the state folder's releases/ is absent in worktrees and fresh clones.
    const rel = [`.claude/skills/hb-delivery/skills/${skill}/SKILL.md`, `.agents/skills/${skill}/SKILL.md`, `.claude/skills/${skill}/SKILL.md`].find((r) => exists(path.join(project, r)));
    if (!rel) { lines.push(`--- ${skill}: this project's release ${active.release} does not have it yet; the coordinator gets it with hb upgrade --bump patch`); continue; }
    const body = fs.readFileSync(path.join(project, rel), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split('\n## Where the detail lives')[0];
    lines.push(`--- ${skill} (${rel})`, ...body.split('\n').filter((l) => l.trim() && !l.startsWith('# ')).slice(0, 25));
  }
  const me = hbId(thisHb());
  const session = agentSession();
  // The paths the reading list names: the copy of each required skill this project has, as the role card reads it.
  const pathOf = (skill) => (skill === 'hb-guide' ? ['.claude/skills/hb-guide/SKILL.md', '.agents/skills/hb-guide/SKILL.md'] : [`.claude/skills/hb-delivery/skills/${skill}/SKILL.md`, `.agents/skills/${skill}/SKILL.md`, `.claude/skills/${skill}/SKILL.md`]).find((r) => exists(path.join(project, r)));
  let screen = [];
  if (session && !session.unknown) {
    const before = plan?.before;
    if (plan?.change) {
      const coordinator = (coordinatorOf(project) ?? '').split(/,\s*/).includes(opts.as);
      screen = [before ? `what changed since ${before.release}, which this session knew${plan.change.noSnapshot ? " (the project's history holds no install record of it, so all of it counts as new)" : ''}:` : `this session has not run hb start in this project, so release ${active.release} is all new to it:`,
        ...startScreen(plan.change, { required, pathOf, coordinator, hbChanged: !!before && before.hb !== me })];
    } else if (plan) screen = [`what changed since ${plan.before?.release ?? 'none'} cannot be listed (${plan.error}); run hb changes`, ...readingList([...new Set(['hb-guide', ...required])].map(pathOf).filter(Boolean))];
    const marked = markOriented(session, { project, hb: me, release: active.release, actor: opts.as });
    // An agent inside WSL leaves a command in the background (nohup hb ... &); its shell exits and the relay adopts it,
    // so that command finds the project's relay session, not this one: mark that too (relay callers share it).
    if (!session.pseudo) markOriented({ pseudo: true }, { project, hb: me, release: active.release, actor: opts.as });
    lines.push(marked.error
      ? `hb cannot record that this agent session knows hb ${me} at ${active.release} (${marked.error}); commands that write print the notice instead of refusing`
      : `this agent session now knows hb ${me} at ${active.release}; after an hb update or a lost context, run hb start --as ${opts.as} again${session.pseudo ? ' (an agent reaching hb through a relay is kept per project: a lost context is not seen, so run it again yourself)' : ''}`);
  } else lines.push('no agent session found for this command, so nothing was marked (hb asks hb start only of a session it finds; an agent runs it from its own session)');
  write([...lines, ...screen].join('\n'));
}

// What this agent session's hb start has to tell it: null for the short screen (no agent session found, or one that
// already knows this release); else the mark it last made and the changes since it, or why they cannot be listed.
function changesPlan() {
  const session = agentSession();
  if (!session || session.unknown) return null;
  const before = lastMark(readSession(session, project), project);
  if (before?.release === readActive(project).release) return null;
  try { return { before, change: startChanges(project, { since: before?.release ?? null }) }; } catch (e) { return { before, error: e.message.split('\n')[0] }; }
}

// After an activation: what the release changed for agents (hb changes prints it again), how many runs still finish
// on the release they started on (nothing when none, or when Archon's run list cannot be read), and which runs in
// progress take a raised money cap or keep the higher old value when one is lowered (DH-1180).
function afterActivation(write) {
  try { for (const line of changesText(releaseChanges(project)).split('\n')) write(line); }
  catch (e) { write(`hb: what this release changed cannot be listed (${e.message.split('\n')[0]}); run hb changes`); }
  const n = runsInProgress(project);
  if (n > 0) write(finishingLine(n, readActive(project).release));
  limitsAfterActivation(write);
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
    const billings = runBillings(project);
    const { ids, unreadable } = runsHolding(project);
    if (unreadable) return;
    const line = activationLimitsLine(before, after, ids.map((id) => ({ id, live: billings.has(id) })));
    if (line) write(line);
  } catch { /* a limits record or the run list cannot be read: print nothing */ }
}

const invocationGate = metricsRead ? undefined
  : orientationGate(project, cmd, args, opts, process.argv.slice(2), !cmd || opts.version || cmd === 'trust' || noHarnessProject(project));
if (!globalCommand && !opts.help && !metricsRead) {
  const projects = cmd === 'ui' && namedProjects.length ? namedProjects.map((dir) => path.resolve(dir)) : [project];
  const writesRefs = cmd === 'deliver' || (cmd === 'lane' && args[0] === 'land') || (cmd === 'clean' && opts.yes) || (cmd === 'uninstall' && opts.all && opts.yes);
  const named = cmd === 'uninstall' && opts.all ? 'uninstall --all' : cmd;
  for (const dir of projects) guardStagedWorkflow(dir, named, writesRefs);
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
  // A pre-cutover run stays in the legacy home, so its owning home is found before the run is read (DH-1152). Without
  // one, the selected route answers and its refusal stands, as before.
  const found = runHomeFor(project, id);
  const detail = found ? found.detail : archonJson(project, ['workflow', 'get', id, '--verbose'], undefined, query.release);
  const artifacts = runArtifactsOf(detail, id);
  const file = artifacts && path.join(artifacts, 'provenance.json');
  let provenance;
  try { if (!file) throw new Error('no artifacts folder'); provenance = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch {
    // A run Archon still reports active may not have written it yet; only hb run --wait polls for it (untilStarted).
    // The starting error carries the run's detail and, only when Archon named an absolute transcript path, its file.
    // An ended run's error carries the detail too, so --check and --wait can record a launch failure (DH-1128).
    throw Object.assign(new Error(`run ${id} has no readable provenance; restore its recorded artifacts and retry`), ACTIVE.includes(detail.status) ? { starting: file, detail } : { detail });
  }
  const baseline = detail.checkout_baseline?.commit;
  if (!baseline || provenance.baseline !== baseline) throw new Error(`run ${id} has missing or mismatched baseline evidence; restore its recorded artifacts and retry`);
  // A hornbook-conflict run on a branch one release behind is bound to the integration head it merged (DH-1701).
  const bound = hostRelease(project, { baseline, provenance, ...conflictAnchor(project, id, detail) });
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

function hostSnapshot(builder) {
  const snapshot = hostPath(builder);
  if (!exists(snapshot)) return importHost(builderRoot, builder);
  return verifyHost(snapshot, builder);
}

// The parser of the host recorded for the release, so an older release is read the way its own builder wrote it. The
// snapshot is verified before its code is loaded, so what parses is the code the release names.
async function hostParser(snapshot, release) {
  try {
    const build = await import(pathToFileURL(path.join(snapshot, 'src/build.mjs')).href);
    const models = await import(pathToFileURL(path.join(snapshot, 'src/models.mjs')).href);
    return { checkGateRules: build.checkGateRules, checkSessionRules: build.checkSessionRules, parseNodes: models.parseNodes };
  } catch (e) {
    throw new Error(`host ${snapshot} cannot read the rendered workflows of release ${release} (${e.message}); restore the recorded host snapshot with hb host import`);
  }
}

async function verifiedHost(bound) {
  const snapshot = hostSnapshot(bound.builder);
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
  const child = spawn(process.execPath, [path.join(snapshot, 'bin/hb.mjs'), ...process.argv.slice(2)], { stdio: 'inherit', ...startEnv(), windowsHide: true });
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
  if (!['passed', 'blocked'].includes(r?.verdict) || typeof r.run !== 'string') return;
  // The check leaves these to hb clean: a blocked task run (for hb run --resume or --adopt), a blocked groom, a groom
  // Archon failed only for refused proposals a later round repaired (passed, but still failed in Archon), and a run
  // whose proposal still waits (an unconfirmed adjudication or recheck, a groom proposal that was not applied). hb clean
  // --yes applies its own rules to them, and those retire a failed run once hb recorded its blocked or repaired verdict.
  if ((r.verdict === 'blocked' && ['hornbook-task', 'hornbook-groom'].includes(currentWorkflow(r.workflow))) || r.outcome === 'refusal-repaired') return;
  if (r.proposal || r.recorded?.refused) return;
  try { for (const line of retireRun(project, r.run, r.workingPath)) console.error(`run ${r.run.slice(0, 8)}: ${line}`); }
  catch (e) { console.error(`run ${r.run.slice(0, 8)}: its worktree was not retired (${e.message.split('\n')[0]}); hb clean lists it`); }
}

// DH-897: what the record says beside its verdict, only when it has it: a groom Archon failed for a refused proposal that a later round repaired
// is recorded passed, and these keys show Archon's own status and the refused rounds.
const recordNotes = (r) => ({ ...(r.outcome && { outcome: r.outcome }), ...(r.archonStatus && { archonStatus: r.archonStatus }), ...(r.refusals && { refusals: r.refusals }), ...(r.quotaStops?.length && { quotaStops: r.quotaStops }) });
// The newest provider usage-limit stop the run recorded (DH-1172), as one plain line beside the JSON `quotaStops`.
const quotaNote = (r) => { if (r.quotaStops?.length) console.error(quotaLine(r.quotaStops.at(-1))); };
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

const commands = {
  host() {
    if (args.length !== 1 || args[0] !== 'import') throw new Error('usage: hb host import [--path source] [--check run-id]');
    const { builder } = opts.check ? hostForRun(opts.check).bound : hostRelease(project);
    show({ host: importHost(path.resolve(opts.path ?? builderRoot), builder) });
  },
  metrics: () => withLocalGit(() => {
    if (args.length || Object.keys(opts).some(key => !['since', 'until', 'by', 'project', 'json', 'change', 'window-days', 'view', 'step', 'class', 'model'].includes(key))) throw new Error(`usage: ${HELP.metrics}`);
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
    if (named) {
      const result = compareReport([...projects].map(([project, activation]) => ({ project, activation })), change, opts.by, invocationStarted);
      if (opts.json) show(result);
      else console.log(formatChange(result));
      return;
    }
    // DH-1331: only runs finished since the previous window opened are read; progress goes to stderr, never stdout.
    const since = windows.previous[0];
    const progress = (read, total) => {
      if (!read) console.error(`hb metrics: reading ${total} runs finished since ${iso(since)}`);
      else if (read % 100 === 0) console.error(`hb metrics: read ${read} of ${total} runs`);
    };
    const sources = [...projects].map(([project, activation]) => ({ project, sources: readMetricSources(project, activation, { since, progress }) }));
    if (spec) {
      const result = viewReport(sources, windows, spec);
      if (opts.json) show(result);
      else console.log(formatView(result));
      return;
    }
    const result = metricsReport(sources, windows, opts.by);
    if (opts.json) show(result);
    else console.log(formatMetrics(result));
  }, true),
  profile: () => withLocalGit(() => {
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
  }, true),
  shape: () => withLocalGit(() => {
    if (args.length || Object.keys(opts).some((key) => key !== 'project')) throw new Error(`usage: ${HELP.shape}`);
    // Progress goes to stderr, as hb metrics writes it: 30 days of run records can take minutes to read.
    const progress = (read, total) => { if (!read) console.error(`hb shape: reading ${total} runs of the last 30 days`); else if (read % 100 === 0) console.error(`hb shape: read ${read} of ${total} runs`); };
    console.log(formatShape(shapeReport(project, { now: invocationStarted, progress })));
  }, true),
  runs: () => {
    if (args.length === 1 && args[0] === 'recent') {
      if (opts.limit !== undefined && !/^[1-9]\d*$/.test(opts.limit)) throw new Error(`--limit needs a positive whole number, not "${opts.limit}"`);
      const result = recentRuns(project, { limit: Number(opts.limit ?? 20) });
      if (opts.json) show(result); else console.log(recentText(result));
      return;
    }
    if (args.length !== 1 || args[0] !== 'report') throw new Error('usage: hb runs report [--days <n>] [--end <date>] [--json]');
    const result = report(project, { days: opts.days, end: opts.end });
    if (opts.json) show(result); else console.log(formatReport(result));
  },
  replay: () => {
    if (args.length) throw new Error(`usage: ${HELP.replay}`);
    if (opts.limit !== undefined && !/^[1-9]\d*$/.test(opts.limit)) throw new Error(`--limit needs a positive whole number, not "${opts.limit}"`);
    const result = replayRuns(project, { limit: Number(opts.limit ?? 20), release: opts.release });
    if (opts.json) show(result); else console.log(replayText(result));
    if (!result.ok) process.exitCode = 1;
  },
  ablate: () => {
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
  init: () => {
    const result = initProject(project, { localRemote: opts['local-remote'], as: opts.as });
    const { items, note } = nextSteps(project, { manifestOnly: true });
    show({ ...result, nextSteps: items, nextStepsNote: note });
    // A validated private route gets its setup steps; the default route keeps the warning about a public origin.
    let route = null;
    try { const config = workflowConfig(project, routeGit); route = config.alias === 'origin' ? null : resolveWorkflowRoute(project, config, routeGit); }
    catch (e) { toStderr(`warn: ${e.message}; fix the remote or workflowRemote before hb apply`); route = false; }
    if (route) {
      toStderr(`private workflow route: ${remoteRoles(route).map((r) => `${r.alias}: ${r.role}`).join('; ')}.`);
      toStderr(`next: before hb apply, push the known code tip to the private integration branch (git push ${route.alias} <branch>); after hb apply and each hb upgrade, commit the setup or activation and push it to ${route.alias} only, never to origin. Every clone that works on the project needs the ${route.alias} remote and a current hb.`);
    } else if (route === null && !result.remote && hasUnmanagedOriginPushTarget(project)) {
      toStderr('warn: origin could be public. Hornbook uses origin for the hb/backlog ledger and hb/task/* branches. Check access to its push destinations before hb apply or ledger setup.');
    }
    if (typeof result.checksNote === 'string') toStderr(result.checksNote);
    toStderr(platformLine(result.platforms));
    if (result.models) toStderr(`models: ${result.models.set ? `modelSet "${result.models.set}"` : 'the default Codex gpt-6.1-terra'} (${result.models.reason}); to change it, edit "modelSet" in ${manifestName(project)}, then run hb build --bump patch and hb apply`);
    if (result.manifest === 'created') {
      toStderr(newProjectLimitsLine(project));
    }
    printNextSteps(items, note, toStderr);
    // After the JSON, so a clipped screen still shows them.
    toStderr(`next: check the checks hb init wrote into ${manifestName(project)}: the commands that test this project`);
    toStderr(`next: ${CODEX_QUESTION.before}`);
    // The ledger's first commit carries this name: an agent its own, a person at a terminal theirs.
    toStderr('next: hb apply --as <host>:<name> (your own name; a person at a terminal gives human:<their name>)');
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
    refuseShared(project, 'apply', retryArgs());
    const result = await applyProject(project, { force: opts.force, actor: opts.as, ignoreUnreadableRuns: unreadOk });
    const write = opts.json ? toStderr : (line) => console.log(line);
    if (opts.json) { show(result); printNextSteps(result.nextSteps, result.nextStepsNote, toStderr); } else printApply(result);
    if (!result.noop) afterActivation(write);
    for (const line of applyNext(result)) write(line);
  },
  async build() {
    refuseShared(project, 'build', retryArgs());
    const b = await buildRelease(project, { bump: opts.bump });
    if (b.modelSetIgnored) console.error(`modelSet ${b.modelSetIgnored} ignored: ${MODELS_FILE} takes precedence`);
    if (b.guideDiffers) console.error(`hb: ${b.id} is already built and keeps its guide; its guide documents differ. Bump the version (hb build --bump patch) to ship them.`);
    show({ release: b.id, dir: b.dir, unchanged: b.unchanged, modelSource: b.modelSource, sessionFallbacks: b.sessionFallbacks, lockDiff: b.diff });
  },
  async upgrade() {
    refuseShared(project, 'upgrade', retryArgs());
    const acceptReplay = opts['accept-replay'] !== undefined || opts.reason !== undefined ? { fingerprint: opts['accept-replay'], reason: opts.reason } : null;
    const r = await upgrade(project, { only: args, bump: opts.bump ?? 'minor', activateNow: !opts['no-activate'], locked: opts.locked, ignoreUnreadableRuns: unreadOk, actor: opts.as ?? process.env.HB_ACTOR, acceptReplay });
    if (opts.json) show(r);
    else console.log(formatUpgrade(r));
    if (upgradeExitCode(r)) process.exitCode = 1;
    else if (r.activated) afterActivation(opts.json ? toStderr : (line) => console.log(line));
    // A release whose Archon version was never probed re-checks the Archon findings once. The upgrade's result and
    // --no-activate say whether it got that far; a probe error never changes the upgrade's outcome, and under --json
    // its lines go to stderr so stdout stays valid JSON.
    const print = opts.json ? toStderr : (line) => console.log(line);
    const results = await probeAfterUpgrade(project, { noProbe: opts['no-probe'], noActivate: opts['no-activate'], result: r, print });
    for (const result of results) printRecord(result, print);
  },
  async release() {
    refuseShared(project, 'release', retryArgs());
    // The shared parser accepts these for other commands; ignored here, --no-activate would still release and push.
    if (args.length) throw new Error('hb release takes no arguments; nothing written');
    for (const key of ['no-activate', 'locked', 'no-probe', 'force', 'to', 'accept-replay', 'reason']) if (opts[key] !== undefined) throw new Error(`--${key} does not apply to hb release; nothing written`);
    const steps = await releaseProject(project, { actor: opts.as, bump: opts.bump ?? 'patch', push: !opts['no-push'], acceptReleaseCommands: opts['accept-release-commands'] === true });
    const failed = steps.some((s) => s.status === 'failed');
    if (opts.json) show({ ok: !failed, steps }); else console.log(formatRelease(steps));
    if (failed) process.exitCode = 1;
  },
  async update() {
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
  activate: () => { show(activate(project, args[0], { force: opts.force, ignoreUnreadableRuns: unreadOk })); afterActivation(toStderr); },
  rollback: () => { show(rollback(project, { to: opts.to, force: opts.force, ignoreUnreadableRuns: unreadOk })); toStderr(`Rollback changes active state and release-owned files, including ${stateRel(project, '.gitignore')}; the manifest and the lock remain as they were. Inspect git status and git diff, including your edits, before deciding what to keep.`); afterActivation(toStderr); },
  uninstall() {
    if (opts.yes && !opts.all) throw new Error('--yes goes with --all: hb uninstall --all lists what it would remove, hb uninstall --all --yes removes it; nothing was changed');
    if (opts.all) {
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
    let recovery;
    try { if (await recoverRelease(project)) recovery = 'active release rebuilt successfully'; }
    catch (err) { recovery = `active release rebuild failed: ${err.message}`; }
    const r = doctor(project, { records: true });
    if (recovery) r.warnings.push(recovery);
    if (opts.json) show(r);
    else printDoctor(r);
    if (r.drift.length) process.exitCode = 1;
  },
  // Read only: the trust steps a person takes in each named project folder, and the Claude config folder they apply to.
  // It prints them and performs none: no prompt, no setting, no process.
  trust() {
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
    const result = await outdatedReport(project);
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
  // The artifact store (DH-1648); file and dest paths are read from the folder hb runs in.
  store() {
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
    else throw new Error(`usage: ${HELP.store}`);
  },
  bench() {
    const result = bench(project, {
      dataset: opts.dataset, datasetFile: opts['dataset-file'], instances: opts.instances, sample: opts.sample,
      resume: opts.resume, batch: opts.batch, seed: opts.seed,
      work: opts.work, model: opts.model, effort: opts.effort, hb: opts.hb, print: toStderr,
    });
    console.log(result.report);
  },
  'bench-replay'() {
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
  clean() {
    if (opts.records) {
      if (opts.yes && process.env.HB_READONLY) throw new Error('hb clean --records --yes cannot run inside a workflow run (HB_READONLY is set)');
      const o = { olderThan: Number(opts['older-than']) };
      const r = opts.yes ? archiveRecords(project, o) : recordsPlan(project, o);
      if (opts.json) show(publicRuns(r)); else console.log(formatRecords(r));
      if (r.failed?.length) process.exitCode = 1;
      return;
    }
    // Phase lines go to stderr; per-item remove lines only under --json, as plain --yes prints each item on stdout.
    const progress = (s, item) => { if (!item || opts.json) process.stderr.write(`${s}\n`); };
    const r = opts.yes ? cleanRemove(project, { archive: opts.archive, progress, print: opts.json ? undefined : (s) => console.log(s) })
      : { ...cleanPlan(project, { archive: opts.archive, progress }), removed: [], failed: [] };
    if (opts.json) show(r);
    else if (!opts.yes) console.log(formatClean(r));
    if (r.failed.length) process.exitCode = 1;
  },
  async tools() {
    await recoverRelease(project);
    // --ref: the tool versions a ref's lock pins, for a pin upgrade that waits for its download (DH-1901); activates nothing.
    show(opts.ref === undefined ? await installTools(project) : await installRefTools(project, opts.ref, { release: activeRelease(project) }));
  },
  async sync() {
    await recoverRelease(project);
    const tools = await installTools(project);
    show({ tools, ...syncLocal(project), backlog: adoptBacklog(project) });
    toStderr('next: hb doctor');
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
  intake() {
    if (args[0] !== 'github' || args.length !== 1) throw Object.assign(new Error(`usage: ${HELP.intake}`), { exitCode: 2 });
    const r = intakeGithub(project, { label: opts.label, actor: opts.as ?? process.env.HB_ACTOR });
    if (opts.json) return show(r);
    for (const f of r.filed) console.log(`filed ${f.task} from ${f.source}`);
    for (const d of r.duplicates) console.log(`duplicate of ${d.task}: ${d.source}`);
    for (const i of r.invalid) console.log(`invalid event ${i.index}: ${i.reason}`);
    console.log(`read ${r.read} issues; ${r.left} left for the next call`);
  },
  // A retrospective's proposals (DH-1460): listed, or one filed as an idea task; nothing is published.
  retro() {
    if (args.length !== 1) throw Object.assign(new Error(`usage: ${HELP.retro}`), { exitCode: 2 });
    if (opts.file === undefined) {
      const list = retroList(project, args[0]);
      return opts.json ? show(list) : console.log(retroText(list));
    }
    const r = retroFile(project, args[0], opts.file, { actor: opts.as ?? process.env.HB_ACTOR });
    if (opts.json) return show(r);
    console.log(`filed proposal ${r.proposal} (${r.kind}) as ${r.task}${r.labels.length ? `, labelled ${r.labels.join(', ')}` : ''}: ${r.title}`);
    if (r.kind === 'bug') toStderr(`next: offer ${r.task} to a person in chat; file the GitHub issue only on their approval and record the link and their words in ${r.task}`);
  },
  // The optimisation log's due entries measured and settled, and a new drop's action filed (DH-1742).
  optimise() {
    if (args.length !== 1 || args[0] !== 'review') throw Object.assign(new Error(`usage: ${HELP.optimise}`), { exitCode: 2 });
    const r = optimiseReview(project, { actor: opts.as ?? process.env.HB_ACTOR });
    if (opts.json) show(r); else console.log(reviewText(r));
  },
  // The judge's agreement trial (DH-1975): judge runs on accepted tasks of known outcome; never a gate, no ledger write.
  async judge() {
    if (args.length !== 1 || args[0] !== 'calibrate') throw Object.assign(new Error(`usage: ${HELP.judge}`), { exitCode: 2 });
    const r = await calibrate(project, { count: opts.count, profile: opts.profile, sameModel: Boolean(opts['same-model']), actor: opts.as ?? process.env.HB_ACTOR }, { print: toStderr });
    if (opts.json) show(r); else console.log(calibrateText(r));
  },
  projects() {
    const rows = projectsList();
    if (opts.json) show({ projects: rows }); else console.log(projectsText(rows));
  },
  component() {
    const [sub, id, ...rest] = args;
    if (sub === 'add') addComponent(project, id, rest[0], { git: opts.git, local: opts.local, path: opts.path });
    else if (sub === 'remove') setComponent(project, id, null);
    else if (sub === 'enable') setComponent(project, id, { enabled: true });
    else if (sub === 'disable') setComponent(project, id, { enabled: false });
    else if (sub === 'set') setComponent(project, id, { [rest[0]]: JSON.parse(rest[1]) });
    else throw new Error(USAGE);
    console.log(`${manifestName(project)} updated; run hb build to produce a candidate`);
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
    const drift = verify(project).filter(inStateScripts);
    if (drift.length) throw new Error(`the task script differs from the active release: ${drift.join(', ')}`);
    if (opts.batch) {
      const batch = await onStderr(() => deliverBatch(project, args, opts.as ?? process.env.HB_ACTOR, { admission: opts.admission, profile: opts.profile }));
      show(batch);
      for (const l of batch.left ?? []) console.error(`hb: left out ${l.task}: ${l.reason}${l.nextAction ? `; next: ${l.nextAction}` : ''}`);
      if (batch.outcome === 'blocked') {
        process.exitCode = 1;
        console.error(`hb: blocked: ${batch.reason}; next: ${batch.nextAction}`);
      }
      return;
    }
    const result = await onStderr(() => deliver(project, args[0], opts.as ?? process.env.HB_ACTOR, { admission: opts.admission, digest: opts.digest, profile: opts.profile }));
    show(result);
    if (result.outcome === 'blocked') {
      process.exitCode = 1;
      console.error(`hb: blocked: ${result.reason}; next: ${result.nextAction ?? `run hb deliver ${args[0]} --as <host>:name again from a terminal that can see the stop`}`);
    }
  },
  // A batch of reviewed tasks: merged in order, checked once, landed together (src/lane.mjs).
  async lane(host = null) {
    const [sub, ...tasks] = args;
    if (!['prep', 'check', 'land', 'status', 'drop', 'split', 'refresh', 'recheck'].includes(sub) || (!['prep', 'split'].includes(sub) && tasks.length) || (opts['give-up'] !== undefined && sub !== 'drop') || (opts['bootstrap-merge-suffix'] !== undefined && sub !== 'prep') || (opts['by-pump'] !== undefined && sub !== 'prep')) throw Object.assign(new Error(`usage: ${HELP.lane}`), { exitCode: 2 });
    // A recheck changes no lane state, so it needs no release recovery: it only starts hb run hornbook-recheck.
    if (!['status', 'recheck'].includes(sub)) {
      await (host ? host.recoverRelease : recoverRelease)(project);
      const drift = (host ? host.verify : verify)(project).filter(inStateScripts);
      if (drift.length) throw new Error(`the task script differs from the active release: ${drift.join(', ')}`);
    }
    if (host) await host.revalidate();
    const r = sub === 'recheck' ? await laneRecheck(project, { actor: opts.as ?? process.env.HB_ACTOR, profile: opts.profile }) : sub === 'prep' ? lanePrep(project, tasks, { bootstrapSuffix: opts['bootstrap-merge-suffix'] ?? null, byPump: opts['by-pump'] === true }) : sub === 'check' ? laneCheck(project) : sub === 'status' ? laneStatus(project) : sub === 'drop' ? laneDrop(project, { giveUp: opts['give-up'] ?? null, actor: opts.as ?? process.env.HB_ACTOR })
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
  async pump() {
    if (args.length) throw new Error(`usage: ${HELP.pump}`);
    const count = (flag, least) => {
      if (opts[flag] === undefined) return undefined;
      if (!/^\d+$/.test(opts[flag]) || Number(opts[flag]) < least) throw new Error(`--${flag} needs a whole number${least ? ` of at least ${least}` : ''}, not "${opts[flag]}"`);
      return Number(opts[flag]);
    };
    const limits = { builds: count('builds', 0), grooms: count('grooms', 0), total: count('total', 1), cycles: count('cycles', 1), once: opts.once };
    if (limits.total !== undefined && opts.land) throw new Error("--total cannot go with --land: a lane's rechecks start runs the pump does not count");
    for (const flag of ['cycles', 'once']) if (opts.continuous && opts[flag] !== undefined) throw new Error(`--continuous cannot go with --${flag}: a continuous pump has no cycle limit`);
    // DH-1725: --lane sets the landing batch size for this pump, over pump.lane in hornbook.json.
    const lane = opts.lane === undefined ? undefined : /^\d+$/.test(opts.lane) ? Number(opts.lane) : NaN;
    if (lane !== undefined && opts.land !== true) throw new Error('--lane goes only with --land: it sets how many tasks one landing batch takes');
    if (lane !== undefined && !laneSizeOk(lane)) throw new Error(`--lane needs a whole number from 1 to ${LANE_MAX}, not "${opts.lane}"`);
    await recoverRelease(project);
    const drift = verify(project).filter(inStateScripts);
    if (drift.length) throw new Error(`the task script differs from the active release: ${drift.join(', ')}`);
    const actor = opts.as ?? process.env.HB_ACTOR;
    if (opts.continuous) {
      // The chain's first pump carries its own agent session; a successor carries the one it was given (DH-1606).
      const own = opts['carry-session'] === undefined && agentSession();
      const carried = opts['carry-session'] !== undefined ? parseSession(opts['carry-session']) : own?.pid || own?.pseudo ? own : null;
      await continuousPump(project, actor, { builds: limits.builds, grooms: limits.grooms, total: limits.total, profile: opts.profile, land: opts.land === true, lane,
        carried, expectRelease: opts['expect-release'], expectHb: opts['expect-hb'] });
    }
    else await observePump(project, actor, { ...limits, profile: opts.profile, land: opts.land === true, lane });
  },
  async run(readOnlyResult) {
    const actor = opts.as ?? process.env.HB_ACTOR;
    const given = (k) => opts[k] !== undefined;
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
    // Clearing a credits hold writes only the project state folder, so it needs neither an active release nor Archon.
    if (given('clear-route-hold')) {
      if (args.length || ['detach', 'check', 'wait', 'digest', 'subject', 'head', 'task', 'branch', 'no-worktree', 'reconcile', 'reverify', 'close', 'recover-launch', 'preflight', 'resume', 'adopt', 'retire', 'park', 'reason', 'cancel', 'require-step-boundary'].some(given)) {
        throw new Error('--clear-route-hold takes only a provider route and --as host:name');
      }
      if (!actor) throw new Error('--clear-route-hold <route> needs --as host:name: the actor clearing the hold');
      const route = String(opts['clear-route-hold']);
      if (!/^[^/\s]+\/\S+$/.test(route)) throw new Error(`--clear-route-hold needs a provider route such as claude/claude-sonnet-5-5, not ${JSON.stringify(route)}`);
      console.log(clearHold(project, route) ? `cleared ${route}` : `nothing was held on ${route}`);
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
    if (opts.reconcile && !opts.check) throw new Error('--reconcile goes with --check <run-id>');
    if (opts.close && !opts.check) throw new Error('--close goes with --check <run-id>');
    if (opts.reverify && !opts.check) throw new Error('--reverify goes with --check <run-id>');
    if (opts.subject !== undefined && opts.check) throw new Error('--subject goes with a new run; --check takes the subject from the run');
    if (opts.head !== undefined && opts.check) throw new Error('--head goes with a new run; --check takes the captured head from the run');
    if (opts['recover-launch'] !== undefined) {
      if (args.length || ['detach', 'check', 'wait', 'digest', 'subject', 'head', 'task', 'branch', 'no-worktree', 'reconcile', 'reverify', 'close', 'preflight'].some(given)) throw new Error('--recover-launch takes only a launch id and --as');
      return show(recoverLaunch(project, opts['recover-launch'], actor, () => allRunsJson(project, ['workflow', 'runs', '--limit', '1000'])));
    }
    if (opts.preflight) {
      // Read only: the release's rendered workflows and shipped estimate, the injected sign-in probe and the same
      // launch checks a real run makes. No Archon process, run record or model call is started here. A release folder
      // missing from this checkout (a worktree holds tracked files only) is rebuilt locally, as a run would rebuild it.
      if (!args.length) throw Object.assign(new Error('usage: hb run <workflow> --preflight [--task ID --as host:name]'), { exitCode: 2 });
      await recoverRelease(project);
      const report = preflightReport(project, args[0], {
        task: opts.task, actor, subject: opts.subject, head: opts.head, branch: opts.branch, message: fileMessage ?? args.slice(1).join(' '), noWorktree: opts['no-worktree'], claimed: opts.claimed, env: process.env, auth: agentAuth, requireStepBoundary, profile: opts.profile,
      });
      for (const line of report.lines) console.log(line);
      if (!report.ok) process.exitCode = 1;
      return;
    }
    if (!readOnlyResult && !protectedLaunchOf(project, opts.check ?? opts.wait)) await recoverRelease(project);
    if (opts.wait === undefined && !opts.check) {
      const revalidate = async () => {
        const active = readActive(project);
        if (invocationGate?.active && invocationGate.active !== JSON.stringify(active))
          throw new Error('active release changed during launch selection; retry after activation is committed');
        const host = await selectedHost();
        if (fs.realpathSync(builderRoot) !== fs.realpathSync(host)) throw new Error('active host changed; retry on the verified release');
        const me = invocationGate?.identity ?? thisHb();
        const gate = releaseGate({ project, active, cmd, args, opts, me, as: actor, origin: () => hbOrigin(project) });
        if (gate.refuse) throw new Error(gate.lines.join('\n'));
        const newer = upstreamReleases(project, integrationBranch(project)).find(upstream =>
          !upstream.contained && upstream.release !== active.release && releaseOrder(me, upstream) !== 'newer');
        if (newer) throw new Error(`this checkout is behind ${newer.name}; bring it up to date and retry`);
      };
      const d = await launchDetached(project, args[0], fileMessage ?? args.slice(1).join(' '), { revalidate, branch: opts.branch, noWorktree: opts['no-worktree'], task: opts.task, actor, subject: opts.subject, head: opts.head, claimed: opts.claimed, requireStepBoundary, profile: opts.profile });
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
    const r = readOnlyResult ?? (opts.wait !== undefined ? (recovery ? await checkRun(project, opts.wait, actor, { recovery }) : await waitRun(project, opts.wait, actor))
      : await checkRun(project, opts.check, actor, { digest: opts.digest, reconcile: opts.reconcile, close: opts.close, reverify: opts.reverify, recovery, timing: checkTiming }));
    if (checkTiming) checkTiming.record = performance.now() - recordStart;
    if (r.operatorStop) return showOperatorStop(r);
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
      if (r.proposal && r.artifacts && exists(path.join(r.artifacts, 'proposal.json'))) references.push({ kind: 'run', value: `${r.run}:proposal.json` });
      const delivery = r.recorded?.delivery;
      const blockers = (r.problems ?? []).map((message) => ({ message, references }));
      if (['failed', 'blocked'].includes(r.verdict) && !blockers.length) blockers.push({ message: `Run status is ${r.status}; no problem details recorded`, references });
      if (r.ownerGone) blockers.push({ message: r.message, references });
      if (r.verdict === 'paused') blockers.push({ message: r.decisionWait ? `Paused for a coordinator decision${r.decisionWait.items?.length ? `: ${r.decisionWait.items.join('; ')}` : ''}` : 'Run is paused', references });
      if (r.recorded?.refused) blockers.push({ message: `Recording refused (run ${r.run}, verdict ${r.verdict}): ${r.recorded.refused}`, references });
      if (delivery?.outcome === 'refused') blockers.push({ message: `Delivery refused: ${delivery.reason}`, references });
      const check = `hb run --check ${r.run} --as <you>`;
      const next_action = r.ownerGone ? waitCommand(r.run, actor ?? '<you>')
        : r.verdict === 'running' ? `Check again later: ${check}`
        : r.verdict === 'paused' && r.decisionWait ? `Answer the paused decision once every item is recorded: hb run --answer ${r.run} --as ${actor ?? '<you>'}`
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
    else if (r.verdict === 'paused') console.log(`paused: open the run in hb ui, then run hb run --check ${r.run} --as <you>`);
    else if (r.verdict !== 'passed') process.exitCode = 1;
    // The recorded task's next step for this actor, as every write words it; on stderr, so stdout keeps the run's JSON.
    groomNext(r, actor);
    if (stopNext(r, actor)) console.error(stopNext(r, actor));
    if (r.recorded?.task && actor) {
      try { for (const s of taskScript(project, ['next-step', r.recorded.task, '--no-fetch', '--as', actor, '--json']).steps) for (const l of s.lines) console.error(`next: ${l}`); } catch { /* advice only */ }
    }
  },
  // Prints the agent guide the active release carries. The text is the release's copy, not the builder's.
  async guide() {
    await recoverRelease(project);
    const id = readActive(project).release;
    if (!id) throw new Error('no active release in this project; run hb apply first');
    const found = readRelease(project, id);
    if (found.missing) throw new Error(`release ${id} is not installed in ${project}; run hb apply`);
    // A damaged folder is repaired by moving it aside and rebuilding it: install never replaces a stored release with the same id.
    if (found.mismatch) throw new Error(`release ${id} fails its content hash: a file in ${releasePath(project, id)} no longer matches the hash it was built with. Move that folder out of ${stateRel(project, 'releases')} (keep it for review), then run hb sync: it rebuilds the release for the current commit from the manifest and the lock, and checks it against the active release.`);
    process.stdout.write(readGuide(found.dir));
  },
  async ui() {
    // DH-1599: the restart facts let the page's Restart dashboard button replace this process with the same hb program.
    const restart = { execve: process.execve, execPath: process.execPath, execArgv: process.execArgv, entry: process.argv[1] };
    process.exitCode = await openUi(namedProjects, { port: opts.port === undefined ? 3090 : Number(opts.port), legacyConsole: Boolean(opts['legacy-console']), restart, startWaitMs: 1000, hostLoad: readHostLoad });
  },
  // Read only: the state a new session needs. Every part either answers or says why it could not.
  async brief() {
    const now = isoTime('--now', opts.now) ?? new Date().toISOString();
    const harness = !noHarnessProject(project);
    // DH-1386: Archon's run list is read from now on, beside the ui read and the task script inside brief().
    const archon = harness ? prefetchedArchon(project) : undefined;
    const ui = harness ? await uiState(project) : undefined;
    // DH-1597: the pump monitor's line, read like ui; it reuses the brief's Archon client for the runs.
    const monitor = harness ? await briefMonitor(project, { archon }) : undefined;
    const result = brief(project, { fetch: !opts['no-fetch'], now, as: opts.as ?? (process.env.HB_ACTOR || null), ui, monitor, archon });
    if (opts.json) show(result);
    else console.log(briefText(result, now));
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
    if (!['read', 'wait'].includes(sub) || rest.length) throw new Error(`usage: ${HELP.events}`);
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
  start() {
    if (noHarnessProject(project)) return console.log(NO_HARNESS_TEXT);
    const script = statePath(project, 'bin/task.mjs');
    if (!exists(script)) throw new Error(`this project has no backlog component; add it to ${manifestName(project)} and activate`);
    const res = spawnSync(process.execPath, [script, 'start', ...(opts.as ? ['--as', opts.as] : []), ...(opts['no-fetch'] ? ['--no-fetch'] : []), ...(opts.json ? ['--json'] : [])],
      { cwd: project, encoding: 'utf8', env: { ...process.env, HB_PROJECT: project }, ...startEnv({ ...process.env, HB_PROJECT: project }), windowsHide: true });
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
      if (opts.json) show({ release, origin: originLine(origin), ...(origin.warning && { warning: origin.warning }), guidance: message });
      else console.log(`${versionLine(builderIdentity())}; ${originLine(origin)}${origin.warning ? `\nwarning: ${origin.warning}` : ''}\n${message}`);
      if (opts.as) {
        const session = agentSession();
        if (session && !session.unknown) {
          const mark = markOriented(session, { project, hb: hbId(thisHb()), release, actor: opts.as });
          if (!session.pseudo) markOriented({ pseudo: true }, { project, hb: hbId(thisHb()), release, actor: opts.as });
          if (mark.error) toStderr(`hb cannot record orientation: ${mark.error}`);
        }
      }
      return;
    }
    // An agent session that knew another release (or none) is told what changed, counted on the first line and listed after the role card.
    const plan = opts.as ? changesPlan() : null;
    const count = plan?.change ? countLine(plan.change) : null;
    // The first line says which hb ran: the project's own or the shared one, and which the project chose.
    const origin = hbOrigin(project);
    if (!opts.json) console.log(`${versionLine(builderIdentity())}; ${originLine(origin)}${count ? `; ${count}` : ''}${origin.warning ? `\nwarning: ${origin.warning}` : ''}`);
    else if (count) toStderr(count);
    process.stdout.write(res.stdout ?? '');
    // A script older than this hb does not check which role skills its release installed: say so, with the update.
    if (!opts.json && res.status === 0 && !fs.readFileSync(script, 'utf8').includes('missingSkills')) console.log(OLDER_RELEASE);
    process.stderr.write(res.stderr ?? '');
    process.exitCode = res.status ?? 1;
    if (!opts.as) return;
    if (res.status === 0) roleCard(script, opts.json ? toStderr : (text) => console.log(text), plan);
    else toStderr(`hb: this session was NOT marked as knowing release ${readActive(project).release}: the start screen failed (exit ${res.status ?? 'none'}, above)${opts['no-fetch'] ? '' : '; offline, add --no-fetch'}; run hb start --as ${opts.as} again`);
  },
  version: () => show({ builder: builderIdentity(), activeHarness: readActive(project).release }),
};

// `hb --version` prints one line before any command dispatch; `hb version` keeps its JSON. A help request comes first.
// `hb help <command>` asks the same as `hb <command> --help`; `hb help task <command>` asks the task script.
// The command within edit distance 2 of a mistyped one (a transposition counts as one edit; a prefix of a command counts as one), or none.
function nearest(word, names) {
  const dist = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return b.startsWith(a) ? Math.min(1, d[a.length][b.length]) : d[a.length][b.length];
  };
  const [best] = names.map((n) => [n, dist(word, n)]).sort((x, y) => x[1] - y[1] || x[0].length - y[0].length);
  return best && best[1] <= 2 && best[1] < word.length ? best[0] : null;
}
const asked = opts.help || cmd === 'help';
const helpFor = cmd === 'help' ? args[0] : cmd;
// --version keeps its one line on stdout; where this hb comes from goes to stderr.
// The version line on stdout; on stderr the same version with where hb comes from, so a shell or wrapper that keeps only
// one of the two streams still shows the version.
const handler = asked ? undefined : opts.version ? () => { const line = versionLine(builderIdentity()); console.log(line); toStderr(`${line} ${originLine(hbOrigin(project)).replace(/^hb /, '')}`); } : Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
if (asked) {
  const script = helpFor ? statePath(project, 'bin/task.mjs') : null;
  if (!helpFor) { console.log(USAGE); process.exitCode = 0; }
  else if (helpFor === 'task' && cmd === 'help' && args[1] && exists(script)) {
    process.exitCode = spawnSync(process.execPath, [script, 'help', args[1]], { stdio: 'inherit', cwd: project, env: { ...process.env, HB_PROJECT: project }, ...startEnv({ ...process.env, HB_PROJECT: project }), windowsHide: true }).status ?? 1;
  } else if (Object.hasOwn(HELP, helpFor)) {
    // The command's own lines of USAGE follow: each form, what it does and who may run it (hornbook-integrate, --close ...).
    const lines = USAGE.split('\n');
    const own = lines.flatMap((l, i) => {
      if (!new RegExp(`^ {2}${helpFor}\\b`).test(l)) return [];
      const more = [];
      for (let j = i + 1; j < lines.length && /^ {4}\S/.test(lines[j]); j++) more.push(lines[j]);
      return [l, ...more];
    });
    console.log([`usage: ${HELP[helpFor]}`, ...own, `example: ${EXAMPLE[helpFor].replaceAll('{state}', stateName(project))}`].join('\n'));
    process.exitCode = 0;
  }
  else { console.error(`hb: unknown command '${helpFor}'; run: hb --help`); process.exitCode = 2; }
} else if (!handler && cmd) {
  const near = nearest(cmd, Object.keys(HELP));
  console.error(`hb: unknown command '${cmd}'${near ? `; did you mean ${near}?` : ''}; run: hb --help`);
  process.exitCode = 2;
} else if (!handler) {
  console.log(USAGE);
} else {
  try {
    if (opts.admission !== undefined && cmd !== 'deliver') throw new Error('--admission applies only to hb deliver');
    if (opts.profile !== undefined && !['run', 'deliver', 'pump'].includes(cmd) && !(cmd === 'lane' && args[0] === 'recheck') && !(cmd === 'judge' && args[0] === 'calibrate')) throw new Error('--profile applies only to hb run, hb deliver and hb pump');
    if (opts.answer !== undefined && cmd !== 'run') throw new Error('--answer applies only to hb run');
    if (opts.lane !== undefined && cmd !== 'pump') throw new Error('--lane applies only to hb pump --land');
    if (opts.digest !== undefined && cmd !== 'deliver' && cmd !== 'run') throw new Error('--digest applies only to hb deliver and hb run --check');
    if (opts['require-step-boundary'] && cmd !== 'run') throw new Error('--require-step-boundary applies only to hb run');
    // A dry-run flag never reaches deliver, lane or pump, which would launch, merge and record (DH-1608).
    if (opts.preflight && cmd !== 'run') throw new Error('--preflight applies only to hb run <workflow>');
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
      // A missing active release is rebuilt from the recorded manifest and lock before a host is chosen, as the run
      // and deliver handlers did before selecting a host; the rebuild is accepted only at the recorded content hash.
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
        retainedDetail = selected.detail;
        snapshot = await verifiedHost(selected.bound);
        // Finished historical grooms, ordinary failed-task checks and completed task runs whose retained host refuses the
        // committed active release's tools (DH-1712) use the verified reader. Other older runs keep their recorded host;
        // unqualified engine or inconsistent historical evidence refuses before recording.
        const ordinary = !args.length && !['wait', 'digest', 'reconcile', 'close', 'reverify', 'detach', 'preflight', 'task', 'branch', 'no-worktree', 'subject', 'head'].some((k) => opts[k] !== undefined);
        const taskRun = selected.detail.id === opts.check && currentWorkflow(selected.detail.workflow_name) === 'hornbook-task' && selected.provenance.run === opts.check && selected.provenance.workflow === selected.detail.workflow_name;
        const recoverTask = taskRun && (selected.detail.status === 'failed' || (selected.detail.status === 'completed' && selected.bound.release.id !== readActive(project).release && await retainedToolsRefusal(snapshot, selected.query) !== null));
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
          if (!ordinary) throw new Error('historical recovery supports only ordinary --check and --as');
          const active = readActive(project);
          const found = readRelease(project, active.release);
          if (found.missing || found.mismatch || found.release.id !== active.release || found.release.content !== active.content || found.release.lockFingerprint !== active.lockFingerprint) throw new Error('active query engine release is missing or changed');
          const reader = boundReader(recoveryBinding(project, selected.query, found, selected.bound));
          const detail = reader.read(['workflow', 'get', opts.check, '--verbose']);
          if (detail.id !== opts.check || detail.workflow_name !== selected.detail.workflow_name || detail.status !== selected.detail.status || selected.provenance.run !== opts.check || selected.provenance.workflow !== selected.detail.workflow_name) throw new Error('historical run evidence changed before recording');
          const workflow = workflowFile(selected.bound.dir, detail.workflow_name);
          if (!exists(workflow)) throw new Error('historical recovery cannot verify the recorded workflow contract');
          const workflowText = fs.readFileSync(workflow, 'utf8');
          if (!reviewContract(workflowText)) throw new Error('historical recovery cannot verify the recorded workflow contract');
          const message = String(detail.user_message ?? '');
          const task = message.match(/^Backlog task (\S+) /)?.[1];
          const journal = statePath(project, 'runs.jsonl');
          const launches = exists(journal) ? fs.readFileSync(journal, 'utf8').split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }) : [];
          const proof = launches.filter((row) => row.run === opts.check && row.workflow === detail.workflow_name && row.deliveryLaunch).at(-1)?.deliveryLaunch;
          if (!opts.as && !process.env.HB_ACTOR) throw new Error('historical recovery needs --as host:name');
          const fullMessage = workflowText.includes('gate.mjs run-message') ? recordedFullMessage(runArtifacts(detail, opts.check), message) : message;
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
      } else snapshot = await selectedHost(opts.wait ?? opts.check);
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
        await handler({ laneLand: lane.laneLand, recoverRelease: build.recoverRelease, verify: installed.verify, revalidate });
      }
      else if (fs.realpathSync(builderRoot) !== fs.realpathSync(snapshot)) {
        // A release built before hb lane existed has a host without it; that host would only print the usage text.
        if (cmd === 'lane' && !exists(path.join(snapshot, 'src/lane.mjs'))) throw new Error('the active release was built by a builder without hb lane; build and activate a release with a current builder (hb upgrade), then run hb lane again');
        if (retainedDetail) await runRetainedCheck(snapshot, retainedDetail);
        else {
          if (cmd === 'deliver' && opts.profile !== undefined && !hostForwardsProfile(snapshot)) throw new Error('the active release host cannot forward --profile to its deliveries; build and activate a release with a current builder (hb upgrade), or run hb deliver without --profile. Nothing was claimed or launched');
          if (cmd !== 'lane' || args[0] === 'land') requireWorkflowPushGuard(snapshot);
          else requireSplitHost(snapshot);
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
    } else {
      if (cmd === 'run' && opts.check && opts.json) show({ run: opts.check, status: null, verdict: 'blocked', problems: err.problems ?? [err.message], recorded: null, actionable: { blockers: [{ message: err.message, references: [] }], next_action: `Inspect run ${opts.check} and its available evidence.`, references: [] } });
      console.error(`hb: ${err.message}`);
      process.exitCode = err.exitCode ?? 1;
    }
  } finally {
    const line = checkTiming && checkTimingLine(checkTiming);
    if (line) console.error(line);
  }
}
