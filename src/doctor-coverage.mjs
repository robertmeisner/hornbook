import fs from 'node:fs';
import { rewriteEffort } from './archon.mjs';
import { EFFORTS } from './models.mjs';
import { recordedProfile } from './metrics-cohorts.mjs';
import { workflowFile } from './names.mjs';
import { readRelease, releasePath } from './project.mjs';
import { supportsSelection, variantText } from './provider-profiles.mjs';
import { workflowNodes } from './rule-contexts.mjs';
import { bareFileName, sha256 } from './util.mjs';

// profileStatus has already checked the active release content, roster, variants and model bindings.
export function doctorCoverage(project, release, status, installed) {
  const dir = releasePath(project, release.id);
  const roster = release.providerProfiles;
  const profiles = new Map();
  const unavailable = { source: 'unverified', problem: 'workflow coverage unavailable: release or profile variants could not be verified' };
  let source = 'installed', profile = null, nodes = null;
  try {
    if (status && (status.status !== 'ok' || status.release !== release.id)) throw new Error();
    if (supportsSelection(roster)) {
      source = 'variant';
      profile = status.allowed[0];
      if (!profile || profile !== roster.profiles[0].id) throw new Error();
      for (const p of roster.profiles) {
        if (!bareFileName(p.id) || profiles.has(p.id) || !Object.keys(p.variants).length ||
            !Object.keys(p.variants).every(bareFileName) ||
            Object.keys(p.models ?? {}).some(w => !Object.hasOwn(p.variants, w))) throw new Error();
        const files = Object.fromEntries(Object.keys(p.variants).map(w => [w, variantText(dir, p.id, w)]));
        profiles.set(p.id, { variants: p.variants, files, nodes: workflowNodes(files, release) });
      }
      nodes = profiles.get(profile).nodes;
    } else nodes = workflowNodes(installed(), release);
  } catch { return { ...unavailable, steps: [] }; }
  const steps = (nodes ?? []).map(({ workflow, id, provider, guidance }) => ({ workflow, id, provider, guidance }));
  let legacy;
  function match(workflow, selection) {
    if (selection === false) return null;
    if (selection) {
      const p = profiles.get(selection.id);
      if (!p || (selection.workflow && selection.workflow !== workflow) || p.variants[workflow] !== selection.variant) return null;
      const text = p.files[workflow];
      if (selection.source && sha256(text) !== selection.source) {
        // Only task builds can compose a card effort into the verified variant at launch.
        const from = /^effort:\s*(\S+)/m.exec(text)?.[1] ?? release.archon?.effort;
        if (workflow !== 'hornbook-task' || !EFFORTS.some(to => sha256(rewriteEffort(text, { from, to })) === selection.source)) return null;
      }
      return p.nodes.filter(n => n.workflow === workflow);
    }
    if (profile) return null;
    // An installed copy can drift after the run. Only the verified release can describe past instructions.
    try {
      legacy ??= Boolean(readRelease(project, release.id).release);
      if (legacy) return workflowNodes({ [workflow]: fs.readFileSync(workflowFile(dir, workflow), 'utf8') }, release);
    } catch { /* no verified workflow */ }
    return null;
  }
  return { source, profile, nodes, steps, match };
}

export function recordedCoverage(source, match, workflow, records) {
  const selected = recordedProfile(...records);
  const nodes = match?.(workflow, selected);
  let reason = null;
  if (selected === false) reason = 'incomplete or conflicting profile records';
  else if (!selected && source === 'variant') reason = 'profile not recorded';
  else if (!nodes) reason = 'no matching verified workflow';
  return { nodes, reason };
}

export function guidanceText(g) {
  return g ? `policy ${g.policy}, Ponytail ${g.ponytail}, EGM ${g.egm}` : 'guidance unknown';
}
