// DH-1593: the pump's admission reads (route holds and quota pacing) for an explicit --profile, from the same provider
// profile resolution hb run uses for the launch, so a pump on one account is not held by another account's limit.
// Bound once at the hb pump entry (observePump); without a profile the pump keeps its own unprofiled reads.
import fs from 'node:fs';
import path from 'node:path';
import { activeRelease, archonJson } from './archon.mjs';
import { renderedSteps, workflowSteps } from './run-effort.mjs';
import { workflowLayout } from './names.mjs';
import { releasePath } from './project.mjs';
import { piChildVars, profileEnv, resolveRunProfile, variantText } from './provider-profiles.mjs';
import { readQuota, workflowAccounts } from './quota.mjs';
import { claudeAccount, codexAccount, holdsForWorkflow, launchHoldDomain, routeKey } from './route-hold.mjs';

// The selected profile's facts for one workflow, as prepareRunBody resolves them: its compiled variant steps (with the
// pick keys profileSteps adds), their routes, the quota domain of the profiled environment and that environment.
// Throws when the profile cannot be resolved for the workflow.
export function launchFacts(project, workflow, profile, env = process.env) {
  const release = activeRelease(project);
  const dir = releasePath(project, release.id);
  let installed = [];
  try { installed = workflowSteps(project, workflow); } catch { /* not a rendered harness workflow */ }
  const selection = resolveRunProfile(release, dir, { workflow, requested: profile, steps: installed, env });
  if (!selection) throw new Error(`provider profile ${profile} does not resolve for ${workflow}`);
  // shortcut: repeats profileSteps' pick-key mapping in src/archon.mjs, which is not exported; export it once archon.mjs may change.
  const steps = renderedSteps(variantText(dir, selection.id, workflow)).map((step) => {
    const pick = selection.models?.[step.node.replace(/-r\d+$/, '').replace(/-fresh$/, '')];
    return pick?.key ? { ...step, key: pick.key } : step;
  });
  const profiled = profileEnv(selection, { ...env, ...piChildVars(selection, env) }).env;
  const routes = [...new Set(steps.map((s) => routeKey(s.provider, s.model)).filter(Boolean))];
  return { selection, steps, routes, domain: launchHoldDomain(steps, profiled), env: profiled };
}

// The subscription accounts (workflowAccounts' names) a launch on the resolved `accounts` is paced by: an API key draws on
// no plan, so a Claude API-key account drops `claude` and a Codex API-key login drops `codex` (DH-2397).
export function pacedAccounts(accounts = [], names = []) {
  const apiKey = (provider) => accounts.some((a) => a?.provider === provider && (provider === 'codex' ? a.login === 'api-key' : a.mode === 'api-key'));
  return names.filter((name) => !apiKey(name));
}

// The installed workflow names, as the pump's own quota mapping lists them.
function installedWorkflows(project) {
  try {
    return fs.readdirSync(path.join(project, workflowLayout(project, 'installed').installed), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { return []; }
}

// The pump io with holds and quota read for `profile`; `io` itself without a profile. A workflow the profile does not
// resolve for keeps io's own conservative read, and the pump's checkProfile still refuses its start.
// A selected read's holds carry a non-enumerable scope { profile, routes, domain } from the one resolution that read
// used, the proof the pump's status records; the fallback read carries none, so it proves nothing.
// options: env (default process.env), now, the Archon run reads runs() and readDetail(id), and facts (default
// launchFacts), the holds read's profile resolver.
export function profileAdmission(io, project, profile, options = {}) {
  if (profile === undefined) return io;
  const env = options.env ?? process.env;
  const resolve = options.facts ?? launchFacts;
  const facts = (workflow) => launchFacts(project, workflow, profile, env);
  const adapter = Object.create(io);
  adapter.holds = (workflow) => {
    let f;
    try { f = resolve(project, workflow, profile, env); } catch { return io.holds(workflow); }
    const runs = options.runs ? options.runs() : archonJson(project, ['workflow', 'runs', '--limit', '1000']).runs;
    const readDetail = options.readDetail ?? ((id) => archonJson(project, ['workflow', 'get', id, '--verbose']));
    const found = holdsForWorkflow(project, workflow, { steps: f.steps, domain: f.domain, account: claudeAccount(f.selection?.accounts), codexAccount: codexAccount(f.selection?.accounts), runs, readDetail, now: options.now });
    return Object.defineProperty(found, 'scope', { value: { profile, routes: f.routes, domain: f.domain ?? null } });
  };
  adapter.quota = () => {
    let archon = {};
    try { archon = activeRelease(project).archon ?? {}; } catch { /* no readable release: the release's own provider applies */ }
    const workflows = workflowAccounts(archon, installedWorkflows(project));
    let selected = null;
    for (const name of Object.keys(workflows)) {
      let f;
      try { f = facts(name); } catch { continue; }
      selected ??= f.env;
      workflows[name] = pacedAccounts(f.selection.accounts, workflowAccounts({ models: { [name]: f.selection.models } })[name]);
    }
    if (!selected) return io.quota();
    return { readings: readQuota({ env: selected, now: options.now }).rows, workflows };
  };
  return adapter;
}
