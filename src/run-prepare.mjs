// Prepares a run: its target, the capacity, the sign-ins and holds, and the environment it starts in.
import { piCatalog } from './pi-catalog.mjs';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { harnessGitConfig, personalFiles, precheck, restoreBaseView, workflowBaseView } from './archon-gitconfig.mjs';
import { capsLine, chargeMode, dayRefusal, releaseLimits } from './limits.mjs';
import { HB_VAR, claudeConfig, claudeEnv, namedFolder } from './claude-config.mjs';
import { onDeepseek } from './models.mjs';
import { PROTECTED_PROFILE_REFUSAL, piChildVars, profileEnv, profileLine, profileRecord, resolveRunProfile } from './provider-profiles.mjs';
import { readActive, readRelease, releasePath, surfaceDrift } from './project.mjs';
import { recordRefusal } from './retrospect.mjs';
import { releaseTarget, routeOf } from './release-target.mjs';
import { INTEGRATE, launchIntegrate, runGitEnv } from './integrate.mjs';
import { providerGap, pinnedRtk } from './tools.mjs';
import { agentCliProblem, agentPoolEnv, claudeConfigFiles, stepEnv } from './node-env.mjs';
import { exists, git, hashFile, readJson, storeDir, writeJsonAtomic } from './util.mjs';
import { archonBase } from './archon-home.mjs';
import { builderRoot } from './identity.mjs';
import { currentWorkflow, workflowFile, sharedWorkflowFile, workflowLayout, WORKFLOW_LAYOUT, workflowMigration, manifestName } from './names.mjs';
import { ACTIVE, listedBuild, deferredLaunch, taskLaunchInventory, taskIdInRun } from './task-launch.mjs';
import { withProgress } from './progress.mjs';
import { diskCheck } from './disk-capacity.mjs';
import { committedState } from './committed-state.mjs';
import { KEY_VAR, claudeKey } from './step-boundary-claude.mjs';
import { boundaryAdmission, boundaryLine, boundaryDotenv, stageBoundary } from './step-boundary.mjs';
import { claudeAccount, codexAccount, holdRefusal, holdsForWorkflow, launchHoldDomain } from './route-hold.mjs';
import { quotaStop } from './quota-admission.mjs';
import { setupStep } from './setup-saved.mjs';
import { signInStop } from './sign-in.mjs';
import { checkTryoutStart, TRYOUT } from './tryout.mjs';
import { LIST_MS, engineListings, hasDatabase, listEnv, withSavedWhole } from './run-listings.mjs';
import { CLAIMED_LINE, deepseekReader, runBillings, writeDeliveryLine } from './verdict-recording.mjs';
import { fetchBranch, filer, ledgerTip, onRoute, routeId, runRoute, taskScript } from './task-branch.mjs';
import { briefPointer, checkRunMessage, preflightRun, prepareMessage, refuseUnsaved, removeMessageFile, removeTempDir, requireRunActor, runMessageRoute, verifyLaunchSource } from './run-preflight.mjs';
import { effortLines, modelFree, profileSteps, runEffort, taskEffort, withEffort, workflowSteps, writeWorkflowSource } from './run-effort.mjs';
import { launchEstimateLines } from './run-preflight-report.mjs';
import { activeRelease, archonBinFor, archonEnv, archonJson, archonTry, launchEnv, noCheckWarnings, resumeFirst, runChargeMode, staleRuns } from './archon.mjs';
import { releaseHas } from './release-whole.mjs';
import { ADJUDICATE, CONFLICT, JUDGE, RECHECK } from './run-proposal.mjs';
import { homeDay, todaySpend, withProtectedSpend } from './run-costs.mjs';
import { abandonAdvice, appendAdvice, releaseCommand } from './run-cancel.mjs';
import { poolArtifacts, taskFastLane } from './run-resume.mjs';
import { settleFailedLaunch } from './run-start.mjs';

// The environment of the Archon process a run starts. HB_CLI is the absolute entry point of the CLI that started the
// run, so a node whose shell cannot find hb on PATH can run it with node; an inherited value is replaced, so the
// variable can never be redirected to another CLI. HB_ARCHON is the absolute Archon binary the run uses, for a gate
// that reads the run's own node states; an inherited value is replaced the same way. An inherited
// HB_INTEGRATION_BRANCH is kept when hb run knows no task integration branch, so a --task-less run can be pointed at
// one; `plain` stays for hb's own queries. HB_WORKFLOW_REFS names the tracking-ref prefix of a private workflow route,
// where a step reads the ledger, task and integration branches; it is never inherited, so a step on the origin route
// reads refs/remotes/origin as before. HB_PUMP_ROUTE binds the pump's own commands, not a run's steps (DH-2616).
export function runChildEnv(env, origin, integration, refs, bin) {
  const { HB_STEP_BOUNDARY_SELECTION: _protectedInput, HB_WORKFLOW_REFS: _inherited, HB_ARCHON: _inheritedArchon, HB_PUMP_ROUTE: _pumpRoute, ...ordinary } = env;
  return { ...ordinary, HB_READONLY: origin, HB_CLI: path.join(builderRoot, 'bin/hb.mjs'), ...(bin && { HB_ARCHON: bin }), ...(integration && { HB_INTEGRATION_BRANCH: integration }), ...(refs && { HB_WORKFLOW_REFS: refs }) };
}

