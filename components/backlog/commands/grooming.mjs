// hb task commands for grooming and READY: record, findings, adjudicate, the fast lane, rechecks, ready, holds, override, scope-change and groom (DH-2298).
// Shared state and helpers come from task.mjs, which imports this module: read them only inside functions, never at load.
import { fastLaneSettings, selectedLane, fastLaneDiff, fastLaneCriteriaProblem, fastLaneEmptyFields, fastLaneHarnessProblem } from '../lib/fast-lane.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HANDOVER_TYPES } from '../lib/handover.mjs';
import { maskValue } from '../lib/private-email.mjs';
import { appendNote, NORMATIVE_FIELDS, NORMATIVE_SECTIONS, SECTIONS, canonical, normativeValues, openQuestions, parseTask, proposalRoleProblem, runBudget, sha256, sizeWord, taskCheckFinding, taskVersion, withExactWords } from '../lib/format.mjs';
import { dirtyFiles, git } from '../lib/ledger.mjs';
import { expectedChildren, journalRuns, loadRules, parallelSettings, pausedRuns, refuse, startHoldText } from '../lib/groom.mjs';
import { addSection, isAsked, mergeCard, sectionInner, setSection } from '../lib/merge-card.mjs';
import { LANE_LIMIT, LANE_QUESTION } from '../lib/next-step.mjs';
import { lastGroomSplit } from '../lib/split.mjs';
import { CLOSED, SEVERITIES, STAGE, SUMMARY_TYPES, admissionSetting, adviceText, approvingVerdict, channelOption, codeAdvice, countedReceipts, decider, effectiveRoles, implementersOf, liveBranch, makeActor, pumpConfirmSetting, quotesForm, rejectsAll, recordEvidenceProblem, snapshotFile, takenBack, taskObservations, unknownSeverity, continuingVersions, versionContinues, versionValues } from '../lib/state.mjs';
import { DIGEST, checkProposal, evidenceProblems, selectSubject, selectionOf } from '../lib/adjudicate.mjs';
import { checkProposal as checkRecheckProposal, freshnessProblems, receiptFindings, resolveCommit, sources as recheckSources, target as recheckTarget } from '../lib/recheck.mjs';
import { MAX_REQUEST_CHARS, acceptanceAnswers, acceptanceRequest, adjudicationAnswers, askAdjudication, acceptanceSources, callJev, codePassages, receiptCite, requestSize, scrub } from '../lib/jev.mjs';
import { tryoutDecision, tryoutMisfit } from '../lib/tryout.mjs';
import { manifestName, statePath, currentWorkflow, sharedWorkflowFile } from '../lib/names.mjs';
import { readRunJournal } from '../lib/run-journal.mjs';
import { pumpLanding } from '../lib/pump-landing.mjs';
import { workflowRef } from '../lib/remotes.mjs';
import { resumeText } from './reading.mjs';
import { assertTaskTarget, call, chatLimits, chatWords, checkDependency, cleaned, checksNoneDeclaration, checksNoneRefusal, commands, control, coordinatorFor, decides, EMPTY_PO, fastLaneProposalOf, goalFitHow, groomsByHand, hasGoalFit, holderOf, load, MASKED_TYPES, newReceipt, out, mainCheckout, print, printNext, readJson, roleFor, setMetaField, shownText, sizeOf, TARGET_FIELDS, task, write } from '../task.mjs';

// Receipt types a workflow run produces; decisions, claims and releases have their own commands.
const BATCH_TYPES = new Set(['draft', 'grill', 'recheck', 'review', 'run', 'verify', 'repair-owed']);

// Whether the workflow remote's task branch or its integration branch holds `head`; a lane candidate dropped before it landed is held by neither.
function workflowHolds(model, id, head) {
  const integration = liveBranch(model.hb, task(model, id).meta.integration) || model.hb?.integration || 'main';
  return [`hb/task/${id}`, integration].some((b) => { const tip = model.refs.get(workflowRef(model, b)); return tip && git(call.project, ['merge-base', '--is-ancestor', head, tip], { allowFail: true }).ok; });
}

// Whether `head` proves a repair of a finding raised at `source`: a strict descendant of it. A lane candidate that never
// reached the workflow remote (a merge of the lane base and the task's reviewed head, left only in the local object store by `hb lane drop`)
// has no descendant, so its finding is repaired by a proper descendant of the merge's second parent, the reviewed head that
// the workflow remote's task branch holds (DH-883). The caller has already refused an equal or unstored head.
function repairsFrom(model, id, source, head) {
  const ancestor = (a, b) => git(call.project, ['merge-base', '--is-ancestor', a, b], { allowFail: true }).ok;
  if (ancestor(source, head)) return true;
  const parents = git(call.project, ['log', '-1', '--format=%P', source], { allowFail: true }).out.split(' ').filter(Boolean);
  const remoteHead = (branch) => model.refs.get(workflowRef(model, branch));
  if (parents.length !== 2 || workflowHolds(model, id, source)) return false;
  const reviewed = parents[1];
  return head !== reviewed && !!remoteHead(`hb/task/${id}`) && ancestor(reviewed, remoteHead(`hb/task/${id}`)) && ancestor(reviewed, head);
}

// An exact joined `<receipt>#<finding>` reference names the same coverage entry as its receipt and finding fields apart.
function coverageReceipt(receipt, finding) {
  if (typeof receipt !== 'string' || !receipt.includes('#')) return receipt;
  const parts = receipt.split('#');
  return parts.length === 2 && parts[0] && parts[1] === finding ? parts[0] : receipt;
}

// Anything else joined is mismatched or ambiguous; it is refused before any shape, stale or finding check.
function normalizeCoverage(c) {
  if (!c || typeof c.receipt !== 'string' || !c.receipt.includes('#')) return c;
  const receipt = coverageReceipt(c.receipt, c.finding);
  if (receipt === c.receipt) throw new Error('mismatched or ambiguous coverage reference');
  return { ...c, receipt };
}

// Resolve coverage against counted earlier receipts and attest strict ancestry before any ledger write.
// `dropped` is set only by record-batch: an entry naming no code finding of the task is pushed to it and skipped, not refused.
function attestCoverage(model, id, fields, actor, earlier = [], type, dropped) {
  if (type === 'recheck' && fields.subject === 'code') {
    const { branch: _branch, ...rest } = fields;
    const branchHead = model.refs.get(workflowRef(model, `hb/task/${id}`));
    const head = fields.head;
    const known = typeof head === 'string' && /^[0-9a-f]{40,64}$/.test(head) && branchHead && git(call.project, ['rev-parse', '--verify', `${head}^{commit}`], { allowFail: true }).out === head;
    const ancestry = known && git(call.project, ['merge-base', '--is-ancestor', head, branchHead], { allowFail: true });
    fields = { ...rest, ...([0, 1].includes(ancestry?.status) && { branch: ancestry.ok }) };
  }
  if (fields.coverage === undefined) return fields;
  if (type === 'recheck' && fields.subject === 'task') {
    throw new Error(`Use coverage only for a code review or code recheck. For a task recheck, omit coverage and retry on the amended task version. The coordinator or PO can link the original finding in Implementation Notes with hb task lesson "<Grill receipt>#<finding> <old version> to <amended version>" --task ${id} --as <your actor>. The note leaves the finding open.`);
  }
  if (type !== 'review' && !(type === 'recheck' && fields.subject === 'code')) throw new Error('coverage requires a code review or recheck');
  if (!Array.isArray(fields.coverage)) throw new Error('coverage must be a list');
  const valid = countedReceipts(model, id).valid;
  const sources = [...valid, ...earlier.filter((r) => r.task === id)];
  // The accepted findings an unfinished release left owed: their receipts no longer count, a repair of them does.
  const kept = model.derived(id).kept ?? [];
  const implementers = new Set(sources.filter((r) => r.type === 'claim').map((r) => r.actor.id));
  for (const r of sources.filter((r) => r.type === 'run')) for (const a of [r.claimant, ...(r.implementers ?? [])]) if (a) implementers.add(a);
  if (implementers.has(actor.id)) throw new Error('repair evidence must be independent of the implementer');
  // A finding whose receipt a scope change, reject or release invalidated needs no repair evidence; a review that
  // still cites it (DH-25, DH-260 on 2026-11-08) drops that entry instead of failing the whole batch.
  // A reference names a node of one attempt: run:<run>@<attempt>:<node>. The legacy run:<run>:<node> names attempt zero,
  // so receipts and references written before attempts existed keep resolving exactly as they did.
  const attemptOf = (r) => (Number.isSafeInteger(r?.attempt) && r.attempt > 0 ? r.attempt : 0);
  const runRef = (r) => `run:${r.run}${attemptOf(r) ? `@${attemptOf(r)}` : ''}:${r.node}`;
  const cites = (c) => (r) => r.file === c?.receipt || runRef(r) === c?.receipt;
  const coverage = fields.coverage.map(normalizeCoverage).map((c) => {
    // An entry naming a receipt a scope change, reject or release invalidated is dropped, not refused (DH-25, DH-260).
    // An invalidated review or code recheck has its shape and finding checked first, so a genuine mistake there refuses
    // the batch instead of vanishing; an entry naming another kind of receipt keeps the existing drop (DH-775).
    const gone = sources.some(cites(c)) ? [] : (model.receipts.get(id) ?? []).filter(cites(c));
    const owed = gone.length === 1 ? kept.find((e) => e.source.file === gone[0].file && e.finding.id === c.finding) : undefined;
    if (owed?.builders.has(actor.id)) throw new Error('repair evidence must be independent of the implementer');
    if (gone.length && !owed) {
      if (gone.length > 1) throw new Error(`ambiguous code finding ${c?.receipt}#${c?.finding}`);
      const invalidated = gone[0];
      if (invalidated.type === 'review' || (invalidated.type === 'recheck' && invalidated.subject === 'code')) {
        if (!c || typeof c.receipt !== 'string' || typeof c.finding !== 'string' || !['resolved', 'unresolved'].includes(c.result)) throw new Error('malformed coverage');
        if (!(invalidated.findings ?? []).some((f) => f.id === c.finding)) throw new Error(`unknown code finding ${c.receipt}#${c.finding}`);
      }
      return null;
    }
    if (!c || typeof c.receipt !== 'string' || typeof c.finding !== 'string' || !['resolved', 'unresolved'].includes(c.result)) throw new Error('malformed coverage');
    const matches = owed ? [owed.source] : sources.filter(cites(c));
    if (matches.length > 1) throw new Error(`ambiguous code finding ${c.receipt}#${c.finding}`);
    const source = matches[0];
    if (!source || !(source.type === 'review' || (source.type === 'recheck' && source.subject === 'code')) || !(source.findings ?? []).some((f) => f.id === c.finding)) {
      if (!dropped) throw new Error(`unknown code finding ${c.receipt}#${c.finding}`);
      dropped.push({ receipt: c.receipt, finding: c.finding });
      return null;
    }
    const head = fields.head;
    const full = (h) => typeof h === 'string' && /^[0-9a-f]{40,64}$/.test(h) && git(call.project, ['rev-parse', '--verify', `${h}^{commit}`], { allowFail: true }).out === h;
    // a finding from this same batch called resolved at the same head was declined, not repaired: nothing to attest
    if (source.head === head && earlier.includes(source)) return null;
    // At the finding's own head only record evidence proves a repair (DH-884); any other head needs a proven descendant.
    const sameHead = source.head === head;
    const accepted = sameHead && owed ? { disposition: 'accepted', order: owed.decision.order } : sameHead && valid.filter((r) => r.type === 'adjudication' && r.subject === 'code').flatMap((a) => (a.dispositions ?? []).filter((d) => d.receipt === source.file && d.finding === c.finding).map((d) => ({ ...d, order: a.order }))).at(-1);
    const lane = sameHead && source.type === 'recheck' && !workflowHolds(model, id, head);
    const missing = sameHead && (type !== 'recheck' ? 'only a code recheck may record it' : lane ? 'its head is a dropped lane candidate, repaired only by a descendant of its reviewed head' : recordEvidenceProblem(valid, c.evidence, accepted?.disposition === 'accepted' ? accepted.order : undefined));
    if (!full(source.head) || !full(head) || (sameHead ? missing : !repairsFrom(model, id, source.head, head))) throw new Error(`cannot prove newer descendant head for ${source.file}#${c.finding}${missing ? `; coverage at its own head needs a code recheck naming record evidence: ${missing}` : ''}`);
    const branchHead = model.refs.get(workflowRef(model, `hb/task/${id}`));
    const branch = branchHead && git(call.project, ['merge-base', '--is-ancestor', head, branchHead], { allowFail: true }).ok;
    return { receipt: source.file, finding: c.finding, result: c.result, sourceHead: source.head, head, ...(sameHead && { evidence: { path: c.evidence.path, sha256: c.evidence.sha256 } }), ...(branch && { branch: true }) };
  });
  return { ...fields, coverage: coverage.filter(Boolean) };
}

