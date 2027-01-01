// Deterministic grooming rules. Each rule returns findings for one task; a leafOnly rule skips parent tasks.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NORMATIVE_SECTIONS, SECTIONS, openQuestions, taskAims, taskSize, taskCheckFinding } from './format.mjs';
import { CLOSED, STAGE, activeClaim, countedReceipts, effectiveRoles, holdsRole, withOwner, ended, lastActivity, liveBranch, versionContinues } from './state.mjs';
import { git } from './ledger.mjs';
import { workflowRef } from './remotes.mjs';
import { SETTINGS_FILES, currentWorkflow, prospectiveRealpath, statePath, within } from './names.mjs';
import { sequencesOf } from './sequences.mjs';

const ACTIVE = new Set(['REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE']);
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;

export const BUILTIN = [
  { id: 'no-priority', check: (t, b) => b.derived(t.id).stage !== 'DONE' && !priorityOf(t) ? ['no priority: set high, medium or low'] : [] },
  { id: 'missing-ready-items', leafOnly: true, check: (t, b) => {
    if (STAGE[b.derived(t.id).stage] >= STAGE.READY) return [];
    const empty = NORMATIVE_SECTIONS.filter((k) => (SECTIONS[k].list ? !t.sections[k].length : !t.sections[k])).map((k) => SECTIONS[k].title);
    return empty.length ? [`empty sections: ${empty.join(', ')}`] : [];
  } },
  // The Description opens with a short plain paragraph a person without context can read.
  { id: 'human-summary', check: (t) => {
    const first = t.sections.description.split(/\n\s*\n/)[0]?.trim() ?? '';
    if (!first) return ['Description has no opening summary for people'];
    const sentences = first.split(/(?<=[.!?])\s+/).filter(Boolean).length;
    const problems = [];
    if (/^\s*([-*#]|\d+\.)/m.test(first) || first.includes('`')) problems.push('the opening summary should be plain prose, without lists, headings or code');
    if (sentences > 5 || first.length > 700) problems.push(`the opening summary is long (${sentences} sentences); keep it to two to four`);
    return problems;
  } },
  { id: 'material-questions', leafOnly: true, check: (t) => {
    const n = openQuestions(t).filter((q) => q.material).length;
    return n ? [`${n} material question(s) open`] : [];
  } },
  { id: 'stale', leafOnly: true, check: (t, b, c) => {
    const d = b.derived(t.id);
    if (!ACTIVE.has(d.stage) && d.stage !== 'REFINING') return [];
    const last = (b.receipts.get(t.id) ?? []).at(-1)?.at ?? t.meta.updated_date ?? t.meta.created_date;
    const limit = c.staleDays ?? 14;
    return last && days(last, b.now) > limit ? [`no activity for ${Math.floor(days(last, b.now))} days`] : [];
  } },
  { id: 'blocked-without-next', leafOnly: true, check: (t) => (t.meta.condition === 'BLOCKED' && !t.meta.next ? ['BLOCKED without a next action'] : []) },
  { id: 'dependency-not-done-or-cycle', check: (t, b) => {
    const d = b.derived(t.id);
    if (d.cycle) return ['dependency cycle'];
    // A closed dependency never becomes DONE, so an unfinished task that waits for one is shown to its PO.
    return (t.meta.dependencies ?? []).flatMap((dep) => (!b.tasks.has(dep) ? [`dependency ${dep} does not exist`]
      : b.derived(dep).stage === CLOSED && !ended(d.stage) ? [`dependency ${dep} is CLOSED; drop the dependency, or have its PO reopen ${dep}`] : []));
  } },
  { id: 'ordinal-gap-or-duplicate', check: (t, b) => {
    if (t.meta.ordinal === undefined || t.meta.ordinal === '') return b.derived(t.id).stage === 'DONE' ? [] : ['no ordinal'];
    const same = [...b.tasks.values()].filter((x) => x.id !== t.id && x.meta.ordinal === t.meta.ordinal).map((x) => x.id);
    return same.length ? [`ordinal ${t.meta.ordinal} also used by ${same.join(', ')}`] : [];
  } },
  // An unfinished task with more plan steps than its size advises, or of class XL where the size has no such advice, is
  // too large to build as it stands; parents are checked too, as they are groomed. Its criteria are task-checks' part.
  { id: 'oversized', check: (t, b, hb) => {
    const s = taskSize({ ...t, title: t.meta.title }, hb);
    const { taskSize: word, advice } = taskAims(hb, t.meta);
    if (advice) return s.steps > advice.planSteps && b.derived(t.id).stage !== 'DONE' ? [`${s.steps} plan steps, above the ${advice.planSteps} of a ${word} task; consider splitting`] : [];
    return s.class === 'XL' && b.derived(t.id).stage !== 'DONE'
      ? [`size XL: ${s.chars} characters, ${s.criteria} criteria, ${s.steps} plan steps, ${s.paths} paths; consider splitting`] : [];
  } },
  { id: 'task-checks', check: (t, b, hb) => {
    const { message } = taskCheckFinding(t, hb);
    return message && b.derived(t.id).stage !== 'DONE' ? [message] : [];
  } },
  { id: 'over-budget', check: (t, b, hb) => {
    const { chars, budget, over } = taskSize({ ...t, title: t.meta.title }, hb);
    return over && b.derived(t.id).stage !== 'DONE' ? [`run text is ${chars} characters, over the budget of ${budget}; split or tighten it before its next run`] : [];
  } },
  // A task past the tightening threshold but still inside the configured budget fits: grooming advises tightening it and
  // never refuses; only the hard budget does that.
  { id: 'long-run-text', check: (t, b, hb) => {
    const { chars, budget, over } = taskSize({ ...t, title: t.meta.title }, hb);
    const { characters } = taskAims(hb, t.meta);
    return chars > characters && !over && b.derived(t.id).stage !== 'DONE'
      ? [`run text is ${chars} characters, over the ${characters}-character tightening threshold; tighten it before it grows past the budget of ${budget}`] : [];
  } },
  { id: 'overlap', leafOnly: true, check: (t, b, c) => {
    const mine = pathClaim(b, t.id);
    if (!mine) return [];
    const { exclusive } = parallelSettings(c);
    return [...b.tasks.keys()].filter((o) => o !== t.id).flatMap((o) => {
      const other = pathClaim(b, o);
      return other && pathOverlap(mine.paths, other.paths, exclusive).blocking.length ? [`claimed paths overlap ${o}`] : [];
    });
  } },
  // Unclaimed tasks up to READY should name the files they change, not whole folders.
  { id: 'coarse-paths', check: (t, b, c) => {
    const d = b.derived(t.id);
    if (d.claim || STAGE[d.stage] > STAGE.READY) return [];
    const numbered = sequenceFolders(parallelSettings(c).exclusive);
    return (t.meta.paths ?? []).filter((raw) => {
      const { s, key, star } = entry(raw);
      if (!star && numbered.has(key)) return false;
      return key === '' || star || /^[^/]+\/+$/.test(s) || /^[a-z][^/.]*$/.test(key);
    }).map((raw) => patternReservation(raw) ?? `${raw} covers a whole folder; list the files the task changes and adds`);
  } },
  { id: 'ready-invalidated', leafOnly: true, check: (t, b) => {
    const { valid } = countedReceipts(b, t.id);
    const approved = valid.filter((r) => r.type === 'po-decision' && r.outcome === 'approve').at(-1);
    return approved && !versionContinues(b, t.id, approved.taskVersion, t.version) ? ['changed since the PO approved it'] : [];
  } },
  { id: 'status-drift', check: (t, b) => {
    const d = b.derived(t.id);
    return t.meta.status !== d.stage ? [`status says ${t.meta.status}, receipts derive ${d.stage}`] : [];
  } },
  { id: 'unadjudicated-findings', leafOnly: true, check: (t, b) => {
    const g = b.derived(t.id).gates.flatMap((x) => x.reasons).filter((r) => r.startsWith('unadjudicated'));
    return g;
  } },
  { id: 'expired-lease', leafOnly: true, check: (t, b, c) => {
    const lease = b.lease(t.id);
    return lease?.expired ? [`lease of ${lease.actor} expired at ${lease.expires}`] : [];
  } },
  { id: 'superseded-claim', leafOnly: true, check: (t, b) => b.derived(t.id).superseded.map((f) => `${f} lost to the first claim`) },
  { id: 'ignored-receipts', check: (t, b) => b.derived(t.id).ignored.map((x) => `${x.receipt} ignored: ${x.reason}`) },
  { id: 'claim-without-activity', leafOnly: true, check: (t, b, c) => {
    const lease = b.lease(t.id);
    if (!lease) return [];
    const { valid } = countedReceipts(b, t.id);
    const claimAt = valid.filter((r) => r.type === 'claim').at(-1)?.order ?? -1;
    return valid.some((r) => r.order > claimAt && (r.actor?.id === lease.actor || r.claimant === lease.actor)) ? [] : [`${lease.actor} claimed it and has recorded nothing since`];
  } },
  { id: 'parent-link', check: (t, b) => {
    const found = b.linkProblems.filter((p) => p.task === t.id).map((p) => p.message);
    const deps = t.meta.dependencies ?? [];
    if (b.children.has(t.id)) {
      if (deps.length) found.push(`dependencies of a parent are ignored; move them to its children: ${deps.join(', ')}`);
      const lease = b.lease(t.id);
      if (lease) found.push(`claimed by ${lease.actor} before it became a parent; release the claim`);
    }
    const loop = b.parentLoops.get(t.id);
    if (loop && !b.children.has(t.id)) for (const dep of deps) if (b.parentLoops.get(dep) === loop) found.push(`dependency ${dep} forms a loop with parent links (${loop.join(', ')}); it is treated as a cycle`);
    return found;
  } },
  // A split loses nothing when every promise of the parent names the child that delivers it.
  { id: 'parent-coverage', check: (t, b) => {
    const kids = b.children.get(t.id);
    if (!kids) return [];
    if (!t.sections.acceptance.length) return ['no acceptance criteria: list each promise as a criterion naming the child that delivers it'];
    // An id may carry dotted parts, as the child of a split does (APP-18.1); it is read whole, so APP-18.1 never counts as APP-18.
    return t.sections.acceptance.flatMap((c, i) => ((c.text.match(/\b[A-Z][A-Z0-9]*-\d+(?:\.\d+)*\b/g) ?? []).some((x) => kids.includes(x)) ? [] : [`criterion #${i + 1} names no child: ${c.text.slice(0, 80)}`]));
  } },
];


// A task is in flight while its active claim holds its paths: its derived stage is before VERIFY. From VERIFY on
// the work only waits for integration, so the claim stays visible but holds no paths and does not count.
const FREES_PATHS = new Set(['VERIFY', 'ACCEPTANCE', 'DONE']);
export function pathClaim(model, id) {
  const d = model.derived(id);
  return FREES_PATHS.has(d.stage) ? null : d.claim;
}

export const PARALLEL_DEFAULTS = { max: 3, exclusive: ['package.json', 'package-lock.json', ...SETTINGS_FILES] };

// The backlog-wide parallel settings in the ledger's hb.json, with defaults; an invalid value names its key.
export function parallelSettings(hb = {}) {
  const p = hb.parallel === undefined ? {} : hb.parallel;
  if (p === null || typeof p !== 'object' || Array.isArray(p)) throw new Error('hb.json parallel must be an object with max and exclusive');
  const { max = PARALLEL_DEFAULTS.max, exclusive = PARALLEL_DEFAULTS.exclusive, additive = [] } = p;
  if (!Number.isInteger(max) || max < 1) throw new Error(`hb.json parallel.max must be a positive integer, not ${JSON.stringify(max)}`);
  if (!Array.isArray(exclusive) || exclusive.some((x) => typeof x !== 'string')) throw new Error(`hb.json parallel.exclusive must be an array of strings, not ${JSON.stringify(exclusive)}`);
  // An additive entry is one exact file, a folder written with a trailing `/`, or a name pattern with `*` in its last
  // segment only, a literal extension and a folder part (DH-1404), so an entry never widens to the folder that holds it.
  // A `?` or bracket is refused. An absolute path or a `..` segment is not below the repository root.
  const bad = Array.isArray(additive) ? additive.find((x) => typeof x !== 'string' || /[?\[\]]/.test(x) || /^([\\/]|[A-Za-z]:)|(^|[\\/])\.\.([\\/]|$)/.test(x)
    || (x.includes('*') ? !NAME_PATTERN.test(entry(x).s) : !entry(x).key || !(x.endsWith('/') || entry(x).file))) : additive;
  if (bad !== undefined) throw new Error(`hb.json parallel.additive must be an array of exact file paths, or folder paths ending in /, below the repository root, or name patterns with * in the last segment and a literal extension (src/locales/*.json), with no ? [ or ]; not ${JSON.stringify(bad)}`);
  return { max, exclusive: withAdditive([...exclusive], additive, sequencesOf(p.sequences).map((x) => x.folder)) };
}

// The additive shared files (DH-657) travel with the exclusive list as a property that is not listed among its items, so
// every overlap check that is handed the exclusive list applies both lists and no caller passes a second one. The folders
// of numbered files (parallel.sequences, DH-2869) travel the same way.
export const withAdditive = (exclusive, additive, sequences = []) => Object.defineProperties(exclusive, { additive: { value: additive }, sequences: { value: sequences } });
const sequenceFolders = (exclusive) => new Set((exclusive.sequences ?? []).map((x) => entry(x).key));

// An additive name pattern: a folder part without `*`, then a last segment with `*` that ends in a literal extension.
const NAME_PATTERN = /^[^*]*[^*/]\/[^/]*\*[^/]*\.[^./*]+$/;
// A name pattern as an anchored regex over a file key; its `*` matches within one segment and never crosses `/`.
const patternRegex = (s) => new RegExp(`^${s.split('*').map((part) => part.replace(/[.+^${}()|\\]/g, '\\$&')).join('[^/]*')}$`);

// One paths entry, on the string alone. key: the normalised path, '' for the repository root; an entry with `*` stands
// for the folder holding its first `*`. file: the entry names one file (no `*`, no trailing `/`, and a `.` after the
// first character of its last segment), so `.github` and `Makefile` are folders.
function entry(raw) {
  const s = String(raw).replace(/\\/g, '/').replace(/^\.\//, '');
  let key = s.replace(/\/+$/, '');
  if (key === '.') key = '';
  const star = key.indexOf('*');
  if (star >= 0) key = key.slice(0, Math.max(0, key.lastIndexOf('/', star)));
  const file = key !== '' && star < 0 && !s.endsWith('/') && key.split('/').at(-1).indexOf('.', 1) > 0;
  return { s, key, star: star >= 0, file };
}

export function patternReservation(raw, claimed = false) {
  const { star, key } = entry(raw);
  if (!star) return null;
  return `${raw} ${claimed ? 'reserves' : 'would reserve'} ${key || 'the repository root'}. List exact files to narrow the claim.`;
}

// A documentation file, by extension: two tasks that both edit one merge cleanly often enough to run side by side (DH-1356).
const isDocumentation = (key) => /\.(md|mdx|txt)$/i.test(key);

// Graded overlap of two path lists. The root, a folder, a folder prefix, the same file on the exclusive list, or the same
// source file blocks, so tasks that change it run one after another instead of colliding at integration (DH-1356);
// the same documentation file (.md, .mdx, .txt) elsewhere is shared, because integration lands them one at a time and merges it.
// An overlap that lies wholly inside an additive entry of hb.json parallel.additive (a file many tasks add lines to, or
// a folder of such files) is shared too, whatever shape the two entries have; the exclusive list wins over it. A name
// pattern entry (DH-1404) shares only an overlap whose narrower side is one concrete file that the pattern matches.
// A task that names the folder of a numbered sequence adds the next file there, so that entry is shared (DH-2869); two
// tasks that name one existing file in the folder still block.
// Returns { blocking: [[x, y]...], shared: [x...] } with the entries as `a` writes them.
export function pathOverlap(a = [], b = [], exclusive = PARALLEL_DEFAULTS.exclusive) {
  const only = new Set(exclusive.map((x) => entry(x).key));
  const listed = (exclusive.additive ?? []).map(entry);
  const additive = listed.filter((e) => !e.star).map((e) => e.key);
  const patterns = listed.filter((e) => e.star).map((e) => patternRegex(e.s));
  const numbered = sequenceFolders(exclusive);
  const blocking = [], shared = [];
  for (const x of a) for (const y of b) {
    const [p, q] = [entry(x), entry(y)];
    if (p.key && q.key && p.key !== q.key && !p.key.startsWith(`${q.key}/`) && !q.key.startsWith(`${p.key}/`)) continue;
    // Two overlapping entries overlap in the narrower one: the longer key.
    const common = p.key.length >= q.key.length ? p.key : q.key;
    const narrow = p.key.length > q.key.length ? p.file : q.key.length > p.key.length ? q.file : p.file && q.file;
    if (p.key && p.key === q.key && p.file && q.file && !only.has(p.key) && isDocumentation(p.key)) shared.push(x);
    else if (!only.has(common) && (additive.some((k) => common === k || common.startsWith(`${k}/`)) || (narrow && patterns.some((r) => r.test(common)))
      || [p, q].some((e) => !e.star && numbered.has(e.key)))) shared.push(x);
    else blocking.push([x, y]);
  }
  return { blocking, shared };
}

// Refusals are gate answers; next() moves on to another task only for these.
export const refuse = (message) => Object.assign(new Error(message), { refusal: true });

export const byOrdinal = (model) => [...model.tasks.values()].sort((a, b) => (a.meta.ordinal ?? 1e9) - (b.meta.ordinal ?? 1e9) || (a.id < b.id ? -1 : 1));

// The claims that hold paths (the tasks in flight), as overlap holders, in ordinal order. Only a task with a claim
// receipt, or a migrated receipt carrying a legacy claim, can hold one (activeClaim), so no other task is derived (DH-1386).
const mayHoldClaim = (model, id) => (model.receipts.get(id) ?? []).some((r) => r.type === 'claim' || (r.type === 'migrated' && r.claim));
function mergedTaskRefs(model, target) {
  const merged = new Map();
  const tip = model.refs.get(workflowRef(model, target))
    ?? (model.route?.key ? null : model.refs.get(`refs/heads/${target}`));
  if (!tip) return merged;
  const result = git(model.root, ['for-each-ref', '--merged', tip, '--format=%(objectname) %(refname)', workflowRef(model, 'hb/task')], { allowFail: true });
  if (result.ok) {
    for (const line of result.out.split('\n')) {
      const [sha, ref] = line.split(' ');
      if (ref) merged.set(ref, sha);
    }
  }
  return merged;
}

export function pathHolders(model) {
  const merged = new Map();
  return byOrdinal(model).flatMap((t) => {
    if (t.meta.status === CLOSED) return [];
    if (t.meta.status === 'DONE') {
      // A reopened dependency alone cannot reserve merged files. A new task tip can. Asked before the receipts are read (DH-2843).
      const ref = workflowRef(model, `hb/task/${t.id}`);
      const head = model.refs?.get(ref);
      if (!head) return [];
      const target = liveBranch(model.hb, t.meta.integration) || model.hb?.integration || 'main';
      if (!merged.has(target)) merged.set(target, mergedTaskRefs(model, target));
      if (merged.get(target).get(ref) === head) return [];
    }
    if (!mayHoldClaim(model, t.id)) return [];
    const c = pathClaim(model, t.id);
    return c ? [{ id: t.id, paths: c.paths ?? [], by: `claimed by ${c.actor.id}` }] : [];
  });
}

// A split parent names the tasks it is to be delivered as in its front matter field `expected_children` (DH-269). While
// that list is not empty the task is a container, also before its first child exists: it is not approved READY and not
// claimed. Returns the listed ids, or null for a task that declares none.
export function expectedChildren(t) {
  const v = t.meta?.expected_children;
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return null;
  return (Array.isArray(v) ? v : [v]).map(String);
}
const splitParent = (id, expected, verb) => `${id} is a split parent that expects the children ${expected.join(', ')}; ${verb} those instead (each child names ${id} in parent_task_id), or empty expected_children when the task is delivered whole`;

// A claimed path is outside the repository when it is outside as text and through its links (DH-1121): it names no
// repository file, so path-ownership leaves it out of the comparison and the claim check refuses a task with only such paths
// (DH-1723). Neither the root, below it, nor a folder holding it is outside.
export function outsideRepository(root, value) {
  const outside = (p) => !within(p, root) && !within(root, p);
  // A wildcard entry stands for the folder holding its first wildcard segment, so only the part before it is classified.
  const parts = value.split(process.platform === 'win32' ? /[\\/]/ : '/'), cut = parts.findIndex((part) => /[*?\[\]]/.test(part));
  if (cut >= 0) value = parts.slice(0, cut).join('/');
  if (!outside(path.resolve(root, value))) return false;
  // Unnormalised on purpose: each link is followed before the '..' after it. An unresolvable path stays checked.
  try { return outside(prospectiveRealpath(path.isAbsolute(value) ? value : `${root}${path.sep}${value}`)); } catch { return false; }
}

// The claim rules that need no git, shared by claim, next and next --parallel; the first that fails throws a refusal.
// A null actor is an agent from the pool. `on` names the dependency a claim starts on, which does not hold it (DH-2850).
// Returns the files shared with holders: [{ path, with }].
export function claimChecks(model, t, actor, holders, exclusive, on = null) {
  const id = t.id;
  const kids = model.children.get(id);
  if (kids) throw refuse(`${id} is a parent task; claim one of its children: ${kids.join(', ')}`);
  const expected = expectedChildren(t);
  if (expected) throw refuse(splitParent(id, expected, 'create and claim'));
  const d = model.derived(id);
  if (d.stage === CLOSED) throw refuse(`${id} is closed (${d.closed?.kind ?? 'its children are closed'}); its PO reopens it with hb task reopen ${id} --channel "<words>" --as <po>`);
  if (!d.claim && STAGE[d.stage] >= STAGE.VERIFY) throw refuse(`${id} is ${d.stage}; finished work needs no claim`);
  if (model.hb?.legacyIntegration === `hb/task/${id}`) throw refuse(`${id}'s own branch ${model.hb.legacyIntegration} is retired; any remaining work is the owner's decision`);
  const ready = d.gates.find((g) => g.into === 'READY');
  if (!ready?.ok) throw refuse(`${id} is not READY: ${ready?.reasons.join('; ')}`);
  if (d.stage === 'READY' && !t.sections.acceptance.length) throw refuse(`${id} is READY without acceptance criteria; send it back to grooming`);
  if (d.condition === 'PAUSED') throw refuse(`${id} is paused`);
  const implementing = d.gates.find((g) => g.into === 'IMPLEMENTING');
  const depProblems = (implementing?.reasons ?? []).filter((r) => r.startsWith('dependency') && !r.startsWith(`dependency ${on} `));
  if (depProblems.length) throw refuse(`${id}: ${depProblems.join('; ')}`);
  const current = d.claim;
  if (current && current.actor.id !== actor?.id) throw refuse(`${id} is claimed by ${current.actor.id} since ${current.at}`);
  if (current && current.actor.session && current.actor.session !== actor.session && actor.session !== 'unknown') throw refuse(`${actor.id} already holds ${id} from session ${current.actor.session}`);
  // A task whose every path lies outside the repository leaves no commit here for any workflow to build (DH-1723).
  const outside = !current && model.root && t.meta.paths?.length ? t.meta.paths.filter((p) => outsideRepository(model.root, p)) : [];
  if (outside.length && outside.length === t.meta.paths.length) throw refuse(`${id} changes only paths outside this repository (${outside.join(', ')}): external: deliver it by hand; no workflow can build it; then record it with hb task direct ${id} --repo <sibling checkout> --branch <branch>`);
  const shared = [], blocked = [], held = [], reservations = new Set();
  for (const h of holders) {
    if (h.id === id) continue;
    const o = pathOverlap(t.meta.paths ?? [], h.paths, exclusive);
    for (const [own, other] of o.blocking) {
      held.push(own);
      const mine = patternReservation(own);
      const theirs = patternReservation(other, !h.proposed);
      if (mine) reservations.add(mine);
      if (theirs) reservations.add(theirs);
    }
    if (o.blocking.length) blocked.push(`${h.id}, ${h.by}: ${o.blocking.map(([own, held]) => `${own} (${id}) and ${held} (${h.id})`).join('; ')}`);
    for (const p of o.shared) shared.push({ path: p, with: h.id });
  }
  // Every overlapping holder is named at once, so releasing one does not just uncover the next refusal.
  // held: this task's own entries that block, so next --parallel can name what held it back (DH-1405).
  if (blocked.length) {
    // Keep each pair intact for the pump, which reads the semicolon-separated pairs in skipped.reason.
    const reason = [blocked.join('; also '), ...reservations].join('; ');
    throw Object.assign(refuse(`${id} paths overlap ${reason}`), { held });
  }
  const who = actor?.id ?? 'a pool agent';
  const implementer = effectiveRoles(model, t).implementer.holder;
  if (!current && implementer === 'pool:agents' && actor?.kind === 'human') throw refuse('this task is for agents');
  if (!current && !holdsRole([...(model.receipts.get('*') ?? []), ...countedReceipts(model, id).valid], 'implementer', actor ?? { id: 'pool:agents', kind: 'agent' }, withOwner(model, t))) throw refuse(who + ' does not match implementer ' + implementer);
  return shared;
}

// The priority a task writes, as text, or null. A list (`priority: [urgent]`) reads as its items, so the text shown is the
// text ranked.
export const priorityOf = (task) => {
  const v = task.meta.priority;
  const text = Array.isArray(v) ? v.join(', ') : typeof v === 'string' ? v : '';
  return text.trim() || null;
};
const PRIORITY_RANK = new Map([['high', 0], ['medium', 1], ['low', 2]]);
// The one ranking of a written priority: high, then medium and any missing or other value, then low. next and the pump share it.
export const priorityRank = (priority) => PRIORITY_RANK.get(priority) ?? 1;

// Every task in the order next and next --parallel propose them: most urgent first, a task being as urgent as the highest
// priority among itself and the tasks it unblocks, then most unblocked tasks, then its own higher priority (a missing or
// other value ranks as medium), then smaller run text, then id with numbers compared as numbers. Each entry:
// { task, unblocks, priority, chars }. A task unblocks another when the other lists it as a dependency, directly or
// through a chain of tasks that are not DONE; only leaves add dependency links, as the gates read them, and a link that a
// counting dependency-override receipt names is skipped, as the gates skip it.
export function proposalOrder(model) {
  const waiting = new Map(); // dependency id -> the leaves that wait for it
  for (const t of model.tasks.values()) {
    const deps = model.children.has(t.id) ? [] : t.meta.dependencies ?? [];
    if (!deps.length) continue;
    const overridden = new Set(countedReceipts(model, t.id).valid.filter((r) => r.type === 'dependency-override').map((r) => r.dependency));
    for (const dep of deps) if (!overridden.has(dep)) waiting.set(dep, [...(waiting.get(dep) ?? []), t.id]);
  }
  // Walks from the task over the leaves waiting for it and over the parent links, a dependency on a parent being a
  // dependency on each child. Each task is entered once, a DONE task is neither counted nor entered, and parents are
  // walked through but not counted; the seen set also ends a cycle. Returns the count and the best priority rank among
  // the task and the counted tasks.
  const walk = (task) => {
    const seen = new Set([task.id]);
    const stack = [task.id];
    let count = 0, urgency = priorityRank(priorityOf(task));
    while (stack.length) {
      const cur = stack.pop();
      const parent = model.parents.get(cur);
      for (const next of [...(waiting.get(cur) ?? []), ...(parent ? [parent] : [])]) {
        if (seen.has(next) || ended(model.derived(next).stage)) continue;
        seen.add(next);
        if (!model.children.has(next)) {
          count++;
          urgency = Math.min(urgency, priorityRank(priorityOf(model.tasks.get(next))));
        }
        stack.push(next);
      }
    }
    return { count, urgency };
  };
  return [...model.tasks.values()].map((task) => {
    const { count, urgency } = walk(task);
    return { task, unblocks: count, urgency, priority: priorityOf(task), chars: taskSize({ ...task, title: task.meta.title }, {}).chars };
  }).sort((a, b) => a.urgency - b.urgency || b.unblocks - a.unblocks || priorityRank(a.priority) - priorityRank(b.priority)
    || a.chars - b.chars || a.task.id.localeCompare(b.task.id, 'en', { numeric: true })).map(({ urgency, ...e }) => e);
}

// The proposal of next --parallel: up to n unclaimed READY tasks, in proposalOrder, that pass every claim rule and do not
// block each other, capped by max minus the tasks in flight. Every candidate runs through all checks; one that passes
// after the proposal is full is skipped with "no free slot".
// How long a claim with no run in progress keeps its build place. Six hours is longer than a build and than a session of
// work by hand, so only a claim that has really gone quiet gives its place up; its lease, branch and paths are not
// touched. The quiet time counts from the latest of: the claimant's last ledger receipt on the task (a heartbeat receipt
// too), the last heartbeat of the supervisor of the task's latest launch, and the end of the task's last recorded run.
export const IDLE_CLAIM_MS = 6 * 3600000;

// The time of the last heartbeat a supervisor wrote into its launch log, in ms, or null.
function lastHeartbeat(launch) {
  if (!/^[a-f0-9]{24}$/.test(String(launch?.token))) return null;
  try {
    const fd = fs.openSync(launch.log, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, 262144));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      const last = [...buf.toString('utf8').matchAll(new RegExp(`^heartbeat ${launch.token} (\\S+)$`, 'gm'))].at(-1);
      const at = Date.parse(last?.[1]);
      return Number.isFinite(at) ? at : null;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

// What hb's own run records in the state folder's runs.jsonl say about the runs of tasks: the task a launch was given
// (never a run's message text) and the lines that end a run. null means not known, and the caller then counts every
// claim: there are no records here, or a run in progress has no recorded task and its supervisor's last heartbeat is
// under IDLE_CLAIM_MS old or cannot be read (a no-task run whose last heartbeat is older is set aside as abandoned: it
// could belong only to a claim that already counts as quiet). Otherwise { running, lastSeen }.
// running: the tasks with a run that has no recorded end, whatever its age; a supervisor that died or a foreground run
// that was stopped holds until hb run --check records the run. A managed launch counts from the line hb writes before
// Archon starts, in the foreground too, so a run counts before Archon names it. lastSeen(task): the latest time, in ms,
// the records show for the task (the end of its last recorded run, or any later line), or the last heartbeat of its
// latest supervised launch; null when there is none.
export function runningTasks(project, { missingIsEmpty = false } = {}) {
  let text;
  try { text = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8'); } catch (e) {
    if (!missingIsEmpty || e.code !== 'ENOENT') return null;
    text = '';
  }
  const { runs, intents } = runRows(text);
  const running = new Set(intents.values());
  const seen = new Map();
  for (const st of runs.values()) {
    if (st.task) {
      const s = seen.get(st.task) ?? { at: null, launch: null, index: -1 };
      if (st.at !== null && !(st.at <= s.at)) s.at = st.at;
      if (st.launch && st.index > s.index) Object.assign(s, { launch: st.launch, index: st.index });
      seen.set(st.task, s);
    }
    if (!st.started || st.ended) continue;
    if (!st.task) {
      const beat = lastHeartbeat(st.launch);
      if (beat !== null && Date.now() - beat > IDLE_CLAIM_MS) continue;
      return null;
    }
    running.add(st.task);
  }
  const lastSeen = (task) => {
    const s = seen.get(task);
    const times = [s?.at, lastHeartbeat(s?.launch)].filter((t) => t !== null && t !== undefined);
    return times.length ? Math.max(...times) : null;
  };
  return { running: [...running], lastSeen };
}

// The rows of runs.jsonl folded per run (by Archon run id) and the managed launches Archon has not named yet (by task and
// branch); runningTasks and taskRuns read the same answer.
export function runRows(text) {
  const runs = new Map();
  const intents = new Map();
  const parsed = Array.isArray(text);
  (parsed ? text : text.split('\n')).forEach((line, index) => {
    let row;
    try { row = parsed ? line : JSON.parse(line); } catch { return; }
    if (!row || typeof row !== 'object') return;
    const task = row.deliveryLaunch?.task ?? row.task;
    const intent = row.deliveryLaunch && typeof task === 'string' && task ? `${task}\n${row.deliveryLaunch.branch}` : null;
    if (typeof row.run !== 'string') {
      if (intent) intents.set(intent, task);
      return;
    }
    if (intent) intents.delete(intent);
    const st = runs.get(row.run) ?? { task: null, launch: null, index: -1, at: null, started: false, ended: false, paused: false, workflow: null, verdict: null, artifacts: null };
    runs.set(row.run, st);
    if (typeof row.workflow === 'string') st.workflow = currentWorkflow(row.workflow);
    if (typeof task === 'string' && task) st.task = task;
    const at = Date.parse(row.at);
    if (Number.isFinite(at) && !(at <= st.at)) st.at = at;
    // A supervisor's launch line (a continuation writes a new one) starts or restarts the run; a foreground run has
    // its delivery line, or the line naming its task.
    if (row.token && row.log) Object.assign(st, { launch: row, index, started: true, ended: false, paused: false });
    else if (row.deliveryLaunch || row.task) st.started = true;
    if (row.recovery === 'resume' || row.recovery === 'adopt') {
      if (row.state === 'starting') Object.assign(st, { started: true, ended: false, paused: false });
      // A failed continuation started nothing; an adopted source is continued by another run.
      else if (row.state === 'failed' || (row.state === 'started' && row.continuedBy)) st.ended = true;
    }
    // A recorded verdict ends the run, and so does a spend stop. A pause does not: the run waits to be resumed. A complete
    // retirement line (a nonblank reason and actor and a time, as settledRunLine in src/verdict-recording.mjs reads it) ends it too,
    // such as a paused run of an older task version that hb cleared (DH-2315).
    if ((typeof row.verdict === 'string' && !['running', 'paused'].includes(row.verdict)) || typeof row.stopped === 'string') st.ended = true;
    if (typeof row.verdict === 'string') Object.assign(st, { paused: row.verdict === 'paused', verdict: row.verdict, artifacts: row.artifacts ?? null });
    if (row.retired === true && typeof row.reason === 'string' && row.reason.trim() && typeof row.by === 'string' && row.by.trim() && row.retiredAt != null) Object.assign(st, { ended: true, verdict: 'retired' });
  });
  return { runs, intents };
}

// The runs of one task that have no recorded end, for hb run's choice to refresh a stale task branch (DH-1283): null when
// runs.jsonl cannot be read, otherwise [{ run, paused }], with run null for a managed launch Archon has not named yet and
// paused true while the run's latest verdict is a pause. Runs of other tasks, and runs with no recorded task, are not
// listed: they cannot publish this task's branch.
export function taskRuns(project, task) {
  let text;
  try { text = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8'); } catch { return null; }
  const { runs, intents } = runRows(text);
  const unnamed = [...intents.values()].filter((t) => t === task).map(() => ({ run: null, paused: false }));
  return [...unnamed, ...[...runs].filter(([, st]) => st.task === task && st.started && !st.ended).map(([run, st]) => ({ run, paused: st.paused }))];
}

// The runs of runs.jsonl (runRows), for pausedRuns, runningGrooms and groomFailed; a missing or unreadable journal gives none.
export function journalRuns(project) {
  try { return runRows(fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8')).runs; } catch { return new Map(); }
}

// The paused runs of every task, as taskRuns reads them: Map(task -> [run id]). A paused run puts off every new start of
// its task (matchingTaskRun in src/task-launch.mjs), so the task command and its next step name its cancel (DH-2382).
export function pausedRuns(runs) {
  const byTask = new Map();
  for (const [run, st] of runs) {
    if (st.task && st.started && !st.ended && st.paused) byTask.set(st.task, [...(byTask.get(st.task) ?? []), run]);
  }
  return byTask;
}

// The refinements of a task that run now, neither ended nor paused, oldest first (DH-3083): [run id].
export const runningGrooms = (runs, id) => [...runs].filter(([, st]) => st.task === id && st.workflow === 'hornbook-groom' && st.started && !st.ended && !st.paused).map(([run]) => run);

// The version a groom run loaded, from its artifacts' task.json; null when it cannot be read.
export const groomVersion = (artifacts) => {
  try { return JSON.parse(fs.readFileSync(path.join(artifacts, 'task.json'), 'utf8')).version ?? null; } catch { return null; }
};

// What is left to do about the refinement of a version, where hb deliver starts none: it and the next step both ask here, so
// they cannot differ (DH-3083). 'again': only a person's command refines it again (refineCommand), as the PO declined the
// version, a new refinement was asked for or its owner sent the task back to be refined after it was made, or its
// refinement failed. 'settled': a refinement made it, and
// what it still waits for (an open question, an empty field) another paid one would not settle. null: neither.
// draft: the last draft receipt of the version; declined, regrill and sentBack: the times in the task's status, where
// regrill and sentBack stay set after the refinement they asked for.
export const refinementLeft = ({ draft, declined, regrill, sentBack, failed }) => (!draft?.run ? (failed ? 'again' : null)
  : declined || [regrill, sentBack].some((time) => Date.parse(time) > Date.parse(draft.at)) ? 'again' : 'settled');
export const refineCommand = (id, as) => `hb run hornbook-groom --task ${id} --as ${as}`;

// Whether a recorded groom of the task ended without passing on this version: hb deliver starts no second one (DH-3064).
export const groomFailed = (runs, id, version) => [...runs.values()].some((st) => st.task === id && st.workflow === 'hornbook-groom'
  && st.ended && st.verdict && !['passed', 'retired'].includes(st.verdict) && groomVersion(st.artifacts) === version);

// Who holds a build place (DH-383). A claim is ownership; a place is taken by work in progress. An expired lease keeps
// its paths but holds no place. `records` is runningTasks' answer: when it is null every unexpired claim holds a
// place, as before. A claim with no run still holds its place until it has been quiet for IDLE_CLAIM_MS; such a claim
// is listed in `noRun` either way, with `holds` false once the place is free. The claim's paths are held throughout:
// claim, next and next --parallel all read them from pathHolders, so next offers nothing claim refuses.
export function buildPlaces(model, records) {
  const inFlight = [], noRun = [];
  for (const c of pathHolders(model)) {
    const lease = model.lease?.(c.id);
    if (lease?.expired) continue;
    if (!lease || !records || records.running.includes(c.id)) { inFlight.push(c.id); continue; }
    const quietMs = Date.parse(model.now) - Math.max(Date.parse(lease.lastActivity), records.lastSeen(c.id) ?? -Infinity);
    const holds = !(quietMs > IDLE_CLAIM_MS);
    if (holds) inFlight.push(c.id);
    noRun.push({ id: c.id, actor: lease.actor, quietMinutes: Math.max(0, Math.round(quietMs / 60000)), holds });
  }
  return { inFlight, noRun };
}

// How many READY tasks, unclaimed and not parents, name each path entry, as written: Map entry -> count (DH-1405).
export function readyPathCounts(model) {
  const counts = new Map();
  for (const t of model.tasks.values()) {
    const d = model.derived(t.id);
    if (d.claim || d.stage !== 'READY' || model.children.has(t.id)) continue;
    for (const p of new Set(t.meta.paths ?? [])) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  return counts;
}

// Why a READY task under a start hold (DH-2146) is not proposed; the pump reads this form back (proposalOf).
export const startHoldText = (id, h) => `${id} is held: ${h.reason}${h.until ? ` (until ${h.until} is DONE)` : ''}`;

export function proposeSet(model, actor, n, { max, exclusive, running, places }) {
  const selected = { build: 0, 'small-fix': 0 };
  const claims = pathHolders(model);
  const { inFlight, noRun } = buildPlaces(model, running);
  const free = Math.max(0, max - inFlight.length);
  const limit = Math.min(n, free);
  const tasks = [], skipped = [], held = new Set();
  for (const { task: t, unblocks, priority, chars } of proposalOrder(model)) {
    const d = model.derived(t.id);
    if (d.claim || d.stage !== 'READY') continue;
    if (d.startHold) { skipped.push({ id: t.id, reason: startHoldText(t.id, d.startHold) }); continue; }
    try {
      const proposed = tasks.map((p) => ({ id: p.id, paths: p.paths, by: 'proposed in this set', proposed: true }));
      const shared = claimChecks(model, t, actor, [...claims, ...proposed], exclusive);
      const role = d.fastLane?.selected ? 'small-fix' : 'build';
      // Every proposal uses a place against an uncapped role's pool-wide limit.
      const used = places?.uncapped.includes(role) ? tasks.length : selected[role];
      if (tasks.length >= limit || (places && used >= places[role])) skipped.push({ id: t.id, reason: 'no free slot' });
      else if (places && !['coordinator', 'po'].some(key => d.roles[key].actors.includes(actor?.id))) {
        skipped.push({ id: t.id, reason: 'outside pump authority', coordinator: d.roles.coordinator.holder, po: d.roles.po.holder });
      } else {
        tasks.push({ id: t.id, title: t.meta.title, paths: t.meta.paths ?? [], shared, unblocks, priority, chars });
        selected[role]++;
      }
    } catch (e) {
      if (!e.refusal) throw e;
      for (const p of e.held ?? []) held.add(p);
      skipped.push({ id: t.id, reason: e.message });
    }
  }
  // An entry held back counts only when READY tasks share it; one held by a claim alone is named in skipped already.
  const counts = tasks.length < n && held.size ? readyPathCounts(model) : new Map();
  const heldBack = [...held].map((p) => ({ path: p, tasks: counts.get(p) ?? 0 })).filter((h) => h.tasks >= 2);
  const reason = tasks.length ? null : free === 0 ? `parallel.max ${max} reached; in flight: ${inFlight.join(', ') || 'none'}` : 'no task qualifies';
  // Only ordinary empty proposals need a second pass explaining every unfinished task.
  return { max, inFlight, ...(noRun.length && { noRun }), free, reason, tasks, skipped: tasks.length || places ? skipped : passedOver(model, actor, exclusive, { capped: true }),
    ...(heldBack.length && { heldBack }) };
}

// A refusal names its task: claim and the reason lines print it with the id first; skipped in a proposal keeps its own text.
export const withId = (id, msg) => (msg.startsWith(`${id} `) || msg.startsWith(`${id}:`) ? msg : `${id}: ${msg}`);

// Why each unfinished task (before VERIFY) was not picked, in proposal order: { id, reason }, the reason starting with the
// id. A READY task that passed every check gets 'no free slot' when the cap is full. Runs only when nothing is picked.
// refused maps a task to the refusal its claim plan gave in next, which the claim checks alone do not show.
export function passedOver(model, actor, exclusive, { refused = new Map(), capped = false } = {}) {
  const holders = pathHolders(model);
  const check = (t) => {
    try { claimChecks(model, t, actor, holders, exclusive); return null; } catch (e) { if (!e.refusal) throw e; return withId(t.id, e.message); }
  };
  const lines = [];
  for (const { task: t } of proposalOrder(model)) {
    const { id } = t;
    const d = model.derived(id);
    if (STAGE[d.stage] >= STAGE.VERIFY) continue;
    const ready = d.gates.find((g) => g.into === 'READY');
    let reason;
    if (model.children.has(id)) reason = check(t);
    else if (d.claim) reason = `${id} is claimed by ${d.claim.actor.id} since ${d.claim.at}`;
    else if (d.startHold && d.stage === 'READY') reason = startHoldText(id, d.startHold);
    else if (!ready.ok) reason = `${id} is ${d.stage}, not READY: ${ready.reasons[0]}${ready.reasons.length > 1 ? `, and ${ready.reasons.length - 1} more` : ''}`;
    else reason = check(t) ?? (refused.has(id) ? withId(id, refused.get(id)) : capped && d.stage === 'READY' ? 'no free slot' : `${id} is ${d.stage} with no active claim`);
    lines.push({ id, reason });
  }
  return lines;
}

export function leaseOf(list, valid, legacy, hb, now) {
  const { claim } = activeClaim(valid, legacy);
  if (!claim) return null;
  const hours = hb.leaseHours ?? 24;
  const last = lastActivity(list.filter((r) => r.order >= claim.order), claim.actor.id) ?? claim.at;
  const expires = new Date(Date.parse(last) + hours * 3600000).toISOString();
  return { actor: claim.actor.id, since: claim.at, lastActivity: last, expires, expired: Date.parse(expires) < Date.parse(now) };
}

// Project rules installed by backlog-rules components, loaded in sorted order.
export async function loadRules(project) {
  const root = statePath(project, 'rules');
  const rules = [...BUILTIN];
  if (!fs.existsSync(root)) return rules;
  const files = [];
  for (const comp of fs.readdirSync(root).sort()) {
    const dir = path.join(root, comp);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).sort()) if (f.endsWith('.mjs')) files.push(path.join(dir, f));
  }
  for (const f of files) {
    const mod = await import(pathToFileURL(f).href);
    for (const rule of [mod.default, ...(mod.rules ?? [])].flat().filter(Boolean)) {
      if (rules.some((r) => r.id === rule.id)) throw new Error(`duplicate grooming rule ${rule.id} in ${f}`);
      rules.push(rule);
    }
  }
  return rules;
}