// The HB_READONLY a run's steps get: origin's URL, or 1 without one; on a private route the route's opaque identity, which
// the task script and the orientation gate match against the route they resolve themselves (no URL in the environment).
export const readOnlyValue = (project, route) => route.key ? `hb-workflow:${route.key}` : git(project, 'remote', 'get-url', 'origin').stdout.trim() || '1';

// Launch checks, in order, before any Archon process starts: the subject rule, the adjudication pre-checks and findings
// selection (where no work launches nothing), then the run's preflight, the daily spend limit and the provider environment.
// Foreground runs and --detach both come through here.
// The default run branch: the workflow, the time and the process id, so it ends in digits (hb clean recognises it) and two
// launches in one millisecond from different processes still differ.
export const managedBuildBranch = (branch, workflow) => {
  const match = /^hb\/(.+)-\d+$/.exec(branch ?? '');
  return !!match && currentWorkflow(match[1]) === 'hornbook-task' && (!workflow || match[1] === workflow);
};

export const branchName = (workflow, now = Date.now(), pid = process.pid) => `hb/${workflow}-${now}${pid}`;

// A saved whole list as the home's own answer to `workflow runs`, for this project alone or with --all.
function wholeAnswer({ runs, scoped }, all) {
  const listed = new Set(scoped);
  const rows = all ? runs : runs.filter((r) => listed.has(r.id));
  return { runs: rows, total: rows.length, ...(!all && !scoped && { scopeFallback: true }) };
}

// DH-2794: the older homes' rows for a start. The list hb brief saved answers for a home whose database is among the
// unchanged marks; nothing is saved here, so any other home is asked live at every start.
export function otherEngineTaskRows(project, task, release) {
  const rows = [];
  for (const { entry, marks, saved } of withSavedWhole(project, [], release)) {
    if (entry.selected) continue;
    rows.push(...taskLaunchInventory(project, task, (dir, args) => saved && hasDatabase(marks)
      ? wholeAnswer(saved, args.includes('--all'))
      : archonTry(entry.bin, dir, [...args, '--json'], LIST_MS, listEnv(entry))));
  }
  return rows;
}

// The builds that count against parallel.max, for hb run and for hb deliver.
export function buildCount(rows, pending) {
  const unlisted = new Map(pending);
  let count = 0;
  for (const row of rows) {
    if (currentWorkflow(row.workflow_name) !== 'hornbook-task') continue;
    const task = taskIdInRun(row.user_message);
    const slot = unlisted.get(task);
    if (row.id && slot && listedBuild(slot, row)) unlisted.delete(task);
    if (ACTIVE.includes(row.status)) count++;
  }
  return count + unlisted.size;
}

// Check both limits before publishing the build place. A refused contender
// must never appear in the next contender's count.
export function checkBuildCapacity(project, task, release, guardedTaskLaunch, pending) {
  const answered = args => guardedTaskLaunch?.listings?.get(JSON.stringify(args));
  if (pending) {
    const { parallelMax } = taskScript(project, ['status', task, '--json']);
    if (!Number.isSafeInteger(parallelMax) || parallelMax < 1) throw deferredLaunch('cannot establish parallel.max; inspect task status and retry');
    const count = buildCount(guardedTaskLaunch.rows.filter(row => !row.attributionUnknown), pending);
    if (count >= parallelMax) throw deferredLaunch(`parallel.max ${parallelMax} reached (${count} builds active or starting); retry when a place opens`);
  }
  const scoped = [...pending ?? []].filter(([, slot]) => slot.project === path.resolve(project));
  const dir = releasePath(project, release.id), file = path.join(dir, 'task-run-limit.json');
  const warning = taskRunLimitCheck(releaseHas(dir, file) ? readJson(file) : undefined, (limit) => answered(['workflow', 'runs', '--limit', String(limit)]) ?? archonJson(project, ['workflow', 'runs', '--limit', String(limit)], undefined, release), scoped);
  if (warning) console.error(warning);
}

export function taskRunLimitCheck(config, list, pending) {
  if (config === undefined) return null;
  if (!config || typeof config !== 'object' || Array.isArray(config) || !Number.isSafeInteger(config.limit) || config.limit <= 0 || !['warn', 'refuse'].includes(config.mode) || Object.keys(config).some((k) => !['limit', 'mode'].includes(k)))
    throw new Error('taskRunLimit in the manifest requires a positive integer limit and mode warn or refuse');
  let count;
  try {
    for (let limit = 1000; limit <= 100000; limit *= 10) {
      const res = list(limit);
      if (!Array.isArray(res?.runs) || res.scopeFallback === true || !Number.isInteger(res.total) || res.total < res.runs.length) throw new Error('incomplete inventory');
      if (res.runs.length === res.total) {
        if (res.runs.some((r) => typeof r?.workflow_name !== 'string' || ![...ACTIVE, 'paused', 'completed', 'failed', 'cancelled'].includes(r.status))) throw new Error('invalid inventory');
        count = buildCount(res.runs, pending);
        break;
      }
      if (res.runs.length < limit) break;
    }
  } catch { /* unavailable inventory */ }
  const diagnostic = count === undefined ? `task-run limit ${config.limit}: active count unknown (incomplete or unavailable Archon project inventory)` : count >= config.limit ? `task-run limit ${config.limit} reached: active count ${count}` : null;
  if (diagnostic && config.mode === 'refuse') throw new Error(`hb: ${diagnostic}; nothing launched`);
  return diagnostic && `hb: warning: ${diagnostic}`;
}

