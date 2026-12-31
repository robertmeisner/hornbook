// The model plan hb start shows: the active release's default provider profile (or, without one a run can select, the
// release's own model map, else its workflow files) with the model and effort of the build, review and groom steps. It
// reads only the verified local release: no provider call, no sign-in check, and never an account reference, a key name or a folder.
// Beside it, the line that tells a coordinator how to start a stopped pump.
import fs from 'node:fs';
import { briefMonitor, pumpLine, pumpSettingsOf, yesSetting } from './brief.mjs';
import { landPump, pumpFirst } from './brief-moves.mjs';
import { parseNodes, providerProfileFacts } from './models.mjs';
import { currentWorkflow, workflowFile } from './names.mjs';
import { readActive, readRelease } from './project.mjs';
import { supportsSelection } from './provider-profiles.mjs';
import { pumpRequests } from './pump-requests.mjs';
import { routeOf } from './release-target.mjs';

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

// Without a model map the build writes one choice at the top of each workflow file, and a step's own effort on the step.
// Null when no file names a model; the caller has checked the files against the release's content hash.
function writtenModels(dir) {
  const models = {};
  for (const workflow of new Set(ROLES.map(([, name]) => name))) {
    let text;
    try { text = fs.readFileSync(workflowFile(dir, workflow), 'utf8'); } catch { continue; }
    const { lines, nodes } = parseNodes(text);
    const scalar = (line) => line?.match(/^[^:]*:\s*(["']?)([^\s"'#{}]+)\1\s*(?:#.*)?$/)?.[2];
    models[workflow] = {};
    for (const node of nodes.filter((n) => n.ai)) {
      const value = (name) => scalar(lines[node.keys.find((k) => k.name === name && !k.claudeOnly)?.line] ?? lines.find((l) => l.startsWith(`${name}:`)));
      // The rounds of one step, and its fresh-session copies, are one step to the reader.
      models[workflow][node.id.replace(/-r\d+$/, '').replace(/-fresh$/, '')] = { provider: value('provider'), model: value('model'), effort: value('effort') };
    }
  }
  return Object.values(models).some((steps) => Object.values(steps).some((pick) => pick.provider && pick.model)) ? models : null;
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
  // A run without --profile takes the first allowed profile; where the release cannot select one, it takes the release's map,
  // and a release without a map runs what its workflow files say, never the general entry in release.json.
  const profile = supportsSelection(roster) ? roster.profiles?.[0] : null;
  const models = profile ? profile.models : found.release.archon?.models ?? writtenModels(found.dir);
  if (!models) return unavailable(`release ${id} records no model per step`);
  return [
    `model plan (release ${id}; the default, not confirmed by a run): ${profile ? `profile ${profile.id}; --profile selects another` : 'no provider profile'}`,
    ...choiceLines(models),
    '  in your first message, tell the person this plan and the model you run on yourself; say when either changes',
  ];
}

// Whether a pump runs is known without Archon's runs, so they are not asked for.
const pumpRead = (project) => briefMonitor(project, { archon: { runs: () => ({ runs: [] }) } });

// hb brief's pump line for `actor` while no pump runs, else null: also when that cannot be read, and on a private route,
// where a pump lands nothing (DH-3132). `named`: the screen above has given the command already.
export async function stoppedPumpLine(project, actor, named) {
  const { route } = routeOf(project);
  if (!route || route.key) return null;
  const monitor = await pumpRead(project);
  return monitor.pump?.state === 'stopped' ? pumpLine(monitor, named ? null : landPump(actor)) : null;
}

// The start screen's text whose next step, when it is a finished task, begins with the pump as hb brief does (DH-3136).
export async function startWithPump(project, text, actor) {
  const [block, head, steps] = /^(next, for \S+ at VERIFY:\n)((?: {2}.*\n)+)/m.exec(text) ?? [];
  const { route } = block ? routeOf(project) : {};
  if (!route || route.key) return text;
  const lines = pumpFirst(steps.trimEnd().split('\n').map((l) => l.slice(2)), { read: await pumpRead(project), yes: yesSetting(pumpSettingsOf(project)), requests: pumpRequests(project), as: actor });
  return text.replace(block, () => `${head}${lines.map((l) => `  ${l}\n`).join('')}`);
}
