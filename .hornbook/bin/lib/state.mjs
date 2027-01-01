// Backlog model, receipt validation and derived state. Gates read only the model and the git objects receipts name.
import { NORMATIVE_SECTIONS, REQUIRED_ROLES, SECTIONS, STATUSES, canonical, normativeValues, openQuestions, parseTask, parseYaml, settleLine, sha256, taskVersion, valueHashes, withExactWords } from './format.mjs';
import { isId } from './cache.mjs';
import { HANDOVER_ROLES, handoverProblems, recordTasks, SELECTION_RECORD, HANDOVER_TYPES, OPEN_HANDOVERS } from './handover.mjs';
import { git, gitEnv } from './ledger.mjs';
import { commitList, groupable, patchGroup, patchId as computePatchId, sameChanges } from './patch-id.mjs';
import { fastLaneDiff, selectedLane } from './fast-lane.mjs';
import { originRoute, workflowRef } from './remotes.mjs';
import { fileListProblems } from './evidence.mjs';
import { pauseOf, stageSince } from './stage-since.mjs';

export const STAGE = Object.fromEntries(STATUSES.map((s, i) => [s, i]));
// CLOSED is a terminal stage outside the flow: the PO closes a task with a reason and may reopen it. It ranks after
// DONE, so every "at this stage or later" comparison reads a closed task as ended; STATUSES stays the flow itself.
export const CLOSED = 'CLOSED';
STAGE[CLOSED] = STATUSES.length;
export const CLOSE_KINDS = ['declined', 'duplicate', 'obsolete', 'not-a-fit'];
export const ended = (stage) => stage === 'DONE' || stage === CLOSED;
// A dependency has landed once its work is on the integration branch: ACCEPTANCE or DONE, not CLOSED (DH-2322).
export const landed = (stage) => stage === 'ACCEPTANCE' || stage === 'DONE';
const TYPE_STAGE = {
  draft: 'REFINING', grill: 'REFINING', 'po-decision': 'READY', claim: 'IMPLEMENTING', heartbeat: 'IMPLEMENTING', run: 'IMPLEMENTING',
  review: 'REVIEW', verify: 'VERIFY', 'owner-decision': 'ACCEPTANCE',
  // A delivery outside the workflows (hb task direct) stands where a verify stands, so what clears a verify clears it.
  direct: 'VERIFY',
};
const CONTROL = new Set(['scope-change', 'checkpoint', 'resume', 'release', 'delegation', 'appointment', ...HANDOVER_TYPES, 'dependency-override', 'migrated', 'fast-lane', 'fast-lane-diff', 'path-change', 'role-change', 'interpretation', 'close', 'reopen', 'goal-fit', 'fixes', 'answer', 'landing', 'groom-hold', 'start-hold', 'still-waits', 'land-yes', 'evidence', 'redaction', 'repair-owed', 'upgrade-accepted']);
// The receipts that hold a person's decision from the chat (`said`, DH-1114). One that holds the recorder's summary in place
// of the person's words is stored under a type of its own, so an hb from before DH-2979 leaves it out as a newer hb's; in the
// model it reads as the ordinary type (receiptEntry), so it counts wherever that one does.
const SAID_TYPES = new Set(['resume', 'po-decision', 'owner-decision', 'delegation']);
export const SUMMARY_TYPES = new Map([...SAID_TYPES].map((type) => [`${type}-summary`, type]));
export const storedType = (type, said) => (SAID_TYPES.has(type) && said?.summary !== undefined ? `${type}-summary` : type);
export const TYPES = new Set([...Object.keys(TYPE_STAGE), 'adjudication', 'recheck', ...CONTROL, ...SUMMARY_TYPES.keys()]);
const MATERIAL = new Set(['blocker', 'should']);
// The severities a reviewer may record. An old receipt can hold another word: no gate counts it, so it is listed as
// advice with that word named (DH-2701).
export const SEVERITIES = ['blocker', 'should', 'nit'];
export const unknownSeverity = (f) => !SEVERITIES.includes(f.severity);
export const adviceText = (f) => (unknownSeverity(f) ? `${typeof f.text === 'string' ? f.text : ''} (severity ${JSON.stringify(f.severity)}, which no gate counts)`.trimStart() : f.text);
// The four role fields: a save that changes only these keeps the task's version evidence through a role-change receipt.
export const ROLE_FIELDS = ['po', 'owner', 'coordinator', 'implementer'];
export const DISPOSITIONS = ['accepted', 'rejected', 'deferred'];

export function receiptStage(r) {
  if (r.type === 'adjudication' || r.type === 'recheck') return r.subject === 'code' ? 'REVIEW' : 'REFINING';
  return TYPE_STAGE[r.type] ?? null;
}

const REQUIRED = {
  draft: ['taskVersion'], grill: ['taskVersion', 'findings'], adjudication: ['subject', 'dispositions'], recheck: ['subject', 'findings'],
  'po-decision': ['outcome', 'taskVersion', 'channel'], claim: ['taskVersion', 'branch', 'baseline'], heartbeat: [], run: ['run', 'head', 'verdict'],
  review: ['base', 'head', 'findings'], verify: ['integrated', 'integration', 'range', 'reviewedHead', 'checks'],
  'owner-decision': ['outcome', 'channel'], 'scope-change': ['reason'], checkpoint: ['condition', 'reason'], resume: ['channel'],
  ...Object.fromEntries(HANDOVER_TYPES.map((type) => [type, ['scope', 'authorization', 'selection']])), release: ['reason'], delegation: ['role', 'delegate', 'scope', 'channel'], appointment: ['delegate', 'scope', 'channel', 'owner'], 'dependency-override': ['dependency', 'reason'],
  migrated: ['legacyStage', 'history'], 'fast-lane': ['taskVersion', 'attestation'], 'fast-lane-diff': ['taskVersion', 'selection', 'base', 'head', 'digest', 'attestation'],
  'path-change': ['from', 'to', 'paths', 'attestation'], 'role-change': ['from', 'to', 'roles', 'attestation'],
  interpretation: ['taskVersion', 'run', 'question'],
  close: ['kind', 'reason'], reopen: ['channel'], 'goal-fit': ['verdict', 'reason'], fixes: ['repaired', 'found', 'what'], answer: ['receipt', 'finding'],
  landing: ['branch', 'commit', 'verify', 'integrated', 'channel'], 'groom-hold': ['reason'], 'start-hold': ['reason'], 'still-waits': ['reason'], 'land-yes': ['head'], evidence: ['files'], 'repair-owed': ['run', 'node', 'head'], redaction: ['replacedHead', 'rewrittenHead', 'replacements'],
  // One for the whole ledger: per task it would count as first work on an idea, and not at all while the task is paused (DH-3062).
  'upgrade-accepted': ['fingerprint', 'reason', 'from', 'to', 'tasks'],
  direct: ['route', 'taskVersion', 'integrated', 'integration', 'range', 'files', 'implementers', 'review', 'checks', 'checksCommit', 'channel'],
};

// Who made a decision: the person whose words or decision a coordinator recorded (`said`), else the receipt's actor (DH-1114).
export const decider = (r) => (r.said ? { id: r.said.person, kind: 'human' } : r.actor);
// A delegation for every task recorded from a person's words names its delegate in them (DH-1115): the delegate's id, or
// its name after the colon, as a whole word, ignoring case, in the words (or the summary) or the source.
export const namesDelegate = (said, delegate) => typeof delegate === 'string' && [delegate, delegate.slice(delegate.indexOf(':') + 1)]
  .some((n) => n && new RegExp(`(?<![\\w])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'i').test(`${said.words ?? said.summary}\n${said.source}`));

export function validateReceipt(r) {
  const problems = [];
  // A decision on a summary is judged as its ordinary type, read raw or from the model; only what `said` holds differs.
  const summary = SUMMARY_TYPES.has(r.storedType ?? r.type);
  if (SUMMARY_TYPES.has(r.type)) r = { ...r, type: SUMMARY_TYPES.get(r.type) };
  if (!TYPES.has(r.type)) return [`unknown receipt type ${r.type}`];
  for (const k of ['task', 'type', 'at', 'actor', 'role', 'harness']) if (r[k] === undefined) problems.push(`missing ${k}`);
  for (const k of ['id', 'kind', 'host', 'session', 'model']) if (!r.actor?.[k]) problems.push(`missing actor.${k}`);
  for (const k of REQUIRED[r.type]) if (r[k] === undefined || r[k] === '') problems.push(`missing ${k}`);
  if (HANDOVER_TYPES.includes(r.type)) problems.push(...handoverProblems(r));
  if (r.type === 'delegation' && (typeof r.channel !== 'string' || !r.channel.trim())) problems.push('invalid delegation channel');
  if (r.type === 'appointment' && (![r.delegate, r.scope, r.channel, r.owner].every((x) => typeof x === 'string' && x.trim()) || !/^human:\S+$/.test(r.owner) || !/^[a-z]+:\S+$/.test(r.delegate))) problems.push('invalid appointment');
  if ((r.type === 'adjudication' || r.type === 'recheck') && !['task', 'code'].includes(r.subject)) problems.push('subject must be task or code');
  if (r.type === 'recheck' && r.subject === 'task' && !r.taskVersion) problems.push('missing taskVersion');
  if (r.type === 'recheck' && r.subject === 'code' && !r.head) problems.push('missing head');
  if (r.type === 'fast-lane-diff' && (r.attestation !== 'eligible' || !/^[0-9a-f]{64}$/.test(r.digest ?? ''))) problems.push('invalid diff attestation');
  if (r.type === 'path-change') {
    if (!/^[0-9a-f]{64}$/.test(r.from ?? '') || !/^[0-9a-f]{64}$/.test(r.to ?? '')) problems.push('from and to must be full task versions');
    if (r.attestation !== 'paths-only') problems.push('invalid path-change attestation');
    if (!Array.isArray(r.paths) || !r.paths.length || r.paths.some((p) => typeof p !== 'string' || !p.trim())) problems.push('paths must be a nonempty list of paths');
    else if (r.from === r.to) problems.push('from and to must differ');
  }
  if (r.type === 'role-change') {
    if (!/^[0-9a-f]{64}$/.test(r.from ?? '') || !/^[0-9a-f]{64}$/.test(r.to ?? '')) problems.push('from and to must be full task versions');
    if (r.attestation !== 'roles-only') problems.push('invalid role-change attestation');
    // A role may be empty (a cleared role), so `roles` is checked here rather than through REQUIRED's no-empty rule.
    const roles = r.roles;
    if (!roles || typeof roles !== 'object' || Array.isArray(roles) || Object.keys(roles).sort().join('\0') !== [...ROLE_FIELDS].sort().join('\0')
      || ROLE_FIELDS.some((k) => typeof roles[k] !== 'string')) problems.push(`roles must name ${ROLE_FIELDS.slice(0, -1).join(', ')} and ${ROLE_FIELDS.at(-1)} as text`);
    else if (r.from === r.to) problems.push('from and to must differ');
    // The owner in force at the from version, and the effective owner after the edit, pinned when the change was
    // recorded: a later role default cannot move either.
    if (typeof r.ownerInForce !== 'string') problems.push('ownerInForce must name the owner in force at the from version as text');
    if (typeof r.ownerAfter !== 'string') problems.push('ownerAfter must name the owner in force after the edit as text');
  }
  // A person's decision recorded from the chat (DH-1114): the person, a human, and their words (or, in a type of its own, the
  // recorder's summary) and source, kept as given.
  const form = summary ? 'summary' : 'words';
  if ((summary || r.said !== undefined) && (!SAID_TYPES.has(r.type) || !r.said || typeof r.said !== 'object' || !/^human:\S+$/.test(r.said.person ?? '')
    || ![form, 'source'].every((k) => typeof r.said[k] === 'string' && r.said[k].trim()) || (summary && r.said.words !== undefined))) problems.push(`said must name a person human:<name> with nonblank ${form} and source, on a resume, PO or owner decision, or a delegation`);
  // The project's human owner pinned into a resume when it was written (DH-1071).
  if (r.projectOwner !== undefined && (r.type !== 'resume' || !/^human:\S+$/.test(r.projectOwner ?? ''))) problems.push('projectOwner must name a person human:<name>, on a resume');
  if (r.type === 'fast-lane' && !['observable', 'full'].includes(r.attestation)) problems.push('fast lane requires observability attestation');
  if (r.type === 'interpretation' && (!/^[0-9a-f]{64}$/.test(r.taskVersion ?? '') || !['run', 'question'].every((k) => typeof r[k] === 'string' && r[k].trim()) || !(Number.isInteger(r.criterion) && r.criterion > 0 && typeof r.answer === 'string' && r.answer.trim() && r.done === undefined || r.criterion === undefined && r.answer === undefined && typeof r.done === 'string' && r.done.trim()))) problems.push('invalid interpretation');
  // Files kept with the task (DH-1548): each blob sits at evidence/<task>/<sha256>; the receipt counts for no gate.
  if (r.type === 'evidence') problems.push(...fileListProblems(r.files));
  // The first task a claim started on, at the claim's baseline (hb task claim --on, DH-2850).
  if (r.on !== undefined && (r.type !== 'claim' || typeof r.on !== 'string' || !r.on.trim())) problems.push('on names the task a claim started on, on a claim');
  // What an unfinished release keeps owed, and the reviewed commits a claim's branch starts without (DH-3060).
  if (r.acceptedFindingsRule !== undefined && (r.type !== 'release' || r.acceptedFindingsRule !== 1)) problems.push('acceptedFindingsRule is 1, on a release');
  if (r.missing !== undefined && (r.type !== 'claim' || !Array.isArray(r.missing) || !r.missing.length || r.missing.some((c) => !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(c)))) problems.push('missing lists full commit ids, on a claim');
  if (r.type === 'fixes' && (!['acceptance', 'after'].includes(r.found) || typeof r.repaired !== 'string' || r.repaired === r.task)) problems.push('a repair link names another task in repaired and found as acceptance or after');
  if (r.type === 'answer' && [r.receipt, r.finding].some((x) => typeof x !== 'string' || !x.trim())) problems.push('an answer names the finding receipt and id');
  if (r.type === 'landing') {
    // A model entry's `commit` is the ledger commit that wrote it, so the entry is judged by `landed`, the receipt's own commit
    // (always present on an entry, empty when the receipt names none); a raw receipt by its `commit`.
    if (!/^[0-9a-f]{40}$/.test(('landed' in r ? r.landed : r.commit) ?? '') || !/^[0-9a-f]{40}$/.test(r.integrated ?? '')) problems.push('commit and integrated must be full 40-character commit ids');
    if (['branch', 'verify', 'channel'].some((k) => typeof r[k] !== 'string' || !r[k].trim())) problems.push('branch, verify and channel must be text');
    if (r.pr !== undefined && !/^https?:\/\/\S+$/.test(r.pr)) problems.push('pr must be an http or https URL');
    // A private-route landing names the test that proved it and the private commit compared (DH-2262); older ones name neither.
    if (r.test !== undefined && !['contains', 'same-tree'].includes(r.test)) problems.push('test is contains or same-tree');
    if (r.compared !== undefined && !/^[0-9a-f]{40}$/.test(r.compared)) problems.push('compared must be a full 40-character commit id');
    if (r.test === 'same-tree' && r.compared === undefined) problems.push('a same-tree landing names the private commit compared');
  }
  if (r.type === 'groom-hold' && (typeof r.reason !== 'string' || !r.reason.trim() || ![undefined, true].includes(r.cleared))) problems.push('a groom hold names its reason as text, and cleared is true when given');
  if (r.type === 'start-hold' && (typeof r.reason !== 'string' || !r.reason.trim() || ![undefined, true].includes(r.cleared) || (r.until !== undefined && (typeof r.until !== 'string' || !r.until.trim())))) problems.push('a start hold names its reason as text, until as a task id when given, and cleared is true when given');
  if (r.type === 'still-waits' && (typeof r.reason !== 'string' || !r.reason.trim())) problems.push('a check of a waiting task names its reason as text');
  if (r.type === 'upgrade-accepted' && (!Array.isArray(r.tasks) || !r.tasks.length || r.tasks.some((t) => ![t?.id, t?.active, t?.candidate].every((x) => typeof x === 'string' && x)))) problems.push('an accepted upgrade lists each moved task with its two stages');
  if (r.type === 'land-yes' && !/^[0-9a-f]{40}$/.test(r.head ?? '')) problems.push('head must be the full 40-character reviewed commit id');
  if (r.type === 'land-yes' && r.takenBack !== undefined && (r.takenBack !== true || typeof r.reason !== 'string' || !r.reason.trim())) problems.push('takenBack is true when given, with its reason as text');
  // The check that still fails on a delivered merge of a repaired conflict (DH-3149); `check` is absent when hb could not read it.
  if (r.type === 'repair-owed') {
    if (!/^[0-9a-f]{40}$/.test(r.head ?? '')) problems.push('head must be the full 40-character merge commit id');
    if (r.check !== undefined && (typeof r.check !== 'string' || !r.check.trim())) problems.push('check names the failed check as text when given');
    if (r.tests !== undefined && (!Array.isArray(r.tests) || !r.tests.length || r.tests.some((f) => typeof f !== 'string' || !f.trim()))) problems.push('tests lists the failed test files as text when given');
  }
  if (r.type === 'po-decision' && !['approve', 'decline'].includes(r.outcome)) problems.push('outcome must be approve or decline');
  if (r.type === 'owner-decision' && !['accept', 'reject'].includes(r.outcome)) problems.push('outcome must be accept or reject');
  if (r.type === 'owner-decision' && r.outcome === 'accept' && !r.verify) problems.push('accept must name the verify receipt');
  if (r.type === 'owner-decision' && r.outcome === 'reject' && !STATUSES.slice(1).includes(r.returnTo)) problems.push('reject needs returnTo');
  if (r.type === 'migrated' && !STATUSES.includes(r.legacyStage)) problems.push('legacyStage must be a status');
  if (r.type === 'close' && !CLOSE_KINDS.includes(r.kind)) problems.push(`kind must be one of ${CLOSE_KINDS.join(', ')}`);
  if (r.type === 'close' && r.kind === 'duplicate' && !r.duplicateOf) problems.push('a duplicate names the task it duplicates in duplicateOf');
  if (r.type === 'direct') {
    const text = (v) => typeof v === 'string' && v.trim() !== '';
    const sha = (v) => /^[0-9a-f]{40,64}$/.test(v ?? '');
    if (r.route !== 'direct') problems.push('route must be direct');
    if (!sha(r.range?.base) || !sha(r.range?.head) || r.range.base === r.range.head || r.integrated !== r.range.head) problems.push('range must name two different full commits, its head the integrated one');
    if (!Array.isArray(r.files) || r.files.some((f) => !text(f))) problems.push('files must be a list of paths');
    if (!Array.isArray(r.implementers) || !r.implementers.length || r.implementers.some((a) => !/^[a-z]+:\S+$/.test(a ?? ''))) problems.push('implementers must name at least one actor');
    if (!text(r.review?.receipt) || !text(r.review?.reviewer) || r.review.reviewer === r.actor?.id || r.implementers?.includes?.(r.review.reviewer)) problems.push('review must name a review receipt by someone other than the actor and the implementers');
    // A record of a sibling checkout's commits (hb task direct --repo, DH-1817) names that checkout and its origin URL.
    if (r.repository !== undefined && (!text(r.repository?.path) || typeof r.repository.url !== 'string')) problems.push('repository must name the sibling checkout path and its origin url');
    if (!sha(r.checksCommit) || !Array.isArray(r.checks) || !r.checks.length || r.checks.some((c) => !text(c?.name) || !text(c?.command) || c.exitCode !== 0)) problems.push('checks must be passed checks with name, command and exit code 0, on a full commit');
  }
  for (const f of r.findings ?? []) if (!f.id || !f.severity) problems.push('each finding needs id and severity');
  // The task section a finding cites, and a hash of each section the reviewed version had (DH-727).
  const reviews = r.type === 'grill' || (r.type === 'recheck' && r.subject === 'task');
  if ((r.findings ?? []).some((f) => f.section !== undefined && (!reviews || !NORMATIVE_SECTIONS.includes(f.section)))) problems.push(`a finding section must be one of ${NORMATIVE_SECTIONS.join(', ')}, on a task grill or recheck`);
  if (r.sections !== undefined && (!reviews || !r.sections || typeof r.sections !== 'object' || Array.isArray(r.sections) || Object.entries(r.sections).some(([k, h]) => !NORMATIVE_SECTIONS.includes(k) || !/^[0-9a-f]{64}$/.test(h)))) problems.push('malformed sections: each key one of the six normative sections, each value a 64-hex hash');
  // A reviewer's mechanical observations, recorded beside the findings of a task grill or task recheck.
  if (r.observations !== undefined && (!(r.type === 'grill' || (r.type === 'recheck' && r.subject === 'task')) || !Array.isArray(r.observations) || r.observations.some((o) => !o || !['change', 'prerequisite'].includes(o.intent) || !['pass', 'fail', 'untestable'].includes(o.result) || ![o.criterion, o.evidence].every((x) => typeof x === 'string' && x.trim())))) problems.push('malformed observations');
  // The full references of the earlier findings a reviewer checked and found resolved, on a task grill or task recheck.
  if (r.rechecked !== undefined && (!(r.type === 'grill' || (r.type === 'recheck' && r.subject === 'task')) || !Array.isArray(r.rechecked) || r.rechecked.some((id) => typeof id !== 'string' || !id.trim()))) problems.push('malformed rechecked list');
  if (r.advice !== undefined && (!(r.type === 'review' || (r.type === 'recheck' && r.subject === 'code')) || r.policy !== 'defects-only-v1' || !Array.isArray(r.advice) || r.advice.some((f) => !f || typeof f.id !== 'string' || !f.id.trim() || typeof f.text !== 'string' || !f.text.trim()))) problems.push('malformed code review advice');
  if (r.policy !== undefined && (r.policy !== 'defects-only-v1' || !(r.type === 'review' || (r.type === 'recheck' && r.subject === 'code')) || !Array.isArray(r.advice) || (r.findings ?? []).some((f) => f.severity !== 'blocker'))) problems.push('invalid code review policy');
  if (r.coverage !== undefined && (!Array.isArray(r.coverage) || r.coverage.some((c) => !c?.receipt || !c.finding || !['resolved', 'unresolved'].includes(c.result) || !c.sourceHead || !c.head || c.head !== r.head || (c.evidence !== undefined && !evidenceShape(c.evidence))))) problems.push('malformed coverage attestation');
  if (r.type === 'recheck' && r.branch !== undefined && typeof r.branch !== 'boolean') problems.push('malformed branch attestation');
  if (r.type === 'verify' && r.repairedTaskHeads !== undefined && (!Array.isArray(r.repairedTaskHeads) || r.repairedTaskHeads.some((h) => typeof h !== 'string' || !/^[0-9a-f]{40,64}$/.test(h)))) problems.push('malformed repaired task heads');
  if (r.type === 'verify' && r.repairedIntegrationHeads !== undefined && (!Array.isArray(r.repairedIntegrationHeads) || r.repairedIntegrationHeads.some((h) => typeof h !== 'string' || !/^[0-9a-f]{40,64}$/.test(h)))) problems.push('malformed repaired integration heads');
  if (r.type === 'adjudication') {
    if (!Array.isArray(r.dispositions)) problems.push('dispositions must be a list');
    else if (r.dispositions.some((d) => !d?.receipt || !d.finding || !DISPOSITIONS.includes(d.disposition))) problems.push(`each disposition needs receipt, finding and one of ${DISPOSITIONS.join(', ')}`);
  }
  return problems;
}

// --- model ---

// The shapes of the parsed store's entries (DH-1513): a task file's version, a receipt's sha256, problems, task and type
// (DH-2332), never the receipt's parsed form, which would make the store as large as the receipts themselves. A task file is
// still parsed on every build: keeping its parsed form made the store 13 times larger and a read no faster (DH-1513 record).
const HASH = /^[0-9a-f]{64}$/;
const storedTask = (e) => HASH.test(e.v);
const storedReceipt = (e) => HASH.test(e.h) && Array.isArray(e.p) && e.p.every((x) => typeof x === 'string') && typeof e.t === 'string';
const byOrder = (a, b) => a.order - b.order || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);

// A model's receipts by task (DH-2332). A receipt the parsed store knows is grouped by its stored task and parsed only when
// that task's list is first read, so a status reads the text of its own task's receipts alone. Every read of a list, or of
// all lists, sees the full list sorted by ledger order, the same list a build without a store makes.
class Receipts extends Map {
  #later = new Map();
  // The list of `task` as built so far, made when missing, without parsing a deferred receipt.
  own(task) {
    let list = super.get(task);
    if (!list) super.set(task, (list = []));
    return list;
  }
  // `receipt` holds the file, order and hash of the entry its make() parses.
  defer(task, receipt) {
    this.own(task);
    const later = this.#later.get(task);
    if (later) later.push(receipt); else this.#later.set(task, [receipt]);
  }
  // The file, hash and order of each receipt of `task`, in the order of its list, without parsing a deferred one (DH-2843).
  marks(task) {
    return [...(super.get(task) ?? []), ...(this.#later.get(task) ?? [])].sort(byOrder).map((r) => [r.file, r.hash, r.order]);
  }
  #fill(task) {
    const later = this.#later.get(task);
    if (!later) return;
    this.#later.delete(task);
    const list = super.get(task);
    for (const receipt of later) list.push(receipt.make());
    list.sort(byOrder);
  }
  #fillAll() { for (const task of [...this.#later.keys()]) this.#fill(task); }
  get(task) { this.#fill(task); return super.get(task); }
  values() { this.#fillAll(); return super.values(); }
  entries() { this.#fillAll(); return super.entries(); }
  [Symbol.iterator]() { this.#fillAll(); return super[Symbol.iterator](); }
  forEach(fn, self) { this.#fillAll(); return super.forEach(fn, self); }
}
// hash is the sha256 of the receipt blob, so an adjudication can bind the exact findings it weighed.
// `commit` of an entry is the ledger commit that wrote the receipt, so the commit a landing names is kept as `landed`
// (empty when it names none, so the ledger commit is never taken for it). A handover or a decision
// on a summary reads as the ordinary type, so it counts wherever one does, and keeps its own as `storedType` (DH-2618).
export const receiptEntry = (data, file, pos, hash) => ({ ...data, ...(data.type === 'landing' && { landed: data.commit ?? '' }), ...(data.type !== 'handover' && HANDOVER_TYPES.includes(data.type) && { type: 'handover', storedType: data.type }), ...(SUMMARY_TYPES.has(data.type) && { type: SUMMARY_TYPES.get(data.type), storedType: data.type }), file, order: pos.index, commit: pos.commit, hash });

// With a parsed store (lib/cache.mjs parsedStore) and the blob id of each file name, a task file or receipt whose blob the
// store holds is not versioned, validated or hashed again, and one it lacks is computed and put. A receipt it holds is
// looked up by blob before it is parsed, and parsed only when its task's list is read (Receipts). The model is the same.
export function buildModel(files, order, store = null, blobs = null) {
  const tasks = new Map();
  const receipts = new Receipts();
  const errors = [];
  const taskErrors = [];
  const newer = [];
  const versions = new Set();
  // Snapshot text, kept by version and parsed only when a path-change receipt needs values for a version no task file
  // holds any more. A large ledger reads with the same cost as before.
  const versionRaw = new Map();
  // The stored task lists of all-task handovers, text by hash, checked only when a receipt names one (DH-2140).
  const handoverLists = new Map();
  let config = {}, hb = {}, hbError = [...files.keys()].some((name) => name.startsWith('hb.json/')) ? 'hb.json must be a file containing an object' : null;
  let seq = order.size;
  for (const [name, text] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    try {
      if (name === 'config.yml') config = parseYaml(text.replace(/\r\n/g, '\n'));
      else if (name === 'hb.json') {
        if (text.startsWith('\0hb.json: ')) throw new Error(text.slice('\0hb.json: '.length));
        const value = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('must contain an object');
        hb = value;
      }
      else if (/^versions\/[0-9a-f]{64}\.json$/.test(name)) {
        const version = name.slice(9, -5);
        versions.add(version);
        versionRaw.set(version, text);
      }
      else if (SELECTION_RECORD.test(name)) handoverLists.set(name.slice(20, -5), text);
      else if (/^tasks\/[^/]+\.md$/.test(name)) {
        const blob = store && blobs?.get(name);
        const hit = blob ? store.get(blob, storedTask) : undefined;
        const task = parseTask(text);
        const id = task.meta.id;
        if (!id) throw new Error('no id');
        if (tasks.has(id)) errors.push(`duplicate id ${id}: ${tasks.get(id).file}, ${name}`);
        else {
          const version = hit?.v ?? taskVersion(task);
          tasks.set(id, { id, file: name, raw: text, ...task, version });
          if (blob && !hit) store.put(blob, { v: version });
        }
      } else if (/^receipts\/[^/]+\/[^/]+\.json$/.test(name)) {
        const blob = store && blobs?.get(name);
        const hit = blob ? store.get(blob, storedReceipt) : undefined;
        if (hit && TYPES.has(hit.y)) {
          if (hit.p.length) errors.push(`${name}: ${hit.p.join(', ')}`);
          const pos = order.get(name) ?? { index: seq++, commit: null };
          receipts.defer(hit.t, { file: name, order: pos.index, hash: hit.h, make: () => receiptEntry(JSON.parse(text), name, pos, hit.h) });
          continue;
        }
        const data = JSON.parse(text);
        // A type this hb does not know was written by a newer hb (a rollback across the release that added it): the receipt
        // is left out of the model, so it never counts for a gate, and hb task verify names it as a warning, not an error.
        if (typeof data.type === 'string' && /^[a-z][a-z-]*$/.test(data.type) && !TYPES.has(data.type)) {
          newer.push(`${name}: receipt type ${data.type} is not known to this hb (written by a newer hb); it is not counted`);
          continue;
        }
        const problems = validateReceipt(data);
        if (problems.length) errors.push(`${name}: ${problems.join(', ')}`);
        const pos = order.get(name) ?? { index: seq++, commit: null };
        const list = receipts.own(data.task);
        list.push(receiptEntry(data, name, pos, sha256(text)));
        receiptValidity.set(list.at(-1), !problems.length);
        if (blob && TYPES.has(data.type) && typeof data.task === 'string') store.put(blob, { h: list.at(-1).hash, p: problems, t: data.task, y: data.type });
      }
    } catch (e) {
      const diagnostic = `${name}: ${e.message}`;
      errors.push(diagnostic);
      if (name === 'hb.json') hbError = diagnostic;
      if (/^tasks\/[^/]+\.md$/.test(name)) taskErrors.push(diagnostic);
    }
  }
  // The lists built so far; a deferred receipt is sorted in when its list is read.
  for (const list of Map.prototype.values.call(receipts)) list.sort(byOrder);
  let defaults = {};
  try { defaults = roleDefaults(files); } catch { /* an invalid setting names nobody */ }
  return { tasks, receipts, errors, taskErrors, newer, versions, versionRaw, handoverLists, config, hb, hbError, defaults, pointState: newPointState(receipts), ...linkTasks(tasks) };
}

export function admissionSetting(model) {
  if (model.hbError) throw new Error(model.hbError);
  const value = model.hb.admission;
  if (value === undefined) return { value: 'auto', source: 'default' };
  if (!['auto', 'declared'].includes(value)) throw new Error('hb.json admission must be declared or auto');
  return { value, source: 'stored' };
}

// pumpConfirm is on when absent from a readable hb.json (or when the ledger has none). It never throws, since receipts
// are counted on every read: a damaged hb.json, a model that read no settings, or a stored value that is not a boolean
// reports a problem and stays off.
export function pumpConfirmSetting(model) {
  if (model.hbError || !model.hb) return { value: false, source: 'invalid', problem: model.hbError ?? 'settings were not read' };
  const value = model.hb.pumpConfirm;
  if (value === undefined) return { value: true, source: 'default' };
  if (typeof value !== 'boolean') return { value: false, source: 'invalid', problem: 'hb.json pumpConfirm must be true or false' };
  return { value, source: 'stored' };
}

// Whether a new record of a person's decision stores their exact words (on, also when unset) or the recorder's summary of
// the decision (DH-2618, DH-2979). A setting that cannot be read is a problem and admits neither form.
export function keepQuotesSetting(model) {
  if (model.hbError || !model.hb) return { value: null, problem: model.hbError ?? 'settings were not read' };
  const { keepQuotes: value = true } = model.hb;
  return typeof value === 'boolean' ? { value } : { value: null, problem: 'hb.json keepQuotes must be true or false' };
}

// The form a printed command for a person's decision takes here: 'words', or 'summary' where no quotations are kept.
export const quotesForm = (model) => (keepQuotesSetting(model).value === false ? 'summary' : 'words');

// What --channel holds where the project keeps no quotations, and the option as a hint for this form prints it.
export const CHANNEL_SUMMARY = '<a summary of the decision, never a quotation: who decided, when and where>';
export const channelOption = (form, words) => `--channel "${form === 'summary' ? CHANNEL_SUMMARY : words}"`;

// Why a new record in this form ('words' or 'summary') is refused here, or null. `field` names each form as the command takes it.
export function quotesProblem(model, form, field = (f) => f) {
  const { value, problem } = keepQuotesSetting(model);
  if (value === (form === 'words')) return null;
  const change = (to) => `keepQuotes is changed by a person, the owner or a ledger-wide owner delegate: hb task set keepQuotes ${to} --channel "<why>" --as <one of them>`;
  if (problem) return `${problem}; ${change('true|false')}; nothing recorded`;
  return form === 'words'
    ? `this project keeps no quotations (keepQuotes is false): give ${field('summary')}, your own account of what the person decided, in place of ${field('words')}; ${change('true')}; nothing recorded`
    : `this project keeps a person's exact words (keepQuotes is true, the default): give ${field('words')} in place of ${field('summary')}; ${change('false')}; nothing recorded`;
}

// Why a task at ACCEPTANCE cannot be accepted yet: no person is named to accept it.
export const noOwner = (model) => `no owner is named yet: the coordinator asks the person "Under what name do you accept the work?" and records it once: hb task role-default owner=human:<name> ${channelOption(quotesForm(model), '<their words and where>')} --as <the coordinator>`;

// The roles new tasks get, from config.yml's role_defaults.
export const ROLE_DEFAULTS = ['po', 'owner', 'coordinator', 'implementer'];
export function roleDefaults(files) {
  const text = files.get('config.yml') ?? '';
  const match = text.match(/^role_defaults:\s*\n((?:[ \t]+[^\n]*\n?)*)/m);
  if (!match) {
    if (/^role_defaults:/m.test(text)) throw new Error('invalid role_defaults');
    return {};
  }
  const defaults = parseYaml(match[1].split('\n').filter(Boolean).map((line) => line.replace(/^  /, '')).join('\n'));
  if (Object.entries(defaults).some(([key, value]) => !ROLE_DEFAULTS.includes(key) || typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value))) throw new Error('invalid role_defaults');
  return defaults;
}

