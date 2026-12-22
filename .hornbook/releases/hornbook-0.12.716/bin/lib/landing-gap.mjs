// A landing gap (DH-2564): no coordinator or PO in force on a branch's open tasks, delegates included, is named for that
// branch in integration.allow, so their finished work is refused only after its checks. Read from the branch's manifest as
// last fetched on the workflow route: no fetch, no write, and never the public origin on a private route.
import { git } from './ledger.mjs';
import { MANIFEST_NAMES } from './names.mjs';
import { originRoute, workflowRef } from './remotes.mjs';
import { liveBranch } from './state.mjs';

const ACTOR = /^[a-z]+:\S+$/;
const plain = (branch) => (branch.startsWith('refs/heads/') ? branch.slice(11) : branch);

// Who the manifest `text` (null when missing) lets land on `branch`: the rule of permission() in src/integrate.mjs, which a
// component cannot import. test/landing-gap.test.mjs keeps the two equal; edit both together.
export function landers(text, branch) {
  let allow;
  try { allow = JSON.parse(text).integration?.allow; } catch { return []; }
  const exact = (word) => typeof word === 'string' && word && !/[*?[\]]/.test(word);
  if (!Array.isArray(allow) || !allow.every((e) => exact(e?.target) && Array.isArray(e.actors) && e.actors.every((a) => exact(a) && ACTOR.test(a)))) return [];
  const entries = allow.filter((e) => plain(e.target) === plain(branch));
  return entries.length === 1 ? entries[0].actors : [];
}

// The branch a task lands on; without a task, the one the project integrates on.
const branchOf = (model, t) => plain(String(liveBranch(model.hb, t?.meta.integration) || model.hb?.integration || 'main'));

// Who may land on `branch`: { branch, landers, manifest, remote }, or only { branch, remote } where it was not fetched
// here, or null where it no longer exists.
function landingOn(model, branch) {
  const route = model.route ?? originRoute, remote = route.alias;
  const commit = model.refs?.get(workflowRef(model, branch));
  // Every ledger fetch copies and prunes a private route's branches and the hb/ ones, so a missing one no longer exists.
  if (!commit) return !route.key && !branch.startsWith('hb/') ? { branch, remote } : null;
  const read = (name) => git(model.root, ['show', `${commit}:${name}`], { allowFail: true, raw: true });
  let manifest = MANIFEST_NAMES[0], shown = read(manifest);
  if (!shown.ok) { const old = read(MANIFEST_NAMES[1]); if (old.ok) [manifest, shown] = [MANIFEST_NAMES[1], old]; }
  return { branch, landers: landers(shown.ok ? shown.out : null, branch), manifest, remote };
}

// Who may land on the project's own branch and on every branch the open `tasks` land on (DH-2565).
export const landingLists = (model, tasks) => [...new Set([undefined, ...tasks].map((t) => branchOf(model, t)))].map((branch) => landingOn(model, branch)).filter(Boolean);

// The gaps and the unfetched branches among the open `tasks`, in first-seen order; a parent, or a task that names neither
// coordinator nor PO, does not count.
export function landingGaps(model, tasks) {
  const branches = new Map();
  for (const t of tasks) {
    const { coordinator, po } = model.derived(t.id).roles ?? {};
    const leads = [...(coordinator?.actors ?? []), ...(po?.actors ?? [])];
    if (model.children.has(t.id) || !leads.length) continue;
    const branch = branchOf(model, t);
    branches.set(branch, new Set([...(branches.get(branch) ?? []), ...leads]));
  }
  const landingGap = [], landingUnknown = [];
  for (const [branch, leads] of branches) {
    const on = landingOn(model, branch);
    if (!on) continue;
    if (!on.landers) landingUnknown.push(on);
    else if (!on.landers.some((id) => leads.has(id))) landingGap.push({ branch, leads: [...leads], landers: on.landers, manifest: on.manifest, remote: on.remote });
  }
  return { landingGap, landingUnknown };
}

// The one line for a branch: who may land there now, and the way out.
export const gapText = (g) => {
  const may = g.landers.join(', '), change = `of integration.allow in ${g.manifest}`;
  return `${g.branch}: no coordinator or PO of its open tasks (${g.leads.join(', ')}) may land there; as last fetched from ${g.remote}, ${may || 'nobody'} may; to let one of them land, `
    + (may ? `an agent on that list lands a reviewed change ${change} there, or the project's owner commits it when nobody on the list is available`
      : `the project's owner commits a change ${change} there`);
};
export const unknownText = (u) => `${u.branch}: who may land there is unknown, because this checkout has not fetched it from ${u.remote}`;