// Archon returns only the newest rows; a complete baseline proves that a later owned run is new even after PID reuse.
export function completeRunListing(list, first) {
  for (let limit = 1000; limit <= 100000; limit *= 10) {
    const res = limit === 1000 && first ? first : list(limit);
    if (!Array.isArray(res?.runs) || res.scopeFallback === true || !Number.isInteger(res.total) || res.total < res.runs.length) break;
    if (res.runs.length === res.total) return res.runs;
    if (res.runs.length < limit) break;
  }
  throw new Error('cannot establish complete Archon run inventory');
}

export function workflowEstimate(estimate, workflow) {
  return estimate?.workflows?.[workflow] ?? Object.entries(estimate?.workflows ?? {})
    .find(([name]) => currentWorkflow(name) === currentWorkflow(workflow))?.[1];
}

export function refuseObsoleteWorkflow(project, workflow) {
  const replacement = currentWorkflow(workflow);
  if (replacement === workflow || workflowLayout(project, 'installed') !== WORKFLOW_LAYOUT ||
      !exists(workflowFile(project, replacement, 'installed'))) return;
  throw new Error([
    `Workflow ${workflow} was renamed. Run hb run ${replacement} with the same arguments.`,
    ...workflowMigration(manifestName(project)),
  ].join('\n'));
}

export const leadingTaskId = (message) => String(message ?? '').trim().match(/^([A-Za-z][A-Za-z0-9]*-\d+)(?:\s|$)/)?.[1] ?? null;

// A groom whose message starts with a task ID is the --task groom of that ID, the rest of the message its notes (DH-2251).
// A message with a "Claimed groom:" line is left as it is, so preflight still refuses it as claimed-line.
export function groomRunTarget(workflow, task, message) {
  const id = !task && currentWorkflow(workflow) === 'hornbook-groom' && !new RegExp(`^${CLAIMED_LINE}`, 'm').test(message ?? '') ? leadingTaskId(message) : null;
  return id ? { task: id, message: String(message).trim().slice(id.length).trim() } : { task, message };
}

export function positionalTaskHint(workflow, message) {
  const kind = currentWorkflow(workflow);
  if (!['hornbook-task', INTEGRATE, ADJUDICATE, RECHECK, CONFLICT, TRYOUT].includes(kind)) return null;
  const id = leadingTaskId(message);
  return id ? `Found a positional task ID for ${workflow}. Pass --task ${id}.` : null;
}

export function validateRunTargetOptions(workflow, { task, subject, head }) {
  const kind = currentWorkflow(workflow);
  if (subject !== undefined && kind !== ADJUDICATE && kind !== RECHECK) throw new Error(`--subject is only for ${ADJUDICATE} or ${RECHECK}`);
  if (head !== undefined && kind !== RECHECK) throw new Error(`--head is only for ${RECHECK}`);
  if (kind === JUDGE && !task) throw new Error(`${JUDGE} needs --task`);
  if (kind === RECHECK) {
    if (!task) throw new Error(`${RECHECK} needs --task`);
    if (!['task', 'code'].includes(subject ?? '')) throw new Error(`${RECHECK} needs --subject task or code`);
    if (subject === 'task' && head !== undefined) throw new Error('--head is only for --subject code');
  }
}

export function selectRecheckTarget(project, task, subject, head) {
  const sel = taskScript(project, ['recheck-target', task, '--subject', subject, ...(head !== undefined ? ['--head', head] : []), '--no-fetch', '--json']);
  if (sel.condition === 'PAUSED') throw new Error(`${task} is paused; nothing to recheck`);
  return sel;
}

export function validateProtectedForm(workflow, { task, subject, head, branch, claimed, message, noWorktree }) {
  if (workflow !== RECHECK || subject !== 'code' || !task || branch !== undefined || claimed || message || noWorktree) {
    throw new Error('--require-step-boundary needs a fresh hornbook-recheck --task ID --subject code in a private worktree');
  }
  validateRunTargetOptions(workflow, { task, subject, head });
}

// `seam` replaces the pinned-input and boundary checks of boundaryAdmission, for offline tests only; no command line or
// environment reaches it.
export function protectedAdmission(project, env = process.env, seam = {}) {
  const unavailable = (reason, providers = {}, provider = 'codex') => {
    const off = { available: false, reason };
    return { ...off, provider, providers: { pi: { available: false, reason: 'only Codex and Claude are supported' }, codex: off, claude: off, ...providers, [provider]: off } };
  };
  try {
    const { id } = activeRelease(project);
    const { release, dir } = readRelease(project, id);
    if (!release) return unavailable('the installed release could not be verified');
    const steps = workflowSteps(dir, RECHECK, release, 'release');
    const decision = boundaryAdmission({ release, releaseDir: dir, steps, env, ...seam });
    if (!decision.available) return decision;
    refuseUnsaved(project, 'HEAD');
    const status = git(project, 'status', '--porcelain');
    if (!status.ok || status.stdout.trim() || surfaceDrift(project).length) return unavailable('the trusted launch checkout must be clean and hold the active release', decision.providers, decision.provider);
    const baseline = git(project, 'rev-parse', '--verify', 'HEAD^{commit}').stdout.trim();
    if (!/^[a-f0-9]{40,64}$/.test(baseline)) return unavailable('the trusted launch checkout has no exact HEAD', decision.providers, decision.provider);
    const tree = git(project, 'ls-tree', '-z', '--name-only', baseline);
    const archonTree = git(project, 'ls-tree', '-z', '--name-only', baseline, '--', '.archon/');
    if (!tree.ok || !archonTree.ok || tree.stdout.split('\0').some(boundaryDotenv) ||
        archonTree.stdout.split('\0').some((name) => boundaryDotenv(name.slice('.archon/'.length)))) {
      return unavailable('the trusted launch checkout must be free of committed dotenv input', decision.providers, decision.provider);
    }
    const configs = git(project, 'ls-tree', '--name-only', baseline, '--', '.archon/config.yaml', '.archon/config.yml');
    if (!configs.ok || configs.stdout.trim()) return unavailable('the protected route requires the default Archon project configuration', decision.providers, decision.provider);
    const source = workflowFile(project, RECHECK, 'installed');
    if (hashFile(source) !== hashFile(workflowFile(dir, RECHECK)) ||
        hashFile(sharedWorkflowFile(project, 'gate.mjs', 'installed')) !== hashFile(sharedWorkflowFile(dir, 'gate.mjs'))) {
      return unavailable('the review workflow differs from the installed release', decision.providers, decision.provider);
    }
    return { ...decision, release, dir, baseline, step: steps[0] };
  } catch (error) { return unavailable(error.message); }
}