// A task's owner: its owner field, or, while that is empty, the owner the project records for new tasks. The owner is
// a person often named after the first tasks exist; reading the default here spares those tasks a new version (the
// owner field is normative) and keeps their approvals. Used for authority only; the task file is never rewritten.
// A decision of the owner stays judged by the owner in force when it was made: hb task accept and reject write that
// owner into the receipt (`owner`) when the task's field is empty, so a later hand-over of the default applies only to
// what is not decided yet. A receipt without it (written before, or for a task whose field is set) reads as today.
export const ownerOf = (model, task, receipt = null) => receipt?.owner || task?.meta?.owner || model?.defaults?.owner || '';
export const withOwner = (model, task, receipt = null) => {
  const owner = ownerOf(model, task, receipt);
  return task && owner !== (task.meta.owner ?? '') ? { ...task, meta: { ...task.meta, owner } } : task;
};

// Whether the declared dependencies lead from one task to another: of two tasks that reach each other neither can land.
export const reaches = (model, from, id, seen = new Set()) => from === id || (!seen.has(from) && !!seen.add(from) && (model.tasks.get(from)?.meta.dependencies ?? []).some((d) => reaches(model, d, id, seen)));

// Parent links from `parent_task_id`. A link to a missing task, a link on a parent loop and a link into one are dropped,
// so loop members stay leaves; each is a problem for groom. `parentLoops` maps every task of a strongly connected
// component of the leaf-dependency and parent-child graph that has more than one task and contains a parent to that
// component's sorted ids (one shared array): dependencies inside it are cycles, whatever task derivation starts from.
export function linkTasks(tasks) {
  const linkProblems = [];
  const link = new Map();
  for (const t of tasks.values()) {
    const p = String(t.meta.parent_task_id ?? '').trim();
    if (!p) continue;
    if (tasks.has(p)) link.set(t.id, p);
    else linkProblems.push({ task: t.id, message: `parent ${p} does not exist` });
  }
  // Each task has one parent at most, so a walk along the links either ends or runs into exactly one loop.
  const onLoop = new Set();
  const seen = new Set();
  for (const start of [...link.keys()].sort()) {
    const walk = [];
    let x = start;
    while (link.has(x) && !seen.has(x)) { seen.add(x); walk.push(x); x = link.get(x); }
    if (walk.includes(x)) for (const m of walk.slice(walk.indexOf(x))) onLoop.add(m);
  }
  for (const m of [...onLoop].sort()) {
    const loop = [m];
    for (let x = link.get(m); x !== m; x = link.get(x)) loop.push(x);
    linkProblems.push({ task: m, message: `parent cycle: ${[...loop, m].join(' -> ')}` });
  }
  const parents = new Map();
  for (const [child, parent] of link) {
    if (onLoop.has(child)) continue;
    if (onLoop.has(parent)) linkProblems.push({ task: child, message: `parent ${parent} is in a parent cycle; the link is ignored` });
    else parents.set(child, parent);
  }
  const children = new Map();
  const ordinal = (id) => tasks.get(id).meta.ordinal ?? 1e9;
  for (const [child, parent] of parents) children.set(parent, [...(children.get(parent) ?? []), child]);
  for (const list of children.values()) list.sort((a, b) => ordinal(a) - ordinal(b) || (a < b ? -1 : 1));

  // Tarjan's algorithm without recursion: a parent's edges go to its children, a leaf's to its existing dependencies.
  const edges = (id) => children.get(id) ?? (tasks.get(id).meta.dependencies ?? []).filter((d) => tasks.has(d));
  const parentLoops = new Map();
  const index = new Map(), low = new Map(), onStack = new Set(), stack = [];
  for (const root of [...tasks.keys()].sort()) {
    if (index.has(root)) continue;
    const work = [[root, 0]];
    while (work.length) {
      const frame = work[work.length - 1];
      const [v, i] = frame;
      if (i === 0) { index.set(v, index.size); low.set(v, index.get(v)); stack.push(v); onStack.add(v); }
      const next = edges(v)[i];
      if (next !== undefined) {
        frame[1]++;
        if (!index.has(next)) work.push([next, 0]);
        else if (onStack.has(next)) low.set(v, Math.min(low.get(v), index.get(next)));
        continue;
      }
      work.pop();
      if (work.length) { const u = work[work.length - 1][0]; low.set(u, Math.min(low.get(u), low.get(v))); }
      if (low.get(v) !== index.get(v)) continue;
      const comp = [];
      for (let w; w !== v;) { w = stack.pop(); onStack.delete(w); comp.push(w); }
      if (comp.length > 1 && comp.some((c) => children.has(c))) { comp.sort(); for (const c of comp) parentLoops.set(c, comp); }
    }
  }
  return { parents, children, linkProblems, parentLoops };
}

// --- identity ---

export function makeActor(opts, env = process.env) {
  const id = opts.as || env.HB_ACTOR;
  if (!id || !/^[a-z]+:\S+$/.test(id)) throw new Error('name the actor with --as <host:name> or HB_ACTOR');
  const [prefix] = id.split(':');
  const kind = opts.kind || (prefix === 'human' ? 'human' : prefix === 'archon' ? 'workflow-node' : 'agent');
  const host = opts.host || (prefix === 'archon' ? env.HB_PROVIDER || 'unknown' : prefix);
  const session = opts.session || env.HB_SESSION || (prefix === 'archon' ? id.split(':').slice(1).join(':') : 'unknown');
  return { kind, id, host, model: opts.model || env.HB_MODEL || 'unknown', session };
}

export const matchesResponsibility = (actor, field) => {
  if (!field) return false;
  if (field === 'pool:any') return true;
  if (field === 'pool:agents') return actor.kind !== 'human';
  return field.split(',').map((s) => s.trim()).includes(actor.id);
};

// --- derivation ---

function invalidate(valid, from, { regrill = false, readyToo = false } = {}) {
  return valid.filter((r) => {
    const s = receiptStage(r);
    if (s === null) return true;
    if (readyToo && s === 'READY') return false;
    if (regrill && s === 'REFINING' && r.type !== 'draft') return false;
    return STAGE[s] < STAGE[from];
  });
}

// A delegation counts only when the role's current holder, a human, made it.
// The owner's own delegation of the owner role for every task, from the owner, a person.
export const ownerWide = (delegations, actor, task, before = Infinity) => delegations.some((r) => (delegationLimit(delegations, 'owner', task, before) === Infinity || r.order < delegationLimit(delegations, 'owner', task, before)) && r.type === 'delegation' && r.role === 'owner' && r.scope === '*'
  && r.delegate === actor.id && r.actor.kind === 'human' && r.actor.id === task.meta.owner);

// An adjudication that rejects every finding it weighs, and weighs at least one.
export const rejectsAll = (r) => Array.isArray(r.dispositions) && r.dispositions.length > 0 && r.dispositions.every((d) => d?.disposition === 'rejected');

// Ledger receipts are immutable. Authority still depends on the task and the point in its history.
const receiptValidity = new WeakMap();
function validReceipt(r) {
  if (!receiptValidity.has(r)) receiptValidity.set(r, !validateReceipt(r).length);
  return receiptValidity.get(r);
}

// Only an earlier task-bound handover changes a role. The task contract itself stays intact.
const handoverAt = (receipts, role, task, before = Infinity) => receipts.filter((r) => r.type === 'handover' && validReceipt(r)
  && r.task === task.id && r.order < before && r.authorization.roles.includes(role)).sort((a, b) => a.order - b.order).at(-1);
export const roleHolder = (receipts, role, task, before = Infinity) => handoverAt(receipts, role, task, before)?.authorization.delegate ?? task.meta[role] ?? '';

// Legacy human delegations could authorize an earlier decision. Preserve the authority already established when
// that role is handed over; a grant by the retired holder after that boundary cannot repair an old decision.
const delegationLimit = (receipts, role, task, before) => receipts.filter((r) => r.type === 'handover' && validReceipt(r)
  && r.task === task.id && r.order >= before && r.authorization.roles.includes(role)).reduce((limit, r) => Math.min(limit, r.order), Infinity);

export function delegationHolds(delegations, r, role, actor, task, before = Infinity) {
  if (!validReceipt(r)) return false;
  const handover = handoverAt(delegations, role, task, before);
  if (handover && r.order <= handover.order) return false;
  const limit = r.type === 'appointment' ? before : delegationLimit(delegations, role, task, before);
  if ((limit !== Infinity && !(r.order < limit)) || r.delegate !== actor.id || !(r.scope === '*' || r.scope === task.id)) return false;
  if (r.type === 'delegation') {
    const by = decider(r);
    if (r.role !== role || by.kind !== 'human' || by.id !== roleHolder(delegations, role, task, before)) return false;
    // Recorded from the person's words (DH-1115): the recorder held the task's coordinator role, judged on the earlier
    // receipts only so no delegation supports itself, and one for every task names its delegate.
    return !r.said || (r.actor.kind === 'agent' && (r.scope !== '*' || namesDelegate(r.said, r.delegate))
      && holdsRole(delegations.filter((d) => d.order < r.order), 'coordinator', r.actor, task, r.order));
  }
  // An owner handover leaves an established coordinator appointment intact; only handing over coordinator retires it.
  if (role !== 'coordinator' || r.type !== 'appointment' || r.owner !== roleHolder(delegations, 'owner', task, r.order) || typeof r.channel !== 'string' || !r.channel.trim()) return false;
  if (r.actor.kind === 'human') return r.actor.id === r.owner;
  return r.actor.id === r.delegate && delegations.some((d) => validReceipt(d) && d.file === r.proof && d.order < r.order && d.type === 'delegation'
    && d.role === 'owner' && d.delegate === r.delegate && d.actor.kind === 'human' && d.actor.id === r.owner
    && (d.scope === '*' || d.scope === r.scope));
}
export const delegated = (receipts, role, actor, task, before = Infinity) => receipts.some((r) => delegationHolds(receipts, r, role, actor, task, before));

export function roleEvidence(receipts, role, actor, task, before = Infinity) {
  const appointment = handoverAt(receipts, role, task, before);
  if (appointment?.authorization.delegate === actor.id) return appointment;
  return receipts.filter((r) => delegationHolds(receipts, r, role, actor, task, before)).sort((a, b) => a.order - b.order).at(-1) ?? null;
}

export const holdsRole = (receipts, role, actor, task, before = Infinity) => !!actor && (role === 'implementer'
  ? matchesResponsibility(actor, roleHolder(receipts, role, task, before))
  : actor.id === roleHolder(receipts, role, task, before) || delegated(receipts, role, actor, task, before));

// A named human owner remains the authority even after appointing an agent as the task's owner.
export function handoverAuthority(receipts, task, authorization, before = Infinity) {
  const earlier = receipts.filter((r) => r.type === 'handover' && r.task === task.id && r.order < before && validReceipt(r)).sort((a, b) => a.order - b.order).at(-1);
  const human = /^human:/.test(task.meta.owner ?? '') ? task.meta.owner : earlier?.authorization.owner;
  return !human || human === authorization.owner;
}

// The human owner an accepted handover names, when an agent holds both the task's po and owner in force: only then does
// the handover leave no person able to lift a pause (DH-1021). The handover counts only from the accepted receipts the
// caller already holds, and only when it changes po or owner.
export function handoverResumeOwner(valid, task, before = Infinity) {
  const meta = task?.meta ?? {};
  if (/^human:/.test(meta.po ?? '') || /^human:/.test(meta.owner ?? '')) return null;
  const handover = valid.filter((r) => r.type === 'handover' && r.task === task?.id && r.order < before
    && (r.authorization?.roles ?? []).some((role) => role === 'po' || role === 'owner'))
    .sort((a, b) => a.order - b.order).at(-1);
  return handover?.authorization.owner ?? null;
}