// Explicit repair evidence for a code recheck: each selected finding's result at the captured head, when its source
// head is a proven ancestor (or a dropped lane candidate's reviewed head, see repairsFrom), so a resolved result closes the finding and an unresolved one reopens it (DH-194).
function recheckCoverage(model, id, findings, selected, head) {
  const project = call.project;
  const full = (h) => typeof h === 'string' && /^[0-9a-f]{40,64}$/.test(h) && git(project, ['rev-parse', '--verify', `${h}^{commit}`], { allowFail: true }).out === h;
  const byKey = new Map(findings.map((f) => [`${f.receipt}#${f.finding}`, f]));
  return (selected ?? []).flatMap((s) => {
    const source = byKey.get(`${s?.receipt}#${s?.finding}`);
    if (!source?.head || !full(source.head) || source.head === head) return [];
    if (!repairsFrom(model, id, source.head, head)) return [];
    return [{ receipt: source.receipt, finding: source.finding, result: s.unresolved ? 'unresolved' : 'resolved' }];
  });
}

// --- applying a groomed proposal ---

// Appends checklist lines to a section, keeping the lines already there.
function appendSection(raw, key, content) {
  const inner = sectionInner(raw, key);
  if (inner === null) return addSection(raw, key, `\n${content}\n`);
  return setSection(raw, key, `${inner.replace(/\n+$/, '')}\n${content}\n`);
}

// A groomed proposal's normative sections and fields, and nothing else: title, status, summary, notes and questions
// stay the task's own.
function applyProposal(task, proposalText, parsed) {
  let text = task.raw;
  for (const key of NORMATIVE_SECTIONS) text = setSection(text, key, sectionInner(proposalText, key) ?? '');
  for (const key of NORMATIVE_FIELDS) if (parsed.meta[key] !== task.meta[key]) text = setMetaField(text, key, parsed.meta[key]);
  return text;
}

// The proposal's open questions the task does not have yet, answered ones included. A question the run loaded is not the
// drafter's: when its line reads differently now, a person wrote on it or took it off.
function applyQuestions(raw, proposalText, loaded) {
  const have = [raw, loaded].filter(Boolean).flatMap((text) => parseTask(text).sections.questions.split('\n'));
  const add = openQuestions(parseTask(proposalText)).map((q) => q.text.trim()).filter((text) => !isAsked(have, text));
  return add.length ? appendSection(raw, 'questions', add.map((text) => `- [ ] ${text}`).join('\n')) : raw;
}

// The run's one-line note: keyed by its run ID, so a repeat replaces only that line and leaves every other note alone.
function applyNote(raw, note) {
  const line = String(note?.text ?? '');
  if (!note?.run || !line.startsWith(`${note.run}:`)) throw new Error('the run note must start with the run ID');
  if (/[\r\n]/.test(line)) throw new Error('the run note must be one line');
  if (line.length > 300) throw new Error(`the run note is ${line.length} characters, over the 300-character limit`);
  const inner = sectionInner(raw, 'notes');
  if (inner === null) return addSection(raw, 'notes', `\n${line}\n`);
  const lines = inner.split('\n');
  const at = lines.findIndex((l) => l.trim().startsWith(`${note.run}:`));
  if (at >= 0) lines[at] = line;
  else {
    let last = lines.length - 1;
    while (last >= 0 && !lines[last].trim()) last--;
    lines.splice(last + 1, 0, line);
  }
  return setSection(raw, 'notes', lines.join('\n'));
}

// --- output ---

// The observations as a count line and one line each; nothing when there are none.
const observationLines = (list) => (list.length ? [`${list.length} observation(s) recorded beside the findings (information, never blocking):`,
  ...list.map((o) => `observation ${o.receipt} ${o.criterion}: ${o.outcome}; ${o.evidence}`)] : []);

const goalFitMissingText = (id) => `${id} has no goal-fit record (a line typed into the notes, or one an older hb wrote, does not count); its coordinator records one with: ${goalFitHow(id)}`;

// What to write for each field the READY gate finds empty: an example, so one refusal says all of it (DH-821).
const FIELD_HINTS = {
  'section Description': 'two plain sentences on what the task achieves and why',
  'section Scope': '"- the files or behaviour this task changes"',
  'section Excluded': '"- what this task leaves alone"',
  'section Acceptance Criteria': '"- [ ] #1 hb foo prints bar when given baz"',
  'section Definition of Done': '"- [ ] #1 npm test passes"',
  'section Implementation Plan': '"1. change src/foo.mjs; 2. add test/foo.test.mjs"',
  'field po': "po: 'claude:me'",
  'field coordinator': "coordinator: 'claude:me'",
  'field implementer': "implementer: 'pool:agents'",
  'field baseline': 'baseline: main',
  'field integration': 'integration: main',
  'field environment': "environment: 'local checkout, npm test; no network'",
  'field permissions': "permissions: 'none beyond ordinary local implementation'",
  'field paths': "paths: ['src/foo.mjs', 'test/foo.test.mjs']",
};

// The reason with its example when it is an empty section or field; any other reason stays as the gate wrote it.
const withHint = (reason) => {
  const hint = FIELD_HINTS[reason.replace(/ is empty$/, '')];
  return hint ? `${reason}; write e.g. ${hint}` : reason;
};

const hasHints = (reasons) => reasons.some((r) => withHint(r) !== r);

// One refusal: a line per reason when any is an empty field or section, which are fixed in the task file and saved with hb task save.
const notReady = (id, reasons) => hasHints(reasons)
  ? `${id} is not READY:\n${reasons.map((r) => `  - ${withHint(r)}`).join('\n')}\n  fix them in the task file, then run hb task save ${id} --as <actor>`
  : `${id} is not READY: ${reasons.join('; ')}`;

// A task nobody refined yet: hb deliver writes and grills its text, so no list of fields to fill in by hand (DH-3064).
// Null where that command would stop at once: no single coordinator, declared admission, a groom hold, or a version it
// starts no groom for (groomsByHand).
function neverRefined(model, id, reasons) {
  if (!hasHints(reasons) || (model.receipts.get(id) ?? []).some((r) => r.type === 'grill')) return null;
  const coordinator = holderOf(model, task(model, id), 'coordinator');
  if (!coordinator || /,|^pool:/.test(coordinator) || admissionSetting(model).value !== 'auto' || model.derived(id).groomHold || groomsByHand(model, id)) return null;
  return `${id} is not READY: it was never refined. Its coordinator (${coordinator}) runs hb deliver ${id} --as ${coordinator} to write its text, have it checked and stop when it is ready to approve; hb task status ${id} lists what is missing`;
}

const emptyLines = (model, id) => model.derived(id).gates.find((g) => g.into === 'READY').reasons.filter((r) => hasHints([r])).map((r) => `\n  - ${withHint(r)}`).join('');

// --- commands ---

// The eleven types `record` writes, in the order record --example lists them, with one payload each: every field
// validateReceipt requires, with a valid value, plus a recheck's taskVersion and a delegation's role.
const RECORD_EXAMPLES = {
  draft: { taskVersion: '0'.repeat(64) },
  grill: { taskVersion: '0'.repeat(64), findings: [] },
  run: { run: '<run-id>', head: '<run-head>', verdict: 'passed' },
  review: { base: '<the batch baseline hb task status prints; leave base out only if you read the whole change of a claimed task>', head: '<reviewed-head>', findings: [] },
  verify: { integrated: '<integrated-commit>', integration: '<target-branch>', range: { base: '<base>', head: '<integrated-commit>' }, reviewedHead: '<reviewed-head>', checks: [] },
  adjudication: { subject: 'task', dispositions: [] },
  recheck: { subject: 'task', taskVersion: '0'.repeat(64), findings: [] },
  'scope-change': { reason: 'why the scope changes' },
  checkpoint: { condition: 'PAUSED', reason: 'why the task is paused' },
  delegation: { role: 'po', delegate: 'human:ann', scope: '*', channel: 'chat: delegate' },
  'dependency-override': { dependency: 'DH-1', reason: 'why the override is needed' },
};

const RECORD_EXAMPLE_TYPES = Object.keys(RECORD_EXAMPLES).join(', ');

const hasExplanation = (text) => typeof text === 'string' && text.trim() !== '';

// Check new manual submissions here. validateReceipt also decides whether an old receipt counts.
function lostReview(type, { findings, verdict, coverage }) {
  const list = Array.isArray(findings) ? findings.filter(Boolean) : [];
  const unknown = list.filter((f) => f.severity && unknownSeverity(f));
  const words = `${SEVERITIES.slice(0, -1).join(', ')} or ${SEVERITIES.at(-1)}`;
  if (unknown.length) return `${unknown.map((f) => `finding ${f.id} has severity ${JSON.stringify(f.severity)}`).join('; ')}; no gate counts any word but ${words}: write one of these`;
  if (type !== 'recheck') {
    const missing = list.find((f) => !hasExplanation(f.text));
    if (missing) return `finding ${missing.id} needs a nonblank string in text`;
  }
  if (approvingVerdict(verdict) || list.some((f) => f.severity === 'blocker') || (Array.isArray(coverage) && coverage.some((c) => c?.result === 'unresolved'))) return null;
  return `the verdict ${JSON.stringify(verdict)} would hold nothing back, because no finding is a blocker; mark what must change as a blocker, or write the verdict approve`;
}