export function protectedSelection(project, task, head, covered, script) {
  const fetched = git(project, 'fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*');
  if (!fetched.ok) throw new Error('cannot fetch authoritative refs for the protected recheck');
  if (!git(project, 'show-ref', '--verify', '--quiet', 'refs/remotes/origin/hb/backlog').ok) {
    throw new Error('the authoritative ledger branch is missing; nothing to recheck');
  }
  return taskScript(project, ['recheck-target', task, '--subject', 'code', '--ref', 'origin/hb/backlog',
    ...(head !== undefined ? ['--head', head] : []), ...(covered ? ['--covered', covered] : []), '--json'], { script });
}

function prepareProtectedRun(project, workflow, options) {
  validateProtectedForm(workflow, options);
  const decision = protectedAdmission(project, process.env, options.admission);
  if (!decision.available) throw new Error(boundaryLine(decision));
  if (decision.note) console.error(boundaryLine(decision));
  const { release, dir, approved, baseline, step } = decision;
  const selection = protectedSelection(project, options.task, options.head, undefined, path.join(dir, 'bin/task.mjs'));
  if (selection.condition === 'PAUSED') throw new Error(`${options.task} is paused; nothing to recheck`);
  if (!selection.work) return { noWork: { status: 'no-work', verdict: 'no-work', problems: [], recorded: null,
    message: `${options.task} has no selected finding and no uncovered code target; nothing to recheck (${selection.reason})` } };
  const limits = releaseLimits(dir);
  const dayBefore = todaySpend(project);
  const refusal = dayRefusal(dayBefore, limits);
  if (refusal) throw new Error(refusal);
  // A protected recheck stages its checkout in the store's step-boundary folder, not in the Archon home (DH-1552).
  const disk = diskCheck(dir, path.join(storeDir(), 'step-boundary'));
  if (!disk.ok) throw new Error(`${disk.line}; nothing launched`);
  console.error(disk.line);
  // The Claude key goes to the supervisor's helper only; it is read again here and must still be the key admission approved.
  let supervisorEnv;
  if (approved.route === 'claude') {
    if (claudeKey(process.env, release).digest !== approved.key.digest) throw new Error(`${KEY_VAR} changed after admission; nothing launched`);
    supervisorEnv = { [KEY_VAR]: process.env[KEY_VAR] };
  }
  const boundary = stageBoundary(project, options.launchId, { ...approved, workflowFile: workflowFile(dir, workflow) }, selection, baseline);
  const message = `${selection.id} code ${selection.head} --hb-protected-recheck`;
  const billing = runChargeMode(release, process.env, workflow);
  const control = { ...boundary, release: release.id, lockFingerprint: release.lockFingerprint, builder: release.builder,
    ...step, route: approved.route, workflow, message, billing };
  writeJsonAtomic(path.join(boundary.dir, 'launch.json'), control);
  return { boundary: control, supervisorEnv, limits, dayBefore, billing, message, ledgerBefore: selection.ledger };
}

export function prepareRun(project, workflow, message, options) {
  return withProgress(() => prepareRunBody(project, workflow, message, options));
}

// The release selector's refusal for an explicit --profile, raised before a claim or a launch asks for it (DH-1171): the
// same resolution a launch makes, for each AI workflow the caller may start. Nothing is started or recorded.
export function checkProfileSelection(project, workflows, requested, env = process.env) {
  const release = activeRelease(project);
  for (const workflow of workflows) {
    let steps = [];
    try { steps = workflowSteps(project, workflow); } catch { /* not a rendered harness workflow */ }
    resolveRunProfile(release, releasePath(project, release.id), { workflow, requested, steps, env });
  }
}

// Delivery checks the same subscription before taking ownership of a READY task.
export function buildQuotaStop(project, profile, env = process.env) {
  const workflow = 'hornbook-task';
  let installed;
  try { installed = workflowSteps(project, workflow); } catch { return null; }
  if (!installed.length) return null;
  const release = activeRelease(project);
  const selection = resolveRunProfile(release, releasePath(project, release.id), { workflow, requested: profile, steps: installed, env });
  if (selection) return quotaStop(release, selection, profileSteps(project, release, selection), profileEnv(selection, env).env);
  return quotaStop(release, null, installed, claudeEnv(claudeConfig(release.archon, env), env).env);
}

