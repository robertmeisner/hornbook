// A landing gap (DH-2564): no coordinator or PO in force on a branch's open tasks, delegates included, is named for that
// branch in integration.allow, so their finished work is refused only after its checks. Read from the branch's manifest as
// last fetched on the workflow route, with the backlog (DH-3116): no fetch of its own, no write, and never the public
// origin on a private route.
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

// Retarget and integration apply the same rule to the destination manifest and lane overrides.
export function checkMergeSuffix(value) {
  if (value === undefined || value === null || value === '') return { ok: true, suffix: '' };
  const bad = (reason) => ({ ok: false, reason });
  if (typeof value !== 'string') return bad('integration.mergeMessageSuffix is not a string');
  if (/[\u0000-\u001f\u007f]/.test(value)) return bad('integration.mergeMessageSuffix contains a control character');
  if (value.length > 200) return bad('integration.mergeMessageSuffix is longer than 200 characters');
  try { encodeURIComponent(value); } catch { return bad('integration.mergeMessageSuffix cannot be percent-encoded'); }
  return { ok: true, suffix: value };
}

// The branch a task lands on; without a task, the one the project integrates on.
const branchOf = (model, t) => plain(String(liveBranch(model.hb, t?.meta.integration) || model.hb?.integration || 'main'));

// Who may land on `branch`: { branch, landers, manifest, remote }, or only { branch, remote } when the list is
// unknown, or null where the branch no longer exists.
function landingOn(model, branch, { setting = false } = {}) {
  const route = model.route ?? originRoute, remote = route.alias;
  const commit = model.refs?.get(workflowRef(model, branch));
  // Every ledger fetch copies and prunes a private route's branches and the hb/ ones, so a missing one no longer exists.
  if (!commit) return !route.key && !branch.startsWith('hb/') ? { branch, remote } : null;
  const options = { allowFail: true, raw: true, ...(setting && { env: { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } }) };
  const read = (name) => git(model.root, ['show', `${commit}:${name}`], options);
  let manifest = MANIFEST_NAMES[0], shown = read(manifest);
  if (!shown.ok) {
    const old = read(MANIFEST_NAMES[1]);
    if (setting) {
      // Only a readable tree can confirm a missing file. A missing blob must not select an older list or imply an empty one.
      const missing = old.ok ? [manifest] : MANIFEST_NAMES;
      const tree = git(model.root, ['ls-tree', '--name-only', commit, '--', ...missing], options);
      if (!tree.ok || tree.out) return { branch, remote };
    }
    if (old.ok) [manifest, shown] = [MANIFEST_NAMES[1], old];
  }
  return { branch, landers: landers(shown.ok ? shown.out : null, branch), manifest, remote };
}

// Who may land on the project's own branch and on every branch the open `tasks` land on (DH-2565).
export const landingLists = (model, tasks) => [...new Set([undefined, ...tasks].map((t) => branchOf(model, t)))].map((branch) => landingOn(model, branch)).filter(Boolean);

// The gaps and the branches without a copy here among the open `tasks`, in first-seen order; a parent, or a task that
// names neither coordinator nor PO, does not count.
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

function remedy({ landers, manifest }) {
  const change = `of integration.allow in ${manifest}`;
  return landers.length ? `an agent on that list lands a reviewed change ${change} there, or the project's owner commits it when nobody on the list is available`
    : `the project's owner commits a change ${change} there`;
}

// A setting concerns new tasks only. A failed local read cannot undo a successful ledger write.
export function settingAdvice(model, branch) {
  const target = `${(model.route ?? originRoute).alias}/${branch}`;
  const roles = [['coordinator', model.defaults?.coordinator], ['PO', model.defaults?.po]].filter(([, id]) => id);
  if (!roles.length) return `note: A match for ${target} is unknown. Check the coordinator and PO defaults with hb task who.`;
  let on;
  try { on = landingOn(model, branch, { setting: true }); } catch { /* unreadable locally */ }
  if (!on?.landers) return `note: The landing list for ${target} is unknown. Check the branch, fetch it and repeat hb task set integration <branch>.`;
  const names = (pairs) => pairs.map(([role, id]) => `${role} ${id}`).join(', ');
  const matches = roles.filter(([, id]) => on.landers.includes(id));
  const source = `As last fetched, ${target} lists`;
  if (matches.length) return `note: ${source} default ${names(matches)} in ${on.manifest} (integration.allow).`;
  return `warning: ${source} ${on.landers.join(', ') || 'nobody'} for landing. No default matches (${names(roles)}). To add a default, ${remedy(on)}.`;
}

// The one line for a branch: who may land there now, and the way out.
export const gapText = (g) => `${g.branch}: no coordinator or PO of its open tasks (${g.leads.join(', ')}) may land there; as last fetched from ${g.remote}, ${g.landers.join(', ') || 'nobody'} may; to let one of them land, ${remedy(g)}`;
export const unknownText = (u) => `${u.branch}: who may land there is unknown, because this checkout has no copy of it from ${u.remote}; hb brings one with the backlog once ${u.remote} has the branch`;
