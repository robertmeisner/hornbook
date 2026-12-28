// Explicit human appointments, recorded by the recipient under its own identity.
// The words (or, in a project that keeps no quotations, the recipient's summary; DH-2618) and source are inspectable
// evidence, not a signature or an identity service.
import { canonical, sha256 } from './format.mjs';

export const HANDOVER_ROLES = ['po', 'owner', 'coordinator', 'implementer'];
// Older readers must skip an open appointment rather than grant the authorizing person project-wide authority.
export const SUMMARY_HANDOVER = 'handover-summary';
export const OPEN_HANDOVERS = ['handover-open', 'handover-open-summary'];
export const HANDOVER_TYPES = ['handover', SUMMARY_HANDOVER, ...OPEN_HANDOVERS];
export const isOpenSelection = (tasks) => Array.isArray(tasks) && tasks.length === 1 && tasks[0] === 'open';
const text = (x) => typeof x === 'string' && !!x.trim();
const actor = (x) => typeof x === 'string' && /^[a-z]+:[^\s*,]+$/.test(x);
const taskId = (x) => typeof x === 'string' && /^[A-Za-z][A-Za-z0-9_-]*-\d+$/.test(x);
const unique = (xs) => new Set(xs).size === xs.length;

// A ledger read validates every handover receipt many times, and the receipts of one handover share a frozen selection of
// up to every task id, so a list of task ids is checked once per list (by identity, then by content) and each id once (DH-1323).
// A list holds no fact of the receipt that carries it. shortcut: a checked list is assumed unchanged; receipts are not mutated after reading.
const ids = new Set(), lists = new WeakMap(), byContent = new Map(), requests = new Map();
let listCount = 0;
const isId = (x) => ids.has(x) || taskId(x) && !!ids.add(x);
function idList(xs) {
  if (!Array.isArray(xs)) return null;
  let m = lists.get(xs);
  if (m) return m;
  // Lists with the same length and ends share a bucket; a list matches a remembered one only element by element.
  const bucket = `${xs.length} ${xs[0]} ${xs.at(-1)}`, seen = byContent.get(bucket) ?? [];
  m = seen.find((k) => k.list.every((x, i) => x === xs[i]));
  if (!m) {
    const set = new Set(xs);
    m = { n: ++listCount, list: [...xs], set, unique: set.size === xs.length, ids: xs.every((x) => isId(x)), idsOrStar: xs.every((x) => x === '*' || isId(x)), sorted: canonical([...set].sort()) };
    if (byContent.size >= 10000) byContent.clear();
    byContent.set(bucket, [...seen, m]);
  }
  lists.set(xs, m);
  return m;
}

// What the authorization rests on: the owner's exact `words`, or the recipient's `summary` of the decision.
export const authorizationForm = (a) => (a.summary === undefined ? 'words' : 'summary');
export const handoverType = (a) => (isOpenSelection(a.tasks) ? 'handover-open' : 'handover') + (authorizationForm(a) === 'summary' ? '-summary' : '');

export function authorizationProblems(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return ['authorization must be an object'];
  const problems = [];
  if (Object.keys(a).some((key) => !['owner', 'delegate', 'roles', 'tasks', 'words', 'summary', 'source'].includes(key))) problems.push('authorization has unknown fields');
  if (!actor(a.owner) || !a.owner.startsWith('human:')) problems.push('authorization owner must name a human');
  if (!actor(a.delegate) || ['human', 'pool'].includes(a.delegate.split(':')[0])) problems.push('authorization delegate must name one agent');
  if (!Array.isArray(a.roles) || !a.roles.length || !unique(a.roles) || a.roles.some((r) => !HANDOVER_ROLES.includes(r))) problems.push('authorization roles must be a nonempty unique list of po, owner, coordinator or implementer');
  const tasks = idList(a.tasks);
  if (!tasks || !a.tasks.length || !tasks.unique || !(a.tasks.length === 1 && a.tasks[0] === '*') && !isOpenSelection(a.tasks) && !tasks.ids) problems.push('authorization tasks must be an explicit task list, ["*"] or ["open"]');
  if ((a.words === undefined) === (a.summary === undefined) || !text(a[authorizationForm(a)]) || !text(a.source)) problems.push('authorization needs its source and one of words (the human owner\'s own) or summary (your account of what the owner decided), never both');
  return problems;
}