// The project's human owner (DH-1071): the person the owner role default names; else the one person every explicit or * handover that
// moves po or owner and counts on its own task names; null when there is no such handover or they name different people.
// Memoized on the model; a person's handovers are derived only until one counts.
export function projectOwner(model) {
  if (model.projectOwner !== undefined) return model.projectOwner;
  const fallback = () => {
    if (/^human:\S+$/.test(model.defaults?.owner ?? '')) return model.defaults.owner;
    const byPerson = new Map();
    for (const [id, list] of model.receipts) {
      if (!model.tasks.has(id)) continue;
      for (const r of list) {
        if (r.type !== 'handover' || OPEN_HANDOVERS.includes(r.storedType) || !(r.authorization?.roles ?? []).some((role) => role === 'po' || role === 'owner')) continue;
        const person = r.authorization.owner;
        if (!byPerson.has(person)) byPerson.set(person, []);
        byPerson.get(person).push(r);
      }
    }
    const counted = new Map();
    const counts = (r) => {
      if (!counted.has(r.task)) counted.set(r.task, new Set(countedReceipts(model, r.task).valid.map((x) => x.file)));
      return counted.get(r.task).has(r.file);
    };
    const named = [];
    for (const [person, handovers] of byPerson) if (handovers.some(counts) && named.push(person) > 1) return null;
    return named[0] ?? null;
  };
  return (model.projectOwner = fallback());
}

// The coordinator the latest accepted all-tasks (`*`) handover that moves the coordinator role names (DH-1363); null
// when none counts. A `*` handover without the coordinator role is no candidate, so an earlier one still names it.
export function starHandoverCoordinator(model) {
  let latest = null;
  for (const [id, list] of model.receipts) {
    if (!model.tasks.has(id)) continue;
    const candidates = list.filter((r) => r.type === 'handover' && r.selection?.requested?.length === 1 && r.selection.requested[0] === '*'
      && (r.authorization?.roles ?? []).includes('coordinator') && (!latest || r.order > latest.order));
    if (!candidates.length) continue;
    const counted = new Set(countedReceipts(model, id).valid.map((x) => x.file));
    for (const r of candidates) if (counted.has(r.file) && (!latest || r.order > latest.order)) latest = r;
  }
  return latest?.authorization.delegate ?? null;
}

export function roleProjection(receipts, task) {
  return Object.fromEntries(HANDOVER_ROLES.map((role) => {
    const holder = roleHolder(receipts, role, task);
    const candidates = [...new Set([...holder.split(',').map((id) => id.trim()), ...receipts.map((r) => r.delegate)].filter(Boolean))];
    const actors = candidates.filter((id) => holdsRole(receipts, role, { id, kind: id.startsWith('human:') ? 'human' : 'agent' }, task));
    const via = Object.fromEntries(actors.map((id) => [id, roleEvidence(receipts, role, { id }, task)?.file ?? null]));
    return [role, { holder, actors, via }];
  }));
}

export function effectiveRoles(model, task) {
  return roleProjection([...(model.receipts.get('*') ?? []), ...countedReceipts(model, task.id).valid], withOwner(model, task));
}

// Decision queues waiting on a person or authorized role, shared by hb task brief, hb report --flow and metrics replay.
export function taskDecisions(model, task, derived) {
  if (ended(derived.stage)) return [];
  const out = [];
  for (const q of openQuestions(task)) {
    if (q.text.startsWith('material: owner:')) {
      out.push({ task: task.id, kind: 'owner-question', text: q.text, settle: settleLine(task.id) });
    }
  }
  if (derived.stage === 'REFINING') {
    const gate = derived.gates.find((g) => g.into === 'READY');
    if (gate && !gate.ok && gate.reasons.length === 1 && gate.reasons[0] === 'no PO approval for the current version') {
      out.push({ task: task.id, kind: 'po-approval', text: 'no PO approval for the current version' });
    }
  }
  if (derived.stage === 'ACCEPTANCE') {
    const owner = (derived.roles ?? effectiveRoles(model, task)).owner.holder;
    out.push({ task: task.id, kind: 'acceptance', text: owner ? `${owner} accepts or rejects` : noOwner(model) });
  }
  return out;
}

const codeSource = (r) => r.type === 'review' || (r.type === 'recheck' && r.subject === 'code');

// Code advice: a counted code receipt's advice and every finding but its blockers, which never block (DH-1282). `hb task
// findings` lists it, and `hb upgrade --preview` takes a reader's word for it from here alone.
export const codeAdvice = (valid) => valid.filter(codeSource).flatMap((r) => [...(r.advice ?? []), ...(r.findings ?? []).filter((f) => f.severity !== 'blocker')]
  .map((finding) => ({ receipt: r.file, finding, plain: !(r.findings ?? []).includes(finding) })));

// --- accepted code findings kept over a change of hands (DH-3060) ---
// An unfinished release empties `valid` of the build and its reviews. An accepted code finding nobody confirmed as repaired
// stays owed all the same, as an entry of its own beside `valid`, so the old review never counts as a review again:
// { source, finding, decision (the accepting adjudication), builders, gate, result (the coverage counted at the last
// release) }. `gate` says that the VERIFY gate read the source; the others count for a direct delivery only.

// The entries as they stand with the receipts counted since the release: a later rejection ends one, a later acceptance or
// an independent answer replaces the earlier one in `latest`, and a deferral leaves it owed. Nobody who built before the
// release, nor anyone in `implementers`, gives that answer.
export function keptStanding(kept, valid, evidence, implementers = new Set()) {
  const weighed = valid.filter((r) => r.type === 'adjudication' && r.subject === 'code');
  const answers = evidence.filter(codeSource).sort((a, b) => a.order - b.order);
  return kept.flatMap((e) => {
    let { decision } = e;
    for (const a of weighed) for (const d of a.dispositions ?? []) {
      if (a.order <= e.decision.order || d.receipt !== e.source.file || d.finding !== e.finding.id) continue;
      if (d.disposition === 'rejected') decision = null;
      if (d.disposition === 'accepted') decision = a;
    }
    if (!decision) return [];
    const latest = coverageResult(e.source, e.finding.id, answers, new Set([...e.builders, ...implementers]), decision.order, { held: valid }) ?? e.result;
    return [{ ...e, decision, latest }];
  });
}

// What an unfinished release leaves of `valid` in the entries: those already kept as they stand now and, under the
// release's own rule, every accepted code finding of the period. A reviewer counts as a builder only for what they wrote
// after they built, so the next taker changes nothing recorded before. `built` names everyone who built so far.
function keptAfterRelease(kept, valid, legacy, built, rule) {
  const builderThen = (r) => implementersOf(valid.filter((x) => x.order < r.order || (r.run && x.run === r.run)), legacy).has(r.actor.id);
  const sources = valid.filter(codeSource);
  const independent = sources.filter((r) => !builderThen(r));
  const entries = [...kept];
  if (rule === 1) {
    const baseline = legacy?.claim?.baseline ?? valid.find((r) => r.type === 'claim')?.baseline;
    const decisions = new Map();
    for (const a of valid) if (a.type === 'adjudication' && a.subject === 'code') for (const d of a.dispositions ?? []) decisions.set(`${d.receipt}#${d.finding}`, { disposition: d.disposition, by: a });
    for (const source of sources) for (const finding of source.findings ?? []) {
      const decision = decisions.get(`${source.file}#${finding.id}`);
      if (!MATERIAL.has(finding.severity) || decision?.disposition !== 'accepted' || decision.by.repairEvidenceRule !== 1) continue;
      entries.push({ source, finding, decision: decision.by, builders: new Set(), gate: independent.includes(source) && (source.type === 'recheck' || source.base === baseline), result: null });
    }
  }
  return keptStanding(entries, valid, independent).map(({ latest, ...e }) => ({ ...e, result: latest, builders: new Set(built) }));
}

// The entries in the shape codeRepairs gives, `repair` null while one is owed.
const keptRepairs = (standing) => standing.map(({ source, finding: f, latest }) => ({ receipt: source.file, hash: source.hash, finding: f.id, severity: f.severity, text: f.text ?? '', head: source.head, taskVersion: source.taskVersion ?? null,
  repair: latest?.result === 'resolved' ? { receipt: latest.receipt.file, head: latest.receipt.head, order: latest.receipt.order, branch: latest.branch } : null }));

// Receipts that count, in ledger order. Invalid, unauthorised and paused-period receipts are ignored and reported.
// `globals` holds ledger-wide receipts such as delegations with scope "*". `finished(release)` says whether a release
// ended finished work; such a release only ends the claim and keeps everything recorded before it.
// `rejection` is the latest authorized rejection no later acceptance has cleared: its receipt, return stage and reason.
// `sentBack` is the time of that latest rejection when it returned the task to REFINING, until a later approval (DH-3199).
// `kept` holds the accepted code findings an unfinished release left owed.
export function validReceipts(list, task, globals = [], { finished = () => false, pumpConfirm = false, ownerAt = () => task?.meta?.owner, handoverSelection = () => false, valuesAt = () => null, parentHolds = () => false } = {}) {
  let valid = [];
  let legacy = null;
  let paused = false;
  let closed = null;
  let rejection = null;
  let sentBack = null;
  let kept = [];
  const built = new Set();
  const ignored = [];
  // A decision that takes the code reviews back takes the findings kept of them back as well.
  const goBack = (from, opts) => {
    valid = invalidate(valid, from, opts);
    if (STAGE.REVIEW >= STAGE[from]) kept = [];
    drop(from);
  };
  const meta = task?.meta ?? {};
  const delegations = () => [...globals, ...valid].filter((r) => r.type === 'delegation' || r.type === 'appointment' || r.type === 'handover');
  // An owner decision is judged by the owner its receipt names, when it names one (ownerOf). po, coordinator and
  // implementer authority is judged by the version the receipt names, and a role-change's owner and other roles by its
  // `from` version, so a role moved later does not unseat the holder who decided or made the change. A role change pins
  // the owner in force at that version into its receipt, so a later project default owner cannot unseat it either; the
  // pin is not read from a receipt or version the ledger cannot verify, which keeps today's fields. Owner decisions keep
  // their own rule (the owner the receipt names, else the owner in force).
  const holds = (role, r) => {
    let t = role === 'owner' && r.owner ? { ...(task ?? { id: null }), meta: { ...meta, owner: r.owner } } : task ?? { id: null, meta };
    const v = valuesAt(r);
    if (v && (r.type === 'role-change' || role === 'po' || role === 'coordinator' || role === 'implementer')) {
      const value = r.type === 'role-change' && role === 'owner' ? r.ownerInForce : v[role] ?? '';
      t = { ...t, meta: { ...t.meta, [role]: value } };
    }
    if (role === 'coordinator' && delegations().some((a) => a.type === 'appointment' && a.delegate === r.actor.id && (a.scope === '*' || a.scope === t.id) && a.order < r.order)) {
      t = { ...t, meta: { ...t.meta, owner: ownerAt(r) } };
    }
    // A PO or owner decision is the person's whose words it records; the coordinator role is judged on the recorder.
    return holdsRole(delegations(), role, role === 'po' || role === 'owner' ? decider(r) : r.actor, t, r.order);
  };
  const drop = (stage) => { if (legacy && STAGE[legacy.legacyStage] >= STAGE[stage]) legacy = { ...legacy, legacyStage: STATUSES[STAGE[stage] - 1] }; };
  const skip = (r, reason) => ignored.push({ receipt: r.file, reason });
  for (const r of list) {
    if (!validReceipt(r)) { skip(r, 'invalid receipt'); continue; }
    if (r.type === 'handover') {
      if (!handoverSelection(r)) { skip(r, 'handover selection is not a verified earlier task snapshot'); continue; }
      const historical = { ...task, meta: { ...meta, owner: ownerAt(r) } };
      if (!handoverAuthority(delegations(), historical, r.authorization, r.order)) { skip(r, 'handover does not name the human owner'); continue; }
      valid.push(r);
      continue; // Changing roles neither resumes a pause nor reopens a closed task.
    }
    // Only the PO or a delegate closes and reopens a task, paused or not. While it is closed nothing else counts but
    // a delegation, so a closed task takes no draft, grill, approval, claim or run.
    if (r.type === 'close' || r.type === 'reopen') {
      if ((r.type === 'close') === !!closed) { skip(r, closed ? 'the task is already closed' : 'the task is not closed'); continue; }
      if (!holds('po', r)) { skip(r, `${r.actor.id} is not the PO or a delegate`); continue; }
      closed = r.type === 'close' ? r : null;
      valid.push(r);
      continue;
    }
    if (closed && r.type !== 'delegation') { skip(r, 'written while the task was closed'); continue; }
    // Limit (a): only an agent holding the coordinator role on the task records a person's words (DH-1114).
    if (r.said && !(r.actor.kind === 'agent' && holds('coordinator', r))) { skip(r, `limit (a): ${r.actor.id} recorded ${r.said.person}'s ${r.said.summary === undefined ? 'words' : 'decision'} but holds no coordinator role on the task`); continue; }
    if (r.type === 'resume') {
      // Only a person may lift a pause: the PO, the owner (the one in force when it was written, as for a decision), a
      // human delegate of the PO, the human owner an accepted handover names while agents hold po and owner, or the
      // project's human owner hb pinned into the resume (projectOwner, DH-1071), judged by that pin alone.
      const who = decider(r);
      if (who.kind !== 'human' || !(who.id === meta.po || who.id === (r.owner || meta.owner) || holds('po', r)
        || who.id === handoverResumeOwner(valid, task, r.order) || who.id === r.projectOwner)) { skip(r, `${who.id} may not resume`); continue; }
      paused = false;
    // A release only ends the claim and the pause stays, so a stopped claimant cannot hold a paused task for ever; a
    // check that the reason still holds is about the pause itself. A merge that still fails a check does so while paused too.
    } else if (paused && !['checkpoint', 'delegation', 'release', 'still-waits', 'repair-owed'].includes(r.type)) { skip(r, 'written while the task was paused'); continue; }
    if ((r.type === 'interpretation' || r.type === 'answer') && !holds('po', r)) { skip(r, `${r.actor.id} is not the PO or a delegate`); continue; }
    // The goal fit and a repair link are the coordinator's, as the commands check; a task that names no coordinator takes them from anyone.
    if ((r.type === 'goal-fit' || r.type === 'fixes') && meta.coordinator && !holds('coordinator', r)) { skip(r, `${r.actor.id} is not the coordinator or a delegate`); continue; }
    // The full route only adds review, so a claimant who is the coordinator or PO (checked below) may record it.
    if (r.type === 'fast-lane' && r.attestation !== 'full' && activeClaim(valid, legacy).claim?.actor.id === r.actor.id) { skip(r, 'the implementer cannot select the fast lane'); continue; }
    if (r.type === 'fast-lane' && r.attestation === 'observable' && (activeClaim(valid, legacy).claim || activeClaim(valid, legacy).released)) { skip(r, 'fast lane must be selected before the task is claimed or implemented'); continue; }
    if (['fast-lane', 'fast-lane-diff'].includes(r.type) && !(holds('coordinator', r) || holds('po', r))) { skip(r, `${r.actor.id} is not the coordinator or PO`); continue; }
    if (r.type === 'fast-lane' && r.attestation === 'full') {
      goBack('READY');
    }
    // A path correction is a decision about approved scope, so only the coordinator or PO (or a delegate) may make it.
    if (r.type === 'path-change' && !(holds('coordinator', r) || holds('po', r))) { skip(r, `${r.actor.id} is not the coordinator or PO`); continue; }
    // A groom hold (DH-1627) decides when the task is groomed, so it is the coordinator's or PO's (or a delegate's).
    if (r.type === 'groom-hold' && !(holds('coordinator', r) || holds('po', r))) { skip(r, `${r.actor.id} is not the coordinator or PO`); continue; }
    // A start hold (DH-2146) decides when the pump approves or claims the task, so it is the coordinator's or PO's too.
    if (r.type === 'start-hold' && !(holds('coordinator', r) || holds('po', r))) { skip(r, `${r.actor.id} is not the coordinator or PO`); continue; }
    // A check that a wait's reason still holds (DH-2978) hides the task from the brief's list for a week, so it is theirs too.
    if (r.type === 'still-waits' && !(holds('coordinator', r) || holds('po', r))) { skip(r, `${r.actor.id} is not the coordinator or PO`); continue; }
    // A landing yes (DH-2970) says that the coordinator read the reviewed change, so it is the coordinator's (or a delegate's) alone.
    if (r.type === 'land-yes' && !holds('coordinator', r)) { skip(r, `${r.actor.id} is not the coordinator`); continue; }
    // A role change keeps earlier evidence across a decision about approved work: the coordinator, the PO, the owner in
    // force before or after the edit, or a delegate they recorded records one. The owner after the edit is the receipt's
    // pin (ownerAfter), so a later project default change cannot unseat the holder who recorded it. The bridge hb task
    // split writes from a child's reviewed draft version (one a draft receipt names) also counts when its recorder held
    // the parent's PO or coordinator role, as the split checks, since that draft names the retired holders (DH-2295).
    if (r.type === 'role-change') {
      const asNamedOwner = holdsRole(delegations(), 'owner', r.actor, { ...(task ?? { id: null }), meta: { ...meta, owner: r.ownerAfter } }, r.order);
      const splitBridge = () => list.some((x) => x.type === 'draft' && x.taskVersion === r.from) && parentHolds(r);
      if (!(holds('coordinator', r) || holds('po', r) || holds('owner', r) || asNamedOwner || splitBridge())) { skip(r, `${r.actor.id} is not the coordinator, the PO, the owner or a delegate`); continue; }
    }
    // A delivery outside the workflows stands for approval, review and verification at once: only the PO or owner (or a delegate) records it.
    if (r.type === 'direct' && !(holds('po', r) || holds('owner', r))) { skip(r, `${r.actor.id} is not the PO, the owner or a delegate`); continue; }
    // A landing records where an accepted task's change later arrived: the coordinator's or PO's (or a delegate's), after an
    // owner accepted the verify or direct receipt it names. It has no stage, so it never moves the task.
    if (r.type === 'landing') {
      if (!(holds('coordinator', r) || holds('po', r))) { skip(r, `${r.actor.id} is not the coordinator, the PO or a delegate`); continue; }
      const evidence = valid.some((x) => (x.type === 'verify' || x.type === 'direct') && x.file === r.verify && x.integrated === r.integrated);
      if (!evidence || !valid.some((x) => x.type === 'owner-decision' && x.outcome === 'accept' && x.verify === r.verify && x.order < r.order && holds('owner', x))) { skip(r, 'no owner acceptance of the verify it names came before it'); continue; }
    }
    if (r.type === 'owner-decision' && r.outcome === 'reject') {
      if (!holds('owner', r)) { skip(r, `${r.actor.id} is not the owner or a delegate`); continue; }
      // A rejection outlives the later scope changes and releases that empty `valid`, until an acceptance clears it.
      rejection = { receipt: r.file, returnTo: r.returnTo, reason: r.reason || null };
      sentBack = r.returnTo === 'REFINING' ? r.at : null;
      goBack(r.returnTo);
    } else if (r.type === 'owner-decision' && r.outcome === 'accept') {
      // Only an owner's or delegate's acceptance of the verify counting at that moment clears it; a stale or
      // unauthorized acceptance leaves the rejection standing.
      const verify = valid.filter((x) => x.type === 'verify' || x.type === 'direct').at(-1);
      if (rejection && r.verify === verify?.file && holds('owner', r)) rejection = null;
    } else if (r.type === 'direct' || (r.type === 'po-decision' && r.outcome === 'approve')) {
      // Judged here and not from `valid` at the end: a later scope change takes the approval out of it. A direct delivery
      // stands for an approval, and whoever recorded it was checked above.
      if (r.type === 'direct' || holds('po', r)) sentBack = null;
    } else if (r.type === 'scope-change') {
      if (!holds('po', r)) { skip(r, `${r.actor.id} is not the PO or a delegate`); continue; }
      goBack('READY', { regrill: r.regrill });
      valid = valid.filter((item) => item.type !== 'interpretation');
    } else if (r.type === 'adjudication') {
      // Only the coordinator weighs findings; an AI proposal or an implementer's note is not a decision. Under the
      // ledger setting pumpConfirm alone, the PO (or a delegate the PO recorded) may also confirm a task adjudication
      // that rejects every finding, as hb pump does.
      if (!holds('coordinator', r) && !(pumpConfirm && r.subject === 'task' && holds('po', r) && rejectsAll(r))) { skip(r, `${r.actor.id} is not the coordinator or a delegate`); continue; }
    } else if (r.type === 'release') {
      const holder = activeClaim(valid, legacy).claim?.actor.id;
      if (r.actor.id !== holder && !holds('po', r) && !holds('coordinator', r)) { skip(r, `${r.actor.id} may not release`); continue; }
      if (finished(r)) { valid.push({ ...r, finished: true }); continue; }
      for (const x of implementersOf(valid, legacy)) built.add(x);
      kept = keptAfterRelease(kept, valid, legacy, built, r.acceptedFindingsRule);
      valid = invalidate(valid, 'IMPLEMENTING', { readyToo: true }); drop('READY');
    } else if (r.type === 'claim' && r.missing && !activeClaim(valid, legacy).claim) {
      // The branch starts without these reviewed commits, so what they were found to do wrong is not in it.
      kept = kept.filter((e) => !r.missing.includes(e.source.head));
    } else if (r.type === 'checkpoint' && r.condition === 'PAUSED') paused = true;
    if (r.type === 'migrated') legacy = r;
    valid.push(r);
  }
  return { valid, legacy, ignored, paused, rejection, sentBack, closed, kept };
}

// A release is finished when the task, derived from the ledger facts recorded before it, is at VERIFY or later.
// Refs and the repository are not read, so a later push, a deleted branch or a missing object cannot change it.
// Each prefix is strictly shorter, so nested classification ends; prefixes share the parent's cache.
function classifyRelease(model, id, release) {
  const cache = (model.releaseClass ??= new Map());
  if (cache.has(release.file)) return cache.get(release.file);
  const before = (l) => (l ?? []).filter((r) => r.order < release.order);
  const prefix = { ...model, refs: new Map(), releaseClass: cache, receipts: new Map([[id, before(model.receipts.get(id))], ['*', before(model.receipts.get('*'))]]) };
  const { stage } = deriveTask(prefix, id, { repo: null, memo: new Map(), stack: new Set(), ledgerOnly: true });
  const finished = STAGE[stage] >= STAGE.VERIFY;
  cache.set(release.file, finished);
  return finished;
}

// --- historical lookups ---

// Who owned a task ('o': its owner field, else config.yml's role_defaults.owner, else nobody) and what its version was
// ('v': a hash or null) at a ledger commit, read as that commit's task file and config.yml through model.point (a
// point reader, ledger.mjs) and kept for good in the model's answers store: both depend only on the commit. A commit
// that cannot be read throws, naming it; a task file or config.yml absent at a readable commit gives no owner and no
// version, never today's. Both answers of a pair come from the same read.
const pointKey = (kind, commit, id, file) => `${kind}:${commit}:${sha256(`${id}\0${file ?? ''}`)}`;
// The state is shared by a model's copies (classifyRelease makes some) and holds the model's own receipts, so a copy
// with fewer receipts never prefetches for the whole.
const newPointState = (receipts) => ({ memo: new Map(), prefetched: false, receipts });
const pointState = (model) => (model.pointState ??= newPointState(model.receipts));
const pointKnown = (model, q) => {
  const key = pointKey(q.kind, q.commit, q.id, q.file);
  const { memo } = pointState(model);
  return memo.has(key) ? memo.get(key) : model.ask?.store?.answer(key);
};