// Why the exact words of a hand-recorded check of a task's text could never go in, or null (DH-2868). They are read as the
// receipt will hold them, with e-mail addresses masked, against the text the check names.
function lostWords(model, t, data) {
  const worded = (Array.isArray(data.findings) ? data.findings : []).filter((f) => f?.replace !== undefined);
  if (!worded.length) return null;
  const values = data.taskVersion === t.version ? normativeValues(t) : versionValues(model, data.taskVersion);
  if (!values) return `the backlog holds no text of version ${data.taskVersion}, so the exact words of finding ${worded[0].id} cannot be checked`;
  const problems = maskValue(worded).map((f) => [f.id, withExactWords(values, f).problem]).filter(([, problem]) => problem);
  return problems.length ? problems.map(([id, problem]) => `finding ${id}: ${problem}`).join('; ') : null;
}

// The findings whose exact words can go into the current text together, in the order they were recorded.
function wordsToPutIn(t, derived) {
  let values = normativeValues(t);
  return (derived.exactWords?.findings ?? []).filter((w) => {
    const put = w.why ? {} : withExactWords(values, w.finding);
    if (put.values) values = put.values;
    return !!put.values;
  }).map(({ receipt, finding: f }) => ({ receipt, finding: f.id, section: f.section ?? null, replace: f.replace }));
}

// A resume carries the owner in force (ownerInForce), which only hb task resume may write.
const OWN_COMMANDS = ['claim', 'heartbeat', 'release', 'po-decision', 'owner-decision', 'migrated', 'fast-lane', 'fast-lane-diff', 'path-change', 'role-change', 'interpretation', 'close', 'reopen', 'direct', 'goal-fit', 'fixes', 'resume', 'answer', ...HANDOVER_TYPES, 'landing', 'groom-hold', 'start-hold', 'still-waits', 'land-yes', 'evidence', 'upgrade-accepted', 'repair-owed', ...SUMMARY_TYPES.keys()];