export const authorizationStatement = (a) => sha256(canonical({ owner: a.owner, delegate: a.delegate, [authorizationForm(a)]: a[authorizationForm(a)].trim(), source: a.source.trim() }));
// The hash of canonical({ statement, roles, tasks, requested }), built from the lists' remembered sorted forms and kept per
// distinct authorization and selectors; each receipt's own request is still compared with it (DH-1323).
export const handoverRequest = (authorization, requested) => {
  const tasks = idList(authorization.tasks), selectors = idList(requested);
  const statement = JSON.stringify(authorizationStatement(authorization)), roles = canonical([...authorization.roles].sort());
  const key = `${tasks.n} ${selectors.n} ${statement} ${roles}`;
  let hash = requests.get(key);
  if (requests.size >= 10000) requests.clear();
  if (!hash) requests.set(key, hash = sha256(`{"requested":${selectors.sorted},"roles":${roles},"statement":${statement},"tasks":${tasks.unique ? tasks.sorted : canonical([...authorization.tasks].sort())}}`));
  return hash;
};

export function handoverProblems(r) {
  const problems = authorizationProblems(r.authorization);
  const type = r.type === 'handover' ? r.storedType ?? r.type : r.type;
  if (!problems.length && type !== handoverType(r.authorization)) problems.push('handover type does not match the authorization form and selection');
  const selection = r.selection, tasks = idList(selection?.tasks), requested = idList(selection?.requested);
  if (!taskId(r.task) || r.scope !== r.task) problems.push('handover must be bound to one task');
  if (!selection || !/^[0-9a-f]{40,64}$/.test(selection.ledger ?? '') || !tasks || !selection.tasks.length || !tasks.unique || !tasks.ids || !tasks.set.has(r.task)) problems.push('handover needs a frozen task selection and ledger revision');
  // A selection that names a stored list holds only its own task inline; the model checks the list itself (DH-2140).
  else if ('list' in selection && (!/^[0-9a-f]{64}$/.test(selection.list ?? '') || selection.tasks.length !== 1)) problems.push('a handover that names a stored task list holds only its own task');
  const open = OPEN_HANDOVERS.includes(type);
  if (open) {
    if (!isOpenSelection(selection?.requested) || !selection.list || typeof r.confirmation !== 'string' || !/^[0-9a-f]{64}$/.test(r.confirmation)) problems.push('open handover needs its selector, stored list and confirmation');
  } else {
    if (!requested || !selection.requested.length || !requested.idsOrStar || requested.set.has('*') && selection.requested.length !== 1) problems.push('handover needs its original selectors');
    if (!problems.length && !requested.set.has('*') && tasks.sorted !== requested.sorted) problems.push('frozen selection does not match the explicit selectors');
  }
  if (!problems.length && r.request !== handoverRequest(r.authorization, selection.requested)) problems.push('handover request does not match its authorization and selectors');
  const covered = !problems.length && idList(r.authorization.tasks).set;
  if (covered && !open && !covered.has('*') && selection.tasks.some((id) => !covered.has(id))) problems.push('authorization does not cover the frozen selection');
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

// A bulk handover stores its frozen list once, as handover-selections/<sha256 of the text>.json, and each receipt
// names it in selection.list, so a handover adds a fixed amount per task instead of the whole list per task (DH-2140).
export const selectionRecord = (tasks) => { const text = canonical({ tasks }); return { hash: sha256(text), text, path: `handover-selections/${sha256(text)}.json` }; };
export const SELECTION_RECORD = /^handover-selections\/([0-9a-f]{64})\.json$/;
// The task ids of a stored list when its text hashes to its name and holds a nonempty unique list of task ids, else null.
export function recordTasks(hash, text) {
  if (typeof text !== 'string' || sha256(text) !== hash) return null;
  let tasks;
  try { tasks = JSON.parse(text)?.tasks; } catch { return null; }
  const m = idList(tasks);
  return m && tasks.length && m.unique && m.ids ? { tasks, set: m.set } : null;
}
