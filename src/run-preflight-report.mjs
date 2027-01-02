// The report of hb run --preflight: steps, needs, limits and the estimate of a start.
import { piCatalog } from './pi-catalog.mjs';
import { preflightRoles } from './preflight-roles.mjs';
import path from 'node:path';
import { personalFiles, precheck } from './archon-gitconfig.mjs';
import { capsLine, releaseLimits, spendGapLine } from './limits.mjs';
import { readRuns } from './evidence.mjs';
import { HB_VAR, claudeConfig, claudeEnv, namedFolder } from './claude-config.mjs';
import { keyNeeds, onDeepseek } from './models.mjs';
import { PROTECTED_PROFILE_REFUSAL, profileEnv, profileLine, resolveRunProfile } from './provider-profiles.mjs';
import { releasePath } from './project.mjs';
import { taskSourceLines } from './release-target.mjs';
import { INTEGRATE, launchIntegrate } from './integrate.mjs';
import { providerGap } from './tools.mjs';
import { storeDir } from './util.mjs';
import { currentWorkflow } from './names.mjs';
import { withProgress } from './progress.mjs';
import { diskCheck } from './disk-capacity.mjs';
import { codexState } from './profile-status.mjs';
import { boundaryLine } from './step-boundary.mjs';
import { quotaStop } from './quota-admission.mjs';
import { signInElsewhere, signInStop } from './sign-in.mjs';
import { checkTryoutStart, TRYOUT } from './tryout.mjs';
import { RUNS } from './verdict-recording.mjs';
import { taskScript } from './task-branch.mjs';
import { preflightRun } from './run-preflight.mjs';
import { effortLines, estimateText, modelFree, modelFreeLine, profileSteps, stepNeed, taskEffort, workflowSteps } from './run-effort.mjs';
import { activeRelease, archonEnv, noCheckWarnings } from './archon.mjs';
import { ADJUDICATE, RECHECK } from './run-proposal.mjs';
import { groomRunTarget, protectedAdmission, refuseObsoleteWorkflow, selectRecheckTarget, validateProtectedForm, validateRunTargetOptions, workflowEstimate } from './run-prepare.mjs';

// `hb run` prints the estimate by itself for a project's first run (no journal line names a run) and for a run whose
// estimated cost, the workflow's own mean, reaches this share of `limits.runUsd`. A task class mean covers every run of a
// task, so it never counts as the price of one (DH-2569). A model-free launch always says that it uses no model. A
// launch-only line has no `run`, so a first launch that died before starting still counts as no earlier run.
const ESTIMATE_SHARE = 0.5;
export function launchEstimateLines(project, release, workflow, { task, deepseek, limits }) {
  const first = !readRuns(RUNS(project)).lines.some((l) => typeof l?.run === 'string');
  const free = modelFree(project, workflow, release.archon?.models);
  const usd = workflowEstimate(release.estimate, workflow)?.usd;
  const heavy = !free && !deepseek && typeof usd === 'number' && usd >= limits.runUsd * ESTIMATE_SHARE;
  if (!first && !heavy) return free ? [modelFreeLine(workflow)] : [];
  const lines = estimateText(release.estimate, { workflow, sizeClass: taskSizeClass(estimateTask(project, task)), deepseek, free });
  if (heavy) lines.push(`estimate: this run is estimated at about $${usd.toFixed(2)}, ${Math.round((usd / limits.runUsd) * 100)}% of the $${limits.runUsd} run limit (limits.runUsd); hb prints the estimate for a run that reaches ${ESTIMATE_SHARE * 100}% of the limit and for a project's first run, and never stops a run for it`);
  return lines;
}

// `hb run --preflight`: read what the run would need, print it, and stop before any Archon process, run record or
// model call. Launch refusals are reported as unmet requirements. Returns { ok, lines }; the caller prints and exits.
export function preflightReport(project, workflow, options = {}) {
  const target = groomRunTarget(workflow, options.task, options.message);
  return withProgress(() => preflightReportBody(project, workflow, { ...options, ...target }));
}

