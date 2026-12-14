// hb pump --economy (DH-2144): the pump starts builds, small fixes and grooms by the agent pool's role places (DH-2142)
// in place of its builds and grooms limits. A workflow holds a pool place only while one of its agent steps runs, so the
// pump counts runs, launches and its own starts, as --total does, each in the role its workflow takes; a launch whose
// workflow cannot be read takes one place in every capped role. Live waiting records in the pool folder of a role hold
// back starts of that role.
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { agentPoolProblem, recordGone } from './agent-pool.mjs';

export const ECONOMY_ROLES = ['build', 'small-fix', 'refine'];
const usage = (text) => Object.assign(new Error(text), { exitCode: 2 });

// The role caps of `hb pump --economy` from the project's agentPool, or undefined without --economy; a refused
// combination throws the usage error.
export function economyOptions(opts, agentPool) {
  if (!opts.economy) return undefined;
  for (const flag of ['builds', 'grooms', 'total']) {
    if (opts[flag] !== undefined) throw usage(`--economy cannot go with --${flag}: the agent pool's places set the pace alone`);
  }
  const problem = agentPool === undefined ? 'hornbook.json sets no agentPool' : agentPoolProblem(agentPool);
  if (problem) throw usage(`--economy needs agentPool in hornbook.json: ${problem}`);
  const roles = Object.fromEntries(ECONOMY_ROLES.filter((r) => agentPool.roles?.[r]).map((r) => [r, agentPool.roles[r]]));
  if (!Object.keys(roles).length) throw usage(`--economy needs agentPool in hornbook.json to cap at least one of ${ECONOMY_ROLES.join(', ')}`);
  return { total: agentPool.total, roles };
}

// The pool folder agentPoolEnv (src/node-env.mjs) gives the wrapper.
export const poolDir = (project) => path.join(commonDir(project) ?? path.join(project, '.git'), 'hb', 'agent-pool');

// The roles of the live waiting records in the pool folder; none when it does not exist. Any other read error throws.
export function poolWaiting(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const roles = [];
  for (const name of names) {
    if (!/^wait-.+\.json$/.test(name)) continue;
    let record;
    // A record served or dropped since the listing, or damaged, waits no more.
    try { record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { continue; }
    if (!recordGone(record)) roles.push(record.role);
  }
  return roles;
}

const ALL = ['*'];
// The roles a hornbook-task run takes: a fast-lane task's build is a small fix; an unread fast lane takes both.
export const buildRoles = (fastLane) => (fastLane === true ? ['small-fix'] : fastLane === false ? ['build'] : ['build', 'small-fix']);
const occupying = (r) => r.live || r.stale || r.status === 'paused';

// The places the economy roles hold now, as [{ label, roles }]: every live, paused or stale run, unattributed run, launch,
// start in flight and held answer, each once, in the roles its workflow takes. Other workflows hold none; an unattributed
// run, an unnamed launch and a launching task whose workflow cannot be read take every capped role (`*`).
//   runs: the cycle's run list (with `unattributed`)   launching: { tasks, unnamed, workflows: Map(task -> workflow) }
//   starting / answers: [{ task, workflow }]            fastLane(task) -> true, false or null when unreadable
export function economyHolders({ runs, launching = {}, starting = [], answers = [], fastLane }) {
  const counted = new Map(), out = [];
  const roles = (workflow, task) => (workflow === 'hornbook-groom' ? ['refine'] : workflow === 'hornbook-task' ? buildRoles(fastLane(task)) : workflow == null ? ALL : []);
  // A task already counted in this workflow, or for an unknown workflow in any counted one, is not counted again.
  const seen = (task, workflow) => !!task && (workflow == null ? !!counted.get(task)?.size : !!counted.get(task)?.has(workflow));
  const take = (label, workflow, task) => {
    const r = roles(workflow, task);
    if (!r.length) return;
    out.push({ label, roles: r });
    if (task && workflow) counted.set(task, (counted.get(task) ?? new Set()).add(workflow));
  };
  for (const r of runs.filter(occupying)) take(`run ${r.id}`, r.workflow, r.task);
  for (const id of runs.unattributed ?? []) take(`run ${id}`, null, null);
  for (const t of launching.tasks ?? []) {
    const workflow = launching.workflows?.get(t) ?? null;
    if (!seen(t, workflow)) take(`launching ${t}`, workflow, t);
  }
  for (const s of starting) if (!seen(s.task, s.workflow)) take(`starting ${s.task}`, s.workflow, s.task);
  for (const l of launching.unnamed ?? []) take(`launch ${l.name}`, null, null);
  for (const a of answers) if (!seen(a.task, a.workflow)) take(a.label, a.workflow, a.task);
  return out;
}

// Whether a start of `role` must wait, and the holders to name: a capped role is full at its cap or while a step of it
// waits in the pool; an uncapped one when the three roles together hold agentPool.total places. `waiting` is null when
// the pool folder could not be read: then every role is full.
export function economyFull(economy, role, holders, waiting) {
  const cap = economy.roles[role];
  const mine = cap ? holders.filter((h) => h.roles === ALL || h.roles.includes(role)) : holders;
  const queued = waiting === null || waiting.includes(role);
  return { full: mine.length >= (cap ?? economy.total) || queued, cap: cap ?? null, held: mine.map((h) => h.label), queued };
}

// The start line's words for Economy mode, naming parallel.max once when it is below the build and small-fix caps.
export function economyStartWords(economy, max) {
  const caps = ECONOMY_ROLES.filter((r) => economy.roles[r]).map((r) => `${r} ${economy.roles[r]}`);
  const builds = (economy.roles.build ?? 0) + (economy.roles['small-fix'] ?? 0);
  const below = Number.isInteger(max) && max < builds ? `; parallel.max ${max} is below the build and small-fix places (${builds}), so hb run refuses a build beyond it` : '';
  return `economy: agent pool total ${economy.total}, ${caps.join(', ')}${below}`;
}
