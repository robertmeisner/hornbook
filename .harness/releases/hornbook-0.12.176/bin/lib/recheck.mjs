// Recheck selection, coverage and proposals: one implementation for the task script and the workflow's gates.
// A recheck weighs a task version or a code commit with one fresh, read-only reviewer; it proposes and records nothing.
import { DIGEST, key } from './adjudicate.mjs';
import { sha256 } from './format.mjs';
import { git } from './ledger.mjs';
import { activeClaim, countedReceipts } from './state.mjs';

export { DIGEST, key };
export const MATERIAL = new Set(['blocker', 'should']);
const BOUND = ['hash', 'severity', 'text'];
const byOrder = (a, b) => a.order - b.order;
const last = (list) => list[list.length - 1] ?? null;

// The subject's source receipts: grills and task rechecks for a task, reviews and code rechecks for code.
const isSource = (r, subject) => subject === 'task'
  ? r.type === 'grill' || (r.type === 'recheck' && r.subject === 'task')
  : r.type === 'review' || (r.type === 'recheck' && r.subject === 'code');

// The receipt files a proposal copies, once each, so confirmation can refuse a changed selection.
export function sources(proposal) {
  const files = new Map();
  for (const s of proposal.selected ?? []) if (!files.has(s.receipt)) files.set(s.receipt, { receipt: s.receipt, hash: s.hash });
  return [...files.values()].sort((a, b) => (a.receipt < b.receipt ? -1 : a.receipt > b.receipt ? 1 : 0));
}