function pointRead(model, requests, lenient) {
  const { memo } = pointState(model);
  const keep = (key, value) => { memo.set(key, value); model.ask?.store?.remember(key, value); };
  const todo = [...new Map(requests.filter((q) => pointKnown(model, q) === undefined).map((q) => [pointKey(q.kind, q.commit, q.id, q.file), q])).values()];
  const results = todo.length ? model.point.read(todo, { lenient }) : [];
  // Requests share texts, so what a text decides is worked out once.
  const once = (work) => { const known = new Map(); return (x) => { if (!known.has(x)) known.set(x, work(x)); return known.get(x); }; };
  const defaultsOf = once((config) => { try { return roleDefaults(new Map([['config.yml', config ?? '']])); } catch { return {}; /* invalid defaults confer no authority */ } });
  const versionOf = once(taskVersion);
  todo.forEach((q, i) => {
    const res = results[i];
    if (!res) return;
    // A task file that does not parse: the version is none, as always; the owner is unknown, so a strict read throws.
    // A historical replay (model.pointLenient) stays readable: the unreadable evidence is already a coverage gap, so it
    // leaves the owner unknown there instead of aborting the whole report.
    if (res.broken) {
      keep(pointKey('v', q.commit, q.id, q.file), null);
      if (lenient || model.pointLenient || q.kind === 'v') return;
      throw new Error(`cannot parse the task file of ${q.id} at ledger commit ${q.commit}`);
    }
    const defaults = defaultsOf(res.config);
    keep(pointKey('o', q.commit, q.id, q.file), res.task ? ownerOf({ defaults }, res.task) : '');
    keep(pointKey('v', q.commit, q.id, q.file), res.task ? versionOf(res.task) : null);
  });
}

// Reads every pair holds() or binds() could ask about in this model in chunks, before the first one is asked for, so
// the git processes do not grow with the number of old decisions. The set is a superset (every receipt after an
// appointment of its actor, every versionless accepted decision, valid or not); a pair git cannot answer is left for
// its own strict read, so a receipt nobody asks about never fails a command.
function pointPrefetch(model) {
  const state = pointState(model);
  if (state.prefetched) return;
  state.prefetched = true;
  const globals = state.receipts.get('*') ?? [];
  const requests = new Map();
  for (const [id, list] of state.receipts) {
    const task = model.tasks.get(id);
    if (!task) continue;
    const appointments = [...globals, ...list].filter((a) => a.type === 'appointment');
    for (const r of list) {
      if (!r.commit) continue;
      const owner = appointments.some((a) => a.delegate === r.actor?.id && (a.scope === '*' || a.scope === id) && a.order < r.order);
      const version = r.type === 'owner-decision' && r.outcome === 'accept' && r.taskVersion === undefined;
      if (owner || version) requests.set(`${r.commit}:${id}`, { kind: owner ? 'o' : 'v', commit: r.commit, id, file: task.file, order: r.order });
    }
  }
  // In ledger order, neighbours share most objects: git took 12 to 14 s so, and 39 s in the order of the commit ids.
  pointRead(model, [...requests.values()].sort((a, b) => a.order - b.order), true);
}

function pointAnswer(model, q) {
  if (pointKnown(model, q) === undefined) {
    pointPrefetch(model);
    if (pointKnown(model, q) === undefined) pointRead(model, [q], false);
  }
  return pointKnown(model, q);
}

// The task's version at a ledger commit, null when the task has no file there.
export function versionAt(model, commit, id) {
  if (!commit) return null;
  if (model.point) return pointAnswer(model, { kind: 'v', commit, id, file: model.tasks.get(id)?.file });
  // The snapshot path, for a driver that supplies no point reader: task versions of one commit, read once per commit.
  const cache = (model.versionsAt ??= new Map());
  if (!cache.has(commit)) {
    const versions = new Map();
    for (const [p, , c] of model.history(commit).files) {
      if (!/^tasks\/[^/]+\.md$/.test(p)) continue;
      try { const task = parseTask(c); versions.set(task.meta.id, taskVersion(task)); } catch { /* not a task file */ }
    }
    cache.set(commit, versions);
  }
  return cache.get(commit).get(id) ?? null;
}

// The checked task list a handover names, kept per hash while the model holds the same text for it; null when the model
// holds no such list or its text does not hash to its name.
function storedList(model, hash) {
  const text = model.handoverLists?.get(hash);
  if (text === undefined) return null;
  const memo = (model.handoverListMemo ??= new Map());
  let m = memo.get(hash);
  if (m?.text !== text) memo.set(hash, m = { text, list: recordTasks(hash, text) });
  return m.list;
}

function handoverSelectionHolds(model, r) {
  if (!(model.point || model.history)) return false;
  const cache = (model.handoverSelections ??= new Map());
  // A stored list is checked at the frozen revision once per list and revision, an inline one once per selection.
  const list = r.selection.list;
  const key = list === undefined ? selectionText(r.selection) : `${list}:${r.selection.ledger}`;
  try {
    if (r.commit && !model.recorded && (!model.ask || model.ask.isAncestor(r.selection.ledger, r.commit) !== true)) return false;
    const stored = list === undefined ? null : storedList(model, list);
    if (list !== undefined && !stored?.set.has(r.task)) return false;
    if (model.recorded) return true; // the older revision is not here; the script that wrote it checked it
    const tasks = stored?.tasks ?? r.selection.tasks;
    if (!cache.has(key)) {
      if (model.point) pointRead(model, tasks.map((id) => ({ kind: 'v', commit: r.selection.ledger, id, file: model.tasks.get(id)?.file })), true);
      cache.set(key, tasks.every((id) => versionAt(model, r.selection.ledger, id) !== null));
    }
    return cache.get(key);
  } catch { cache.set(key, false); return false; }
}

// The receipts that count for one task, with each release classified and appointment authority checked at the time.
export function countedReceipts(model, id) {
  const task = model.tasks.get(id);
  const ownerAt = (r) => {
    if (!r.commit || !(model.point || model.history)) return ownerOf(model, task);
    if (model.point) return pointAnswer(model, { kind: 'o', commit: r.commit, id, file: task?.file });
    const cached = (model.ownerHistory ??= new Map());
    const key = `${r.commit}:${id}`;
    if (!cached.has(key)) {
      const files = new Map(model.history(r.commit).files.map(([name, , text]) => [name, text]));
      const raw = files.get(task?.file);
      const historical = raw ? parseTask(raw) : [...files].filter(([name]) => /^tasks\/[^/]+\.md$/.test(name)).map(([, text]) => parseTask(text)).find((t) => t.meta.id === id);
      let defaults = {};
      try { defaults = roleDefaults(files); } catch { /* invalid defaults confer no authority */ }
      cached.set(key, historical ? ownerOf({ defaults }, historical) : '');
    }
    return cached.get(key);
  };
  // The parent's PO or coordinator, from its file and its own counted delegations and handovers; its derived stage,
  // which follows its children, is never read.
  const parentHolds = (r) => {
    const parent = model.tasks.get(model.parents?.get(id));
    if (!parent) return false;
    const roles = [...(model.receipts.get('*') ?? []), ...countedReceipts(model, parent.id).valid];
    return ['po', 'coordinator'].some((role) => holdsRole(roles, role, r.actor, withOwner(model, parent), r.order));
  };
  const res = validReceipts(model.receipts.get(id) ?? [], withOwner(model, task), model.receipts.get('*') ?? [], { finished: (r) => classifyRelease(model, id, r), pumpConfirm: pumpConfirmSetting(model).value, ownerAt, handoverSelection: (r) => handoverSelectionHolds(model, r), valuesAt: (r) => roleValuesFor(model, task, r), parentHolds });
  return { ...res, finished: new Set(res.valid.filter((r) => r.finished).map((r) => r.file)) };
}

// The declared dependencies an automatic groom waits for, in the IMPLEMENTING gate's words (DH-1307): not landed
// (ACCEPTANCE or DONE, DH-2322) and not overridden. A parent's own dependencies are ignored; missing, CLOSED and cyclic
// ones are the groom's own checks to report.
export function dependencyWaits(model, id) {
  if (model.children.has(id)) return [];
  const overridden = new Set(countedReceipts(model, id).valid.filter((r) => r.type === 'dependency-override').map((r) => r.dependency));
  return (model.tasks.get(id).meta.dependencies ?? []).filter((dep) => model.tasks.has(dep) && !overridden.has(dep) && !reaches(model, dep, id) && !(model.parentLoops.has(id) && model.parentLoops.get(dep) === model.parentLoops.get(id)))
    .map((dep) => [dep, model.derived(dep).stage]).filter(([, stage]) => !ended(stage) && !landed(stage)).map(([dep, stage]) => `dependency ${dep} is ${stage}`);
}

// --- path-only version continuity ---

// A version snapshot as the ledger holds it: { present, values }. Values count only when the file names its version and
// hashes to it, so a truncated or hand-edited snapshot cannot bridge a path change.
export function versionSnapshot(model, version) {
  const text = model.versionRaw?.get(version);
  if (text === undefined) return { present: false, values: null };
  try {
    const data = JSON.parse(text);
    if (data?.version === version && data.values && sha256(canonical(data.values)) === version) return { present: true, values: data.values };
  } catch {}
  return { present: true, values: null };
}

// Verified snapshot values, parsed once per model. Null when the ledger has no usable snapshot for the version.
export function versionValues(model, version) {
  const cache = (model.versionValues ??= new Map());
  if (cache.has(version)) return cache.get(version);
  const { values } = versionSnapshot(model, version);
  cache.set(version, values);
  return values;
}

// The normative values of one version as the gates read them. The task file is the authority for its own version, which
// is also the version a write is creating before its snapshot has joined the change set.
// DH-2885: worked out once for each object in this process: a task's values, their hashes and a selection's text.
// shortcut: a read task file and a receipt are assumed unchanged, as handover.mjs assumes of its lists; an edit makes new ones.
const once = (make) => { const made = new WeakMap(); return (from) => { if (!made.has(from)) made.set(from, make(from)); return made.get(from); }; };
const taskValues = once(normativeValues), hashesOf = once(valueHashes), selectionText = once(canonical);
const valuesFor = (model, task, version) => (task && version === task.version ? taskValues(task) : versionValues(model, version));

const sameBut = (a, b, exempt) => {
  if (!a || !b) return false;
  const keys = Object.keys(a).sort();
  if (keys.join('\0') !== Object.keys(b).sort().join('\0')) return false;
  return keys.every((k) => exempt.includes(k) || canonical(a[k]) === canonical(b[k]));
};
const sameButPaths = (a, b) => sameBut(a, b, ['paths']);
const sameButRoles = (a, b) => sameBut(a, b, ROLE_FIELDS);

// A path-change receipt bridges its two versions only when both values are known and differ in nothing but the paths,
// which the receipt repeats exactly: a receipt that merely claims "paths-only" does not count.
export function pathChangeHolds(model, task, r) {
  if (r.type !== 'path-change' || r.attestation !== 'paths-only') return false;
  const before = valuesFor(model, task, r.from);
  const after = valuesFor(model, task, r.to);
  if (!sameButPaths(before, after)) return false;
  return canonical(after.paths) === canonical((r.paths ?? []).map((p) => String(p).trim()));
}

// A role-change receipt bridges its two versions only when both values are known, differ in nothing but the four role
// fields, and it repeats the resulting four values exactly: a receipt that merely claims "roles-only" does not count.
export function roleChangeHolds(model, task, r) {
  if (r.type !== 'role-change' || r.attestation !== 'roles-only') return false;
  const before = valuesFor(model, task, r.from);
  const after = valuesFor(model, task, r.to);
  if (!sameButRoles(before, after)) return false;
  return ROLE_FIELDS.every((k) => typeof r.roles?.[k] === 'string' && canonical(r.roles[k]) === canonical(after[k]));
}

// Either kind of continuity receipt; `claimPaths` stays path-change only, because a role change moves no paths.
const continuityHolds = (model, task, r) => pathChangeHolds(model, task, r) || roleChangeHolds(model, task, r);

// The versions a counted chain of held continuity receipts reaches from `from`, that version included. Direction
// follows the receipts, so evidence about a newer version is not evidence about an older one.
function pathReachable(model, task, valid, from) {
  const seen = new Set([from]);
  const queue = [from];
  const edges = valid.filter((r) => continuityHolds(model, task, r));
  while (queue.length) {
    const at = queue.shift();
    for (const r of edges) if (r.from === at && !seen.has(r.to)) { seen.add(r.to); queue.push(r.to); }
  }
  return seen;
}

// Versions joined to `version` by held continuity receipts in either direction: the versions of one drafting history,
// whose drafters a recheck must therefore be independent of.
function pathConnected(model, task, valid, version) {
  const seen = new Set([version]);
  const queue = [version];
  const edges = valid.filter((r) => continuityHolds(model, task, r));
  while (queue.length) {
    const at = queue.shift();
    for (const r of edges) for (const next of [r.from, r.to]) if ((r.from === at || r.to === at) && !seen.has(next)) { seen.add(next); queue.push(next); }
  }
  return seen;
}

// The version a receipt's role authority is judged by: the one it names, or a bridging change's `from`.
const receiptVersion = (r) => (r.type === 'path-change' || r.type === 'role-change' ? r.from : r.taskVersion);
// The values of that version, or null when the receipt names none or the ledger cannot verify the snapshot, so today's
// fields judge it.
function roleValuesFor(model, task, r) {
  const version = receiptVersion(r);
  return version ? valuesFor(model, task, version) : null;
}

// Whether the PO or a PO delegate gave a po-decision receipt, the check the READY gate applies to an approval: its decider
// holds the po role over the globals' and the task's counted delegations, as the receipt's own version set the roles.
export function poDecided(model, task, valid, r) {
  const delegations = [...(model.receipts.get('*') ?? []), ...valid].filter((d) => d.type === 'delegation' || d.type === 'appointment' || d.type === 'handover');
  const v = roleValuesFor(model, task, r);
  const at = v ? { ...task, meta: { ...task.meta, po: v.po ?? '', coordinator: v.coordinator ?? '', implementer: v.implementer ?? '' } } : task;
  return holdsRole(delegations, 'po', decider(r), at, r.order);
}

// Whether `to`, the task's version by default, holds the same normative content as `from` apart from paths and the four
// roles, across counted path-change and role-change receipts.
export function versionContinues(model, id, from, to = model.tasks.get(id)?.version) {
  const task = model.tasks.get(id);
  if (!task || !from || !to) return false;
  if (from === to) return true;
  return pathReachable(model, task, countedReceipts(model, id).valid, from).has(to);
}

// The earlier versions from which `to`, the task's version by default, is reached across counted path-change and
// role-change receipts: the versions a run pinned before such a change still continues on.
export function continuingVersions(model, id, to = model.tasks.get(id)?.version) {
  const task = model.tasks.get(id);
  if (!task || !to) return [];
  const { valid } = countedReceipts(model, id);
  const froms = new Set(valid.filter((r) => continuityHolds(model, task, r)).map((r) => r.from));
  return [...froms].filter((v) => v !== to && pathReachable(model, task, valid, v).has(to));
}

// The reviewers' mechanical observations a person reads before deciding READY: those of the last Grill's version and of
// every task recheck of the current version, each with what it means. They are information and never block.
export function taskObservations(model, id) {
  const { valid } = countedReceipts(model, id);
  const grilled = valid.filter((r) => r.type === 'grill').at(-1)?.taskVersion;
  const outcome = (o) => (o.result === 'untestable' ? 'untestable' : o.intent === 'change'
    ? (o.result === 'pass' ? 'potentially delivered: it already passes at the baseline' : 'expected failure before the change')
    : (o.result === 'fail' ? 'contradicted prerequisite or invariant' : 'prerequisite satisfied'));
  return valid.filter((r) => (r.type === 'grill' && r.taskVersion === grilled) || (r.type === 'recheck' && r.subject === 'task' && versionContinues(model, id, r.taskVersion)))
    .flatMap((r) => (Array.isArray(r.observations) ? r.observations : []).map((o) => ({ receipt: r.file, criterion: o.criterion, outcome: outcome(o), evidence: o.evidence })));
}

// Open blocker findings as selection entries. The last disposition of a finding wins; deferred never resolves it.
// Should, nit and advice findings never block: they stay on their receipt and hb task findings lists them (DH-1282).
// `severity` 'should' selects the undecided should findings in the same shape, for a groom's recheck only (DH-1719).
function materialUnresolved(sources, adjudications, evidence = [], implementers = new Set(), severity = 'blocker') {
  const last = new Map();
  for (const a of adjudications) for (const d of a.dispositions) last.set(`${d.receipt}#${d.finding}`, d.disposition);
  const seen = new Set();
  return sources.flatMap((r) => (r.findings ?? []).filter((f) => f.severity === severity).map((f) => ({
    receipt: r.file, hash: r.hash, finding: f.id, severity: f.severity, text: f.text ?? '', head: r.head ?? null, taskVersion: r.taskVersion ?? null,
    deferred: last.get(`${r.file}#${f.id}`) === 'deferred',
  })).filter((e) => {
    const k = `${e.receipt}#${e.finding}`;
    const resolved = r.policy === 'defects-only-v1' && !last.has(k) && coverageResult(r, e.finding, evidence, implementers)?.result === 'resolved';
    const open = !seen.has(k) && (!last.has(k) || e.deferred) && !resolved;
    seen.add(k);
    return open;
  }));
}

// A task finding (a grill or task recheck) blocks only as a blocker; its should findings are advice (DH-726), as a
// code finding's are (DH-1282).
const taskSource = (r) => r.type === 'grill' || (r.type === 'recheck' && r.subject === 'task');

// Coverage at the finding's own head counts only with record evidence (DH-884): a receipt of the task, by path and
// sha256, that the counted receipts hold exactly and that was recorded after the finding's accepting adjudication
// (`after`, its order) and, when given, before the recheck (`before`, its order). Returns why it does not, or null.
const evidenceShape = (e) => typeof e?.path === 'string' && /^[0-9a-f]{64}$/.test(e.sha256 ?? '');
export function recordEvidenceProblem(valid, evidence, after, before = Infinity) {
  if (after === undefined) return 'the finding has no accepting adjudication';
  if (!evidenceShape(evidence)) return 'none is named: a receipt of the task, by path and sha256';
  const held = valid.find((r) => r.file === evidence.path);
  if (!held) return `${evidence.path} is not a receipt the ledger holds for this task`;
  if (held.hash !== evidence.sha256) return `the sha256 of ${evidence.path} differs from the ledger's content`;
  if (held.order <= after) return `${evidence.path} was recorded before the accepting adjudication`;
  return held.order < before ? null : `${evidence.path} was recorded after the recheck`;
}

// Coverage is already validated when recorded; retain exact identity and the latest applicable result. `accepted` is
// the order of the finding's accepting adjudication and `held` the counted receipts, which a same-head entry needs;
// `lane` holds the sources that origin does not hold (a dropped lane candidate), whose repair is only a descendant (DH-883).
function coverageResult(source, finding, evidence, implementers, accepted, { held = [], lane } = {}) {
  return evidence.flatMap((r) => r.order > source.order && !implementers.has(r.actor.id) ? (r.coverage ?? []).filter((c) => c.receipt === source.file && c.finding === finding && c.sourceHead === source.head && c.head === r.head && (c.head !== c.sourceHead || (r.type === 'recheck' && !lane?.has(source) && !recordEvidenceProblem(held, c.evidence, accepted, r.order)))).map((c) => ({ receipt: r, result: c.result, branch: !!c.branch })) : []).at(-1);
}

// Accepted code findings remain obligations until an independent later receipt attests a repair.
function codeRepairs(sources, adjudications, evidence, implementers, same) {
  const dispositions = new Map();
  for (const a of adjudications) for (const d of a.dispositions) dispositions.set(`${d.receipt}#${d.finding}`, { disposition: d.disposition, rule: a.repairEvidenceRule, order: a.order });
  return sources.flatMap((source) => (source.findings ?? []).filter((f) => MATERIAL.has(f.severity) && dispositions.get(`${source.file}#${f.id}`)?.disposition === 'accepted' && dispositions.get(`${source.file}#${f.id}`)?.rule === 1).map((f) => {
    const result = coverageResult(source, f.id, evidence, implementers, dispositions.get(`${source.file}#${f.id}`).order, same);
    const repair = result?.result === 'resolved' ? result.receipt : null;
    return { receipt: source.file, hash: source.hash, finding: f.id, severity: f.severity, text: f.text ?? '', head: source.head, taskVersion: source.taskVersion ?? null, repair: repair ? { receipt: repair.file, head: repair.head, order: repair.order, branch: result.branch } : null };
  }));
}

// Names the ways out for an accepted finding: the repair build first, which fixes it and is reviewed again (DH-1705); for a
// repair that is evidence, not code, weigh it again and reject it with evidence.
// An integration finding keeps only the second: its repair is not a build of the task branch.
const NOT_CODE_ROUTE = (id) => `; if the repair is not code, run hb run hornbook-adjudicate --task ${id} --subject code --as <coordinator>`;
const REPAIR_ROUTE = (id) => `; repair them with hb run hornbook-task --task ${id} --as <claimant>, whose independent review gives the evidence${NOT_CODE_ROUTE(id)}`;
export const OWED_REPAIR = 'accepted findings need independent repair evidence';

// How the last build of a repaired merge ended that did not settle it (`repairOwed.build`, DH-3161).
export const laterBuildText = ({ run, verdict, undelivered, retry }) => (undelivered
  ? `build ${run} passed since, but its commits did not reach the task branch${retry ? `; hb run --check ${run} --as <you> tries that again` : ''}`
  : `build ${run} ended ${verdict} since; hb run --check ${run} --as <you> shows why`);
// What fails on the repaired merge a task owes a build for (`repairOwed` of the derived status, DH-3149). Once a build of
// that merge has ended, the merge's failed check is history: that build may have repaired it.
export const failedMergeText = ({ head, check, tests, build }) => `the repaired merge ${head.slice(0, 12)} ${build ? 'failed' : 'still fails'} ${check ? `the check ${check}` : 'a check whose name hb could not read'}${
  tests.length ? ` (test files: ${tests.slice(0, 5).join(', ')}${tests.length > 5 ? ` and ${tests.length - 5} more` : ''})` : ''}${build ? `, and ${laterBuildText(build)}` : ''}`;
const failedMergeReason = (id, owed, claimant) => `${failedMergeText(owed)}; build it again with hb run hornbook-task --task ${id} --as ${claimant ?? '<claimant>'}`;

// A REVIEW task whose only VERIFY gap is a repaired merge that still fails a check or owed repair evidence, with no finding left to weigh: its next step is the repair
// build, a hornbook-task run on its branch (DH-1705). One more gap may stand beside it for a finding not kept: a head no
// review covers, while it is the commit at which the claim began. Claiming landed work moves the branch there, and the
// repair changes it anyway (DH-3115). `status` is the derived task status (hb task status --json).
export const repairDue = (status) => {
  const reasons = status?.gates?.find((g) => g.into === 'VERIFY')?.reasons ?? [];
  const owed = (r) => r.startsWith(`${OWED_REPAIR}: `) || (!!status.repairOwed && r.startsWith(`${failedMergeText(status.repairOwed)}; `));
  const start = status?.claim?.baseline;
  const untouched = !!start && start === status.inputs?.taskBranch && !!status.open?.owed?.some((e) => !e.kept);
  return status?.stage === 'REVIEW' && !status.open?.task?.length && !status.open?.code?.length
    && reasons.some(owed) && reasons.every((r) => owed(r) || (untouched && r === headUncovered(start)));
};
const headUncovered = (head) => `task branch head ${head.slice(0, 12)} is not covered by a review or recheck`;
// Whether a due repair is a failed check of a merge or has a finding of this change of hands in it, so the build comes next and not the check of a kept
// defect: the claimant starts it, and without a claim an agent who may build takes the task over first (DH-3115).
export const repairNext = (d) => d.condition !== 'PAUSED' && repairDue(d) && (!!d.repairOwed || d.open.owed.some((e) => !e.kept));
// A released task whose finished work lacks only the confirmation of a defect kept from an earlier change of hands: an
// agent may take it over like a READY one, and its next step is the independent check (DH-3087).
export const confirmationDue = (d) => !d.claim && !d.repairOwed && d.condition !== 'PAUSED' && repairDue(d) && d.open.owed.every((e) => e.kept);