export default {

  record(opts) {
    const [id, type] = opts._;
    // --example answers before any actor, ledger or --file read, so it works in a project with no ledger.
    if (opts.example !== undefined) {
      const refused = OWN_COMMANDS.includes(opts.example) ? `${opts.example} has its own command` : !Object.hasOwn(RECORD_EXAMPLES, opts.example) ? `${opts.example} is not a record type` : null;
      if (refused) throw new Error(`${refused}; record --example takes one of ${RECORD_EXAMPLE_TYPES}`);
      return print(opts, RECORD_EXAMPLES[opts.example]);
    }
    // The hint asks for the words where the setting cannot be read.
    const form = () => { try { return quotesForm(load(opts)); } catch { return 'words'; } };
    const yours = ['resume', 'landing'].includes(type) && channelOption(form(), '<your words>');
    if (OWN_COMMANDS.includes(type)) throw new Error(`${type} has its own command${{ resume: `: hb task resume ${id} ${yours} --as <you>`, landing: `: hb task landed <id>... --on <branch> --commit <sha> ${yours} --as <coordinator>`, 'repair-owed': ': hb run --check <the hornbook-conflict run> --as <you> writes it', evidence: `: hb task evidence ${id} --file <path> --as <the coordinator, PO, owner or a delegate they recorded>`, 'role-change': `: edit the role fields in the task file and run hb task save ${id} --as <the coordinator, PO, owner or a delegate they recorded>` }[type] ?? ''}`);
    const actor = makeActor(opts, call.env);
    const fields = readJson(opts.file, 'file');
    const lost = ['grill', 'recheck', 'review'].includes(type) ? lostReview(type, fields) : null;
    if (lost) throw refuse(`${id} ${type}: ${lost}; nothing recorded`);
    let note = '';
    let filled = false;
    let owed = [];
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      if (type === 'scope-change') ({ owed } = model.derived(id).open);
      // The two types that are another role's decision take the same check as their own command, so record is no way round it.
      if (type === 'scope-change') decides(model, id, actor, ['po'], 'change the scope of');
      if (type === 'dependency-override') { decides(model, id, actor, ['coordinator', 'po'], 'override'); checkDependency(model, id, fields.dependency); }
      const extra = type === 'draft' || (type === 'grill' && !fields.taskVersion) || (type === 'recheck' && fields.subject === 'task' && !fields.taskVersion) ? { taskVersion: t.version } : {};
      // The VERIFY gate counts a review only from the batch baseline (state.mjs); a review of another range is kept for hb task direct.
      const batch = type === 'review' ? model.derived(id).batchBaseline : null;
      filled = Boolean(batch) && !fields.base;
      const data = { ...extra, ...fields, ...(filled && { base: batch }) };
      if (filled) note = `the file names no base, so it is recorded as a review of the whole change since ${batch}, the commit ${id} was claimed on`;
      else note = batch && data.base !== batch ? `it does not count for this batch: its base is ${data.base}, and ${id} was claimed on ${batch}. If you read the whole change, record it again without a base; only hb task direct takes a review of another range` : '';
      const wordless = type === 'grill' || (type === 'recheck' && data.subject === 'task') ? lostWords(model, t, data) : null;
      if (wordless) throw refuse(`${id} ${type}: ${wordless}; nothing recorded`);
      if (type === 'verify') {
        const none = checksNoneDeclaration();
        if (none) throw refuse(`${id}: ${checksNoneRefusal(none)}`);
        const heads = [...new Set(countedReceipts(model, id).valid.flatMap((r) => (r.coverage ?? []).map((c) => c.head)).filter(Boolean))];
        data.repairedTaskHeads = heads.filter((head) => git(call.project, ['merge-base', '--is-ancestor', head, data.reviewedHead], { allowFail: true }).ok);
        data.repairedIntegrationHeads = heads.filter((head) => git(call.project, ['merge-base', '--is-ancestor', head, data.integrated], { allowFail: true }).ok);
      }
      const receipt = newReceipt(type, id, attestCoverage(model, id, data, actor, [], type), actor, opts.role ?? fields.role ?? 'reviewer');
      return { message: `${type} ${id}`, changes: [receipt], result: receipt[0] };
    });
    if (type === 'review') {
      const { valid, legacy } = countedReceipts(res.after, id);
      if (implementersOf(valid, legacy).has(actor.id)) {
        out('stderr', `note: ${id}: saved the review by ${actor.id}. It cannot count as independent because ${actor.id} helped implement this change. A separate reviewer must review the same change and record it under their own identity.\n`);
      }
    }
    const receipt = res.result;
    print(opts, { id, type, ledger: res.commit, ...(note && { note }), receipt },
      `recorded ${type} for ${id}${note && `${filled ? ':' : ', but'} ${note}`}\nreceipt: ${receipt}`);
    out('stderr', takenBack(id, owed, res.after));
    printNext(opts, [id], actor, res.after);
  },

  // Writes several receipts in one commit, skipping receipts that already exist for the same run and node.
  'record-batch'(opts) {
    const batch = readJson(opts.file, 'file');
    // Masked as newReceipt masks them, so a run recorded again compares equal to its receipts already written.
    if (Array.isArray(batch.receipts)) batch.receipts = batch.receipts.map((r) => (MASKED_TYPES.has(r?.type) ? maskValue(r) : r));
    const actor = makeActor(opts, call.env);
    // Set by the write below when it applies a groomed proposal to a claimed task; the write may run more than once.
    let groomedWhileClaimed = null;
    let dropped = [];
    const res = write(opts, actor, (model) => {
      const changes = [];
      // A declared `checks: none` release has no check evidence to record, in a batch as in a single receipt.
      if ((batch.receipts ?? []).some((r) => r?.type === 'verify' || r?.type === 'direct')) {
        const none = checksNoneDeclaration();
        if (none) throw refuse(checksNoneRefusal(none));
      }
      // A receipt belongs to one attempt of a run: legacy receipts without an attempt are attempt zero.
      const attemptOf = (r) => (Number.isSafeInteger(r?.attempt) && r.attempt > 0 ? r.attempt : 0);
      const sameNode = (x, r) => x.task === r.task && x.type === r.type && x.run === r.run && x.node === r.node && attemptOf(x) === attemptOf(r);
      const matching = (r) => (model.receipts.get(r.task) ?? []).filter((x) => x.type === r.type && x.run && x.run === r.run && x.node === r.node && attemptOf(x) === attemptOf(r));
      const exists = (r) => matching(r).at(-1);
      // Compare all shared evidence fields; generated receipt metadata and attestations are not input evidence.
      // Missing fields stay compatible with older receipts, as the task contract requires.
      const generated = new Set(['at', 'harness', 'actor', 'caller', 'repairedTaskHeads', 'repairedIntegrationHeads']);
      const retry = (old, r) => r.type === 'run' && ['pushed', 'unchanged'].includes(r.delivery?.outcome)
        && (old?.delivery?.outcome === 'refused' || (old && !old.delivery && old.verdict !== 'passed'));
      const runRef = (source) => `run:${source.run}${attemptOf(source) ? `@${attemptOf(source)}` : ''}:${source.node}`;
      const earlier = [];
      // A coverage entry naming no counted code finding is dropped by attestCoverage (DH-25), so it is not evidence
      // and a repeat batch carrying it must compare equal to the receipt already written without it.
      const value = (key, v, id) => {
        if (key !== 'coverage' || !Array.isArray(v)) return v;
        const sources = countedReceipts(model, id).valid;
        const owed = model.derived(id).kept ?? [];
        const kept = (c) => {
          const receipt = coverageReceipt(c?.receipt, c?.finding);
          if (owed.some(({ source: r, finding }) => finding.id === c?.finding && (r.file === receipt || (r.run && runRef(r) === receipt)))) return true;
          const matches = sources.filter((r) => r.file === receipt || runRef(r) === receipt);
          if (matches.length > 1) return true; // attestCoverage refuses an ambiguous reference; keep it for the comparison
          const source = matches[0];
          return !!source && (source.type === 'review' || (source.type === 'recheck' && source.subject === 'code')) && (source.findings ?? []).some((f) => f.id === c?.finding);
        };
        return v.filter(kept).map(({ receipt, finding, result }) => {
          receipt = coverageReceipt(receipt, finding);
          const source = (model.receipts.get(id) ?? []).find((entry) => entry.file === receipt);
          return { receipt: source?.run && source?.node ? runRef(source) : receipt, finding, result };
        });
      };
      const conflicts = [];
      const incoming = [];
      // A merge that still fails a check has one record per run: the one that is there stays, whoever records the run again (DH-3149).
      const kept = (r) => r.type === 'repair-owed' && exists(r);
      for (const r of batch.receipts ?? []) {
        if (kept(r)) continue;
        const recorded = [...matching(r), ...incoming.filter((x) => sameNode(x, r))];
        incoming.push(r);
        for (const x of recorded) {
          const fields = [x.actor?.id !== undefined && r.actor?.id !== undefined && x.actor.id !== r.actor.id && 'actor',
            ...['taskVersion', 'findings'].filter((k) => x[k] !== undefined && r[k] !== undefined && canonical(x[k]) !== canonical(r[k]))].filter(Boolean);
          if (fields.length) conflicts.push(`${r.type} ${r.node} for run ${r.run} differs in ${fields.join(', ')}`);
        }
        // Earlier refused delivery receipts remain historical; compare evidence to the latest receipt only.
        const x = recorded.at(-1);
        if (!x) continue;
        const allowedRetry = retry(x, r);
        const changed = Object.keys(r).filter((key) => !generated.has(key) && !['taskVersion', 'findings'].includes(key) && !(r.type === 'recheck' && key === 'branch') && x[key] !== undefined && r[key] !== undefined
          && !(allowedRetry && ['head', 'tree', 'verdict', 'delivery'].includes(key))
          && canonical(value(key, x[key], r.task)) !== canonical(value(key, r[key], r.task)));
        if (changed.length) conflicts.push(`${r.type} ${r.node} for run ${r.run} differs in ${changed.join(', ')}`);
      }
      if (conflicts.length) throw new Error(`${conflicts.join('; ')}; nothing recorded`);
      const batchTime = Date.now();
      groomedWhileClaimed = null;
      dropped = [];
      // Each round's proposal is kept as a version snapshot, so every recorded version can be read back.
      for (const content of batch.snapshots ?? []) {
        const parsed = parseTask(content.replace(/\r\n/g, '\n'));
        const [file, text] = snapshotFile({ ...parsed, version: taskVersion(parsed) });
        if (!model.versions.has(taskVersion(parsed))) changes.push([file, text]);
      }
      // The run's draft receipts name the final version; applying the proposal is idempotent. The loaded version
      // applies its proposal, the final version keeps its content, and any other version refuses the whole batch.
      if (batch.proposal) {
        const t = task(model, batch.proposal.task);
        const content = batch.proposal.content.replace(/\r\n/g, '\n');
        const proposed = parseTask(content);
        const final = taskVersion(proposed);
        if (t.version !== final && t.version !== batch.proposal.expectVersion) throw new Error(`${t.id} changed since the run loaded it; proposal refused`);
        const problem = proposalRoleProblem(t.meta, effectiveRoles(model, t), proposed.meta);
        if (problem) throw refuse(`${t.id}: ${problem}; proposal refused`);
        // The card as the run loaded it; a proposal of an older hb has none and is recorded without the join.
        const { loaded } = batch.proposal;
        if (t.version === final) {
          // A first recording can find the final version when the refinement changed only questions, notes or other fields.
          const first = loaded && !(batch.receipts ?? []).some(exists);
          let text = t.raw;
          if (batch.note) text = applyNote(applyQuestions(t.raw, content, loaded), batch.note);
          else if (first) text = mergeCard(loaded, t.raw, content);
          if (text !== t.raw) changes.push([t.file, text]);
        } else {
          // A groomed proposal changes the version of a task someone holds a claim on only when hb admitted the run with
          // --claimed from the task's coordinator or PO (the run message names who); otherwise the whole batch is refused.
          // It is never silent: one dated line in Implementation Notes names the claimant, who passed --claimed, both
          // versions and the run.
          const claimant = model.derived(t.id).claim?.actor.id;
          const by = batch.proposal.claimedBy;
          if (claimant && !(by && (coordinatorFor(model, t, by) || roleFor(model, t, 'po', by)))) {
            throw new Error(`${t.id} is claimed by ${claimant}, and run ${batch.proposal.run ?? 'unknown'} was not started with --claimed by its coordinator (${holderOf(model, t, 'coordinator') || 'none'}) or PO (${holderOf(model, t, 'po') || 'none'})${by ? `; ${by} passed it` : ''}; proposal refused, nothing recorded. Release the claim and record the run again, or groom the task again with --claimed`);
          }
          if (claimant) groomedWhileClaimed = `${t.id} was groomed while claimed by ${claimant}, on --claimed from ${by}: task version ${t.version.slice(0, 12)} to ${final.slice(0, 12)}, run ${batch.proposal.run ?? 'unknown'}`;
          const noted = (text) => (claimant ? appendNote(text, `- ${new Date(batchTime).toISOString().slice(0, 10)}: ${groomedWhileClaimed}`) : text);
          if (batch.note) {
            const applied = applyProposal(t, content, proposed);
            if (taskVersion(parseTask(applied)) !== final) throw new Error(`${t.id}: applying the proposal would not reproduce version ${final}; proposal refused`);
            const text = noted(applyNote(applyQuestions(applied, content, loaded), batch.note));
            if (text !== t.raw) changes.push([t.file, text]);
          } else {
            changes.push([t.file, noted(loaded ? mergeCard(loaded, t.raw, content) : content)]);
          }
        }
      }
      // The facts a caller checked (batch.expect: task -> { version, batchBaseline, reviewedHead }) must still hold in this
      // same compare-and-swap write, so a change after the check refuses the whole batch instead of recording over it.
      for (const [id, want] of Object.entries(batch.expect ?? {})) {
        const d = model.derived(id);
        const moved = Object.entries(want).filter(([k, v]) => d[k] !== v).map(([k, v]) => `${k} ${d[k] ?? 'none'} (checked ${v ?? 'none'})`);
        if (moved.length) throw new Error(`${id} changed since it was checked: ${moved.join(', ')}; nothing recorded`);
      }
      for (const r of batch.receipts ?? []) {
        if (!BATCH_TYPES.has(r.type)) throw new Error(`record-batch does not write ${r.type} receipts`);
        // A run's receipts are bound to the node that produced them; the run, verify and repair-owed receipts to the recorder.
        const expected = ['run', 'verify', 'repair-owed'].includes(r.type) ? actor.id : `archon:${r.run}:${r.node}`;
        if (!r.run || !r.node || r.actor?.id !== expected) throw new Error(`${r.type} receipt for ${r.node ?? '?'} must name actor ${expected}`);
        const previous = earlier.findLast((x) => sameNode(x, r)) ?? exists(r);
        if (previous && !retry(previous, r)) continue;
        const { type, task: id, actor: a, role, ...fields } = r;
        const receipt = newReceipt(type, id, attestCoverage(model, id, fields, a, earlier, type, dropped), a, role, new Date(batchTime + earlier.length).toISOString());
        changes.push(receipt);
        earlier.push({ ...JSON.parse(receipt[1]), file: receipt[0] });
      }
      return changes.length ? { message: batch.message ?? 'Record run', changes } : null;
    });
    print(opts, { ledger: res.commit, unchanged: !!res.unchanged, ...(groomedWhileClaimed && { groomedWhileClaimed }), ...(dropped.length && { droppedCoverage: dropped }) },
      `${res.unchanged ? 'already recorded' : 'recorded'}${groomedWhileClaimed ? `\n${groomedWhileClaimed}` : ''}${dropped.map((d) => `\nwarning: dropped coverage entry ${d.receipt}#${d.finding}: not a code finding of the task`).join('')}`);
  },

  // The open material findings an adjudication must weigh, read from the same model as the gates.
  findings(opts) {
    const model = load(opts);
    const t = task(model, opts._[0]);
    const d = model.derived(t.id);
    const subject = selectSubject(d.stage, opts.subject);
    const lookup = (receipt, id) => `Missing explanation. Look up #${id} in the local receipt ${model.commit}:${receipt}`;
    // Adjudication binds text and hash even when the ledger advances between proposal and confirmation.
    const findings = selectionOf(d, subject).map(({ deferred, ...f }) =>
      hasExplanation(f.text) ? f : { ...f, displayText: lookup(f.receipt, f.finding) });
    const adviceEntry = (receipt, { id, severity, text }) => ({
      receipt, id, text: adviceText({ severity, text: hasExplanation(text) ? text : lookup(receipt, id) }),
    });
    // A finding already listed (an accepted one owed repair) is not repeated as advice.
    const listed = new Set(findings.map((f) => `${f.receipt}#${f.finding}`));
    const advice = subject === 'code'
      ? codeAdvice(countedReceipts(model, t.id).valid)
        .map(({ receipt, finding, plain }) => plain ? { receipt, id: finding.id, text: finding.text } : adviceEntry(receipt, finding))
        .filter((f) => !listed.has(`${f.receipt}#${f.id}`))
      : (d.advice ?? []).map((f) => {
        // The derived task advice already includes the severity notice. Check the original explanation first.
        const source = unknownSeverity(f) && model.receipts.get(t.id).find((r) => r.file === f.receipt);
        return adviceEntry(f.receipt, source ? source.findings.find((item) => item.id === f.id) : f);
      });
    // Observations are listed with the task findings as information: they are not findings and need no disposition.
    const observations = subject === 'task' ? taskObservations(model, t.id) : [];
    const words = subject === 'task' ? wordsToPutIn(t, d) : [];
    // The list stands in double quotes, because PowerShell splits a bare a,b into two arguments.
    const exactWords = words.length ? { findings: words, command: `hb task edit ${t.id} --apply "${words.map((w) => `${w.receipt}#${w.finding}`).join(',')}" --as <actor>` } : null;
    print(opts, { id: t.id, stage: d.stage, condition: d.condition, subject, taskVersion: t.version, ledger: model.commit, findings, advice, observations, ...(subject === 'task' && { exactWords }) },
      (x) => [[...x.findings.map((e) => e.severity.padEnd(8) + ' ' + e.receipt + '#' + e.finding + ' ' + (e.displayText ?? e.text)), ...x.advice.map((e) => 'advice   ' + e.receipt + '#' + e.id + ' ' + e.text)].join('\n') || 'no open material ' + subject + ' findings', ...(exactWords ? [`exact words ready to go in (${words.map((w) => w.finding).join(", ")}): ${exactWords.command}`] : []), ...observationLines(x.observations)].join('\n'));
  },

  // Asks Jev for a second opinion on the open findings or on acceptance. It advises and writes nothing.
  'jev-check'(opts) {
    const id = opts._[0];
    const mode = opts.for;
    if (!id || !['adjudication', 'acceptance'].includes(mode)) throw new Error('usage: jev-check <id> --for adjudication|acceptance [--subject task|code] [--image FILE ...] [--json]');
    const images = opts.image ?? [];
    if (images.length && mode !== 'acceptance') throw new Error('--image takes PNG or JPEG files for --for acceptance');
    const files = images.map((p) => path.resolve(call.cwd, p));
    for (const f of files) if (!/\.(?:png|jpe?g)$/i.test(f)) throw new Error('--image takes PNG or JPEG files for --for acceptance');
    if (!fs.existsSync(sharedWorkflowFile(call.project, 'jev.json', 'installed'))) throw new Error(`Jev is off in this project; set "jev": true in ${manifestName(call.project)}`);
    const model = load(opts);
    const t = task(model, id);
    const ledger = model.commit;
    const textAt = (file) => git(call.project, ['show', `${ledger}:${file}`]).out;
    const tempFolder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hb-jev-'));
    let answer;
    if (mode === 'adjudication') {
      const d = model.derived(id);
      const subject = selectSubject(d.stage, opts.subject);
      const open = selectionOf(d, subject);
      if (!open.length) throw new Error(`${id} has no open material ${subject} findings`);
      const task = { ref: `${ledger}:${t.file}`, text: t.raw };
      const passages = subject === 'code' ? codePassages(call.project, open) : [];
      const findings = open.map((f, i) => {
        const cites = [{ ...task, kind: 'task' }, receiptCite(`${ledger}:${f.receipt}`, textAt(f.receipt)), ...(passages[i] ?? [])];
        return { receipt: f.receipt, finding: f.finding, severity: f.severity, text: f.text, cites };
      });
      // The requests of the same packing and merge as the gate. Advice only: the folder is removed whatever the outcome.
      const dir = tempFolder();
      let outcome;
      try {
        outcome = askAdjudication({ task, findings, dir, env: call.env, stopOnReview: false, progress: { requests: 0 } });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      if (!outcome.ok) throw new Error(`Jev call failed: ${outcome.cause}`);
      const decisions = adjudicationAnswers(findings, outcome.decisions);
      answer = {
        model: outcome.model,
        route: 'decide',
        decisions,
        lines: decisions.map((d) => `${d.receipt}#${d.finding}: ${d.disposition} (${d.status} p=${d.probability}) cites ${d.references.join(', ')}`),
      };
    } else {
      const { valid } = countedReceipts(model, id);
      const verify = valid.findLast((r) => r.type === 'verify');
      if (!verify) throw new Error(`${id} has no verify receipt to check`);
      const criteria = t.sections.acceptance;
      if (!criteria.length) throw new Error(`${id} has no acceptance criteria to check`);
      const refOf = (r) => `${ledger}:${r.file}`;
      const sources = acceptanceSources({
        repo: call.project,
        verify: { ref: refOf(verify), receipt: verify },
        reviews: valid.filter((r) => r.type === 'review' || r.type === 'recheck').map((r) => ({ ref: refOf(r), type: r.type, receipt: r })),
      });
      const pictures = files.map((f) => ({ ref: f, format: /\.png$/i.test(f) ? 'png' : 'jpeg', data_base64: fs.readFileSync(f).toString('base64') }));
      const { request, route } = acceptanceRequest({
        goal: 'Say whether each acceptance criterion is met by the task, its final summary and the evidence listed for it, citing the reference that best shows it.',
        task: { ref: refOf(t), text: t.raw },
        summary: t.sections.summary,
        criteria: criteria.map((c) => ({ text: c.text })),
        verify: { ref: refOf(verify) },
        sources,
        images: pictures,
      });
      const size = requestSize(request);
      if (size > MAX_REQUEST_CHARS) throw new Error(`Jev call failed: the request is ${size} characters, over the limit of ${MAX_REQUEST_CHARS}`);
      const dir = tempFolder();
      let res;
      try {
        const file = path.join(dir, 'request.json');
        fs.writeFileSync(file, JSON.stringify(request));
        res = callJev(route, file, call.env);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      if (!res.ok) throw new Error(`Jev call failed: ${res.cause}`);
      if (typeof res.model !== 'string' || !res.model.trim()) throw new Error('Jev call failed: Jev answered without naming its model');
      const decisions = acceptanceAnswers(criteria, res.decisions);
      answer = {
        model: res.model,
        route,
        decisions,
        lines: decisions.map((d) => `#${d.n}: ${d.met ? 'met' : 'not met'} (${d.status} p=${d.probability}) cites ${d.reference}`),
      };
    }
    print(opts, { id: t.id, model: answer.model, route: answer.route, decisions: answer.decisions }, [`Jev ${answer.model}`, ...answer.lines].join('\n'));
  },

  // Records the coordinator's confirmation of an adjudication proposal. Every check runs again on each write attempt.
  adjudicate(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    const { run, subject, digest } = opts;
    if (!run || !opts.proposal || !opts.artifacts) throw new Error('usage: adjudicate <id> --run R --subject task|code --proposal FILE --digest SHA256 --artifacts DIR --as A');
    selectSubject('IDEA', subject ?? '');
    if (!DIGEST.test(digest ?? '')) throw new Error('--digest must be the 64-character lowercase sha256 shown when the proposal was inspected');
    const bytes = fs.readFileSync(opts.proposal);
    const first = checkProposal(bytes, { run, task: id, subject, taskVersion: null, selection: [] });
    if (first.digest !== digest) throw new Error(`the proposal's sha256 is ${first.digest}, not the inspected ${digest}; inspect it again`);
    if (!first.proposal) throw new Error(first.problems.join('; '));
    const evidence = evidenceProblems(first.proposal, { artifacts: opts.artifacts, repo: call.project, project: call.project });
    if (evidence.length) throw new Error(`unavailable evidence: ${evidence.join('; ')}`);
    const sources = (findings) => [...new Map(findings.map((f) => [f.receipt, { receipt: f.receipt, hash: f.hash }])).values()].sort((a, b) => (a.receipt < b.receipt ? -1 : 1));
    const bound = { subject, taskVersion: first.proposal.taskVersion, proposalDigest: digest, sources: sources(first.proposal.findings) };
    let existing = null;
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      const globals = model.receipts.get('*') ?? [];
      const { valid } = countedReceipts(model, id);
      // An identical retry finds its own receipt before the (now consumed) selection is recomputed.
      const prior = valid.find((r) => r.type === 'adjudication' && r.run === run);
      if (prior) {
        const same = prior.actor.id === actor.id && JSON.stringify(Object.keys(bound).map((k) => prior[k])) === JSON.stringify(Object.values(bound));
        if (!same) throw new Error(`run ${run} was already adjudicated in ${prior.file} with a different actor, subject, version, digest or sources`);
        existing = prior.file;
        return null;
      }
      const d = model.derived(id);
      if (d.condition === 'PAUSED') throw new Error(`${id} is paused; nothing recorded`);
      const dispositions = first.proposal.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, severity: f.severity, disposition: f.disposition, reason: f.reason, evidence: f.evidence }));
      // Under pumpConfirm alone, the PO or a PO delegate the PO recorded may confirm a task proposal that rejects every finding (hb pump).
      const coordinator = coordinatorFor(model, t, actor.id);
      const po = !coordinator && pumpConfirmSetting(model).value && subject === 'task' && rejectsAll({ dispositions }) && (roleFor(model, t, 'po', actor.id));
      if (!coordinator && !po) throw new Error(`${actor.id} is not the coordinator (${holderOf(model, t, 'coordinator')}) or a delegate; the PO may confirm only a task proposal that rejects every finding, under the setting pumpConfirm`);
      const { problems } = checkProposal(bytes, { run, task: id, subject, taskVersion: t.version, selection: selectionOf(d, subject) });
      if (problems.length) throw new Error(`stale or invalid proposal, nothing recorded: ${problems.join('; ')}`);
      const receipt = newReceipt('adjudication', id, { ...bound, run, dispositions }, actor, po ? 'po' : 'coordinator');
      return { message: `Adjudicate ${id} (${subject}) from run ${run.slice(0, 8)}`, changes: [receipt], result: receipt[0] };
    });
    const receipt = existing ?? res.result;
    print(opts, { id, run, receipt, ledger: res.commit, unchanged: !!res.unchanged }, existing ? `run ${run} was already recorded in ${existing}` : `recorded ${receipt}`);
  },

  'fast-lane'(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    let selectedStage;
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      const size = sizeWord(model.hb, t.meta);
      const settings = fastLaneSettings(model.hb, size);
      if (!settings.enabled && !opts.full) {
        // A lane that is only switched off keeps the limits its project chose.
        const value = { ...(settings.reason === 'fast lane is disabled' && model.hb.fastLane), enabled: true };
        throw refuse(`${settings.reason}; to turn it on: hb task set fastLane '${JSON.stringify(value)}' --as human:<name>, run by a person as themselves, the owner, or an agent to whom a person delegated a role for the whole ledger (an agent adds --channel "<why>")`);
      }
      if (!coordinatorFor(model, t, actor.id) && !roleFor(model, t, 'po', actor.id)) throw refuse('only the coordinator or PO may select the fast lane');
      const status = model.derived(id);
      selectedStage = status.stage;
      if (status.condition === 'PAUSED') throw refuse(`${id} is paused`);
      // Returning to the full route only adds review, so the claimant may record it when it holds the coordinator or PO role.
      if (!opts.full && status.claim?.actor.id === actor.id) throw refuse('the implementer cannot select the fast lane');
      if (STAGE[status.stage] >= STAGE.ACCEPTANCE) throw refuse('owner acceptance authority must decide work at ACCEPTANCE or later');
      if (!opts.full && (status.claim || status.released)) throw refuse('select the fast lane before the task is claimed or implemented');
      if (opts.full) return { message: `Select full route for ${id}`, changes: [newReceipt('fast-lane', id, { taskVersion: t.version, attestation: 'full' }, actor, 'coordinator')] };
      const none = checksNoneDeclaration();
      if (none) throw refuse(checksNoneRefusal(none));
      const signs = opts.attest === 'signs';
      if (signs) {
        if (!settings.auto) throw refuse('fast lane auto selection is off');
        const proposal = fastLaneProposalOf(model, t, status, settings, none);
        if (!proposal?.eligible) throw refuse(proposal?.reasons.join('; ') || 'no eligible fast lane proposal for this task version');
      } else {
        if (opts.attest !== 'observable') throw refuse('use --attest observable after inspecting every criterion');
        // Every problem in one line, so one pass fixes the card: a choice made before the fields are filled is dropped
        // when they are, since filling them makes a new task version (DH-2149).
        const empty = fastLaneEmptyFields(t, status.roles);
        const problems = [fastLaneCriteriaProblem(t, settings.maxCriteria), empty.length && `required fields are empty: ${empty.join(', ')}`, fastLaneHarnessProblem(t, call.project)].filter(Boolean);
        if (problems.length) throw refuse(problems.join('; ') + (empty.length ? `; fill them, save the task with hb task save ${id}, then run this command again` : ''));
      }
      // The lane's numbers of the task's size stay with the task; the project's fastLane setting still lowers them when they are
      // read. Older task scripts recognize observable selections and tolerate an extra field.
      const { maxCriteria, maxFiles, maxLines, maxSupportFiles, maxSupportLines } = fastLaneSettings({ ...model.hb, fastLane: { enabled: true } }, size);
      return { message: `Select fast lane for ${id}`, changes: [newReceipt('fast-lane', id, {
        taskVersion: t.version, attestation: 'observable', taskSize: size, limits: { maxCriteria, maxFiles, maxLines, maxSupportFiles, maxSupportLines }, ...(signs && { basis: 'signs' }),
      }, actor, 'coordinator')] };
    });
    // A paused run of the task puts off the groom this route needs, so its cancel comes first (DH-2382).
    const paused = opts.full ? pausedRuns(journalRuns(mainCheckout())).get(id) ?? [] : [];
    const cancel = paused.map((run) => `run ${run} of ${id} is paused, and hb puts off every new start of ${id} while it stands; cancel it first (its commits stay on the task branch): hb run --cancel ${run} --as ${actor.id}; then `).join('');
    print(opts, { id, ledger: res.commit, ...(paused.length && { pausedRuns: paused }) }, opts.full ? `Full route selected for ${id}; ${cancel}run hb run hornbook-groom --task ${id}, then hb deliver ${id} --as <coordinator>.` : STAGE[selectedStage] >= STAGE.IMPLEMENTING ? `Fast lane selected for ${id}; continue with hb deliver ${id} --as <coordinator>.` : `Fast lane selected for ${id}; ${LANE_QUESTION}: hb task fast-lane ${id} --full --as <coordinator>. After inspecting the task, the PO can run hb task ready ${id} --channel "<approval>" --as <po>.`);
  },

  'fast-lane-diff'(opts) {
    const id = opts._[0];
    const inspect = (model) => {
      const t = task(model, id);
      const valid = countedReceipts(model, id).valid;
      // The selection belongs to a task version; a verified path-only or role-only change keeps it, while an exact-diff
      // attestation stays bound to the version it assessed and must be recorded again for the version the change created.
      const selection = valid.filter((r) => r.type === 'fast-lane' && versionContinues(model, id, r.taskVersion)).at(-1);
      if (selection?.attestation !== 'observable') throw refuse('no authorized fast lane selection for this task version');
      const d = model.derived(id);
      if (d.stage !== 'VERIFY' || !d.reviewedHead || (d.reviewedHead !== d.inputs.taskBranch && d.inputs.refreshMerges?.[0] !== d.inputs.taskBranch)) throw refuse('the current task head needs independent review before diff attestation');
      // The derivation's base, the task's own patch (DH-1106); without a derived lane the settings give today's refusal.
      const base = d.fastLane?.base ?? d.batchBaseline;
      const result = fastLaneDiff(call.project, base, d.reviewedHead, selectedLane(model.hb, selection));
      if (result.reason) throw refuse(`${result.reason}; use hb task fast-lane ${id} --full --as <coordinator-or-po>, then hb deliver ${id} for the full route`);
      return { t, valid, selection, d, base, result };
    };
    if (opts.attest === undefined && opts.digest === undefined) {
      const { d, base, result } = inspect(load(opts));
      return print(opts, { ...result, base, head: d.reviewedHead }, (x) => `Inspect git diff ${x.base} ${x.head} (${x.source.files} source files, ${x.source.lines} lines; ${x.support.files} support files, ${x.support.lines} lines); digest ${x.digest}.${x.supportOver ? ` The ${x.supportOver.replace('diff exceeds the', 'diff is over the')}; the support cap may be passed by an attestation with --reason "<why>", the source cap cannot.` : ''}${x.filesToOpen.length ? ` Open each of these files too, because a diff does not show what they look or sound like: ${x.filesToOpen.join(', ')}.` : ''} Attest ${LANE_LIMIT}. After inspection, use hb task fast-lane-diff ${id} --attest eligible --digest ${x.digest}${x.supportOver ? ' --reason "<why>"' : ''} --as <coordinator-or-po>`);
    }
    const actor = makeActor(opts, call.env);
    const res = write(opts, actor, (model) => {
      const { t, valid, selection, d, base, result } = inspect(model);
      const roles = [...(model.receipts.get('*') ?? []), ...valid];
      if (!coordinatorFor(model, t, actor.id) && !roleFor(model, t, 'po', actor.id)) throw refuse('only the coordinator or PO may attest the diff');
      if (opts.attest !== 'eligible') throw refuse('attestation must be eligible and match the inspected diff digest');
      if (opts.digest !== result.digest) {
        // DH-1792: say what the wrong value is; the text output opens with the two 40-character commits.
        const given = typeof opts.digest === 'string' ? opts.digest : '';
        const want = `--digest needs the 64-character digest printed after "digest" by hb task fast-lane-diff ${id}`;
        if (given && (given === base || given === d.reviewedHead)) throw refuse(`the given digest is the diff's ${given === base ? 'base' : 'head'} commit, not its digest; ${want}`);
        if (!/^[0-9a-f]{64}$/.test(given)) throw refuse(`the given digest is not 64 hexadecimal characters (it has ${given.length}); ${want}`);
        throw refuse(`the given digest is not the digest of the inspected diff, which may have changed; inspect it again with hb task fast-lane-diff ${id} and attest with its 64-character digest`);
      }
      const reason = typeof opts.reason === 'string' ? opts.reason.trim() : '';
      if (result.supportOver && !reason) throw refuse(`${result.supportOver}; attest the overage with --reason "<why>"`);
      return { message: `Attest fast lane diff for ${id}`, changes: [newReceipt('fast-lane-diff', id, { taskVersion: t.version, selection: selection.file, base, head: d.reviewedHead, digest: result.digest, attestation: 'eligible', ...(reason && { reason }) }, actor, 'coordinator')] };
    });
    // DH-2360: a landing pump lands the task itself; hb deliver would take the integration lock and hold its lane up.
    const next = pumpLanding(call.project);
    const deliver = `continue with hb deliver ${id} --as <coordinator>`;
    const pump = 'the pump lands it in its next lane';
    print(opts, { id, ledger: res.commit, next }, `Diff attested for ${id}; ${next === 'pump' ? `${pump}: a landing pump runs, so hb deliver ${id} is not needed and would hold the lane up; hb brief shows the landing`
      : next === 'unknown' ? `the pump's state could not be read: if a landing pump runs, ${pump} and hb deliver is not needed; if none runs, ${deliver}` : deliver}.`);
  },

  interpret(opts) {
    const id = opts._[0], actor = makeActor(opts, call.env);
    const usage = 'usage: interpret <id> --run R --question Q (--criterion N --answer A [--criterion M --answer B ...] --widen-scope no | --done D) --as <po>';
    if (opts.widenScope === 'yes') throw refuse('an answer that widens scope needs hb task scope-change');
    // A decision is recorded once and read by the next build as it stands, so hb never records one in other words than given.
    if (call.cleaned.length) throw refuse(`a decision is recorded only as it was given, and hb replaces paths, addresses and secrets in it; nothing recorded. Write these parts another way: ${call.cleaned.map((c) => `${c.name} would be saved as: ${shownText(c.saved)}`).join('; ')}`);
    // The i-th --criterion pairs with the i-th --answer; no pair at all means a --done answer.
    const nums = [opts.criterion ?? []].flat(), answers = [opts.answer ?? []].flat();
    if (!opts.run || !opts.question?.trim() || !(opts.done === undefined ? opts.widenScope === 'no' && nums.length && nums.length === answers.length && answers.every((a) => a?.trim()) && nums.every((n) => /^[1-9][0-9]*$/.test(n)) : opts.done?.trim() && !nums.length && !answers.length && (opts.widenScope === undefined || opts.widenScope === 'no'))) throw new Error(usage);
    const picked = nums.map(Number);
    if (new Set(picked).size !== picked.length) throw refuse('each --criterion may appear once in a call');
    const res = write(opts, actor, (model) => {
      const t = task(model, id), valid = countedReceipts(model, id).valid;
      if (!roleFor(model, t, 'po', actor.id)) throw refuse('only the PO or its recorded delegate may interpret a criterion');
      if (model.derived(id).condition === 'PAUSED') throw refuse(`${id} is paused`);
      if (picked.some((n) => !t.sections.acceptance?.[n - 1])) throw refuse('criterion does not exist on the current task version');
      // A done answer stands alone on its item; criterion answers may add criteria the item has no decision for yet.
      const earlier = valid.filter((r) => r.type === 'interpretation' && r.run === opts.run && r.question === opts.question);
      if (earlier.some((r) => opts.done !== undefined || r.done !== undefined || picked.includes(Number(r.criterion)))) throw refuse('this question already has a decision; use scope-change for a new answer');
      const lines = readRunJournal(call.project, id);
      let record, provenance, diagnostic, context, pending = [], paused = false;
      try {
        const line = lines.filter((r) => r.run === opts.run && currentWorkflow(r.workflow) === 'hornbook-task' && r.artifacts).at(-1);
        if (!line) throw new Error('no run line');
        let recordError = null;
        try { record = JSON.parse(fs.readFileSync(path.join(line.artifacts, 'run-record.json'), 'utf8')); } catch (e) { recordError = e; record = null; }
        try { provenance = JSON.parse(fs.readFileSync(path.join(line.artifacts, 'provenance.json'), 'utf8')); } catch { provenance = null; }
        // A paused run has no terminal run record; its provenance and the pending stop are its evidence, and the journal
        // line its pause wrote says so.
        paused = record ? record.status === 'paused' : line.verdict === 'paused' && !!recordError;
        if (!paused && !record) throw recordError ?? new Error('no run record');
        try { diagnostic = JSON.parse(fs.readFileSync(path.join(line.artifacts, 'implement-diagnostic.json'), 'utf8')); } catch { diagnostic = null; }
        context = JSON.parse(fs.readFileSync(path.join(line.artifacts, 'task-context.json'), 'utf8'));
        // The stop still pending after a resumed evaluation was cut short and left an interim verdict.
        try { pending = JSON.parse(fs.readFileSync(path.join(line.artifacts, 'implement-stop.json'), 'utf8')).coordinatorItems ?? []; } catch { /* no pending stop */ }
      } catch { throw refuse('cannot read the named run and its stop evidence'); }
      const questions = [...(diagnostic?.blocked !== true ? [] : Array.isArray(diagnostic.coordinatorItems) ? diagnostic.coordinatorItems : diagnostic.message?.match(/coordinator:.*?(?=; (?:coordinator|run|verify):|$)/gs) ?? []), ...(Array.isArray(pending) ? pending : [])];
      const criteria = paused ? provenance?.criteriaSnapshot : record?.provenance?.criteriaSnapshot;
      // A paused run may be pinned to a version a verified path-only or role-only change led from to the current one
      // (DH-1482); a stopped run keeps the exact version its resume needs.
      const versions = [t.version, ...(paused ? continuingVersions(model, id) : [])];
      const pinned = versions.some((v) => criteria?.version === v.slice(0, 12));
      const identified = paused
        ? provenance?.run === opts.run && criteria?.id === id && pinned
        : record.run === opts.run && ['failed', 'completed', 'cancelled'].includes(record.status) && Number.isFinite(Date.parse(record.completedAt)) && criteria?.id === id && pinned;
      if (context.id !== id || !versions.includes(context.version) || !identified || !questions.includes(opts.question)) throw refuse('the run does not contain that coordinator item on the current task version');
      const fields = { taskVersion: t.version, run: opts.run, question: opts.question };
      const changes = opts.done === undefined ? picked.map((criterion, i) => newReceipt('interpretation', id, { ...fields, criterion, answer: answers[i] }, actor, 'po')) : [newReceipt('interpretation', id, { ...fields, done: opts.done }, actor, 'po')];
      return { message: `Interpret criterion for ${id}`, changes };
    });
    print(opts, { id, ledger: res.commit }, `Interpretation recorded for ${id}${picked.length ? ` (criteri${picked.length > 1 ? 'a' : 'on'} ${picked.join(', ')})` : ''}.`);
  },

  // The selected findings and coverage a hornbook-recheck run captures (read only).
  'recheck-target'(opts) {
    const id = opts._[0];
    const subject = opts.subject;
    if (!id) throw new Error('usage: recheck-target <id> --subject task|code [--head SHA] [--covered RECEIPT] [--expect-version V] [--json]');
    if (!['task', 'code'].includes(subject)) throw new Error('--subject must be task or code');
    if (opts.head !== undefined && subject !== 'code') throw new Error('--head is only for --subject code');
    if (opts.covered !== undefined && subject !== 'code') throw new Error('--covered is only for --subject code');
    const model = load(opts);
    const t = task(model, id);
    const wanted = recheckTarget(model, t, subject, { head: opts.head, expectVersion: opts.expectVersion, repo: call.project, covered: opts.covered });
    print(opts, wanted, (x) => [
      `${x.id} ${x.subject}${x.condition ? ` (${x.condition})` : ''}`,
      `target ${x.target}`,
      ...(x.subject === 'code' ? [`covered: ${x.coveredReason}`] : []),
      ...(x.mergeScope ? [`merge scope: from ${x.mergeScope.from} (read ${x.mergeScope.merges.join(', ')} with git show --remerge-diff <merge>)`] : []),
      x.findings.length ? `${x.findings.length} selected finding(s):` : 'no selected findings',
      ...x.findings.map((f) => `${f.severity.padEnd(8)} ${f.receipt}#${f.finding} ${f.text}`),
      `${x.uncovered ? 'needs a recheck' : 'covered'}: ${x.reason}`,
      x.work ? 'work: yes' : 'work: no',
    ].join('\n'));
  },

  // Records the coordinator's confirmation of a hornbook-recheck proposal. Every check runs again on each write attempt.
  'confirm-recheck'(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    const { run, subject, digest } = opts;
    const target = opts.target;
    if (!id || !run || !target || !opts.proposal || !opts.artifacts) {
      throw new Error('usage: confirm-recheck <id> --run R --subject task|code --target V|SHA --proposal FILE --digest SHA256 --artifacts DIR --as A [--node N --node-host H --node-model M]');
    }
    if (!['task', 'code'].includes(subject)) throw new Error('--subject must be task or code');
    if (!DIGEST.test(digest ?? '')) throw new Error('--digest must be the 64-character lowercase sha256 shown when the proposal was inspected');
    const bytes = fs.readFileSync(opts.proposal);
    let loaded;
    try { loaded = JSON.parse(fs.readFileSync(path.join(opts.artifacts, 'selection.json'), 'utf8')); } catch (e) { throw new Error(`cannot read the run's selection.json: ${e.message}`); }
    const captured = subject === 'task' ? loaded.taskVersion : loaded.head;
    if (loaded.id !== id || loaded.subject !== subject || captured !== target) {
      throw new Error(`the run captured ${loaded.id ?? 'nothing'} ${loaded.subject ?? ''} ${String(captured ?? 'nothing').slice(0, 12)}, not ${id} ${subject} ${target.slice(0, 12)}; nothing recorded`);
    }
    if (!Array.isArray(loaded.findings)) throw new Error("the run's selection.json has no findings list; nothing recorded");
    const boundTo = { run, task: id, subject, ...(subject === 'task' ? { taskVersion: target } : { head: target }), selection: loaded };
    const first = checkRecheckProposal(bytes, boundTo);
    if (first.digest !== digest) throw new Error(`the proposal's sha256 is ${first.digest}, not the inspected ${digest}; inspect it again`);
    if (!first.proposal) throw new Error(first.problems.join('; '));
    // The reviewer is the workflow node that wrote the proposal; the coordinator is only who confirmed it.
    const node = opts.node ?? 'review';
    const reviewer = { kind: 'workflow-node', id: `archon:${run}:${node}`, host: opts.nodeHost ?? 'unknown', model: opts.nodeModel ?? 'unknown', session: `${run}:${node}` };
    let existing = null;
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      const globals = model.receipts.get('*') ?? [];
      const { valid } = countedReceipts(model, id);
      const prior = valid.find((r) => r.type === 'recheck' && r.run === run);
      const coverage = subject === 'code' ? recheckCoverage(model, id, loaded.findings, first.proposal.selected, target) : [];
      // The range the run captured is proof of a full read only when its reviewer said so (DH-985).
      const proven = subject === 'code' && first.proposal.wholeChangeRead === true && loaded.batchBaseline && Array.isArray(loaded.merges);
      const fields = { subject, ...(subject === 'task' ? { taskVersion: target } : { head: target }), findings: receiptFindings(first.proposal), ...(coverage.length ? { coverage } : {}), ...(proven ? { reviewedRange: { base: loaded.batchBaseline, head: target, merges: loaded.merges } } : {}), run, proposalDigest: digest, confirmedBy: actor.id, sources: recheckSources(first.proposal) };
      if (prior) {
        const same = prior.actor.id === reviewer.id && ['subject', 'proposalDigest', 'confirmedBy'].every((k) => prior[k] === fields[k])
          && prior.taskVersion === fields.taskVersion && prior.head === fields.head
          && JSON.stringify(prior.sources ?? []) === JSON.stringify(fields.sources);
        if (!same) throw new Error(`run ${run} was already confirmed in ${prior.file} with a different subject, target, digest, reviewer or coordinator`);
        existing = prior.file;
        return null;
      }
      const d = model.derived(id);
      if (d.condition === 'PAUSED') throw new Error(`${id} is paused; nothing recorded`);
      if (!coordinatorFor(model, t, actor.id)) throw new Error(`${actor.id} is not the coordinator (${holderOf(model, t, 'coordinator')}) or a delegate`);
      // A code commit does not change; resolving it again refuses only a commit that is gone.
      if (subject === 'code') resolveCommit(call.project, target);
      const current = recheckTarget(model, t, subject, { head: subject === 'code' ? target : undefined, expectVersion: subject === 'task' ? target : undefined, repo: call.project, covered: subject === 'code' ? loaded.covered?.receipt : undefined });
      const stale = freshnessProblems(loaded, current);
      if (stale.length) throw new Error(`stale recheck, nothing recorded: ${stale.join('; ')}; run hornbook-recheck again and confirm the new proposal`);
      // A full read asked for at capture still counts when only the merges are asked for now (DH-2933); the captured
      // selection's own problems refuse too, so a run asked for the merges cannot claim one.
      const wide = !loaded.mergeScope && first.proposal.wholeChangeRead === true;
      const again = checkRecheckProposal(bytes, { ...boundTo, selection: wide ? { ...current, mergeScope: null } : current });
      const problems = [...new Set([...first.problems, ...again.problems])];
      if (problems.length) throw new Error(`stale or invalid proposal, nothing recorded: ${problems.join('; ')}`);
      const receipt = newReceipt('recheck', id, attestCoverage(model, id, fields, reviewer, [], 'recheck'), reviewer, 'reviewer');
      return { message: `Recheck ${id} (${subject}) from run ${run.slice(0, 8)}`, changes: [receipt], result: receipt[0] };
    });
    const receipt = existing ?? res.result;
    print(opts, { id, run, receipt, ledger: res.commit, unchanged: !!res.unchanged }, existing ? `run ${run} was already recorded in ${existing}` : `recorded ${receipt}`);
  },

  // Records the coordinator's confirmation of a hornbook-tryout list (DH-3070): the review and the decision on its faults
  // in one write, which is what lets a blocker send a reviewed task back to repair.
  'confirm-tryout'(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    const { run, digest, proposal: file } = opts;
    if (!id || !run || !file) throw new Error('usage: confirm-tryout <id> --run R --proposal FILE --digest SHA256 [--set-aside JSON] --as A [--node-host H --node-model M]');
    const bytes = fs.readFileSync(file);
    if (sha256(bytes) !== digest) throw new Error(`the list's sha256 is ${sha256(bytes)}, not the inspected ${digest}; inspect it again; nothing recorded`);
    const list = JSON.parse(bytes);
    if (list.run !== run || list.task !== id) throw new Error(`the list is of run ${list.run} for ${list.task}, not of run ${run} for ${id}; nothing recorded`);
    // Each reason is cleaned after it is read, as a path in the JSON text could take its closing quote along.
    const given = Object.fromEntries(Object.entries(JSON.parse(opts.setAside ?? '{}')).map(([fault, reason]) => [fault, typeof reason === 'string' ? cleaned(`--set-aside ${fault}`, reason, scrub(reason)) : reason]));
    const { verdict, findings, dispositions } = tryoutDecision(list, given);
    const node = `${run}:refute`;
    const reviewer = { kind: 'workflow-node', id: `archon:${node}`, host: opts.nodeHost ?? 'unknown', model: opts.nodeModel ?? 'unknown', session: node };
    let existing = null;
    let setAside = Object.keys(given).sort();
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      if (!coordinatorFor(model, t, actor.id)) throw new Error(`${actor.id} is not the coordinator (${holderOf(model, t, 'coordinator')}) or a delegate; nothing recorded`);
      const prior = countedReceipts(model, id).valid.find((r) => r.type === 'adjudication' && r.run === run);
      if (prior) {
        // Left out again, the reasons of the first confirmation stand; other ones would be a second decision.
        const asides = prior.dispositions.filter((d) => d.disposition === 'rejected').map((d) => d.finding).sort();
        if (prior.proposalDigest !== digest || (opts.setAside && String(asides) !== String(setAside))) throw new Error(`run ${run} was already confirmed in ${prior.file} with ${asides.length ? `${asides.join(', ')} set aside` : 'no fault set aside'}; nothing recorded`);
        existing = prior.file;
        setAside = asides;
        return null;
      }
      const d = model.derived(id);
      const misfit = tryoutMisfit(d, { id, head: list.head, faults: list.faults.length, file, actor: actor.id, resume: () => resumeText(model, id) });
      if (misfit) throw new Error(misfit);
      const at = Date.now();
      const review = newReceipt('review', id, { base: d.batchBaseline, head: list.head, verdict, findings, run, proposalDigest: digest, confirmedBy: actor.id }, reviewer, 'reviewer', new Date(at).toISOString());
      // The decision follows the review it decides on, also by the clock.
      const decision = newReceipt('adjudication', id, { subject: 'code', run, proposalDigest: digest, dispositions: dispositions.map((x) => ({ receipt: review[0], ...x })) }, actor, 'coordinator', new Date(at + 1).toISOString());
      return { message: `Confirm the tryout of ${id} from run ${run.slice(0, 8)}`, changes: [review, decision], result: decision[0] };
    });
    const receipt = existing ?? res.result;
    print(opts, { id, run, receipt, setAside: setAside.length, ledger: res.commit, unchanged: !!res.unchanged }, existing ? `run ${run} was already recorded in ${existing}` : `recorded ${receipt}`);
  },

  ready(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    const said = chatWords(opts);
    const channel = opts.channel ?? said?.source;
    if (!channel) throw new Error('ready needs --channel with the PO\'s decision and where it was given');
    let sizeWarning, goalFitMissing, approved;
    let observations = [];
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      approved = null;
      if (!opts.decline) observations = taskObservations(model, id);
      // A refused decision writes nothing. The order: a parent, the actor, a paused task, then the run-text budget.
      const kids = model.children.get(id);
      if (kids) throw refuse(`${id} is a parent task; decide one of its children instead: ${kids.join(', ')}`);
      // A split parent is never approved itself, also before its first child exists (DH-269); a decline is still recorded.
      const expected = expectedChildren(t);
      if (expected && !opts.decline) throw refuse(`${id} is a split parent that expects the children ${expected.join(', ')}; create and decide those instead, or empty expected_children when the task is delivered whole`);
      // Nor is a task whose last groom left split drafts at this version before its children exist (DH-1274).
      const drafts = opts.decline ? null : lastGroomSplit(countedReceipts(model, id).valid, id, t.version, statePath(call.project, 'runs.jsonl'));
      if (drafts) throw refuse(`${id} was split by groom run ${drafts.run}: its last round holds ${drafts.count} child drafts; create the children with hb task split ${id} --run ${drafts.run} --as <po-or-coordinator>, or change the task text to deliver it whole`);
      const globals = model.receipts.get('*') ?? [];
      chatLimits(model, id, actor, said, 'po', 'decide');
      if (!roleFor(model, t, 'po', decider({ actor, said }).id)) {
        const holder = holderOf(model, t, 'po');
        throw refuse(holder
          ? `${actor.id} may not decide ${id}; only the PO (${holder}) or a delegate it recorded may`
          : `${actor.id} may not decide ${id}; the PO field is empty: ${EMPTY_PO(id)}; the task also still needs:${emptyLines(model, id)}`);
      }
      if (model.derived(id).stage === CLOSED) throw refuse(`${id} is closed; a PO decision counts only after hb task reopen ${id} --channel "<words>" --as <po>`);
      if (model.derived(id).condition === 'PAUSED') throw refuse(`${id} is paused; a PO decision counts only after the task is resumed`);
      // A bound decision names the version it approves; a task edited since then is decided again.
      if (opts.expectVersion !== undefined && t.version !== opts.expectVersion) throw refuse(`${id} is at version ${t.version}, not the expected ${opts.expectVersion}; nothing recorded`);
      // The pump's approval refuses a start hold in the ledger this write is built on, re-read on each retried write (DH-2160).
      const hold = opts.unlessHeld && !opts.decline && model.derived(id).startHold;
      if (hold) throw refuse(`${startHoldText(id, hold)}; nothing recorded`);
      // An approval that already stands for this version is not given twice; the call names it and writes nothing (DH-2161).
      if (!opts.decline && model.derived(id).gates.find((g) => g.into === 'READY')?.ok) {
        const standing = countedReceipts(model, id).valid.filter((r) => r.type === 'po-decision' && versionContinues(model, id, r.taskVersion)).at(-1);
        if (standing?.outcome === 'approve') { approved = { receipt: standing, version: t.version }; observations = []; return null; }
      }
      const { chars, budget, over, largest } = sizeOf(t, model.hb);
      if (over && !opts.decline) throw refuse(`${id} run text is ${chars} characters, over the budget of ${budget}; largest sections: ${largest.map((s) => `${s.section} ${s.chars}`).join(', ')}; tighten it or split it`);
      const finding = taskCheckFinding(t, model.hb);
      if (!opts.decline && finding.message && finding.enforcement === 'refuse') throw refuse(`${id} ${finding.message}`);
      if (!opts.decline) sizeWarning = finding.message;
      // An approval without the coordinator's goal-fit line is warned about, or refused when hb.json says goalFit "required".
      goalFitMissing = !opts.decline && !hasGoalFit(model, id);
      if (goalFitMissing && model.hb.goalFit === 'required') throw refuse(goalFitMissingText(id));
      // An approval must leave the task READY; the check reads the gate on the model the write would produce. That gate
      // no longer lists findings recorded before this approval, so the open findings are read before it is written.
      const listed = model.derived(id).open.task;
      const check = opts.decline ? undefined : (after) => {
        const gate = after.derived(id).gates.find((g) => g.into === 'READY');
        const reasons = gate.ok ? [] : [...gate.reasons];
        if (listed.length && !reasons.some((r) => r.startsWith('unadjudicated material findings'))) reasons.push(`unadjudicated material findings: ${listed.map((e) => `${e.receipt}#${e.finding}${e.deferred ? ' (deferred)' : ''}`).join(', ')}`);
        if (reasons.length) throw refuse(neverRefined(model, id, reasons) ?? notReady(id, reasons));
        for (const field of TARGET_FIELDS) assertTaskTarget(id, field, t.meta[field]);
      };
      return { message: `PO decision on ${id}`, check, changes: [newReceipt('po-decision', id, { outcome: opts.decline ? 'decline' : 'approve', taskVersion: t.version, channel, ...(said && { said }) }, actor, 'po')] };
    });
    if (approved) {
      const { receipt: r, version } = approved;
      return print(opts, { id, version, unchanged: true, approval: r.file }, `${id} is already approved at version ${version.slice(0, 12)} by ${decider(r).id} in ${r.file} (${r.at}); nothing recorded`);
    }
    if (sizeWarning) out('stderr', `warning: ${id} ${sizeWarning}\n`);
    if (goalFitMissing) out('stderr', `warning: ${goalFitMissingText(id)}\n`);
    if (observations.length) out('stderr', `note: ${id}: ${observationLines(observations).join('\n')}\n`);
    const unread = opts.decline ? [] : res.after.derived(id).unread;
    if (unread.length) out('stderr', `note: ${id}: no independent reviewer has read these parts as approved: ${unread.join(', ')}; the approval stands; for a second reading, an independent reviewer records it with hb task record ${id} recheck --file <recheck.json> --as <reviewer>\n`);
    commands.status({ ...opts, _: [id], noFetch: true, ledgerCommit: res.commit });
    printNext(opts, [id], actor, res.after);
  },

  'scope-change'(opts) {
    let owed, lost;
    control(opts, 'scope-change', (model, id, actor) => {
      decides(model, id, actor, ['po'], 'change the scope of');
      owed = model.derived(id).open.owed;
      return { reason: opts.reason, regrill: !!opts.regrill, channel: opts.channel };
    }, undefined, (after, id) => { lost = takenBack(id, owed, after); });
    out('stderr', lost);
  },

  'groom-hold'(opts) {
    const id = opts._[0];
    const reason = typeof opts.reason === 'string' ? opts.reason.replace(/\s+/g, ' ').trim() : '';
    if (!id || !reason) throw new Error('usage: groom-hold <id> --reason "<why>" [--clear] --as <coordinator or PO>');
    const cleared = !!opts.clear;
    const actor = makeActor(opts, call.env);
    write(opts, actor, (model) => {
      const d = model.derived(task(model, id).id);
      // A receipt written while the task is paused would not count (validReceipts), so none is written.
      if (d.condition === 'PAUSED') throw refuse(`${id} is paused; a groom hold is recorded only after its PO resumes it with hb task resume ${id} --channel "<words>" --as <po>`);
      // An idea may be held too, so a coordinator writing its fast-lane card keeps the pump away from its first save (DH-2281).
      if (!['IDEA', 'REFINING'].includes(d.stage)) throw refuse(`${id} is ${d.stage}; a groom hold is recorded only on an IDEA or REFINING task`);
      decides(model, id, actor, ['coordinator', 'po'], 'hold the groom of');
      return { message: `${cleared ? 'Clear the groom hold of' : 'Hold the groom of'} ${id}`, changes: [newReceipt('groom-hold', id, { reason, ...(cleared && { cleared: true }) }, actor, coordinatorFor(model, task(model, id), actor.id) ? 'coordinator' : 'po')] };
    });
    print(opts, { id, type: 'groom-hold', reason, cleared }, cleared ? `cleared the groom hold of ${id}` : `${id} is held from grooming (${reason}); clear it with hb task groom-hold ${id} --clear --reason "<why>"`);
  },
  override(opts) { control(opts, 'dependency-override', (model, id, actor) => { decides(model, id, actor, ['coordinator', 'po'], 'override'); checkDependency(model, id, opts.dependency); return { dependency: opts.dependency, reason: opts.reason, channel: opts.channel }; }); },

  async groom(opts) {
    const model = load(opts);
    const rules = await loadRules(call.project);
    const hb = model.hb;
    // Checked once, so an invalid budget or parallel setting fails even a ledger with no tasks.
    runBudget(hb);
    parallelSettings(hb);
    // A closed task is groomed only when it is named.
    const ids = opts._.length ? opts._ : [...model.tasks.keys()].sort().filter((id) => model.derived(id).stage !== CLOSED);
    const findings = [];
    for (const id of ids) {
      const t = task(model, id);
      const parent = model.children.has(id);
      for (const rule of rules) if (!(parent && rule.leafOnly)) for (const message of rule.check(t, model, hb) ?? []) findings.push({ task: id, rule: rule.id, message });
    }
    for (const e of model.errors) findings.push({ task: null, rule: e.startsWith('duplicate id') ? 'duplicate-id' : 'unreadable', message: e });
    const dir = path.join(call.project, 'backlog');
    if (fs.existsSync(path.join(dir, '.git'))) {
      const dirty = dirtyFiles(dir);
      if (dirty.length) findings.push({ task: null, rule: 'unsaved-edits', message: `unsaved edits in backlog/: ${dirty.join(', ')}` });
    }
    print(opts, { ledger: model.commit, now: model.now, rules: rules.map((r) => r.id), findings }, (x) => x.findings.map((f) => `${(f.task ?? '-').padEnd(8)} ${f.rule.padEnd(28)} ${f.message}`).join('\n') || 'no findings');
  },
};