// The material findings the reviewer has to answer: the latest disposition of each is accepted, and no later recheck
// has consumed it. A task recheck consumes every finding accepted before it; a code recheck consumes only the findings
// it holds a coverage entry for, resolved or not, so one that records none leaves the finding listed (DH-884).
// The same finding id in two receipts is two findings.
export function selection(valid, subject) {
  const sources = valid.filter((r) => isSource(r, subject));
  const adjudications = valid.filter((r) => r.type === 'adjudication' && r.subject === subject);
  const rechecks = [...valid.filter((r) => r.type === 'recheck' && r.subject === subject)].sort(byOrder);
  const latestRecheck = last(rechecks)?.order ?? null;
  const consumed = (k, d) => (subject === 'task'
    ? latestRecheck !== null && d.order <= latestRecheck
    : rechecks.some((x) => x.order > d.order && (x.coverage ?? []).some((c) => `${c.receipt}#${c.finding}` === k)));
  const dispositions = new Map();
  for (const a of [...adjudications].sort(byOrder)) {
    for (const d of a.dispositions ?? []) dispositions.set(`${d.receipt}#${d.finding}`, { disposition: d.disposition, order: a.order, receipt: a.file, hash: a.hash });
  }
  const seen = new Set();
  const findings = [];
  for (const r of sources.sort(byOrder)) {
    for (const f of r.findings ?? []) {
      // A should finding of a task is advice, never selected (DH-726); code keeps both.
      if (!MATERIAL.has(f.severity) || (subject === 'task' && f.severity !== 'blocker')) continue;
      const k = `${r.file}#${f.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const d = dispositions.get(k);
      if (d?.disposition !== 'accepted' || consumed(k, d)) continue;
      findings.push({ receipt: r.file, finding: f.id, hash: r.hash, severity: f.severity, text: f.text ?? '', head: r.head ?? null, taskVersion: r.taskVersion ?? null, disposition: { receipt: d.receipt, hash: d.hash } });
    }
  }
  return findings;
}

// The version's drafters, and a receipt independent of them, exactly as the READY gate decides.
const draftActors = (valid, version) => [...valid.filter((r) => r.type === 'draft' || r.type === 'migrated')].filter((d) => d.taskVersion === version).map((d) => d.actor);
const independentOfDrafts = (valid, r, version) => {
  const actors = draftActors(valid, version);
  return actors.length > 0 && actors.every((a) => a.id !== r.actor.id && (a.session === 'unknown' || a.session !== r.actor.session));
};

// A task version needs a recheck when it differs from the last independent grill's version and no independent
// recheck names it, unless the PO drafted it with no blocker open (`exempt`, as the READY gate decides). A version
// without a draft, or a task without a grill, is a grooming problem, not a recheck.
export function taskCoverage(valid, version, exempt = false) {
  const grill = last([...valid.filter((r) => r.type === 'grill')].filter((g) => independentOfDrafts(valid, g, g.taskVersion)).sort(byOrder));
  if (!grill) return { uncovered: false, reason: 'no independent grill names a version; groom the task before rechecking it' };
  if (grill.taskVersion === version) return { uncovered: false, reason: `task version ${version.slice(0, 12)} is the grilled version` };
  if (!draftActors(valid, version).length) return { uncovered: false, reason: `task version ${version.slice(0, 12)} has no draft receipt; save the task first` };
  if (exempt) return { uncovered: false, reason: `task version ${version.slice(0, 12)} was drafted by its PO and no blocker is open` };
  const named = valid.filter((r) => r.type === 'recheck' && r.subject === 'task' && r.taskVersion === version);
  if (named.some((r) => independentOfDrafts(valid, r, version))) return { uncovered: false, reason: `task version ${version.slice(0, 12)} has an independent recheck` };
  return { uncovered: true, reason: named.length
    ? `the only recheck of task version ${version.slice(0, 12)} was written by its drafter; it does not count`
    : `task version ${version.slice(0, 12)} differs from the grilled version ${grill.taskVersion.slice(0, 12)} and has no recheck` };
}

const implementersOf = (valid, legacy) => {
  const { claim, released } = activeClaim(valid, legacy);
  const held = claim ?? released;
  return new Set([held?.actor?.id, ...valid.filter((r) => r.type === 'claim').map((r) => r.actor.id),
    ...valid.filter((r) => r.type === 'run').flatMap((r) => [r.claimant, ...(r.implementers ?? [])])].filter(Boolean));
};

const isAncestor = (repo, a, b) => !!repo && !!a && !!b && git(repo, ['merge-base', '--is-ancestor', a, b], { allowFail: true }).ok;

// A code commit needs a recheck when no independent review or recheck covers it. On the task branch this is
// VERIFY's rule (a review or recheck of the commit); off it, ACCEPTANCE's rule (a code recheck of that exact commit).
export function codeCoverage(valid, legacy, { head, branchHead, repo }) {
  if (!head) return { uncovered: true, reason: 'no commit to recheck; the task branch has no head' };
  const implementers = implementersOf(valid, legacy);
  const onBranch = head === branchHead || (branchHead !== null && isAncestor(repo, head, branchHead));
  const rechecks = valid.filter((r) => r.type === 'recheck' && r.subject === 'code');
  if (onBranch) {
    const reviews = valid.filter((r) => r.type === 'review' && r.base === (legacy?.claim?.baseline ?? valid.filter((r) => r.type === 'claim')[0]?.baseline ?? null));
    const before = (r) => r.head === head || isAncestor(repo, r.head, head);
    const covering = [...reviews, ...rechecks].sort(byOrder).find((r) => before(r) && !implementers.has(r.actor.id) && r.head === head);
    if (covering) return { uncovered: false, reason: `commit ${head.slice(0, 12)} is covered by ${covering.file}` };
    return { uncovered: true, reason: `commit ${head.slice(0, 12)} is not covered by an independent review or recheck on the task branch` };
  }
  const covering = rechecks.filter((r) => r.head === head && !implementers.has(r.actor.id));
  return covering.length
    ? { uncovered: false, reason: `commit ${head.slice(0, 12)} has an independent code recheck` }
    : { uncovered: true, reason: `commit ${head.slice(0, 12)} has no independent code recheck` };
}

// Resolves a full commit id, so a captured head is a real commit and never a branch name, tag or abbreviation.
export function resolveCommit(repo, value) {
  const sha = typeof value === 'string' ? value.trim() : '';
  if (!/^[0-9a-f]{40,64}$/i.test(sha)) throw new Error(`--head must be a full commit id of 40 to 64 hexadecimal characters, not ${value === undefined ? 'nothing' : `"${value}"`}`);
  const res = git(repo, ['rev-parse', '--verify', `${sha}^{commit}`], { allowFail: true });
  if (!res.ok) throw new Error(`${sha} is not a commit in this repository`);
  return res.out;
}

// The recheck target for one task and subject: the captured version or commit, the selected findings, and whether
// the target is uncovered. Throws when the caller's captured task version has moved, or the commit is gone.
export function target(model, task, subject, { head, expectVersion, repo } = {}) {
  if (!['task', 'code'].includes(subject)) throw new Error(`--subject must be task or code, not ${subject}`);
  if (!repo) throw new Error('a recheck target needs a repository');
  const { valid, legacy, paused } = countedReceipts(model, task.id);
  const derived = model.derived(task.id);
  const condition = derived.condition ?? (paused ? 'PAUSED' : null);
  if (subject === 'task') {
    if (expectVersion !== undefined && task.version !== expectVersion) {
      throw new Error(`${task.id} changed since the run captured it: task version ${expectVersion.slice(0, 12)} is now ${task.version.slice(0, 12)}; run harness-recheck again and confirm the new proposal`);
    }
    const findings = selection(valid, 'task');
    const coverage = taskCoverage(valid, task.version, derived.recheckExempt);
    return { id: task.id, subject, stage: derived.stage, condition, ledger: model.commit, taskVersion: task.version, target: task.version,
      findings, uncovered: coverage.uncovered, reason: coverage.reason, work: findings.length > 0 || coverage.uncovered };
  }
  const branchHead = model.refs?.get(`refs/remotes/origin/hb/task/${task.id}`) ?? null;
  if (!head && !branchHead) throw new Error(`${task.id} has no task branch hb/task/${task.id}; claim it and push the branch first`);
  const commit = resolveCommit(repo, head ?? branchHead);
  const findings = selection(valid, 'code');
  const coverage = codeCoverage(valid, legacy, { head: commit, branchHead, repo });
  return { id: task.id, subject, stage: derived.stage, condition, ledger: model.commit, head: commit, target: commit, batchBaseline: derived.batchBaseline,
    findings, uncovered: coverage.uncovered, reason: coverage.reason, work: findings.length > 0 || coverage.uncovered };
}

// Merges the reviewer's answers with the selection; it names only receipt, finding, unresolved and an optional note.
// Every other field is copied from the selection, so the reviewer cannot restate a finding.
export function buildProposal(selection, output, run) {
  const byKey = new Map(selection.findings.map((f) => [key(f), f]));
  const selected = (Array.isArray(output?.selected) ? output.selected : []).map((s) => {
    const f = byKey.get(key(s ?? {})) ?? {};
    return { receipt: s?.receipt, finding: s?.finding, ...Object.fromEntries(BOUND.map((k) => [k, f[k] ?? null])), unresolved: s?.unresolved,
      ...(typeof s?.note === 'string' && s.note.trim() ? { note: s.note.trim() } : {}) };
  });
  const newFindings = (Array.isArray(output?.newFindings) ? output.newFindings : []).map((f) => ({ id: f?.id, severity: f?.severity, text: f?.text }));
  const proposal = { run, task: selection.id, subject: selection.subject, ...(selection.subject === 'task' ? { taskVersion: selection.taskVersion } : { head: selection.head }), selected, newFindings };
  return Buffer.from(`${JSON.stringify(proposal, null, 2)}\n`);
}

// Returns { proposal, digest, problems }. The selection is the run's captured selection; the identity is the run,
// the task, the subject and the captured target, never the ledger commit, which other writes may move.
export function checkProposal(bytes, { run, task, subject, taskVersion, head, selection }) {
  const digest = sha256(bytes);
  let proposal;
  try { proposal = JSON.parse(bytes.toString('utf8')); } catch (e) { return { digest, problems: [`the proposal is not JSON: ${e.message}`] }; }
  const problems = [];
  if (!proposal || typeof proposal !== 'object' || !Array.isArray(proposal.selected) || !Array.isArray(proposal.newFindings)) return { digest, problems: ['the proposal needs selected and newFindings lists'] };
  for (const [k, want] of Object.entries({ run, task, subject, ...(subject === 'task' ? { taskVersion } : { head }) })) {
    if (proposal[k] !== want) problems.push(`the proposal names ${k} ${proposal[k]}, expected ${want}`);
  }
  const selected = selection ?? [];
  const want = new Map(selected.map((f) => [key(f), f]));
  const seen = new Set();
  for (const s of proposal.selected) {
    const k = key(s ?? {});
    if (seen.has(k)) { problems.push(`${k} appears twice`); continue; }
    seen.add(k);
    const f = want.get(k);
    if (!f) { problems.push(`${k} is not a selected finding for this recheck`); continue; }
    for (const b of BOUND) if ((s[b] ?? null) !== (f[b] ?? null)) problems.push(`${k}: ${b} differs from the selection`);
    if (typeof s.unresolved !== 'boolean') problems.push(`${k}: unresolved must be true or false`);
    if (s.note !== undefined && (typeof s.note !== 'string' || !s.note.trim())) problems.push(`${k}: the note is empty`);
  }
  for (const k of want.keys()) if (!seen.has(k)) problems.push(`${k} is missing from the proposal`);
  const ids = new Set();
  for (const f of proposal.newFindings) {
    if (typeof f?.id !== 'string' || !f.id.trim()) problems.push('each new finding needs a non-empty id');
    else if (ids.has(f.id)) problems.push(`new finding ${f.id} appears twice`);
    if (!MATERIAL.has(f?.severity)) problems.push(`${f?.id ?? 'a new finding'}: severity must be blocker or should`);
    if (typeof f?.text !== 'string' || !f.text.trim()) problems.push(`${f?.id ?? 'a new finding'}: the text is empty`);
    if (typeof f?.id === 'string' && f.id.trim()) ids.add(f.id);
  }
  for (const s of proposal.selected) {
    if (s?.unresolved === true && ids.has(s.finding)) problems.push(`new finding ${s.finding} repeats an unresolved selected finding`);
  }
  return { proposal, digest, problems };
}

// The findings a confirmed recheck records: each selected finding it still finds unresolved, then each new finding.
export function receiptFindings(proposal) {
  const findings = (proposal.selected ?? []).filter((s) => s.unresolved === true).map((s) => ({
    id: s.finding, severity: s.severity, text: s.text, source: { receipt: s.receipt, finding: s.finding },
  }));
  findings.push(...(proposal.newFindings ?? []).map((f) => ({ id: f.id, severity: f.severity, text: f.text })));
  return findings;
}

const signature = (f) => `${key(f)}@${f.hash}/${f.disposition ? `${f.disposition.receipt}:${f.disposition.hash}` : ''}`;

// The captured target and the selected findings must still be the current ones. A code commit never changes, so a
// moved branch does not refuse; a task version that moved does. Returns reasons, empty when the inputs are current.
export function freshnessProblems(loaded, current) {
  const problems = [];
  if (loaded?.id !== current.id || loaded?.subject !== current.subject) {
    problems.push(`selection.json names ${loaded?.id ?? 'nothing'} ${loaded?.subject ?? ''}, not ${current.id} ${current.subject}`);
  }
  if (current.subject === 'task' && loaded?.taskVersion !== current.taskVersion) {
    problems.push(`${current.id} changed since the run loaded it: task version ${String(loaded?.taskVersion).slice(0, 12)} is now ${current.taskVersion.slice(0, 12)}`);
  }
  if (current.subject === 'code' && loaded?.head !== current.head) {
    problems.push(`${current.id} code target changed since the run loaded it: ${String(loaded?.head).slice(0, 12)} is now ${current.head.slice(0, 12)}`);
  }
  const had = new Map((loaded?.findings ?? []).map((f) => [key(f), f]));
  const has = new Map((current.findings ?? []).map((f) => [key(f), f]));
  const added = [...has.keys()].filter((k) => !had.has(k));
  const removed = [...had.keys()].filter((k) => !has.has(k));
  const changed = [...has.keys()].filter((k) => had.has(k) && signature(had.get(k)) !== signature(has.get(k)));
  if (added.length || removed.length || changed.length) {
    const parts = [added.length && `added ${added.join(', ')}`, removed.length && `removed ${removed.join(', ')}`, changed.length && `changed source receipt or latest disposition ${changed.join(', ')}`].filter(Boolean);
    problems.push(`${current.id} ${current.subject} findings changed since the run loaded them: ${parts.join('; ')}`);
  }
  return problems;
}
