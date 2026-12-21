// The model plan hb start shows: the active release's default provider profile (or, without one a run can select, the
// release's own model map) with the model and effort of the build, review and groom steps. It reads only the verified
// local release: no provider call, no sign-in check, and never an account reference, a key name or a folder.
import { parseNodes, providerProfileFacts } from './models.mjs';
import { currentWorkflow } from './names.mjs';
import { readActive, readRelease } from './project.mjs';
import { supportsSelection } from './provider-profiles.mjs';

// [the word shown, workflow, its steps (null for all), whether a release without them says so]
const ROLES = [
  ['build', 'hornbook-task', ['implement', 'implement-continue'], true],
  ['fix', 'hornbook-task', ['fix']],
  ['review', 'hornbook-task', ['review'], true],
  ['recheck', 'hornbook-recheck', ['review']],
  ['groom', 'hornbook-groom', null],
];

// Claude's short names (opus, sonnet) and any `latest` name move to a new model without a change here.
const isAlias = ({ provider, model }) => (provider === 'claude' && !/^(?:claude|deepseek)-/.test(model)) || /(?:^|-)latest$/.test(model);
const choice = (pick) => pick?.provider && pick.model
  ? `${pick.provider} ${pick.model}${isAlias(pick) ? ' (alias)' : ''}, ${pick.effort ? `${pick.effort} effort` : 'effort not recorded'}`
  : 'model not recorded';

// One line per distinct choice, naming the roles that share it; a role whose steps differ names each step.
function choiceLines(models) {
  const byWorkflow = Object.fromEntries(Object.entries(models).map(([name, steps]) => [currentWorkflow(name), steps]));
  const groups = new Map();
  const add = (text, name) => groups.set(text, (groups.get(text) ?? new Set()).add(name));
  for (const [role, workflow, steps, expected] of ROLES) {
    const picks = Object.entries(byWorkflow[workflow] ?? {}).filter(([step]) => !steps || steps.includes(step)).map(([step, pick]) => [step, choice(pick)]);
    if (!picks.length && expected) add(choice(null), role);
    const shared = new Set(picks.map(([, text]) => text)).size === 1;
    for (const [step, text] of picks) add(text, shared ? role : `${role} ${step}`);
  }
  return [...groups].map(([text, names]) => `  ${[...names].join(', ')}: ${text}`);
}

const unavailable = (why) => [`model plan: unavailable (${why}); tell the person the planned models are unknown`];

export function modelPlanLines(project) {
  let found, id;
  try {
    id = readActive(project).release;
    if (!id) return unavailable('no active release');
    found = readRelease(project, id);
  } catch { return unavailable('the active release cannot be read'); }
  if (!found.release) return unavailable(`release ${id} is ${found.mismatch ? 'damaged' : 'not in this checkout'}`);
  let roster;
  // The reader's own message names local folders, so it is not repeated here.
  try { roster = providerProfileFacts(found.release, found.dir, { parseNodes }); } catch { return unavailable(`the provider profiles of release ${id} cannot be verified`); }
  // A run without --profile takes the first allowed profile; where the release cannot select one, it takes the release's map.
  const profile = supportsSelection(roster) ? roster.profiles?.[0] : null;
  const models = profile ? profile.models : found.release.archon?.models;
  if (!models) return unavailable(`release ${id} records no model per step`);
  return [
    `model plan (release ${id}; the default, not confirmed by a run): ${profile ? `profile ${profile.id}; --profile selects another` : 'no provider profile'}`,
    ...choiceLines(models),
    '  in your first message, tell the person this plan and the model you run on yourself; say when either changes',
  ];
}