// One note per accepted finding of `owed`, the task's open.owed before a write, that the model `after` it no longer asks
// a repair for: a scope change and a rejection take findings back with their reviews (DH-3087).
export const takenBack = (id, owed, after) => {
  const left = new Set(after.derived(id).open.owed.map((e) => `${e.receipt}#${e.finding}`));
  return owed.filter((e) => !left.has(`${e.receipt}#${e.finding}`))
    .map((e) => `note: ${id} loses the accepted defect ${e.receipt}#${e.finding} (${e.severity}) with its reviews, and hb no longer asks for its repair; if it still holds, name it to whoever builds and reviews next: ${e.text.replace(/\s+/g, ' ').trim()}\n`).join('');
};

const openText = (open) => open.map((e) => `${e.receipt}#${e.finding}${e.deferred ? ' (deferred)' : ''}`).join(', ');

// Counted PO answers settle only task findings, in the same order as task adjudications.
const taskFindingDecisions = (valid) => [...valid.filter((r) => r.type === 'adjudication' && r.subject === 'task'),
  ...valid.filter((r) => r.type === 'answer').map((a) => ({ order: a.order, dispositions: [{ receipt: a.receipt, finding: a.finding, disposition: 'answered' }] }))].sort((a, b) => a.order - b.order);

// Direct delivery also recognizes exact-range coverage of unadjudicated legacy code findings, and leaves out the Grill and
// task recheck findings `settled(r, f)` says a later groom round settled: the READY gate's own rule, passed in (DH-1129).
// `kept` holds the accepted code findings an unfinished release left owed (the derived task's `kept`).
export function directGaps(task, valid, implementers = new Set(), range, settled = () => false, kept = []) {
  const gaps = [];
  if (!task.sections.description) gaps.push('its Description is empty');
  const sources = valid.filter((r) => ['grill', 'review', 'recheck'].includes(r.type));
  const taskDecisions = taskFindingDecisions(valid);
  const adjudications = valid.filter((r) => r.type === 'adjudication');
  const code = valid.filter((r) => r.type === 'review' || (r.type === 'recheck' && r.subject === 'code')).sort((a, b) => a.order - b.order);
  const evidence = range ? code.filter((r) => {
    const reviewedRange = r.type === 'recheck' && r.reviewedRange?.head === range.head ? r.reviewedRange : undefined;
    return r.head === range.head && (r.base ?? reviewedRange?.base) === range.base;
  }) : [];
  const open = sources.flatMap((r) => taskSource(r)
    ? materialUnresolved([{ ...r, findings: (r.findings ?? []).filter((f) => !settled(r, f)) }], taskDecisions)
    : materialUnresolved([r], adjudications).filter((e) => e.deferred || coverageResult(r, e.finding, evidence, implementers)?.result !== 'resolved'));
  if (open.length) gaps.push(`unadjudicated material findings ${openText(open)}; adjudicate them (hb run hornbook-adjudicate --task ${task.id} --as <coordinator>) or resolve code findings with no disposition through independent exact-range coverage`);
  const owed = [...keptRepairs(keptStanding(kept, valid, code, implementers)),
    ...codeRepairs(code, valid.filter((r) => r.type === 'adjudication' && r.subject === 'code'), code, implementers, { held: valid })].filter((r) => !r.repair);
  if (owed.length) gaps.push(`${OWED_REPAIR}: ${openText(owed)}${REPAIR_ROUTE(task.id)}`);
  return gaps;
}

// A verdict that asks for nothing: approve (case-insensitive) or none.
export const approvingVerdict = (v) => v == null || (typeof v === 'string' && v.toLowerCase() === 'approve');
// An approving review: a review or code recheck with no blocker finding and an approving verdict.
export const approves = (r) => (r.type === 'review' || (r.type === 'recheck' && r.subject === 'code'))
  && approvingVerdict(r.verdict)
  && !(r.findings ?? []).some((f) => f.severity === 'blocker');

function gitSha(model, ref) {
  return model.refs?.get(ref) ?? null;
}

// The branch a stored task target names now: the retired legacy branch (legacyIntegration once legacyRetiredHead is
// recorded) reads as the project's integration branch; every other name is returned unchanged (DH-1301).
export function liveBranch(hb, branch) {
  const s = hb ?? {};
  return typeof s.legacyRetiredHead === 'string' && s.legacyIntegration === branch && typeof s.integration === 'string' && s.integration ? s.integration : branch;
}

// A task's integration branch tip as the gates compare commits against it. Once the legacy branch's frozen head is
// recorded, its name reads as the integration branch's tip while the frozen head is an ancestor of it, so finished work
// that named the old branch keeps its stage without rewriting its receipts; every other name reads as before (DH-890).
function integrationSha(model, ask, branch) {
  const hb = model.hb ?? {};
  const retired = typeof hb.legacyRetiredHead === 'string' ? hb.legacyRetiredHead : null;
  const mapped = liveBranch(hb, branch);
  const tip = gitSha(model, workflowRef(model, mapped)) ?? (model.route?.key ? null : gitSha(model, `refs/heads/${mapped}`));
  return mapped !== branch && !(tip && ask().isAncestor(retired, tip)) ? null : tip;
}

// The gates' questions about commits. Answers about full object ids never change, so each is kept in `store` the first
// time git gives it; a question with another argument, or one git could not answer (a missing object), is asked again.
const memoryStore = () => { const m = new Map(); return { answer: (k) => m.get(k), remember: (k, v) => m.set(k, v) }; };
// Past this many ancestry questions git answered about one commit, its history is read once and answers the rest (DH-2002).
const HISTORY_AFTER = 3;
export function asker(repo, store = memoryStore()) {
  const causes = new Map();
  let asked, cutOff;
  const histories = new Map();
  // Past ALONE git processes for one question each, the commits of all refs are listed once and patches are computed in
  // groups (DH-2780). A question the list or a group cannot answer for sure is asked alone, as in a small call.
  const ALONE = 60;
  let alone = 0;
  const single = (args, options) => { alone++; return git(repo, args, options); };
  let listed;
  const commits = () => (alone < ALONE ? null : (listed ??= [commitList(repo, gitEnv())])[0]);
  let expected = () => [];
  let deliveries;
  let groups;
  // The ranges that make the same change, by each of them (DH-3124).
  let alike;
  const sameAs = (r) => alike?.get(r.join(':')) ?? [r];
  let size = 32;
  const tried = new Set();
  // The id of a..b, computed with the ids of the deliveries still to come and remembered with them, or undefined. A range is
  // tried in one group only, so what fails there costs one more process, not one per question. One range stands for all
  // with the same change, and its id is remembered for each.
  const grouped = (kind, a, b) => {
    const list = commits();
    const fits = ([x, y]) => !tried.has(`${x}:${y}`) && list.has(x, y);
    if (!list || !fits([a, b]) || !(groups ??= groupable(repo, gitEnv()))) return undefined;
    deliveries ??= expected().map(({ reviewedHead, range }) => [
      [store.answer(`m:${range.base}:${reviewedHead}`) ?? list.mergeBase(range.base, reviewedHead), reviewedHead], [range.base, range.head]]);
    const known = (of, [x, y]) => store.answer(`${of}:${x}:${y}`);
    const due = [[a, b], ...deliveries.flatMap((pair) => {
      // The context ids are asked only where the first ids differ (samePatch).
      const [x, y] = pair.map((r) => known('p', r));
      return kind === 'q' && (!x || !y || x === y) ? [] : pair.filter((r) => known(kind, r) === undefined && fits(r));
    })];
    alike ??= sameChanges(repo, due, gitEnv());
    const batch = new Map();
    for (const r of due) {
      if (batch.size >= size) break;
      const first = sameAs(r)[0];
      batch.set(first.join(':'), first);
    }
    if (batch.size < 2 && sameAs([a, b]).length < 2) return undefined;
    const ranges = [...batch.values()];
    const ids = patchGroup(repo, ranges, gitEnv(), kind === 'q');
    size = ids ? Math.min(size * 2, 256) : 32;
    ranges.forEach((range, i) => { for (const r of sameAs(range)) if (ids?.[i]) store.remember(`${kind}:${r.join(':')}`, ids[i]); else tried.add(r.join(':')); });
    return ids?.[0];
  };
  // The commits b reaches, read with one rev-list once b was asked about more than HISTORY_AFTER times; null before that
  // or when git cannot list them.
  const history = (b) => {
    if (histories.has(b)) return histories.get(b);
    // Count earlier readers' pairs once, only on the first ancestry miss.
    if (!asked) {
      asked = new Map();
      for (const key of store.answerKeys?.() ?? []) {
        if (!key.startsWith('a:')) continue;
        const target = key.split(':')[2];
        if (target) asked.set(target, (asked.get(target) ?? 0) + 1);
      }
    }
    const n = (asked.get(b) ?? 0) + 1;
    asked.set(b, n);
    if (n <= HISTORY_AFTER) return null;
    const res = single(['rev-list', b], { allowFail: true });
    const list = res.ok ? new Set(res.out.split('\n')) : null;
    histories.set(b, list);
    return list;
  };
  const ask = (kind, a, b, query, extra = '') => {
    const key = isId(a) && isId(b) ? `${kind}:${a}:${b}${extra}` : null;
    const known = key ? store.answer(key) : undefined;
    if (known !== undefined) return known;
    const { value, keep } = query();
    if (key && keep) store.remember(key, value);
    return value;
  };
  return {
    store,
    // The deliveries ({ reviewedHead, range }) whose patches this reader will compare, read when the first group is computed.
    expect: (list) => { expected = list; },
    // Whether the clone's history is cut off (git clone --depth), where git's "no" about old commits proves nothing.
    shallow: () => (cutOff ??= git(repo, ['rev-parse', '--is-shallow-repository'], { allowFail: true }).out === 'true'),
    diffFacts: (a, b, read) => ask('d', a, b, () => {
      const value = read();
      return { value, keep: !!value.digest && !!value.stats };
    }),
    hasCommit: (a) => ask('e', a, a, () => {
      const res = single(['cat-file', '-e', `${a}^{commit}`], { allowFail: true });
      return { value: res.ok, keep: res.ok };
    }),
    // An answer from a list of commits is not kept: each new tip of main would add one per finished task.
    isAncestor: (a, b) => ask('a', a, b, () => {
      const told = isId(a) && isId(b) ? histories.get(b)?.has(a) ?? commits()?.isAncestor(a, b) ?? history(b)?.has(a) : undefined;
      if (told !== undefined) return { value: told, keep: false };
      const res = single(['merge-base', '--is-ancestor', a, b], { allowFail: true });
      return { value: res.ok, keep: res.status === 0 || res.status === 1 };
    }),
    mergeBase: (a, b) => ask('m', a, b, () => {
      const told = commits()?.mergeBase(a, b);
      if (told !== undefined) return { value: told, keep: true };
      const res = single(['merge-base', a, b], { allowFail: true });
      return { value: res.ok ? res.out.trim() : null, keep: res.status === 0 || res.status === 1 };
    }),
    // The number of commits in a..b that `not` does not reach, or null when git cannot count them.
    revCount: (a, b, not) => ask('c', a, b, () => {
      const told = commits()?.revCount(a, b, not);
      if (told !== undefined) return { value: told, keep: true };
      const res = single(['rev-list', '--count', `${a}..${b}`, ...(not ? ['--not', not] : [])], { allowFail: true });
      return { value: res.ok ? Number(res.out) : null, keep: res.ok };
    }, isId(not) ? `:${not}` : ''),
    // The first-parent line of a..b, newest first, each entry the commit id and then its parents, or null when git cannot read it.
    firstParents: (a, b) => ask('f', a, b, () => {
      const res = single(['rev-list', '--first-parent', '--parents', `${a}..${b}`], { allowFail: true });
      return { value: res.ok ? res.out.split('\n').filter(Boolean).map((l) => l.split(' ')) : null, keep: res.ok };
    }),
    patchId: (a, b) => ask('p', a, b, () => {
      const id = grouped('p', a, b);
      if (id) return { value: id, keep: true };
      alone += 3;
      const res = computePatchId(repo, a, b, gitEnv());
      if (res.cause) causes.set(`${a}..${b}`, res.cause);
      else causes.delete(`${a}..${b}`);
      return res;
    }),
    // Whether merge commit a resolved no conflict: its remerge diff is empty (Git 2.36 or newer). Null, and not kept, when
    // git cannot tell (DH-2405).
    remergeClean: (a) => ask('r', a, a, () => {
      const res = single(['show', '--remerge-diff', '--no-show-signature', '--no-ext-diff', '--no-textconv', '--no-color', '--format=', a], { allowFail: true, raw: true });
      return { value: res.ok ? res.out === '' : null, keep: res.ok };
    }),
    // The id with git's context in every file, as before DH-1781; samePatch accepts a match of either id.
    contextPatchId: (a, b) => ask('q', a, b, () => {
      const id = grouped('q', a, b);
      if (id) return { value: id, keep: true };
      alone += 2;
      return computePatchId(repo, a, b, gitEnv(), true);
    }),
    // git's error text for the last patch of a..b it could not compute, kept in memory only.
    patchCause: (a, b) => causes.get(`${a}..${b}`),
  };
}

// Whether a..b and c..d are the same patch: their ids match, or their context-full ids do. Under -U0 git trims the
// common tail of a file before diffing, so a Markdown blank line can land elsewhere on each side, and no match the
// context-full comparison found may be lost (DH-636). A patch git cannot compute never matches.
function samePatch(ask, [a, b], [c, d]) {
  const x = ask.patchId(a, b);
  const y = ask.patchId(c, d);
  if (x === null || y === null) return false;
  if (x === y) return true;
  const cx = ask.contextPatchId(a, b);
  return cx !== null && cx === ask.contextPatchId(c, d);
}

// Where a task's own change begins (DH-2850). A task claimed with --on starts on the reviewed branch of a task that has
// not landed: while the merge base is a true ancestor of that start commit, everything up to it belongs to the first
// task. Otherwise, and without such a start, the merge base is the beginning. The workflow gates hold the same rule
// in .shared/test-changes.mjs.
const beforeStart = (ask, start, mergeBase) => !!start && !!mergeBase && mergeBase !== start && ask.isAncestor(mergeBase, start);
const ownBase = (ask, start, mergeBase) => (beforeStart(ask, start, mergeBase) ? start : mergeBase);

// How a task whose start commit will not land is built again from the integration branch.
const rebuildSteps = (model, id) => `the PO runs hb task scope-change ${id} --reason "<why>" --regrill, a person removes the old branch with git push ${(model.route ?? originRoute).alias} --delete hb/task/${id}, and after its groom and hb task ready ${id} it is claimed with hb task claim ${id}, or, when no person can remove the branch, close ${id} and file its text again as a new task`;

// The merges of a refresh: the commits after `from` on the first-parent line of `head`, newest first, when each is a
// two-parent merge of a commit the integration branch (as last fetched) holds. For work not yet integrated, each merge
// must also have resolved no conflict, so a resolution is reviewed before it lands (DH-2405). None when `from` is the
// head itself; null otherwise, also when git cannot answer.
function mergeLine(ask, { from, head, integrationTip, integrated = false }) {
  if (from === head) return [];
  if (!from || !head || !integrationTip || !ask.isAncestor(from, head)) return null;
  const line = ask.firstParents(from, head);
  if (!line?.length) return null;
  let next = head;
  for (const [commit, first, second, ...more] of line) {
    if (commit !== next || !second || more.length || !ask.isAncestor(second, integrationTip)) return null;
    next = first;
  }
  return next === from && (integrated || line.every(([commit]) => ask.remergeClean(commit) === true)) ? line : null;
}

// The refresh merges that keep a review covering a moved task branch head (DH-1103), when the task's patch on the newest
// merge's second parent is the reviewed one, as lane prep compares a merge. Null otherwise, also when git cannot answer.
export function refreshCover(ask, { reviewed, head, integrationTip, batchBaseline, integrated = false }) {
  const line = mergeLine(ask, { from: reviewed, head, integrationTip, integrated });
  if (!line?.length) return null;
  const merged = line[0][2];
  return samePatch(ask, [ask.mergeBase(merged, reviewed) ?? batchBaseline, reviewed], [merged, head]) ? line.map(([commit]) => commit) : null;
}

// The first claim since the last release wins; a later claim by another actor is superseded. The holder's own later
// claim renews it: made after a new task version was approved, it is the claim that counts for that version. The holder
// stays as first recorded, so the session guard names the same session. The batch baseline stays the first claim's, and
// `hb task claim` gives a renewing claim the same baseline.
// A finished release ends the claim but keeps it as `released` for implementation and review independence.
export function activeClaim(valid, legacy) {
  let claim = null;
  let superseded = [];
  let released = null;
  let lastRelease = null;
  for (const r of valid) {
    if (r.type === 'release') { released = r.finished ? claim ?? released : null; claim = null; superseded = []; lastRelease = r; }
    if (r.type !== 'claim') continue;
    if (!claim) { claim = r; released = null; }
    else if (r.actor.id !== claim.actor.id) superseded.push(r.file);
    else claim = { ...r, actor: claim.actor };
  }
  if (!claim && legacy?.claim && STAGE[legacy.legacyStage] >= STAGE.IMPLEMENTING) {
    const old = { ...legacy.claim, type: 'claim', actor: { id: legacy.claim.implementer }, file: legacy.file, order: legacy.order, at: legacy.at, taskVersion: legacy.taskVersion, legacy: true };
    if (!lastRelease || lastRelease.order < legacy.order) claim = old;
    else if (lastRelease.finished) released ??= old;
  }
  return { claim, superseded, released };
}

// Review independence follows counted evidence, including a migrated claim, regardless of today's role assignments.
export function implementersOf(valid, legacy, { claim, released } = activeClaim(valid, legacy)) {
  const held = claim ?? released;
  return new Set([held?.actor?.id, ...valid.filter((r) => r.type === 'claim').map((r) => r.actor.id),
    ...valid.filter((r) => r.type === 'run').flatMap((r) => [r.claimant, ...(r.implementers ?? [])])].filter(Boolean));
}

// The command that brings back the history a clone made with --depth lacks, from the remote the ledger is on.
const fetchHistory = (model) => `git fetch --unshallow ${(model.route ?? originRoute).alias}`;

// What a task says whose recorded landing git cannot confirm in a clone with cut-off history (DH-2740); `fetch` is the
// command that brings the history back, the derived task's historyFetch.
export const historyFetchText = (fetch) => `this clone's history is cut off, so hb cannot confirm the recorded landing; run ${fetch} and ask again`;

// The ACCEPTANCE conditions that do not depend on the verify receipt being recorded, shared with integration-check.
// Reachability: the integrated commit is on the target and contains the compared range head.
function reachReasons(ctx, target, { integration, integrated, range }) {
  const { isAncestor } = ctx.ask();
  const reasons = [];
  if (!target || !isAncestor(integrated, target)) reasons.push(`${integrated} is not reachable from ${integration}`);
  if (!isAncestor(range.head, integrated)) reasons.push(`the compared range head ${range.head} is not part of ${integrated}`);
  return reasons;
}

// The range: it names the last reviewed head, its base is an ancestor of its head, and its patch is the reviewed one,
// or a non-implementer rechecked its head and every material finding of that recheck is adjudicated.
export function rangeReasons(ctx, { reviewedHead: named, range }) {
  const ask = ctx.ask();
  const { isAncestor, patchId, mergeBase, patchCause } = ask;
  const cause = (a, b) => { const text = patchCause?.(a, b); return text ? `: ${text}` : ''; };
  const reasons = [];
  let open = [];
  if (!isAncestor(range.base, range.head)) reasons.push('the compared range base is not an ancestor of its head');
  const reviewedBase = ownBase(ask, ctx.start, mergeBase(range.base, named)) ?? ctx.batchBaseline;
  const reviewed = patchId(reviewedBase, named);
  const integrated = patchId(range.base, range.head);
  if (named !== ctx.reviewedHead) reasons.push(`verify must name the last reviewed task-branch head ${ctx.reviewedHead?.slice(0, 12)}, not ${named?.slice(0, 12)}; keep it even after an integration recheck`);
  // A patch git cannot compute is not a difference: it blocks by name, and no recheck can settle it.
  if (reviewed === null) reasons.push(`cannot compute the patch of the reviewed range ${reviewedBase?.slice(0, 12) ?? 'none'}..${named?.slice(0, 12) ?? 'none'}${cause(reviewedBase, named)}`);
  if (integrated === null) reasons.push(`cannot compute the patch of the integrated range ${range.base?.slice(0, 12) ?? 'none'}..${range.head?.slice(0, 12) ?? 'none'}${cause(range.base, range.head)}`);
  const same = samePatch(ask, [reviewedBase, named], [range.base, range.head]);
  if (reviewed !== null && integrated !== null && !same) {
    // A recheck of the integrated head counts only when its material findings are adjudicated.
    const covering = ctx.codeRechecks.filter((r) => r.head === range.head && !ctx.implementers.has(r.actor.id));
    if (!covering.length) reasons.push(`the integrated change differs from the reviewed one and has no recheck; candidate ${range.head}; run hb task record ${ctx.id} recheck --file <recheck.json> --as <reviewer>`);
    else {
      open = materialUnresolved(covering, ctx.codeAdjudications, covering, ctx.implementers);
      if (open.length) reasons.push(`unadjudicated material findings in the integration recheck: ${openText(open)}; run hb run hornbook-adjudicate --task ${ctx.id} --subject code --as <coordinator>`);
    }
  }
  return { reasons, open, samePatch: same };
}

// What hb task list and hb task sizes read of the counted records from the derived state; not enumerable, so status output
// stays as it was. ownGoalFit (DH-2843): whether the task has a counted goal-fit record of its own. delivery (DH-2886),
// worked out when asked for: the range of the last verify, the groom rounds, and the review rounds of the runs with
// recorded tokens, null without such a run.
const noteRecords = (result, valid) => Object.defineProperties(result, {
  ownGoalFit: { value: valid.some((r) => r.type === 'goal-fit') },
  delivery: { get: () => {
    const verify = valid.filter((r) => r.type === 'verify').at(-1);
    const runs = [...new Map(valid.filter((r) => r.type === 'run').map((r) => [r.run, r])).values()].filter((r) => r.tokens);
    const reviews = runs.flatMap((r) => r.tokens.nodes ?? []).filter((n) => /^review-r\d+$/.test(n.node) && n.state === 'completed').length;
    return { range: verify ? { base: verify.range.base, head: verify.range.head } : null,
      groomRounds: valid.filter((r) => r.type === 'draft' && r.actor?.kind === 'workflow-node').length, reviewRounds: runs.length ? reviews : null };
  } },
});