function preflightReportBody(project, workflow, { task, actor, subject, head, branch, claimed, message = '', noWorktree = false, env = process.env, auth = () => ({}), requireStepBoundary, profile, admission, overrideQuota } = {}) {
  if (requireStepBoundary) {
    const lines = [`preflight ${workflow}${task ? ` for ${task}` : ''}`];
    // A protected recheck keeps its dedicated account: an explicit profile is refused rather than silently ignored.
    if (profile !== undefined) return { ok: false, lines: [...lines, `unmet: ${PROTECTED_PROFILE_REFUSAL}`] };
    try {
      validateProtectedForm(workflow, { task, subject, head, branch, claimed, message, noWorktree });
      const decision = protectedAdmission(project, env, admission);
      lines.push(boundaryLine(decision));
      if (!decision.available) return { ok: false, lines };
      selectRecheckTarget(project, task, subject, head);
      lines.push('recheck target: checked against local refs; launch fetches current refs');
      const disk = diskCheck(decision.dir, path.join(storeDir(), 'step-boundary'), env);
      lines.push(disk.ok ? disk.line : `unmet: ${disk.line}`);
      return { ok: disk.ok, lines };
    } catch (error) { return { ok: false, lines: [...lines, `unmet: ${error.message}`] }; }
  }
  const kind = currentWorkflow(workflow);
  const release = activeRelease(project);
  refuseObsoleteWorkflow(project, workflow);
  const installedSteps = workflowSteps(project, workflow, release);
  // The provider profile this preflight reports, resolved with the same rules as the launch (DH-1170). A refusal is an
  // unmet line, so both CLI forms say the same thing and neither starts Archon.
  let selection;
  try { selection = resolveRunProfile(release, releasePath(project, release.id), { workflow, requested: profile, steps: installedSteps, env }); }
  catch (err) { return { ok: false, lines: [`preflight ${workflow}${task ? ` for ${task}` : ''}`, `unmet: ${err.message}`] }; }
  const steps = selection ? profileSteps(project, release, selection) : installedSteps;
  const archonForRun = selection ? { ...release.archon, models: selection.profile.models, modelSource: null } : release.archon;
  const folderEnv = selection?.configDir ? { ...env, [HB_VAR]: selection.configDir } : env;
  // The login is judged with the environment a run gets, so the folder a run uses is the one asked; an unusable
  // HB_CLAUDE_CONFIG_DIR is reported as the refusal a run would give, and the default folder is not asked instead.
  let effective = { env: folderEnv, named: null, removed: [] };
  let refusal = null;
  try {
    const config = claudeConfig(archonForRun, folderEnv);
    effective = { ...claudeEnv(config, folderEnv), named: namedFolder(config) };
  } catch (err) { refusal = err.message; }
  if (selection) {
    try { effective = { ...effective, ...profileEnv(selection, effective.env) }; }
    catch (err) { refusal = refusal ?? err.message; }
  }
  // Only ask for logins the rendered steps use. A failed selection must never consult the ambient account.
  const needsLogin = (provider) => steps.some((s) => s.provider === provider && !s.key && !onDeepseek(s));
  const claudeKey = selection?.accounts.some((a) => a.provider === 'claude' && a.mode === 'api-key');
  const codexLogin = needsLogin('codex');
  const claudeLogin = !claudeKey && needsLogin('claude');
  // The launch's own question (signInStop): in the engine's home, and only of a program whose sign-in is not known already.
  const launch = { ...effective.env, ARCHON_HOME: archonEnv(release).ARCHON_HOME };
  const elsewhere = (provider) => !selection && !refusal && needsLogin(provider) && signInElsewhere(provider, launch, project);
  const unasked = { claude: elsewhere('claude'), codex: elsewhere('codex') };
  const ask = { claude: claudeLogin && !unasked.claude, codex: codexLogin && !unasked.codex };
  const authState = !refusal && (ask.codex || ask.claude)
    ? auth(ask.codex ? launch : null, ask.claude ? launch : null, project) ?? {} : {};
  if (claudeKey) authState.claude = true;
  for (const provider of ['claude', 'codex']) if (unasked[provider]) authState[provider] = true;
  const lines = [`preflight ${workflow}${task ? ` for ${task}` : ''}`];
  if (selection) lines.push(profileLine({ id: selection.id, variant: selection.variant, accounts: selection.accounts }));
  const needs = new Map(), missing = new Map();
  for (const step of steps) {
    if (step.provider === 'unknown') { lines.push(`step ${step.node}: ${step.provider}/${step.model}; neither the step nor its workflow names a provider, so hb cannot check its sign-in`); continue; }
    const need = stepNeed(step, authState, effective.env, effective.named, effective.removed);
    if (!need) { lines.push(`step ${step.node}: ${step.provider}/${step.model}; no key needed`); continue; }
    needs.set(need.id, need);
    const detail = `${step.provider}/${step.model}; ${need.label} ${unasked[need.id] ? 'not asked about (hb guide short-answers#sign-in-first)' : need.present ? 'present' : need.missing ?? 'missing'}`;
    const group = missing.get(detail);
    if (group) {
      group.nodes.push(step.node);
      lines[group.at] = `steps ${group.nodes.join(', ')}: ${detail}`;
    } else {
      if (!need.present && ['claude', 'codex'].includes(need.id)) missing.set(detail, { at: lines.length, nodes: [step.node] });
      lines.push(`step ${step.node}: ${detail}`);
    }
  }
  if (codexLogin) {
    const state = refusal ? 'unknown' : codexState(project, effective.env);
    lines.push(state === 'unwritable'
      ? 'warning: Codex state directory: unwritable. Ask the operator to provide writable state for this profile.'
      : `Codex state directory: ${state}`);
    lines.push('Codex network: untested');
  }
  for (const warning of piCatalog(steps, env).warnings) lines.push(`warning: ${warning}`);
  if (!steps.length) lines.push('steps: none; this workflow has no AI step that needs a sign-in or key');
  const shown = estimateTask(project, task);
  if (task) lines.push(...preflightRoles(shown));
  // A launch asks for every key variable of the release, whichever workflow it runs, except a model-free one (launchEnv skips
  // it), so the variables no step of this workflow names are reported too. A profiled run asks for its variant's.
  const free = modelFree(project, workflow, archonForRun?.models);
  if (!free) {
    for (const [name, by] of keyNeeds(selection ? selection.profile.models : release.archon?.models, selection ? null : release.archon?.modelSource)) {
      if (needs.has(name)) continue;
      const need = stepNeed({ key: name }, authState, effective.env, effective.named, effective.removed);
      needs.set(name, need);
      lines.push(`key ${name}: ${need.present ? 'present' : 'missing'} (needed by ${by})`);
    }
  }
  const deepseek = selection ? selection.deepseek : steps.some(onDeepseek);
  // Every launch of an applying release refuses an unusable folder, whatever the workflow's steps, so the preflight does too.
  const repairsAt = lines.length;
  if (refusal) lines.push(`unmet: ${refusal}`);
  const signIn = !refusal && signInStop(steps, { project, env: launch, profile: !!selection, folder: effective.named, signedOut: authState.signedOut ?? [] });
  if (signIn) lines.push(`unmet: ${signIn.message}`);
  for (const need of needs.values()) if (!need.present && !(refusal && need.id === 'claude') && !(signIn && authState.signedOut.includes(need.id))) lines.push(`unmet: ${need.label} is ${need.missing ?? 'missing'}; ${need.how}`);
  lines.splice(1, 0, ...lines.splice(repairsAt));
  lines.push(...estimateText(release.estimate, { workflow, sizeClass: taskSizeClass(shown), deepseek, free }), ...noCheckWarnings(project, release.id, kind));
  // A DeepSeek step has no in-step cap either, and its table price is what the run limits count.
  const limits = releaseLimits(releasePath(project, release.id));
  const gap = spendGapLine(steps, limits);
  if (gap) lines.push(gap);
  // The caps the release was built with (DH-1051), a profiled run's from its profile (DH-1645); a release built before
  // derived caps has no record and prints no line.
  const caps = capsLine(workflow, selection ? selection.profile.stepCaps : limits.stepCaps);
  if (caps) lines.push(caps);
  lines.push(noWorktree
    ? 'worktree: --no-worktree was requested; the run works in the current checkout, which it may change'
    : 'worktree: the run uses its own git worktree; the current checkout is left unchanged');
  // The launch's disk check, read in the Archon home a launch on this release uses (DH-1552).
  const disk = kind === INTEGRATE || !noWorktree ? diskCheck(releasePath(project, release.id), path.join(archonEnv(release).ARCHON_HOME, 'workspaces'), env) : null;
  if (disk) lines.push(disk.ok ? disk.line : `unmet: ${disk.line}`);
  // The providers a launch needs in the engine home it uses (issue #232); the launch refuses on the same message.
  const providers = providerGap(project, release, env);
  if (providers) lines.push(`unmet: ${providers.message}`);
  const stop = !refusal && quotaStop(release, selection, steps, effective.env);
  if (stop) lines.push(`${overrideQuota ? 'warning' : 'unmet'}: ${stop}`);
  let launchOk = !stop || overrideQuota === true;
  // Preserve the observations even when a later check throws, without changing the launch result or error.
  const source = task && !noWorktree && (kind === 'hornbook-task' || kind === 'hornbook-groom') ? {} : null;
  try {
    refuseObsoleteWorkflow(project, workflow);
  validateRunTargetOptions(workflow, { task, subject, head });
    if (kind === TRYOUT) checkTryoutStart(task, (args) => taskScript(project, args));
    if (kind === RECHECK) {
      selectRecheckTarget(project, task, subject, head);
      lines.push('recheck target: checked against local refs; launch fetches current refs');
    }
    if (kind === ADJUDICATE && !task) throw new Error(`${ADJUDICATE} needs --task`);
    if (kind === ADJUDICATE) {
      const sel = taskScript(project, ['findings', task, ...(subject !== undefined ? ['--subject', subject] : []), '--json']);
      if (sel.condition === 'PAUSED') throw new Error(`${task} is paused; nothing to adjudicate`);
    }
    precheck(personalFiles(env));
    if (kind === INTEGRATE) {
      launchIntegrate(project, { task, actor, noWorktree, preflight: true, listRuns: () => ({ runs: [] }) });
      lines.push('launch checks: Archon run-state checks unknown without an Archon process');
    } else {
      // The read-only report changes nothing, so a stale task branch is reported, never refreshed here (DH-1182).
      const checked = preflightRun(project, workflow, message, { noWorktree, task, actor, branch, claimed, env, refreshStale: false, source, profileSelection: selection, profileResolved: true });
      // The same line a launch prints when a groom the pump started finds the task no longer waiting (DH-2241).
      if (checked.noWork) lines.push(checked.noWork.message);
      // The same line the run preparation prints: the effort this task's hornbook-task run would apply and its source.
      if (kind === 'hornbook-task' && task && checked.effortCard !== undefined) lines.push(...effortLines(taskEffort(project, release, selection, workflow, task, checked)));
      lines.push('launch checks: Archon run-state checks unknown without an Archon process');
    }
  } catch (err) {
    launchOk = false;
    // The unusable-folder refusal is printed above; the launch check throws the same text with the brief pointer after it.
    if (!(refusal && err.message.startsWith(refusal))) lines.push(`unmet: ${err.message}`);
  }
  if (source?.branch) {
    const at = lines.findIndex(line => line.startsWith('unmet: ') || line.startsWith('launch checks: '));
    lines.splice(at < 0 ? lines.length : at, 0, ...taskSourceLines(project, release.id, source));
  }
  return { ok: launchOk && !refusal && !providers && (disk?.ok ?? true) && [...needs.values()].every((n) => n.present), lines };
}

// The estimate and the advisory role lines share one optional read. Launch checks do their own required reads.
function estimateTask(project, task) {
  if (!task) return null;
  try { return taskScript(project, ['show', task, '--json']); } catch { return null; }
}

function taskSizeClass(shown) {
  const cls = shown?.size?.class;
  return typeof cls === 'string' && /^[A-Z]+$/.test(cls) ? cls : null;
}
