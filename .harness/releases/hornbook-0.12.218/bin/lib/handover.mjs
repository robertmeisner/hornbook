// Explicit human appointments, recorded by the recipient under its own identity.
// The words and source are inspectable evidence, not a signature or an identity service.
import { canonical, sha256 } from './format.mjs';

export const HANDOVER_ROLES = ['po', 'owner', 'coordinator', 'implementer'];
const text = (x) => typeof x === 'string' && !!x.trim();
const actor = (x) => typeof x === 'string' && /^[a-z]+:[^\s*,]+$/.test(x);
const taskId = (x) => typeof x === 'string' && /^[A-Za-z][A-Za-z0-9_-]*-\d+$/.test(x);
const unique = (xs) => new Set(xs).size === xs.length;

export function authorizationProblems(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return ['authorization must be an object'];
  const problems = [];
  if (Object.keys(a).some((key) => !['owner', 'delegate', 'roles', 'tasks', 'words', 'source'].includes(key))) problems.push('authorization has unknown fields');
  if (!actor(a.owner) || !a.owner.startsWith('human:')) problems.push('authorization owner must name a human');
  if (!actor(a.delegate) || ['human', 'pool'].includes(a.delegate.split(':')[0])) problems.push('authorization delegate must name one agent');
  if (!Array.isArray(a.roles) || !a.roles.length || !unique(a.roles) || a.roles.some((r) => !HANDOVER_ROLES.includes(r))) problems.push('authorization roles must be a nonempty unique list of po, owner, coordinator or implementer');
  if (!Array.isArray(a.tasks) || !a.tasks.length || !unique(a.tasks) || !(a.tasks.length === 1 && a.tasks[0] === '*') && a.tasks.some((id) => !taskId(id))) problems.push('authorization tasks must be an explicit task list or ["*"]');
  if (!text(a.words) || !text(a.source)) problems.push('authorization needs the human owner words and source');
  return problems;
}

export const authorizationStatement = (a) => sha256(canonical({ owner: a.owner, delegate: a.delegate, words: a.words.trim(), source: a.source.trim() }));
export const handoverRequest = (authorization, requested) => sha256(canonical({
  statement: authorizationStatement(authorization), roles: [...authorization.roles].sort(), tasks: [...authorization.tasks].sort(),
  requested: [...new Set(requested)].sort(),
}));

export function handoverProblems(r) {
  const problems = authorizationProblems(r.authorization);
  const selection = r.selection;
  if (!taskId(r.task) || r.scope !== r.task) problems.push('handover must be bound to one task');
  if (!selection || !/^[0-9a-f]{40,64}$/.test(selection.ledger ?? '') || !Array.isArray(selection.tasks) || !selection.tasks.length || !unique(selection.tasks) || selection.tasks.some((id) => !taskId(id)) || !selection.tasks.includes(r.task)) problems.push('handover needs a frozen task selection and ledger revision');
  if (!Array.isArray(selection?.requested) || !selection.requested.length || selection.requested.some((id) => id !== '*' && !taskId(id)) || selection.requested.includes('*') && selection.requested.length !== 1) problems.push('handover needs its original selectors');
  if (!problems.length && !selection.requested.includes('*') && canonical([...selection.tasks].sort()) !== canonical([...new Set(selection.requested)].sort())) problems.push('frozen selection does not match the explicit selectors');
  if (!problems.length && r.request !== handoverRequest(r.authorization, selection.requested)) problems.push('handover request does not match its authorization and selectors');
  if (!problems.length && selection.tasks.some((id) => !r.authorization.tasks.includes('*') && !r.authorization.tasks.includes(id))) problems.push('authorization does not cover the frozen selection');
  if (r.actor?.kind !== 'agent' || r.actor?.id !== r.authorization?.delegate) problems.push('only the appointed agent records its own handover');
  return problems;
}

// A CAS retry retains this selection rather than expanding '*' against a newer ledger.
export function freezeSelection(model, requested) {
  if (!requested.length || requested.includes('*') && requested.length !== 1) throw new Error('handover needs task IDs or one quoted *');
  const tasks = requested[0] === '*' ? [...model.tasks.keys()].sort() : [...new Set(requested)].sort();
  if (!tasks.length) throw new Error('handover selected no existing tasks');
  for (const id of tasks) if (!model.tasks.has(id)) throw new Error('handover selected unknown task ' + id);
  return { ledger: model.commit, tasks, requested: [...new Set(requested)].sort() };
}