// The reviewed commits of other open tasks that base..head would newly bring to the integration branch at `tip`, one entry
// per task, or null when git cannot list them (DH-2836). A review counts as recorded, also after a rejection withdrew it;
// a commit this task's own review or code recheck named first is its own.
function carriedCode(model, id, { repo, base, head, tip }) {
  const res = git(repo, ['rev-list', `${base}..${head}`, ...(tip ? ['--not', tip] : [])], { allowFail: true });
  if (!res.ok) return null;
  const commits = new Set(res.out.split('\n').filter(Boolean));
  if (!commits.size) return [];
  // The first recorded naming of each of these commits: commit id to ledger order.
  const named = (task, pred) => {
    const found = (model.receipts.get(task) ?? []).filter((r) => commits.has(r.head) && pred(r));
    if (!found.length) return new Map();
    const ignored = new Set(countedReceipts(model, task).ignored.map((x) => x.receipt));
    return new Map(found.filter((r) => !ignored.has(r.file)).sort((a, b) => b.order - a.order).map((r) => [r.head, r.order]));
  };
  const own = named(id, (r) => r.type === 'review' || (r.type === 'recheck' && r.subject === 'code'));
  const carried = [];
  for (const [task, { meta }] of model.tasks) {
    // The stored status is checked first, so no receipt of a finished task is read.
    if (task === id || ended(meta.status) || model.children.has(task)) continue;
    const theirs = [...named(task, (r) => r.type === 'review')].filter(([c, order]) => !(own.get(c) < order)).map(([c]) => c);
    if (!theirs.length) continue;
    const { stage } = deriveTask(model, task, { repo });
    if (landed(stage) || ended(stage)) continue;
    carried.push({ task, stage, commits: theirs, reason: `it holds the reviewed commit${theirs.length > 1 ? 's' : ''} ${theirs.map((c) => c.slice(0, 12)).join(', ')} of ${task}, which is at ${stage} and has not landed; land ${task} first (or earlier on the same lane), or close ${task} if its work is taken over` });
  }
  return carried;
}

