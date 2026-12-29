// A build split (DH-2153): a task names a coordinator or PO and an implementer, but no actor that holds coordinator or
// PO on it (delegates included, as its effective roles list them) matches the implementer. The pump and hb deliver start
// a build only as such an actor, so a split task is never built by them. No I/O: callers pass a model or roles in.
import { ended, matchesResponsibility, roleProjection, withOwner } from './state.mjs';

const kindOf = (id) => (id.startsWith('human:') ? 'human' : 'agent');

// roles: { coordinator, po, implementer } each with { holder, actors } (derived.roles). Returns null or the three holders.
export function taskSplit(roles) {
  const coordinator = roles?.coordinator?.holder ?? '', po = roles?.po?.holder ?? '', implementer = roles?.implementer?.holder ?? '';
  if ((!coordinator && !po) || !implementer) return null;
  const leads = [...(roles.coordinator?.actors ?? []), ...(roles.po?.actors ?? [])];
  return leads.some((id) => matchesResponsibility({ id, kind: kindOf(id) }, implementer)) ? null : { coordinator, po, implementer };
}

// The role defaults as a task created now would get them, with ledger-wide delegations and appointments counted by the
// same rule as tasks (effectiveRoles), so role-default, handover and the brief never disagree.
export function defaultsSplit(model, defaults) {
  const meta = { po: defaults.po ?? '', owner: defaults.owner ?? '', coordinator: defaults.coordinator ?? '', implementer: defaults.implementer ?? '' };
  return taskSplit(roleProjection(model.receipts.get('*') ?? [], withOwner({ defaults }, { id: '', meta })));
}

// The split open leaf tasks among `ids` (not DONE, CLOSED or a parent), grouped by role combination in first-seen order.
// `readyOnly` keeps READY tasks without an active claim: the builds the pump would start (the brief).
export function buildSplits(model, ids, { readyOnly = false } = {}) {
  const groups = new Map();
  for (const id of ids) {
    const d = model.derived(id);
    if (ended(d.stage) || model.children.has(id) || (readyOnly && (d.stage !== 'READY' || d.claim))) continue;
    const split = taskSplit(d.roles);
    if (!split) continue;
    const key = JSON.stringify([split.coordinator, split.po, split.implementer]);
    if (!groups.has(key)) groups.set(key, { tasks: [], ...split });
    groups.get(key).tasks.push(id);
  }
  return [...groups.values()];
}

const idList = (ids) => (ids.length > 10 ? `${ids.slice(0, 10).join(', ')} and ${ids.length - 10} more` : ids.join(', '));
const rolesText = (s) => `coordinator ${s.coordinator || 'none'}, PO ${s.po || 'none'}, implementer ${s.implementer}`;
const LEAD = 'warning: no actor is both coordinator or PO and implementer of';

// The one line for the tasks of one role combination: what stops, and the way out.
export const splitText = (g) => `${idList(g.tasks)} (${rolesText(g)}): the pump and hb deliver start no build of them`;
export const splitWarning = (g) => `${LEAD} ${splitText(g)}; an implementer may still claim one itself; to let them build, hand the implementer role to the coordinator, or coordinator or PO to the implementer`;
export const defaultsWarning = (s) => `${LEAD} tasks created from now on (${rolesText(s)}): the pump and hb deliver will start no build of them; to let them build, name an implementer the coordinator or PO matches: hb task role-default implementer=<value>`;