// The step a setup never pushed still needs before a run is cut from the workflow remote, or null (DH-3065). Another
// checkout may have pushed it, or this clone never fetched the branch, so it is fetched before either is asked for. A task with an integration branch of
// its own is cut from that one, so a setup it holds is enough.
export function unsavedSetup(project, task, route = routeOf(project).route) {
  const step = setupStep(project, route);
  if (!step) return null;
  const own = task && taskScript(project, ['show', task, '--json']).meta?.integration;
  if (own && committedState(project, route.ref(own), 'active.json').ok) return null;
  if (step.state === 'uncommitted') return step;
  const { missing } = fetchBranch(project, releaseTarget(project, route).branch ?? git(project, 'branch', '--show-current').stdout.trim(), route);
  return setupStep(project, route, { missing });
}

// The sign-in stop of a workflow a delivery is about to start, read before it claims or launches anything (DH-3065). What
// keeps the workflow or its folder from being read is the launch's own refusal.
export function workflowSignInStop(project, workflow, profile) {
  try {
    const release = activeRelease(project), env = archonEnv(release);
    const steps = workflowSteps(project, workflow, release);
    if (resolveRunProfile(release, releasePath(project, release.id), { workflow, requested: profile, steps, env })) return null;
    const config = claudeConfig(release.archon, env);
    return signInStop(steps, { project, env: claudeEnv(config, env).env, folder: namedFolder(config) });
  } catch { return null; }
}

// The same stop for a stopped run about to be continued, in the environment and account it goes on with (DH-3086).
export function continuedSignInStop(project, { detail, profile, env, claudeConfig: config }) {
  try { return signInStop(workflowSteps(project, detail.workflow_name, activeRelease(project)), { project, env, profile: !!profile, folder: namedFolder(config) }); } catch { return null; }
}