// Returns { stage, condition, gates, claim, released, inputs } for one task.
// `ledgerOnly` derives from receipts alone (release classification): dependencies are not checked, the task head is the
// last run's head (or the last reviewed head without runs), and VERIFY does not compare that head with the reviewed one.
// `historical` derives one past ledger snapshot without reading current branch refs: dependencies stay active within
// the snapshot, recorded receipt heads and pinned commit objects are checked when locally available, and missing local
// commit objects are surfaced in `historicalGaps`.
// `apart` leaves the task's own dependencies out of the question; only the landed rule below asks that way (DH-3111).
export function deriveTask(model, id, { repo, memo = new Map(), stack = new Set(), ledgerOnly = false, historical = false, probe = null, apart = false } = {}) {
  if (memo.has(id)) return memo.get(id);
  const task = model.tasks.get(id);
  if (!task) throw new Error(`no task ${id}`);
  if (stack.has(id)) return { stage: 'REFINING', cycle: true, gates: [] };
  stack.add(id);
  const parent = model.parents.get(id) ?? null;
  const kids = model.children.get(id);
  // A parent's stage is its earliest child's; its own dependencies and receipts do not move it.
  if (kids) {
    const children = kids.map((c) => ({ id: c, stage: deriveTask(model, c, { repo, memo, stack, ledgerOnly, historical }).stage }));
    const { valid, ignored, paused, rejection } = countedReceipts(model, id);
    // A closed child does not hold its parent back; a parent whose children are all closed is closed.
    const stage = children.every((c) => c.stage === CLOSED) ? CLOSED : children.reduce((s, c) => (STAGE[c.stage] < STAGE[s] ? c.stage : s), 'DONE');
    const result = { id, stage, condition: paused ? 'PAUSED' : task.meta.condition || null, version: task.version, gates: [], claim: null, released: null, superseded: [], ignored,
      batchBaseline: null, reviewedHead: null, inputs: {}, open: { task: [], code: [], owed: [] }, parent, children, ...(rejection && { rejection }), ...(paused && { paused: pauseOf(valid, paused) }) };
    noteRecords(result, valid);
    stack.delete(id);
    memo.set(id, result);
    return result;
  }
  const ask = () => (model.ask ??= asker(repo));
  const list = model.receipts.get(id) ?? [];
  const globals = model.receipts.get('*') ?? [];
  const { valid, legacy, ignored, paused, rejection, sentBack, closed, kept } = countedReceipts(model, id);
  const delegations = [...globals, ...valid].filter((r) => r.type === 'delegation' || r.type === 'appointment' || r.type === 'handover');
  const roles = roleProjection(delegations, withOwner(model, task));
  const V = task.version;
  const gates = [];
  const inputs = {};
  const open = { task: [], code: [], owed: [] };
  const historicalGaps = [];
  let historyFetch = null;
  const gate = (into, reasons, extra = {}) => { gates.push({ into, ok: reasons.length === 0, reasons, ...extra }); return reasons.length === 0; };
  const of = (type, pred = () => true) => valid.filter((r) => r.type === type && pred(r));
  const last = (arr) => arr[arr.length - 1];

  // The versions counted path or role changes bridge, in either direction, and the ones `ver` reaches forward. Such a
  // change keeps the content of the approved task, so evidence about a bridged version still counts for the current one.
  const edges = valid.filter((r) => continuityHolds(model, task, r));
  const classes = new Map();
  const linked = (a, b) => {
    if (!a || !b) return false;
    if (a === b) return true;
    if (!classes.has(a)) classes.set(a, pathConnected(model, task, valid, a));
    return classes.get(a).has(b);
  };
  const reaches = (ver) => {
    if (!ver) return false;
    const seen = new Set([ver]);
    const queue = [ver];
    while (queue.length) {
      const cur = queue.shift();
      for (const r of edges) if (r.from === cur && !seen.has(r.to)) { seen.add(r.to); queue.push(r.to); }
    }
    return seen.has(V);
  };
  // The task with the po, coordinator and implementer a receipt's own version saw, so a role moved later does not
  // unseat the holder who recorded the decision. A receipt naming no readable version keeps today's fields.
  const at = (r) => {
    const v = roleValuesFor(model, task, r);
    return v ? { ...task, meta: { ...task.meta, po: v.po ?? '', coordinator: v.coordinator ?? '', implementer: v.implementer ?? '' } } : task;
  };
  // Who held the role when the receipt was written, by the rule holdsRole judges it with (DH-2767).
  const heldBy = (role, r) => roleHolder(delegations, role, at(r), r.order) || 'none named';

  // A migrated stage belongs to the version the migration imported, and a fast-lane selection to the version it
  // inspected; both must keep counting across a verified path-only or role-only chain, as the READY approval and the
  // claim do.
  const legacyAt = (stage) => legacy && STAGE[legacy.legacyStage] >= STAGE[stage] && (!legacy.taskVersion || reaches(legacy.taskVersion));
  const selected = last(of('fast-lane', (r) => reaches(r.taskVersion)));
  const fastSelected = selected?.attestation === 'observable' && selectedLane(model.hb, selected).enabled;

  // READY
  const drafts = of('draft');
  // A version's drafters are those whose draft receipts wrote it or a version a path-only or role-only chain joins to
  // it, and a migration's actor for a version imported without one, so a migrated task can still be reviewed by someone
  // else.
  const draftActors = (ver) => [...drafts, ...of('migrated')].filter((d) => d.taskVersion === ver || linked(d.taskVersion, ver)).map((d) => d.actor);
  // A review by a drafter of the version it covers does not count.
  const independent = (r, ver) => draftActors(ver).length > 0 && draftActors(ver).every((a) => a.id !== r.actor.id && (a.session === 'unknown' || a.session !== r.actor.session));
  const taskAdjudications = of('adjudication', (r) => r.subject === 'task');
  // A PO's answer settles its finding like an adjudication that decides it, at any version, but it is not one: the
  // approval check below keeps reading taskAdjudications alone (DH-728); advice drops an answered finding (DH-2310).
  const taskDecisions = taskFindingDecisions(valid);
  // A counted task recheck of the current version, or of a version a path-only or role-only chain reaches it from,
  // reviews it.
  const versionRechecks = of('recheck', (r) => r.subject === 'task' && reaches(r.taskVersion)).filter((r) => independent(r, V));
  // Which task findings are open (DH-684). Every material finding a counted Grill or task recheck recorded, at any version
  // and in any run, is open until an adjudication decides it or it is settled: a later reviewer result of a workflow round
  // (a receipt with a run and a node <name>-r<n>), recorded for the current version or one a path-only chain joins to it,
  // names it in `rechecked` by its full reference and does not report its id again. A finding's references are
  // "<receipt file>#<id>" and, for a run's receipt, "run:<run>:<node>#<id>", the name the gate gives it inside its own run.
  // Nothing else settles one: not silence, a new run, the versions since, a draft back at earlier text, a hand recheck.
  // One whose reviewer's exact words are in the text is done, whatever its severity (`applied`, below).
  // Advice alone is wider (DH-2244): a counted Grill or task recheck recorded by hand, under the same order, naming and
  // version or section-hash condition, settles a should finding for the advice list and the should part of the recheck
  // list; it never settles a blocker, so READY and direct delivery keep the round-only rule.
  const findingSources = valid.filter((r) => (r.type === 'grill' || (r.type === 'recheck' && r.subject === 'task')) && independent(r, r.taskVersion));
  // A reviewer's exact words (DH-2868). A draft receipt that says its version came from another one by the words of named
  // findings is believed only when putting those words into that text again gives exactly this version.
  const checkOf = (ref) => findingSources.find((r) => ref.startsWith(`${r.file}#`));
  const findingOf = (ref) => { const r = checkOf(ref); return r?.findings?.find((f) => `${r.file}#${f.id}` === ref); };
  const wordEdges = drafts.flatMap((d) => {
    const { from, findings: refs } = d.exactWords ?? {};
    if (!Array.isArray(refs) || !refs.length || new Set(refs).size !== refs.length || from === d.taskVersion) return [];
    if (!refs.every((ref) => typeof ref === 'string' && findingOf(ref)?.replace)) return [];
    const after = valuesFor(model, task, d.taskVersion);
    const built = refs.reduce((values, ref) => values && withExactWords(values, findingOf(ref)).values, valuesFor(model, task, from));
    return built && after && canonical(built) === canonical(after) ? [{ draft: d, from, to: d.taskVersion, refs }] : [];
  });
  // Nobody's own check vouches for text they wrote. Whoever only put a reviewer's words in wrote nothing, so the author of
  // the text before them stays the one to be independent of.
  const outsider = (r, versions) => [...drafts, ...of('migrated')].filter((d) => versions.has(d.taskVersion) && !wordEdges.some((e) => e.draft === d))
    .every((d) => d.actor.id !== r.actor.id && (d.actor.session === 'unknown' || d.actor.session !== r.actor.session));
  // The versions `ver` comes from by such words and by path-only or role-only changes, itself included, and the findings
  // whose words are in it. A finding counts once on the whole way, and only when its check read one of the versions before.
  const cameFrom = (ver, used = []) => {
    const versions = new Set([ver]);
    for (const v of versions) for (const e of edges) if (e.to === v) versions.add(e.from);
    const applied = new Set();
    for (const e of wordEdges.filter((w) => versions.has(w.to) && !w.refs.some((ref) => used.includes(ref)))) {
      const before = cameFrom(e.from, [...used, ...e.refs]);
      if (!e.refs.every((ref) => before.versions.has(checkOf(ref).taskVersion) && outsider(checkOf(ref), before.versions))) continue;
      for (const v of before.versions) versions.add(v);
      for (const ref of [...before.applied, ...e.refs]) applied.add(ref);
    }
    return { versions, applied };
  };
  const { versions: origins, applied } = cameFrom(V);
  const isApplied = (r, f) => applied.has(`${r.file}#${f.id}`);
  // What is left of the checks once the findings whose words are in the text are done.
  const openSources = !applied.size ? findingSources : findingSources.map((r) => ({ ...r, findings: (r.findings ?? []).filter((f) => !isApplied(r, f)) }));
  const refsOf = (r, id) => [`${r.file}#${id}`, ...(r.run && r.node ? [`run:${r.run}:${r.node}#${id}`] : [])];
  // A round's result is bound to its node's own actor, as record-batch requires; run and node fields typed by hand are not.
  const namers = findingSources.filter((c) => c.run && /^.+-r[1-9]\d*$/.test(c.node ?? '') && c.actor?.id === `archon:${c.run}:${c.node}` && Array.isArray(c.rechecked));
  // A naming receipt of another version still settles a finding that cites a section whose hash it recorded and the
  // current text has unchanged; a finding with no section, or a receipt without that hash, needs the current version (DH-727).
  // A version that came from another by exact words alone keeps both ways of the version the words went into.
  const originHashes = [...origins].map((v) => valuesFor(model, task, v)).filter(Boolean).map(hashesOf);
  const settledBy = (list) => (r, f) => list.some((c) => c.order > r.order && refsOf(r, f.id).some((x) => c.rechecked.includes(x)) && !(c.findings ?? []).some((g) => g.id === f.id)
    && (origins.has(c.taskVersion) || (f.section !== undefined && originHashes.some((h) => h[f.section] === c.sections?.[f.section]))));
  const settled = settledBy(namers);
  const handSettled = settledBy(findingSources.filter((c) => Array.isArray(c.rechecked)));
  const isAdvice = (f) => f.severity === 'should' || unknownSeverity(f);
  const adviceSettled = (r, f) => settled(r, f) || (isAdvice(f) && handSettled(r, f));
  // An approval of the current version was given with nothing listed, so what was recorded before it is not listed again
  // while it stands; this keeps the approvals given under the earlier rule. hb task ready needs an empty list first. It
  // stands only when the PO or a delegate gave it and no adjudication came after it.
  const standing = last(of('po-decision', (r) => reaches(r.taskVersion)));
  const stands = standing?.outcome === 'approve' && holdsRole(delegations, 'po', decider(standing), at(standing), standing.order)
    && standing.order > (last(taskAdjudications)?.order ?? -1);
  const since = stands ? standing.order : -1;
  const taskOpen = materialUnresolved(openSources.filter((r) => r.order > since).map((r) => ({ ...r, findings: (r.findings ?? []).filter((f) => !settled(r, f)) })), taskDecisions);
  // A counted PO answer settles a should finding for advice too: it leaves the list and shows as answered (DH-2310).
  const answeredBy = (f) => valid.some((a) => a.type === 'answer' && a.receipt === f.receipt && a.finding === f.id);
  // Should findings of those sources, and old ones with an unknown severity, still unsettled and undecided, are advice:
  // shown, never a stop (DH-726).
  const taskAdvice = openSources.flatMap((r) => (r.findings ?? []).filter((f) => isAdvice(f) && !adviceSettled(r, f)).map((f) => ({ receipt: r.file, id: f.id, severity: f.severity, text: adviceText(f) ?? '' })))
    .filter((f) => !taskAdjudications.some((a) => a.dispositions.some((d) => d.receipt === f.receipt && d.finding === f.id)) && !answeredBy(f));
  const taskAnswered = findingSources.flatMap((r) => (r.findings ?? []).filter(isAdvice).map((f) => ({ receipt: r.file, id: f.id, text: adviceText(f) ?? '' }))).filter(answeredBy);
  // What a groom's reviewers recheck: every blocker finding no adjudication decided, settled or not, as a new draft is a
  // new version; and every should finding still unsettled and undecided and not a question, carried for recheck only, so
  // a reviewer who finds it repaired can name it and it leaves the advice list (DH-1719). It never blocks.
  const advised = openSources.map((r) => ({ ...r, findings: (r.findings ?? []).filter((f) => f.kind !== 'question' && !adviceSettled(r, f)) }));
  const toRecheck = [...materialUnresolved(openSources, taskDecisions), ...materialUnresolved(advised, taskDecisions, [], new Set(), 'should')].map(({ deferred, ...e }) => {
    const r = findingSources.find((x) => x.file === e.receipt);
    return { ...e, ref: `${e.receipt}#${e.finding}`, run: r.run ?? null, node: r.node ?? null };
  });
  // A version the PO or a recorded PO delegate drafted, with no blocker open, needs no recheck: nothing is left to
  // check (DH-727). Any other drafter's version still needs an independent one, unless only exact words changed (`covered`).
  const recheckExempt = draftActors(V).length > 0 && !taskOpen.length && [...drafts, ...of('migrated')].filter((r) => r.taskVersion === V || linked(r.taskVersion, V)).every((r) => holdsRole(delegations, 'po', r.actor, at(r), r.order));
  // The parts of the current version that differ from the newest one an independent reviewer read, by their titles in the
  // card, for the note an approval prints (DH-2685). Empty when a reviewer read this version, when only its paths or
  // roles differ, on the fast lane, and when that reviewer's snapshot is missing.
  const readValues = !fastSelected && findingSources.length && !findingSources.some((r) => origins.has(r.taskVersion)) ? versionValues(model, last(findingSources).taskVersion) : null;
  const nowValues = readValues && taskValues(task);
  const unread = !readValues || sameBut(readValues, nowValues, ['paths', ...ROLE_FIELDS]) ? []
    : Object.keys(nowValues).filter((k) => canonical(readValues[k]) !== canonical(nowValues[k])).map((k) => SECTIONS[k]?.title ?? k);
  // The words that are in the text, whether they are all that parts it from a version that needs no other check, and every
  // finding of the task with why its words cannot go in now (null when they can), for the edit and the findings list.
  const lastGrill = last(findingSources.filter((r) => r.type === 'grill'));
  const covered = applied.size > 0 && findingSources.some((r) => origins.has(r.taskVersion) && (r.type === 'recheck' || r === lastGrill));
  const decided = new Map(taskDecisions.flatMap((a) => a.dispositions.map((d) => [`${d.receipt}#${d.finding}`, d.disposition])));
  const exactWords = { applied, covered, findings: valid.filter(taskSource).flatMap((r) => (r.findings ?? []).map((f) => {
    const disposition = decided.get(`${r.file}#${f.id}`) ?? 'accepted';
    const why = !f.replace ? 'it gives none' : isApplied(r, f) ? 'they are in the text already'
      : !findingSources.includes(r) || !outsider(r, origins) ? 'its check was made by a drafter of the text'
        : !origins.has(r.taskVersion) ? 'its check read another text than the current one'
          : disposition !== 'accepted' ? `the finding was ${disposition}` : adviceSettled(r, f) ? 'a later check settled the finding' : null;
    return { receipt: r.file, finding: f, why };
  })) };
  let ok;
  if (legacyAt('READY') && !taskOpen.length) ok = gate('READY', [], { legacy: true });
  else {
    const reasons = [];
    for (const k of fastSelected ? ['description', 'scope', 'acceptance'] : NORMATIVE_SECTIONS) {
      const v = task.sections[k];
      if (SECTIONS[k].list ? !v.length : !v) reasons.push(`section ${SECTIONS[k].title} is empty`);
    }
    // The owner is not asked here: the work up to acceptance goes on while the person who accepts is still to be named.
    for (const k of REQUIRED_ROLES) if (!roles[k].holder.trim()) reasons.push(`field ${k} is empty`);
    for (const k of ['baseline', 'integration', 'environment', 'permissions']) if (!task.meta[k]) reasons.push(`field ${k} is empty`);
    if (!task.meta.paths?.length) reasons.push('field paths is empty');
    const material = openQuestions(task).filter((q) => q.material);
    if (material.length) reasons.push(`${material.length} material question(s) open`);
    if (fastSelected) {
      open.task = taskOpen;
      if (taskOpen.length) reasons.push(`unadjudicated material findings: ${openText(taskOpen)}`);
      const decision = last(of('po-decision', (r) => reaches(r.taskVersion)));
      if (!decision || decision.outcome !== 'approve') reasons.push(decision ? 'the PO declined this version' : 'no PO approval for the current version');
      else {
        if (decision.order < (last(taskAdjudications)?.order ?? -1)) reasons.push('the PO approval predates the last adjudication');
        if (!holdsRole(delegations, 'po', decider(decision), at(decision), decision.order)) reasons.push(`${decider(decision).id} is not the PO (${heldBy('po', decision)}) or a delegate`);
      }
    } else {
      const grills = of('grill');
      const counted = grills.filter((g) => independent(g, g.taskVersion));
      const grill = last(counted);
      open.task = taskOpen;
      if (!grills.length) reasons.push('no grill receipt');
      else if (!grill) reasons.push(draftActors(last(grills).taskVersion).length ? 'no independent grill: grill by the drafter'
        : `no draft receipt for the grilled version${reaches(last(grills).taskVersion) ? `: whoever wrote the card records it with hb task record ${id} draft --file <a file that holds {}> --as <the writer>` : ''}`);
      else {
        if (!reaches(grill.taskVersion)) {
          if (!draftActors(V).length) reasons.push('no draft receipt for the current version');
          const rechecks = of('recheck', (r) => r.subject === 'task' && reaches(r.taskVersion));
          if (recheckExempt || covered) { /* nothing is left to check */ }
          else if (!rechecks.length) reasons.push('the current version differs from the grilled one and has no recheck');
          else if (!versionRechecks.length) reasons.push('no independent recheck: recheck by the drafter');
        }
        if (open.task.length) reasons.push(`unadjudicated material findings: ${openText(open.task)}`);
        const lastAdj = last(taskAdjudications)?.order ?? -1;
        const decision = standing;
        if (!decision || decision.outcome !== 'approve') reasons.push(decision ? 'the PO declined this version' : 'no PO approval for the current version');
        else {
          if (decision.order < lastAdj) reasons.push('the PO approval predates the last adjudication');
          if (!holdsRole(delegations, 'po', decider(decision), at(decision), decision.order)) reasons.push(`${decider(decision).id} is not the PO (${heldBy('po', decision)}) or a delegate`);
        }
      }
    }
    ok = gate('READY', reasons);
  }

  // IMPLEMENTING
  const { claim, superseded, released } = activeClaim(valid, legacy);
  // The claim a finished release ended still shows the work was implemented.
  const held = claim ?? released;
  // The task a claim made with --on started on, and the start commit (DH-2850).
  const early = held?.on ? { task: held.on, commit: held.baseline } : null;
  const claims = of('claim');
  const batchBaseline = legacy?.claim?.baseline ?? claims[0]?.baseline ?? null;
  // Every dependency not overridden must have landed (ACCEPTANCE or DONE, DH-2322); a direct delivery is held to it as well.
  // The first task of an early start counts as met while it is at VERIFY, for the claim only (DH-2850).
  const dependencyReasons = (first) => {
    const reasons = [];
    for (const dep of ledgerOnly || apart ? [] : task.meta.dependencies ?? []) {
      if (of('dependency-override', (r) => r.dependency === dep).length) continue;
      if (!model.tasks.has(dep)) { reasons.push(`dependency ${dep} does not exist`); continue; }
      if (model.parentLoops.has(id) && model.parentLoops.get(dep) === model.parentLoops.get(id)) { reasons.push(`dependency ${dep} is in a cycle`); continue; }
      const d = deriveTask(model, dep, { repo, memo, stack, historical });
      if (landed(d.stage) || (dep === first && d.stage === 'VERIFY')) continue;
      reasons.push(`dependency ${dep} is ${d.cycle ? 'in a cycle' : d.stage}${dep === first && d.stage === CLOSED
        ? `, and ${id} was started on its branch: before its review it can keep that work (the coordinator runs hb task override ${id} --dependency ${dep} --reason "<why>" and then hb task refresh ${id} --drift), otherwise build it again without ${dep} among its dependencies: ${rebuildSteps(model, id)}` : ''}`);
    }
    return reasons;
  };
  // Dependencies hold a task back only until it has landed: until it would be at ACCEPTANCE or DONE without them (DH-3111).
  // Only a verify or direct record can bring it there. The memo of its own keeps that answer out of every other reading.
  const holdingBack = (first) => {
    const reasons = dependencyReasons(first);
    return reasons.length && of('verify').length + of('direct').length
      && landed(deriveTask(model, id, { repo, stack: new Set([...stack].filter((x) => x !== id)), historical, apart: true }).stage) ? [] : reasons;
  };
  if (ok) {
    if (legacyAt('IMPLEMENTING') && held) ok = gate('IMPLEMENTING', [], { legacy: true });
    else {
      const reasons = holdingBack(early?.task);
      if (!held) reasons.push('no active claim');
      else {
        if (!held.legacy && !reaches(held.taskVersion)) reasons.push('the claim is for another version');
        if (held.branch !== `hb/task/${id}`) reasons.push(`the claim names branch ${held.branch}, not hb/task/${id}`);
        if (!held.legacy && !holdsRole(delegations, 'implementer', held.actor, at(held), held.order)) reasons.push(`${held.actor.id} does not match implementer ${heldBy('implementer', held)}`);
      }
      ok = gate('IMPLEMENTING', reasons);
    }
  }

  // REVIEW
  const branchRef = workflowRef(model, `hb/task/${id}`);
  const runHead = last(of('run'))?.head ?? null;
  const reviewedHeads = () => [...of('review'), ...of('recheck', (r) => r.subject === 'code')].sort((a, b) => a.order - b.order);
  const historicalBranchHead = () => last([
    ...of('run').filter((r) => r.head),
    ...of('review', (r) => r.base === batchBaseline && r.head),
    ...of('recheck', (r) => r.subject === 'code' && r.head && (r.branch === true || (r.coverage ?? []).some((c) => c.branch === true && c.head === r.head))),
    ...of('verify').filter((r) => r.reviewedHead).map((r) => ({ order: r.order, head: r.reviewedHead })),
  ].sort((a, b) => a.order - b.order))?.head ?? null;
  const taskHead = ledgerOnly ? runHead ?? last(reviewedHeads())?.head ?? null : historical ? historicalBranchHead() : gitSha(model, branchRef) || runHead;
  const integrationBranch = liveBranch(model.hb, task.meta.integration) || model.hb?.integration || 'main';
  const integrationTip = historical ? null : integrationSha(model, ask, integrationBranch);
  inputs.taskBranch = taskHead;
  // Integrated work: a verify or direct receipt that is not ignored, or a migrated VERIFY stage (REVIEW and refreshCover).
  const integrated = legacyAt('VERIFY') || list.some((r) => (r.type === 'verify' || r.type === 'direct')
    && !ignored.some((x) => x.receipt === r.file));
  if (ok) {
    const reasons = [];
    if (!batchBaseline) reasons.push('no batch baseline');
    else if (!taskHead) reasons.push('no task branch head');
    else if (historical && batchBaseline === taskHead) reasons.push('no commits after the batch baseline');
    else if (repo) {
      // Work never integrated (no verify or direct receipt, no migrated VERIFY stage) is not yet on the integration
      // branch: commits a branch adopted from that tip are not its own, so leave them out. A verify a later rejection
      // invalidated still means the work was integrated, and a head the integration branch holds through a merge is
      // the task's own landed work, not an adopted commit. Once integrated, or when the tip cannot be read, today's
      // count stays, so a landed task still reaches ACCEPTANCE.
      const adopted = !integrated && integrationTip && ask().isAncestor(taskHead, integrationTip)
        && (taskHead === integrationTip || (ask().firstParents(batchBaseline, integrationTip) ?? []).some(([commit]) => commit === taskHead));
      const count = ask().revCount(batchBaseline, taskHead, adopted ? integrationTip : null);
      if (count === null) {
        if (historical) historicalGaps.push('missing-branch-fact');
        // A shallow clone lacks the baseline (DH-2848). A counted landing shows there was work, and ACCEPTANCE asks for the
        // fetch; a task that is not landed asks for it here.
        else if (!ask().shallow?.()) reasons.push(`cannot compare ${batchBaseline}..${taskHead}`);
        else if (!of('verify').length) reasons.push(`cannot compare ${batchBaseline}..${taskHead}: this clone's history is cut off; run ${fetchHistory(model)} and ask again`);
      } else if (count === 0) reasons.push('no commits after the batch baseline');
    }
    ok = gate('REVIEW', reasons);
  }

  // VERIFY
  const verify = last(of('verify'));
  const implementers = implementersOf(valid, legacy, { claim, released });
  // Every independent review of the whole batch counts, so a second reviewer's findings are adjudicated too.
  const batchReviews = of('review', (r) => r.base === batchBaseline);
  const reviews = batchReviews.filter((r) => !implementers.has(r.actor.id));
  const review = last(reviews);
  const codeRechecks = of('recheck', (r) => r.subject === 'code');
  // Only reviews of commits on the task branch cover it; a recheck of an integrated commit serves ACCEPTANCE.
  // Ledger-only, require a recorded branch head or a Git-verified recheck attestation.
  const branchHeads = new Set([...of('run'), ...of('review')].map((r) => r.head).concat(of('verify').map((v) => v.reviewedHead)));
  const attested = (r) => r.branch === true || (r.coverage ?? []).some((c) => c.branch === true && c.head === r.head);
  // Historical: Git ancestry decides as live does when both commits are local; otherwise the recorded facts, with a gap.
  const onBranch = (h, recorded = branchHeads.has(h)) => {
    if (ledgerOnly) return branchHeads.has(h);
    if (!historical || !repo || !taskHead || h === taskHead) return !repo || !taskHead || h === taskHead || ask().isAncestor(h, taskHead);
    if (ask().hasCommit(h) && ask().hasCommit(taskHead)) return ask().isAncestor(h, taskHead);
    historicalGaps.push('missing-branch-fact');
    return recorded;
  };
  const branchRechecks = codeRechecks.filter((r) => (historical ? onBranch(r.head, r.branch !== false && (branchHeads.has(r.head) || attested(r)))
    : onBranch(r.head) || (ledgerOnly && attested(r))));
  const reviewedHead = last([...reviews, ...branchRechecks].sort((a, b) => a.order - b.order))?.head ?? null;
  const codeAdjudications = of('adjudication', (r) => r.subject === 'code');
  const independentRechecks = codeRechecks.filter((r) => !implementers.has(r.actor.id));
  const branchSources = [...reviews, ...branchRechecks.filter((r) => !implementers.has(r.actor.id))];
  const branchEvidence = branchSources.filter((r) => onBranch(r.head) || ((ledgerOnly || historical) && branchRechecks.includes(r))).sort((a, b) => a.order - b.order);
  // A branch-raised accepted finding may be repaired after its task was integrated: an independent recheck on the task's
  // integration branch that records the finding resolved closes it at VERIFY (DH-771). Only resolved results count here,
  // so an unresolved integration recheck still reopens the finding at ACCEPTANCE, never at VERIFY.
  // Clean merges of the integration branch after the reviewed head keep its review (DH-1103); readers outside this
  // derivation test inputs.refreshMerges?.[0] === inputs.taskBranch.
  const refreshMerges = !ledgerOnly && !historical && repo && taskHead && reviewedHead && reviewedHead !== taskHead
    ? refreshCover(ask(), { reviewed: reviewedHead, head: taskHead, integrationTip, batchBaseline, integrated }) : null;
  if (refreshMerges) inputs.refreshMerges = refreshMerges;
  const headReviewed = reviewedHead === taskHead || !!refreshMerges;
  // Without Git, the last verify's recorded ancestry attestation stands in for membership of the integration branch.
  const onIntegration = (h) => (ledgerOnly ? !!(verify && verify.repairedIntegrationHeads?.includes(h))
    : historical ? !!(verify && (h === verify.integrated || h === verify.range.head || verify.repairedIntegrationHeads?.includes(h) || (repo && ask().isAncestor(h, verify.integrated))))
      : !!repo && !!integrationTip && ask().isAncestor(h, integrationTip));
  const integrationRepairEvidence = independentRechecks.filter((r) => !branchRechecks.includes(r) && onIntegration(r.head))
    .map((r) => ({ ...r, coverage: (r.coverage ?? []).filter((c) => c.result === 'resolved') })).filter((r) => r.coverage.length);
  // An independent code recheck that neither the task branch nor origin's integration branch holds is a lane candidate
  // left by `hb lane drop`: no later head descends from it, so only a descendant of its reviewed head repairs its findings
  // and record evidence at its own head never does (DH-883, DH-884).
  const laneRechecks = new Set(independentRechecks.filter((r) => !branchRechecks.includes(r) && !onIntegration(r.head)));
  const same = { held: valid, lane: laneRechecks };
  // A finding kept over a change of hands counts while the task branch holds its reviewed commit, or a cut-off history cannot
  // tell. Receipts alone never can, so it takes no part in whether a release ended finished work: the branch may have been
  // rewritten since the claim. Once confirmed before the release it asks nothing of the verify.
  const keptHere = ledgerOnly ? [] : kept.filter((e) => onBranch(e.source.head, true) || ask().shallow?.());
  const keptOwed = (evidence) => keptRepairs(keptStanding(keptHere.filter((e) => e.gate), valid, evidence, implementers)).filter((r) => !r.repair || valid.some((x) => x.file === r.repair.receipt));
  const allRepairs = [...keptOwed([...reviews, ...independentRechecks]), ...codeRepairs([...reviews, ...independentRechecks], codeAdjudications, [...reviews, ...independentRechecks].sort((a, b) => a.order - b.order), implementers, same)];
  const branchRepairs = [...keptOwed([...branchSources, ...integrationRepairEvidence]), ...codeRepairs(branchSources, codeAdjudications, [...branchSources, ...integrationRepairEvidence].sort((a, b) => a.order - b.order), implementers, same)];
  const repairs = allRepairs;
  // A lane candidate with an accepted finding still owed repair evidence keeps that finding applicable to every
  // integration check until the evidence exists (DH-883). Only its owed findings: its unadjudicated ones still do not
  // block once a verify exists.
  const owedOffIntegration = [...laneRechecks].filter((r) => allRepairs.some((x) => x.receipt === r.file && !x.repair));
  // Offer every finding still owed by either gate; off-branch coverage may resolve allRepairs but not branchRepairs.
  const owed = [...allRepairs, ...branchRepairs].filter((r) => !r.repair);
  open.owed = [...new Map(owed.map(({ repair, ...e }) => [`${e.receipt}#${e.finding}`, { ...e, accepted: true, ...(keptHere.some((k) => k.source.file === e.receipt) && { kept: true }) }])).values()];
  if (review) open.code = materialUnresolved(branchSources, codeAdjudications, branchEvidence, implementers);
  // DH-3149: a delivered merge that still fails a check owes a build, also when the earlier review covers the merge: while the
  // task branch stands at that commit or only clean merges of the integration branch follow it, as a refresh makes them, and
  // until a build has settled it or its work has landed since. Only a branch that can be read shows where it stands, so the
  // readings from receipts alone leave it out.
  // DH-3161: only a delivered build that contains the merge settles it, when it passed or when nothing but its own review
  // findings stopped it, because its checks had passed by then. The newest build that passed or that findings or a check
  // stopped decides. The commits of one that a check stopped take the merge's place.
  // A build whose delivery was refused has no head in its receipt: the commit it started from shows whether it is a build of
  // the merge, and whether its delivery can still be a fast-forward of the task branch. It settles nothing.
  const branchHead = ledgerOnly || historical ? null : gitSha(model, branchRef);
  const containsCommit = (head, commit) => head === commit || (!!head && ask().isAncestor(commit, head));
  const passedRun = (r) => ['pass', 'passed'].includes(r.verdict);
  const undeliveredRun = (r) => r.delivery?.outcome === 'refused';
  const recordedAfter = (merge) => list.filter((r) => r.order > merge.order && !ignored.some((x) => x.receipt === r.file));
  const buildsOf = (merge) => recordedAfter(merge).filter((r) => r.type === 'run'
    && containsCommit(undeliveredRun(r) ? r.checkout_baseline : r.head, merge.head));
  const follows = (from, head) => !!mergeLine(ask(), { from, head, integrationTip });
  const standsAt = (merge) => {
    const heads = [merge.head];
    for (const r of buildsOf(merge)) if (r.stopCause === 'checks' && !undeliveredRun(r) && (!r.checkout_baseline || heads.some((h) => follows(h, r.checkout_baseline)))) heads.push(r.head);
    return heads.some((h) => follows(h, branchHead));
  };
  const failedMerge = review && branchHead && !verify && !of('direct').length ? last(of('repair-owed', standsAt)) : null;
  const deciding = failedMerge && buildsOf(failedMerge).findLast((r) => !undeliveredRun(r) && (passedRun(r) || ['findings', 'checks'].includes(r.stopCause)));
  const settledSince = failedMerge && (recordedAfter(failedMerge).some((r) => r.type === 'verify' || r.type === 'direct')
    || (!!deciding && deciding.stopCause !== 'checks'));
  const laterBuild = failedMerge && !settledSince ? buildsOf(failedMerge).at(-1) : null;
  const undelivered = !!laterBuild && passedRun(laterBuild) && undeliveredRun(laterBuild);
  const repairOwed = failedMerge && !settledSince
    ? { run: failedMerge.run, head: failedMerge.head, check: failedMerge.check ?? null, tests: failedMerge.tests ?? [], receipt: failedMerge.file, at: failedMerge.at,
      // A refused delivery can be tried again while the task branch can still move forward to that build's commits.
      ...(laterBuild && { build: { run: laterBuild.run, verdict: laterBuild.verdict, ...(undelivered && { undelivered, retry: containsCommit(laterBuild.checkout_baseline, branchHead) }) } }) } : null;
  if (ok) {
    const reasons = [];
    if (!review) reasons.push(batchReviews.length ? `${batchReviews.map((r) => r.file).join(', ')}: review by an implementer` : `no review covering the batch from ${batchBaseline}`);
    else {
      for (const r of branchRechecks) if (implementers.has(r.actor.id)) reasons.push(`${r.file}: recheck by an implementer`);
      if (open.code.length) reasons.push(`unadjudicated material findings: ${openText(open.code)}`);
      if (ledgerOnly) {
        const unknown = independentRechecks.filter((r) => r.branch !== false && !branchRechecks.includes(r));
        const unresolved = materialUnresolved(unknown, codeAdjudications, [], implementers);
        open.code.push(...unresolved);
        const outstanding = allRepairs.filter((r) => !r.repair && unknown.some((s) => s.file === r.receipt));
        if (unresolved.length || outstanding.length) reasons.push(`unassigned recheck findings need adjudication or repair: ${openText([...unresolved, ...outstanding])}`);
      }
      const outstanding = branchRepairs.filter((r) => !r.repair);
      if (outstanding.length) reasons.push(`${OWED_REPAIR}: ${openText(outstanding)}${REPAIR_ROUTE(id)}`);
      // The build changes the head, so its own review covers it.
      if (repairOwed) reasons.push(failedMergeReason(id, repairOwed, claim?.actor.id));
      else if (!ledgerOnly && taskHead && !headReviewed) reasons.push(headUncovered(taskHead));
    }
    ok = gate('VERIFY', reasons);
  }

  // ACCEPTANCE
  const ctx = { ask, batchBaseline, start: early?.commit, reviewedHead, codeRechecks, implementers, codeAdjudications, id };
  if (ok) {
    const reasons = [];
    // Before the verify receipt, every independent recheck off the task branch is a candidate recheck (range-differs)
    // whose material findings integrate refuses until adjudicated; they are open here, or nothing could weigh them.
    const integrationHead = !historical && verify && integrationSha(model, ask, verify.integration);
    const relevantIntegration = (r) => !verify || (r.head === verify.range.head || r.head === verify.integrated || (ledgerOnly && r.order > of('verify')[0].order) || (!ledgerOnly && repo && (ask().isAncestor(r.head, verify.integrated) || (integrationHead && ask().isAncestor(verify.integrated, r.head) && ask().isAncestor(r.head, integrationHead)))) || (r.coverage ?? []).some((c) => c.head === verify.integrated || c.head === verify.range.head));
    const integrationSources = independentRechecks.filter((r) => !branchRechecks.includes(r) && relevantIntegration(r));
    const integrationRepairs = repairs.filter((r) => [...integrationSources, ...owedOffIntegration].some((s) => s.file === r.receipt || (s.coverage ?? []).some((c) => c.receipt === r.receipt && c.finding === r.finding)) || (r.repair && (r.repair.head === verify?.integrated || r.repair.head === verify?.range.head)));
    const applicable = verify ? [...branchSources, ...integrationSources].sort((a, b) => a.order - b.order) : integrationSources;
    const evidence = [...branchEvidence, ...integrationSources.filter((r) => !ledgerOnly || !verify || r.head === verify.range.head || r.head === verify.integrated || verify.repairedIntegrationHeads?.includes(r.head))].sort((a, b) => a.order - b.order);
    const unresolved = materialUnresolved(applicable, codeAdjudications, evidence, implementers);
    if (unresolved.length) reasons.push(`unadjudicated material findings in integration rechecks: ${openText(unresolved)}`);
    const knownOpen = new Set(open.code.map((e) => `${e.receipt}#${e.finding}`));
    open.code.push(...unresolved.filter((e) => !knownOpen.has(`${e.receipt}#${e.finding}`)));
    const outstanding = integrationRepairs.filter((r) => !r.repair);
    if (outstanding.length) reasons.push(`accepted integration findings need independent repair evidence: ${openText(outstanding)}${NOT_CODE_ROUTE(id)}`);
    if (!verify) reasons.push('no verify receipt');
    else {
      for (const r of [...branchRepairs, ...integrationRepairs].filter((x) => x.repair)) if (verify.order <= r.repair.order) reasons.push(`verify must follow repair evidence ${r.repair.receipt}`);
      // A branch finding repaired on the integration branch is covered by a verify whose integrated head contains the
      // repaired head; a task-branch repair keeps needing the verify's reviewed head or a descendant of it (DH-771).
      for (const r of branchRepairs.filter((x) => x.repair)) {
        const head = r.repair.head;
        const covered = r.repair.branch
          ? verify.reviewedHead === head || ((ledgerOnly || historical) && verify.repairedTaskHeads?.includes(head)) || (repo && ask().isAncestor(head, verify.reviewedHead))
          : verify.range.head === head || verify.integrated === head || ((ledgerOnly || historical) && verify.repairedIntegrationHeads?.includes(head)) || (repo && ask().isAncestor(head, verify.integrated));
        if (!covered) reasons.push(`verify must cover repaired head ${head}`);
      }
      for (const r of integrationRepairs.filter((x) => x.repair)) if (verify.range.head !== r.repair.head && verify.integrated !== r.repair.head && !((ledgerOnly || historical) && verify.repairedIntegrationHeads?.includes(r.repair.head)) && (!repo || !ask().isAncestor(r.repair.head, verify.integrated))) reasons.push(`verify must cover repaired integration head ${r.repair.head}`);
      if (verify.reviewedHead !== reviewedHead) reasons.push(`verify must name the last reviewed task-branch head ${reviewedHead?.slice(0, 12)}`);
    }
    if (verify && repo) {
      ask().expect?.(() => [...model.receipts.values()].flatMap((list) => list.findLast((r) => r.type === 'verify' && r.range) ?? []));
      if (historical) {
        if (verify.range.head !== verify.integrated) {
          if (ask().hasCommit(verify.range.head) && ask().hasCommit(verify.integrated)) {
            if (!ask().isAncestor(verify.range.head, verify.integrated)) reasons.push(`the compared range head ${verify.range.head} is not part of ${verify.integrated}`);
          } else historicalGaps.push('missing-branch-fact');
        }
        if (ask().hasCommit(verify.range.base) && ask().hasCommit(verify.range.head) && ask().hasCommit(verify.reviewedHead)) {
          const range = rangeReasons(ctx, verify);
          reasons.push(...range.reasons);
          const known = new Set(open.code.map((e) => `${e.receipt}#${e.finding}`));
          open.code.push(...range.open.filter((e) => !known.has(`${e.receipt}#${e.finding}`)));
        } else historicalGaps.push('missing-branch-fact');
      } else {
        const target = integrationSha(model, ask, verify.integration);
        inputs.integration = target;
        const range = rangeReasons(ctx, verify);
        const landing = [...reachReasons(ctx, target, verify), ...range.reasons];
        // Asked only when a reason stands. In a shallow clone none of them can be told from the missing history, so the
        // fetch takes their place; a record that is really wrong shows its reason after it.
        if (landing.length && ask().shallow?.()) {
          historyFetch = fetchHistory(model);
          reasons.push(historyFetchText(historyFetch));
        } else {
          reasons.push(...landing);
          const known = new Set(open.code.map((e) => `${e.receipt}#${e.finding}`));
          open.code.push(...range.open.filter((e) => !known.has(`${e.receipt}#${e.finding}`)));
        }
      }
    }
    ok = gate('ACCEPTANCE', reasons);
  }
  // A read-only question for an integration that has not happened yet: would a verify receipt for this range pass?
  let probeResult;
  if (probe) {
    // A gate is evaluated only after every earlier gate passed, so an ok VERIFY gate means the task passed VERIFY.
    if (!gates.find((g) => g.into === 'VERIFY')?.ok || !repo) probeResult = { ok: false, problems: [`${id} has not passed VERIFY`], samePatch: null };
    else {
      const range = rangeReasons(ctx, { reviewedHead, range: probe });
      const sources = independentRechecks.filter((r) => !branchRechecks.includes(r) &&
        (r.head === probe.head || ask().isAncestor(r.head, probe.head) || (r.coverage ?? []).some((c) => c.head === probe.head)));
      const applicable = [...branchSources, ...sources].sort((a, b) => a.order - b.order);
      const evidence = [...branchEvidence, ...sources].sort((a, b) => a.order - b.order);
      const unresolved = materialUnresolved(applicable, codeAdjudications, evidence, implementers);
      if (unresolved.length) range.reasons.push(`unadjudicated material findings in integration rechecks: ${openText(unresolved)}; run hb run hornbook-adjudicate --task ${id} --subject code --as <coordinator>`);
      const relevant = repairs.filter((r) => [...sources, ...owedOffIntegration].some((s) => s.file === r.receipt || (s.coverage ?? []).some((c) => c.receipt === r.receipt && c.finding === r.finding)) || r.repair?.head === probe.head);
      const outstanding = relevant.filter((r) => !r.repair);
      if (outstanding.length) range.reasons.push(`accepted integration findings need independent repair evidence: ${openText(outstanding)}${NOT_CODE_ROUTE(id)}`);
      for (const r of relevant.filter((x) => x.repair)) if (r.repair.head !== probe.head && !ask().isAncestor(r.repair.head, probe.head)) range.reasons.push(`verify must cover repaired integration head ${r.repair.head}`);
      const carried = carriedCode(model, id, { repo, ...probe, tip: integrationTip });
      // The first task of an early start is gone and its landing does not hold the start commit: another patch would land
      // than the reviewed one. An unchanged patch, as after a squash landing, passes (DH-2850).
      if (carried && !range.samePatch && beforeStart(ask(), early?.commit, ask().mergeBase(probe.base, reviewedHead))) {
        const { stage } = deriveTask(model, early.task, { repo, memo, stack });
        if (landed(stage) || ended(stage)) carried.push({ task: early.task, stage, commits: [early.commit], reason: `it was started on commit ${early.commit.slice(0, 12)} of ${early.task}, which ${landed(stage) ? 'landed without that commit' : 'is closed'}, and its patch is not the reviewed one; to go on, ${rebuildSteps(model, id)}` });
      }
      range.reasons.push(...(carried?.map((c) => c.reason) ?? [`cannot list the commits of ${probe.base.slice(0, 12)}..${probe.head.slice(0, 12)}, so another open task's reviewed code in them is not ruled out`]));
      probeResult = { ok: !range.reasons.length, problems: range.reasons, samePatch: range.samePatch, carried: carried ?? [] };
    }
  }

  // DONE
  if (ok) {
    if (legacyAt('DONE')) ok = gate('DONE', [], { legacy: true });
    else {
      const reasons = [];
      const decision = last(of('owner-decision', (r) => r.outcome === 'accept'));
      // The decision's own owner when its receipt names one; otherwise the owner in force now.
      const judge = withOwner(model, task, decision);
      if (!roleHolder(delegations, 'owner', judge, decision?.order)) reasons.push(noOwner(model));
      // An unmet dependency informs whoever accepts; it does not hold the acceptance back.
      if (!decision) reasons.push('no owner acceptance', ...dependencyReasons());
      else {
        if (decision.order <= verify?.order) reasons.push('the acceptance must follow its verify receipt');
        if (decision.verify !== verify?.file) reasons.push('the acceptance does not bind the current verify receipt');
        if (!holdsRole(delegations, 'owner', decider(decision), judge, decision.order)) reasons.push(`${decider(decision).id} is not the owner (${roleHolder(delegations, 'owner', judge, decision.order) || 'none named'}) or a delegate`);
      }
      ok = gate('DONE', reasons);
    }
  }
  // Legacy DONE skips the code gates it predates.
  if (legacyAt('DONE') && !gates.every((g) => g.ok)) {
    gates.length = 0;
    for (const s of STATUSES.slice(2)) gates.push({ into: s, ok: true, reasons: [], legacy: true });
  }
  // A task delivered outside the workflows (hb task direct) skips the groom, the separate READY approval, the claim and
  // the run on its direct record, marked direct, while it still has a Description, settled material findings,
  // repair evidence for every accepted one, its counted approving review and its head on the integration branch; otherwise
  // its READY gate names what is missing, and its unmet dependencies too. A later verify takes its place.
  const direct = last(of('direct', (r) => reaches(r.taskVersion)));
  const directOn = !!direct && !(verify && verify.order > direct.order);
  // A sibling record's head lives only in the sibling checkout, so neither its branch nor its reach is read here (DH-1817).
  const directTarget = !historical && directOn && repo && !direct.repository ? integrationSha(model, ask, direct.integration) : null;
  const directReach = () => {
    if (!directOn || !repo || direct.repository) return [];
    if (!historical) return reachReasons({ ask }, directTarget, direct);
    if (direct.range.head === direct.integrated) return [];
    if (ask().hasCommit(direct.range.head) && ask().hasCommit(direct.integrated)) {
      return ask().isAncestor(direct.range.head, direct.integrated) ? [] : [`the compared range head ${direct.range.head} is not part of ${direct.integrated}`];
    }
    historicalGaps.push('missing-branch-fact');
    return [];
  };
  const directMissing = !directOn ? [] : [...directGaps(task, valid, new Set([...direct.implementers, ...implementers]), direct.range, settled, keptHere), ...holdingBack(),
    ...(valid.some((r) => r.file === direct.review.receipt && approves(r)) ? [] : [`the review ${direct.review.receipt} no longer counts`]),
    ...directReach()];
  // Without the code the card names the stage: the gates up to it were passed where the code is.
  const carded = model.recorded && task.meta.status in STAGE ? task.meta.status : null;
  const directed = directOn && (!directMissing.length || STAGE[carded] >= STAGE.VERIFY);
  // The record counted the review of its own range as repair evidence for every accepted finding.
  if (directed) open.owed = [];
  if (directOn) gates.length = 0;
  if (directOn && !directed) gates.push({ into: 'READY', ok: false, reasons: directMissing.map((m) => `direct record ${direct.file}: ${m}`), direct: true });
  if (directed) {
    for (const s of ['READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE']) gates.push({ into: s, ok: true, reasons: [], direct: true });
    const decision = last(of('owner-decision', (r) => r.outcome === 'accept'));
    const judge = withOwner(model, task, decision);
    const reasons = [...(roleHolder(delegations, 'owner', judge, decision?.order) ? [] : [noOwner(model)]), ...(!decision ? ['no owner acceptance', ...dependencyReasons()] : [
      ...(decision.order <= direct.order ? ['the acceptance must follow its direct record'] : []),
      ...(decision.verify !== direct.file ? ['the acceptance does not bind the current direct record'] : []),
      ...(!holdsRole(delegations, 'owner', decider(decision), judge, decision.order) ? [`${decider(decision).id} is not the owner (${roleHolder(delegations, 'owner', judge, decision.order) || 'none named'}) or a delegate`] : []),
      // Who recorded the delivery accepts it only as the owner or the owner's ledger-wide delegate.
      ...(decider(decision).id === direct.actor.id && decider(decision).id !== roleHolder(delegations, 'owner', judge, decision.order) && !ownerWide(delegations, decider(decision), judge, decision.order) ? [`${decider(decision).id} recorded the direct delivery and may not also accept it`] : []),
    ])];
    gates.push({ into: 'DONE', ok: !reasons.length, reasons, direct: true });
  }

  if (carded) for (const g of gates) if (STAGE[g.into] <= STAGE[carded]) Object.assign(g, { ok: true, reasons: [] });
  const passed = gates.filter((g, i) => gates.slice(0, i + 1).every((x) => x.ok));
  // Changing role holders, or holding the groom or checking its reason, is administrative and does not start refinement of an idea; nor does
  // the draft receipt that filing a complete card writes (`filed`), or hb pump would groom it before its goal fit.
  const firstWork = list.find((r) => !['migrated', 'handover', 'role-change', 'groom-hold', 'still-waits'].includes(r.type) && !(r.type === 'draft' && r.filed === true));
  const imported = !!legacy && legacy.legacyStage !== 'IDEA';
  const worked = !!firstWork || imported;
  const stage = carded ?? (passed.length ? passed[passed.length - 1].into : worked || (!legacy && task.meta.status !== 'IDEA') ? 'REFINING' : 'IDEA');
  // The fast lane's facts need the task's whole diff and few readers show them, so the first read of the field works them
  // out (DH-3124).
  const laneSettings = selectedLane(model.hb, selected);
  const fastLaneFacts = () => {
    if (historical || selected?.attestation !== 'observable' || !laneSettings.enabled) return null;
    // The task's own patch, as lane prep compares it: from the merge base of the reviewed head with the integration branch,
    // so a refresh merge adds none of main's files (DH-1106). An eligible attestation's base stays while both still hold
    // it, so the digest survives the integration push; before that push no common ancestor is newer than the merge base.
    const held = (b) => !!b && !!integrationTip && ask().isAncestor(b, reviewedHead) && ask().isAncestor(b, integrationTip);
    const kept = repo && reviewedHead ? last(of('fast-lane-diff', (r) => r.taskVersion === V && r.selection === selected.file && r.head === reviewedHead && r.attestation === 'eligible' && held(r.base))) : null;
    const base = kept?.base ?? (repo && reviewedHead && integrationTip ? ownBase(ask(), early?.commit, ask().mergeBase(reviewedHead, integrationTip)) : null) ?? batchBaseline;
    const diff = repo ? fastLaneDiff(repo, base, reviewedHead, laneSettings, undefined, ask().diffFacts) : { reason: 'diff unavailable' };
    // A support-cap overage counts as attested only with the attesting reason (DH-1534).
    const attestation = last(of('fast-lane-diff', (r) => r.taskVersion === V && r.selection === selected.file && r.base === base && r.head === reviewedHead && r.digest === diff.digest && r.attestation === 'eligible' && (!diff.supportOver || (typeof r.reason === 'string' && !!r.reason.trim()))));
    // The limits in force travel with the lane, so a build can name them to its builder before it starts (DH-2003).
    const { maxFiles, maxLines, maxSupportFiles, maxSupportLines } = laneSettings;
    return { selected: true, limits: { maxFiles, maxLines, maxSupportFiles, maxSupportLines }, eligible: !!attestation && !diff.reason && headReviewed, reason: diff.reason ?? (!attestation ? diff.supportOver ?? 'diff attestation missing or stale' : !headReviewed ? 'revision changed after review' : null), base, ...(!diff.reason && { digest: diff.digest }), ...(!diff.reason && !attestation && diff.supportOver && { attestable: true }),
      // The command that attests it, named only where it would not refuse: a reviewed open task at VERIFY with an attestable diff (DH-1717).
      ...(stage === 'VERIFY' && !closed && headReviewed && !diff.reason && !attestation && { next: `hb task fast-lane-diff ${id}` }) };
  };
  // A claim's paths follow the counted path changes recorded after it; a role change moves no paths but still joins the
  // versions the walk crosses, so a path change after a role-only save is found. Every reader of the claim (who,
  // path-ownership, a later claim's overlap check, the shared-path notes) therefore sees the claim's current snapshot.
  const claimPaths = (c) => {
    let version = c.taskVersion;
    let paths = c.paths ?? [];
    if (!version) return paths;
    const seen = new Set([version]);
    for (;;) {
      const edge = [...valid].reverse().find((r) => continuityHolds(model, task, r) && r.order > c.order && r.from === version && !seen.has(r.to));
      if (!edge) return paths;
      version = edge.to;
      if (edge.type === 'path-change') paths = edge.paths;
      seen.add(version);
    }
  };
  // A closed task is at CLOSED, keeps the stage it had for its reopening, and has no open gate while it is closed.
  const closure = closed && { kind: closed.kind, reason: closed.reason, ...(closed.duplicateOf && { duplicateOf: closed.duplicateOf }), from: stage, by: closed.actor.id, at: closed.at, receipt: closed.file };
  if (closed) for (const g of gates) Object.assign(g, { ok: false, reasons: [`${id} is closed (${closed.kind}); its PO reopens it with hb task reopen ${id} --channel "<words>" --as <po>`] });
  // The time of the latest counting scope-change when it asked for a regrill; a later one without --regrill ends the request.
  const scopeChange = valid.findLast((r) => r.type === 'scope-change');
  const regrill = scopeChange?.regrill ? scopeChange.at : null;
  // The time of the PO decision that declines the current version (the READY gate's "the PO declined this version"), so the pump grooms it again (DH-1826).
  const declined = !closed && stage === 'REFINING' && standing && standing.outcome !== 'approve' ? standing.at : null;
  // The groom hold (DH-1627): the latest counted one, unless it clears, shown while the task is REFINING; not version-bound.
  const hold = valid.findLast((r) => r.type === 'groom-hold');
  const groomHold = !closed && ['IDEA', 'REFINING'].includes(stage) && hold && !hold.cleared ? { reason: hold.reason, by: hold.actor.id, at: hold.at } : null;
  // The start hold (DH-2146): the latest counted one, unless it clears or its until task is DONE or CLOSED, shown while the
  // task is REFINING or READY. The until task is read with a memo of its own and this call's stack, so holds that name
  // each other end in the stack's cycle answer and never leave a stage worked out mid-cycle in the shared memo.
  const startReceipt = valid.findLast((r) => r.type === 'start-hold');
  const untilDone = (u) => model.tasks.has(u) && ['DONE', CLOSED].includes(deriveTask(model, u, { repo, memo: new Map(), stack: new Set(stack), historical }).stage);
  const startHold = !closed && ['REFINING', 'READY'].includes(stage) && startReceipt && !startReceipt.cleared && !(startReceipt.until && untilDone(startReceipt.until))
    ? { reason: startReceipt.reason, until: startReceipt.until ?? null, by: startReceipt.actor.id, at: startReceipt.at } : null;
  // The coordinator's yes to landing (DH-2970): it counts for the reviewed commit it names and for no later one, until it is
  // taken back (DH-3133): the newest record for that commit decides.
  const yes = !closed && stage === 'VERIFY' ? valid.findLast((r) => r.type === 'land-yes' && r.head === reviewedHead) : null;
  const landYes = yes && !yes.takenBack && { commit: yes.head, by: yes.actor.id, at: yes.at };
  const landYesTakenBack = yes?.takenBack && { commit: yes.head, by: yes.actor.id, at: yes.at, reason: yes.reason };
  // The time of the newest counted grill or task recheck at the current version, or at one it came from by exact words: the pump's advice wait starts there.
  const groomedAt = last(valid.filter((r) => (r.type === 'grill' || (r.type === 'recheck' && r.subject === 'task')) && independent(r, r.taskVersion) && origins.has(r.taskVersion)))?.at ?? null;
  // The early start for its readers: ownRange says that the task's own change begins at the start commit now.
  const startedOn = early && { ...early, ownRange: !!repo && !!taskHead && !!integrationTip && beforeStart(ask(), early.commit, ask().mergeBase(taskHead, integrationTip)) };
  // DH-2879: since when the task is in this stage, and the pause in force with its reason; a closed task has neither.
  // A task imported past IDEA was refined before its first receipt here, so none shows when that began.
  const inStage = closed ? null : stageSince(valid, stage, task.meta.created_date, imported ? null : firstWork);
  const pause = closed ? null : pauseOf(valid, paused);
  const result = { id, roles, stage: closed ? CLOSED : stage, ...(closure && { closed: closure }), ...(regrill && { regrill }), ...(declined && { declined }), ...(sentBack && !closed && stage === 'REFINING' && { sentBack }), ...(inStage && { stageSince: inStage }), ...(pause && { paused: pause }), ...(groomHold && { groomHold }), ...(startHold && { startHold }), ...(landYes && { landYes }), ...(landYesTakenBack && { landYesTakenBack }), ...(!closed && stage === 'VERIFY' && historyFetch && { historyFetch }), ...(groomedAt && { groomedAt }), condition: paused ? 'PAUSED' : task.meta.condition || null, version: V, gates, get fastLane() { const value = fastLaneFacts(); Object.defineProperty(result, 'fastLane', { value, writable: true }); return value; }, claim: claim && summarizeClaim(claim, claimPaths(claim)), released: released && summarizeClaim(released, claimPaths(released)), superseded, ignored, batchBaseline, reviewedHead, inputs, open, ...(repairOwed && !closed && { repairOwed }), ...(startedOn && { startedOn }), advice: taskAdvice, answered: taskAnswered, toRecheck, recheckExempt, repairs: directed ? repairs.filter((r) => r.repair) : repairs, parent, children: [], ...(rejection && { rejection }), ...(probe && { probe: probeResult }), ...(directed && { route: 'direct', direct: { receipt: direct.file, ...(direct.repository && { repository: direct.repository, integration: direct.integration }), range: direct.range, files: direct.files, implementers: direct.implementers, review: direct.review.receipt, checks: direct.checks, checksCommit: direct.checksCommit } }), ...(historical && historicalGaps.length && { historicalGaps: [...new Set(historicalGaps)] }) };
  // The direct command judges groom-settled findings by this same rule; not enumerable, so status output stays as it was.
  Object.defineProperty(result, 'settled', { value: (r, f) => settled(r, f) || isApplied(r, f) });
  // Its preflight asks for the unmet dependencies too, which the gates name only once READY is met.
  Object.defineProperty(result, 'unmetDependencies', { value: () => dependencyReasons() });
  // The approval reads this for its note, and hb pump from the status output, which names it only when there is any (DH-3012).
  Object.defineProperty(result, 'unread', { value: unread, enumerable: unread.length > 0 });
  Object.defineProperty(result, 'exactWords', { value: exactWords });
  // The accepted findings kept over a change of hands, as they stand: a review may answer them and a direct delivery owes them.
  Object.defineProperty(result, 'kept', { value: keptStanding(keptHere, valid, valid, implementers) });
  noteRecords(result, valid);
  stack.delete(id);
  memo.set(id, result);
  return result;
}

function summarizeClaim(c, paths = c.paths ?? []) {
  return { actor: c.actor, branch: c.branch, baseline: c.baseline, ...(c.on && { on: c.on }), paths, at: c.at, receipt: c.file, legacy: !!c.legacy };
}

export function lastActivity(list, actorId) {
  let at = null;
  for (const r of list) if (r.actor?.id === actorId || r.claimant === actorId) at = r.at;
  return at;
}

export function snapshotFile(task) {
  return [`versions/${task.version}.json`, `${JSON.stringify({ version: task.version, values: normativeValues(task) }, null, 2)}\n`];
}

// --- regression guard ---

// The explicit reopens a write may make for one task, in order of precedence.
const reopenReason = (id, own, versionChanged) => (own.some((a) => a.type === 'reopen' && a.counted) ? 'reopened by the PO'
  : own.some((a) => a.type === 'owner-decision' && a.outcome === 'reject' && a.counted) ? 'owner reject'
  : own.some((a) => (['adjudication', 'recheck'].includes(a.type) && a.subject === 'code') && a.counted) ? 'code review evidence'
  : own.some((a) => a.type === 'repair-owed' && a.counted) ? 'a repaired merge still fails a check'
  : own.some((a) => a.type === 'fast-lane' && a.attestation === 'full' && a.counted) ? 'return to full route'
  : own.some((a) => a.type === 'scope-change' && a.counted) ? 'scope-change'
  : own.some((a) => a.type === 'recheck' && a.subject === 'task' && a.counted) ? 'task recheck'
  : versionChanged.has(id) ? 'new task version'
  : own.some((a) => a.type === 'release' && a.counted && !a.finished) ? 'unfinished release' : null);

// Decides which stage changes a write may make. `before` and `after` map task ids to stages; tasks missing from
// either side are new or gone and not compared. `children` holds each compared task's child ids before and after.
// Returns every change with its reason (null when forward) and the refused ones.
export function stageGuard({ before, after, ids, added, versionChanged = new Set(), dependencies = new Map(), children = { before: new Map(), after: new Map() } }) {
  const changes = [];
  const kids = (id) => [...new Set([...(children.before.get(id) ?? []), ...(children.after.get(id) ?? [])])];
  const sameKids = (id) => [...(children.before.get(id) ?? [])].sort().join() === [...(children.after.get(id) ?? [])].sort().join();
  for (const id of [...ids].sort()) {
    const [from, to] = [before.get(id), after.get(id)];
    if (!from || !to || from === to) continue;
    const back = STAGE[to] < STAGE[from];
    const reason = !back ? null : reopenReason(id, added.filter((a) => a.task === id), versionChanged) ?? (sameKids(id) ? null : 'children changed');
    changes.push({ task: id, from, to, reason, back });
  }
  // Closing a reviewed task that has not landed sends a task started on its branch back to READY, where its status says
  // how to go on (DH-2850); no other dependent is past READY then.
  const closedFirst = new Set(changes.filter((c) => c.from === 'VERIFY' && c.to === CLOSED).map((c) => c.task));
  for (const c of changes) if (c.back && !c.reason && (dependencies.get(c.task) ?? []).some((d) => closedFirst.has(d))) c.reason = 'dependency closed';
  // A task that moved back because a child or a (transitive) dependency was explicitly reopened is allowed too; each
  // allowed reopen can allow another, up nested parents and along dependencies.
  for (let grew = true; grew;) {
    grew = false;
    const reopened = new Set(changes.filter((c) => c.back && c.reason).map((c) => c.task));
    const dependsOnReopened = (id, seen = new Set()) => (dependencies.get(id) ?? []).some((d) => !seen.has(d) && (seen.add(d), reopened.has(d) || dependsOnReopened(d, seen)));
    for (const c of changes) {
      if (!c.back || c.reason) continue;
      c.reason = kids(c.task).some((k) => reopened.has(k)) ? 'child reopened' : dependsOnReopened(c.task) ? 'dependency reopened' : null;
      if (c.reason) grew = true;
    }
  }
  const types = [...new Set(added.map((a) => a.type))].sort();
  return {
    changes: changes.map(({ back, ...c }) => c),
    refused: changes.filter((c) => c.back && !c.reason).map(({ task, from, to }) => ({ task, from, to, types })),
  };
}

// What stageGuard compares for one write: the tasks it touches, their ancestors before and after it and their
// dependents, until that set stops growing (every task for a "*" receipt other than a delegation),
// the receipts it adds, as counted in the model after it, and the tasks whose version it changes.
// `derive(model, id)` gives the derived task; write() passes the models' own derivation.
export function guardInput(before, after, changes, derive = (m, id) => (m.derived ? m.derived(id) : deriveTask(m, id))) {
  const added = [];
  const touched = new Set();
  let everyTask = false;
  for (const [f, c] of changes) {
    if (f.startsWith('receipts/') && c !== null) {
      const raw = JSON.parse(c);
      // A decision on a summary moves a task as its ordinary type does.
      const r = { ...raw, type: SUMMARY_TYPES.get(raw.type) ?? raw.type };
      if (r.task === '*') {
        added.push({ task: '*', type: r.type, outcome: r.outcome ?? null, file: f, counted: false, finished: false });
        // A delegation counts only for tasks whose role holder, a human, made it, and changes only those with receipts by the delegate.
        if (r.type !== 'delegation') everyTask = true;
        else if (r.actor && decider(r).kind === 'human') {
          for (const m of [before, after]) for (const t of m.tasks.values()) {
            if (t.meta[r.role] === decider(r).id && (m.receipts.get(t.id) ?? []).some((x) => x.actor?.id === r.delegate)) touched.add(t.id);
          }
        }
        continue;
      }
      touched.add(r.task);
      const counted = after.tasks.has(r.task) ? countedReceipts(after, r.task) : { valid: [], finished: new Set() };
      added.push({ task: r.task, type: r.type, outcome: r.outcome ?? null, attestation: r.attestation ?? null, subject: r.subject ?? null, file: f, counted: counted.valid.some((v) => v.file === f), finished: counted.finished.has(f) });
    }
    for (const m of [before, after]) for (const t of m.tasks.values()) if (t.file === f) touched.add(t.id);
  }
  // A parent's own dependencies do not move it.
  const dependencies = new Map([...after.tasks.values()].map((t) => [t.id, after.children.has(t.id) ? [] : t.meta.dependencies ?? []]));
  const ids = new Set(everyTask ? [...before.tasks.keys(), ...after.tasks.keys()] : touched);
  for (let grew = !everyTask; grew;) {
    grew = false;
    const add = (id) => { if (id && !ids.has(id)) { ids.add(id); grew = true; } };
    for (const id of [...ids]) { add(before.parents.get(id)); add(after.parents.get(id)); }
    for (const [id, deps] of dependencies) if (deps.some((d) => ids.has(d))) add(id);
  }
  const stages = (m) => new Map([...ids].filter((id) => m.tasks.has(id)).map((id) => [id, derive(m, id).stage]));
  const kids = (m) => new Map([...ids].map((id) => [id, m.children.get(id) ?? []]));
  const versionChanged = new Set([...ids].filter((id) => before.tasks.has(id) && after.tasks.has(id) && before.tasks.get(id).version !== after.tasks.get(id).version));
  return { before: stages(before), after: stages(after), ids, added, versionChanged, dependencies, children: { before: kids(before), after: kids(after) } };
}