function prepareRunBody(project, workflow, message, { branch, noWorktree, task, actor, subject, head, claimed, queryTimeout = 180000, namingMs, requireStepBoundary, launchId, guardedTaskLaunch, quotaSource, profile, overrideQuota, admission } = {}) {
  const kind = currentWorkflow(workflow);
  const route = runRoute(project);
  // A protected recheck keeps its own dedicated account, so an explicit profile is refused before anything starts.
  if (requireStepBoundary && profile !== undefined) throw new Error(PROTECTED_PROFILE_REFUSAL);
  // A landing run has no model step a profile selects, so an explicit profile is refused rather than silently ignored.
  if (kind === INTEGRATE && profile !== undefined) throw new Error(`workflow ${workflow} has no AI step, so it takes no --profile`);
  // The protected recheck still reads origin only; its private route belongs to a later slice. hornbook-integrate lands on
  // the route's remote (DH-1075).
  if (route.key && requireStepBoundary) throw new Error('a protected recheck is unavailable on a private workflow route; nothing launched');
  if (requireStepBoundary) return prepareProtectedRun(project, workflow, { task, subject, head, branch, noWorktree, claimed, message, launchId, admission });
  refuseObsoleteWorkflow(project, workflow);
  validateRunTargetOptions(workflow, { task, subject, head });
  if (kind === TRYOUT) checkTryoutStart(task, (args) => taskScript(project, args));
  // A missing provider refuses before the task guard, admission or a stale-run read starts Archon (issue #232).
  // A project with no readable release is refused below, where the refusal is recorded.
  let gap = null;
  try { gap = providerGap(project, activeRelease(project)); } catch { /* refused in the preparation below */ }
  if (gap) throw new Error(`${gap.message}; nothing launched`);
  if (guardedTaskLaunch?.check) {
    try { requireRunActor(kind, task, actor); } catch (error) { throw briefPointer(error); }
    guardedTaskLaunch.check();
  }
  if (kind === RECHECK) {
    // Capture the task version or the task branch head at launch: fetch both before the selection reads them.
    const fetched = onRoute(project, route, ['fetch', '-q'], [`+refs/heads/hb/*:${route.ref('hb/*')}`]);
    if (!fetched.ok) throw new Error(`cannot fetch the ledger and task branches before the recheck: ${fetched.stderr.trim() || `git exited ${fetched.status}`}`);
    const sel = selectRecheckTarget(project, task, subject, head);
    if (!sel.work) return { noWork: { status: 'no-work', verdict: 'no-work', problems: [], recorded: null, message: `${task} has no selected ${sel.subject} finding and no uncovered ${sel.subject} target; nothing to recheck (${sel.reason})` } };
    message = `${task} ${sel.subject} ${sel.target}`;
  }
  if (kind === ADJUDICATE) {
    if (!task) throw new Error(`${ADJUDICATE} needs --task`);
    const sel = taskScript(project, ['findings', task, ...(subject !== undefined ? ['--subject', subject] : []), '--json']);
    if (sel.condition === 'PAUSED') throw new Error(`${task} is paused; nothing to adjudicate`);
    if (!sel.findings.length) return { noWork: { status: 'no-work', verdict: 'no-work', problems: [], recorded: null, message: `${task} has no open material ${sel.subject} findings; nothing to adjudicate` } };
    // Both subjects run on the current branch: a code finding is read at its own head from the shared object store.
    message = `${task} ${sel.subject}`;
  }
  let pre, launch, messageFile = null, workflowSourceDir = null, view = null;
  let plain, release, selection;
  try {
    precheck(personalFiles(process.env));
    release = activeRelease(project);
    // A mistyped name (hb run status <id>) is refused before the stale-run read or a supervisor starts Archon (DH-1456);
    // with no installed workflow folder there is no list to check the name against.
    const installedFile = workflowFile(project, workflow, 'installed');
    if (exists(path.dirname(path.dirname(installedFile))) && (!/^[A-Za-z0-9][\w-]*$/.test(workflow) || !exists(installedFile))) {
      throw new Error(`${workflow} is not a workflow of the active release ${release.id}; nothing launched\n` +
        'To list runs use hb runs recent, to check one use hb run --check <run-id>, and hb brief shows claims, runs and next steps.');
    }
    // The selected engine's home, so a stale run and its release command are read where the run lives (DH-1152).
    plain = archonEnv(release);
    // Resolve the provider profile before any Archon read, so a roster-only, model-free, unknown or unavailable
    // selection refuses without starting anything (DH-1170). The outer catch records the refusal.
    let profileSteps = [];
    try { profileSteps = workflowSteps(project, workflow); } catch { /* not a rendered harness workflow */ }
    selection = resolveRunProfile(release, releasePath(project, release.id), { workflow, requested: profile, steps: profileSteps, env: process.env });
    // Warn about and release stale runs before the launch reads its base: the delivery a warning makes moves the
    // claimed task branch this managed run is cut from, and the review walk must span the delivered commits (DH-1187).
    // A missing Archon is named later, after the preflight refusals that need no Archon. A release whose key or step
    // credential is missing refuses in launchEnv, as before, so its launch starts no Archon read for the warning first.
    let staleBin = null;
    try { staleBin = archonBinFor(release); } catch { /* preflight or the launch names the missing tool */ }
    const unbound = modelFree(project, workflow, selection ? selection.profile.models : release.archon?.models);
    let ready = null;
    try { ready = launchEnv(release, selection ? { ...plain, ...piChildVars(selection, plain) } : plain, unbound); } catch { /* refused where the launch builds its environment */ }
    const signIn = ready && signInStop(profileSteps, { project, env: ready.env, profile: !!selection, folder: namedFolder(ready.claude.config) });
    if (signIn) throw Object.assign(new Error(signIn.message), { oneLine: true });
    if (staleBin && ready) for (const s of staleRuns(project, { timeout: queryTimeout, env: plain, bin: staleBin })) {
      const { text } = abandonAdvice(staleBin, project, s.id, plain, queryTimeout);
      console.error(appendAdvice(`hb: run ${s.id} (${s.workflow}) is marked running but its owner, process ${s.pid} on this machine, has gone; ${resumeFirst(s.id, s.workflow)}release it with: ${releaseCommand(staleBin, s.id, plain)}`, text));
    }
    launch = kind === INTEGRATE
      ? launchIntegrate(project, { task, actor, noWorktree, listRuns: () => archonJson(project, ['workflow', 'runs', '--limit', '1000']) }) : null;
    pre = launch ? { message: launch.message, integration: launch.integration } : preflightRun(project, workflow, message, { noWorktree, task, actor, branch, claimed, env: process.env, prepareSteps: true, reserveRefresh: guardedTaskLaunch?.reserveRefresh, profile, profileSelection: selection, profileResolved: true });
    if (pre.noWork) return { noWork: pre.noWork };
    if (guardedTaskLaunch?.revalidateSource && !noWorktree) {
      const ref = pre.baseTip ?? (task ? route.ref(pre.base) : fetchBranch(project, pre.base, route).ref);
      if (!ref) throw deferredLaunch('cannot verify the launch source on ' + route.alias + '; check the base branch and retry');
      verifyLaunchSource(project, ref);
    }
  } catch (err) {
    const r = recordRefusal(project, err, { workflow, task, runTask: filer(project) });
    if (r.line) console.error(r.line);
    throw err;
  }
  try {
  // The recovery decision promises only what a supported mechanism can do; claiming one without launch wiring would
  // record a resume that never happened.
  if (pre.recovery?.action === 'resume') throw new Error('this release reports a cross-run implement resume mechanism, but this hb has no launch wiring for it; nothing launched');
  const checkStepRelease = (id) => {
    if (pre.stepRelease && pre.stepRelease !== id) {
      throw new Error(`The active release changed from ${pre.stepRelease} to ${id ?? '(none)'} during run preparation. Nothing launched. Retry on the active release.`);
    }
  };
  // The stale warning may have run a while; the active release this run starts on is read again, as before, with its
  // engine home, so the launch never pairs one release with another release's home.
  release = activeRelease(project);
  plain = archonEnv(release);
  checkStepRelease(release.id);
  // The effort this run starts with, for every launch: the provenance gate records it from HB_RUN_EFFORT (DH-2274). Only a
  // hornbook-task run with a task applies a level of its own, the card's or economy's, and only that run prints the line.
  const effort = kind === 'hornbook-task' && task ? taskEffort(project, release, selection, workflow, task, pre) : null;
  const started = effort ?? runEffort(project, release, selection, workflow, task, null);
  // The provider profile this fresh run selected, and the model facts of its compiled variant: the run's keys, routing,
  // charge mode and steps are judged for the variant it will actually run, not the conventional render (DH-1170).
  const archonForRun = selection ? { ...release.archon, models: selection.profile.models, modelSource: null } : release.archon;
  // A config-folder profile is resolved as this launch's own folder, so runEnv validates and strips it exactly as one.
  // A Pi vendor's child is set from its selected source first, so the key check judges the key the run will get.
  const selectedPlain = selection ? { ...plain, ...piChildVars(selection, plain) } : plain;
  const folderPlain = selection?.configDir ? { ...selectedPlain, [HB_VAR]: selection.configDir } : selectedPlain;
  const launchResult = launchEnv(release, folderPlain, modelFree(project, workflow, archonForRun?.models), archonForRun);
  const claude = selection ? { ...launchResult.claude, line: null } : launchResult.claude;
  const baseEnv = launchResult.env;
  const profiled = selection ? profileEnv(selection, baseEnv) : { env: baseEnv, removed: [] };
  const env = profiled.env;
  const bin = archonBinFor(release);
  // A workflow hb cannot read names no agent CLI, so nothing is asked for it.
  let aiSteps = [];
  try { aiSteps = selection ? profileSteps(project, release, selection) : workflowSteps(project, workflow); } catch { /* not a rendered harness workflow */ }
  const billing = selection ? chargeMode(aiSteps.map((step) => step.provider), env) : runChargeMode(release, env, workflow);
  const stop = !quotaSource && quotaStop(release, selection, aiSteps, env);
  if (stop && !overrideQuota) throw Object.assign(new Error(stop), { quotaRefusal: true });
  const quotaDomain = launchHoldDomain(aiSteps, env);
  const deepseek = selection ? selection.deepseek : aiSteps.some(onDeepseek);
  // The run's own environment, the files where Archon may name the Claude Code executable (DH-1626) and the pinned
  // Archon version, whose order the check follows (DH-1806).
  const archonHomeDir = env.ARCHON_HOME || archonBase(env);
  const brokenCli = agentCliProblem(aiSteps, { env, engine: release.tools?.archon?.version, configFiles: claudeConfigFiles(project, archonHomeDir) });
  if (brokenCli) throw new Error(brokenCli);
  // A task launch's guard has just read the selected home's run lists; a read with the same arguments takes that answer
  // instead of asking Archon again (DH-1493).
  const answered = (limit) => guardedTaskLaunch?.listings?.get(JSON.stringify(['workflow', 'runs', '--limit', String(limit)]));
  if (kind === 'hornbook-task' && !guardedTaskLaunch?.capacityChecked)
    checkBuildCapacity(project, task, release, guardedTaskLaunch);
  // The run starts in the selected engine's home; a row from the other known home still counts for the day's spend.
  const listings = engineListings(project, { limit: 1000, release, timeout: queryTimeout, selectedListing: answered(1000) });
  const selected = listings.find((e) => e.selected);
  const listing = selected?.listing;
  if (!Array.isArray(listing?.runs)) throw new Error(`daily spend unavailable: an Archon home could not be read (${selected?.home ?? plain.ARCHON_HOME}); nothing launched`);
  // A route is held by a quota wait this project's run list shows, a fresh failure it recorded, or an uncleared credits
  // hold. A launch waits when one of the workflow's own step routes is held; other workflows start as before. A profiled
  // launch on one Claude login, or one Codex account, is not held by a hold proved to be another's (DH-2141, DH-2397).
  const held = holdsForWorkflow(project, workflow, {
    steps: aiSteps, domain: quotaDomain, account: claudeAccount(selection?.accounts), codexAccount: codexAccount(selection?.accounts),
    runs: listing.runs, readDetail: (id) => archonJson(project, ['workflow', 'get', id, '--verbose'], queryTimeout, release),
  });
  if (held.length) throw new Error(holdRefusal(held[0], actor));
  const baselineRuns = guardedTaskLaunch?.rows ?? (namingMs > 0 ? completeRunListing((limit) => archonJson(project, ['workflow', 'runs', '--limit', String(limit)], queryTimeout, release), listing) : listing.runs);
  const before = new Set(baselineRuns.map((r) => r.id));
  // The limits of the active release, the one this run starts on; today's spend is read once, before the run.
  const limits = releaseLimits(releasePath(project, release.id));
  const billings = runBillings(project);
  const dayBefore = withProtectedSpend(project, homeDay(project, listings, (id) => billings.get(id) ?? 'charged', deepseekReader(project), { timeout: queryTimeout, answered }));
  const refusal = dayRefusal(dayBefore, limits);
  if (refusal) throw new Error(refusal);
  // DH-1552: a launch that makes a worktree (an integration always does) checks the free space where Archon makes it,
  // before any message file, delivery line or workflow run; a refusal deletes nothing.
  const disk = launch || !noWorktree ? diskCheck(releasePath(project, release.id), path.join(plain.ARCHON_HOME, 'workspaces')) : null;
  if (disk && !disk.ok) throw new Error(`${disk.line}; nothing launched`);
  const estimateLines = launchEstimateLines(project, { ...release, archon: archonForRun }, workflow, { task, deepseek, limits });
  const gitConfig = harnessGitConfig(process.env);
  // Archon requires an origin base; the pinned local base is the cut point. A private route pins the base's private tip.
  const where = launch ? ['--branch', branch ?? `hb/${workflow}-${launch.launch}`, '--base', launch.integration, '--from', launch.base]
    : noWorktree ? ['--no-worktree'] : ['--branch', branch ?? (kind === 'hornbook-task' && task ? `${branchName(workflow)}${randomBytes(8).readBigUInt64BE()}` : branchName(workflow)), '--base', pre.base, ...(pre.baseTip ? ['--from', pre.baseTip] : [])];
  const readonly = readOnlyValue(project, route);
  // A hornbook-conflict run is delivered to hb/task/<id> too, so it carries the same launch proof (DH-1360).
  let deliveryLaunch = (kind === 'hornbook-task' || kind === CONFLICT) && task && !branch && !noWorktree
    ? { task, branch: where[1], taskBranch: pre.base, ...(pre.recovery && { recovery: pre.recovery }), ...(quotaSource && { quotaSource }),
      // A conflict run names the integration branch its release anchor must stay on (DH-1701).
      ...(kind === CONFLICT && pre.integration && { integration: pre.integration }) } : null;
  // The per-run workflow source: the selected profile's compiled variant and, for a task run, the card's or economy's
  // effort override composed into it. The installed tree and the release stay byte-identical; removing the folder belongs to the launcher
  // that owns the run. It is written once every other refusal passed, after the branch and base.
  let runProfile = null;
  const override = effort?.override;
  if (selection || override) {
    const written = writeWorkflowSource(project, release, workflow, {
      level: override, profile: selection?.id ?? null,
    });
    workflowSourceDir = written.dir;
    where.push('--workflow-source', workflowSourceDir);
    if (selection) runProfile = profileRecord(selection, written.source);
  }
  // Keep Run input followed by Claim baseline as the terminal suffix parsed by the provenance gate. The profile line is
  // echoed into provenance.json by the gate and carried into the run record.
  let launchMessage = deliveryLaunch ? pre.message.replace('\nRun input:', `\nHost launch branch: ${deliveryLaunch.branch}\nRun input:`) : pre.message;
  if (runProfile) {
    const line = `Provider profile: ${runProfile.id} ${runProfile.variant}`;
    launchMessage = /\nRun input:/.test(launchMessage) ? launchMessage.replace('\nRun input:', `\n${line}\nRun input:`) : `${launchMessage}\n${line}`;
  }
  // The final message decides the route's limits; the file is written only after every refusal check passed.
  const messageRoute = runMessageRoute(project, workflow);
  checkRunMessage(workflow, messageRoute, launchMessage);
  messageFile = messageRoute === 'file' ? prepareMessage(launchMessage) : null;
  if (deliveryLaunch) {
    const resolved = git(project, 'rev-parse', '--verify', `${route.ref(pre.base)}^{commit}`);
    const baseline = pre.baseTip ?? (resolved.ok ? resolved.stdout.trim() : null);
    // The route binds the launch to its destination; a later delivery, record or continuation checks it again.
    deliveryLaunch = { ...deliveryLaunch, ...(route.key && { route: routeId(route) }), actor, version: pre.sourceFacts?.version ?? null,
      claimBaseline: pre.sourceFacts?.claimBaseline ?? null, claimReceipt: pre.sourceFacts?.claimReceipt ?? null,
      baseline, release: release.id,
      messageHash: createHash('sha256').update(launchMessage).digest('hex') };
  }
  // Written last, after every refusal: the view holds the private URL until the worktree is cut (restoreBaseView).
  // An integration on a private route has Archon look its base up on the private remote, at the pinned target (DH-1075).
  // The view numbers its GIT_CONFIG entry after those of the run environment it is merged into (DH-1551).
  const runEnv = withEffort(agentPoolEnv(project, runGitEnv(project, release.id, stepEnv(runChildEnv(env, readonly, pre.integration, route.prefix, bin), { rtk: pinnedRtk(release) }, pre.preparedPath)),
    { workflow: kind, fastLane: () => taskFastLane(project, task), artifacts: poolArtifacts(project, env.ARCHON_HOME || plain.ARCHON_HOME), rtk: pinnedRtk(release), configFiles: claudeConfigFiles(project, archonHomeDir) }), started);
  view = pre.baseTip ? workflowBaseView(project, route, pre.base, pre.baseTip, runEnv, !!launchId) : launch && route.key ? workflowBaseView(project, route, launch.integration, launch.target, runEnv, !!launchId) : null;
  const prep = { engine: release.tools?.archon?.version, message: messageFile ? messageFile.text : launchMessage, messageFile, integration: pre.integration, launch, bin, plain, env: runEnv, gitConfig,
    route, view, limits, dayBefore, billing, quotaDomain, ...(deepseek && { deepseek: true }), where, before, ledgerBefore: ledgerTip(project, route), deliveryLaunch, workflowSourceDir,
    warnings: [...(stop ? [stop] : []), ...(runProfile ? [profileLine(runProfile)] : []), ...(claude.line ? [claude.line] : []), ...(pre.warnings ?? []), ...piCatalog(aiSteps, env).warnings.map(w => `hb: warning: ${w}`), ...(disk ? [disk.line] : []), ...estimateLines, ...noCheckWarnings(project, release.id, kind).map((w) => `hb: ${w}`)],
    ...(runProfile && { profile: runProfile }), claudeConfig: claude.config, sessions: release?.sessions?.[workflow] ?? {} };
  if (pre.stepRelease) checkStepRelease(readActive(project).release);
  // Both foreground and detached launchers use this preparation. Persist before
  // either can start a supervisor or Archon.
  if (deliveryLaunch && kind === 'hornbook-task') readRunJournal(project, task);
  if (deliveryLaunch && !guardedTaskLaunch) writeDeliveryLine(project, { workflow, deliveryLaunch });
  // Printed here, so every launcher shows the warning before the run it starts.
  for (const warning of prep.warnings) console.error(warning);
  // The step caps this run starts with (DH-1051), a profiled run's from its profile (DH-1645); a release built before
  // derived caps has no record and prints no line.
  const caps = capsLine(workflow, selection ? selection.profile.stepCaps : limits.stepCaps);
  if (caps) console.error(caps);
  if (effort) for (const line of effortLines(effort)) console.error(line);
  return prep;
  } catch (error) {
    removeMessageFile(messageFile?.dir);
    removeTempDir(workflowSourceDir);
    restoreBaseView(project, view, null, true);
    if (launch) settleFailedLaunch(project, { ...launch, started: false }, workflow, error);
    throw error;
  }
}
