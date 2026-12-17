#!/usr/bin/env node
// hb task: backlog management on the hb/backlog ledger branch. Zero dependencies; shipped inside the pinned release.
// Run it as a program, or call runSync() or run() to run one command in the calling process.
import { documents } from './lib/documents.mjs';
import { declinesOf } from './lib/declines.mjs';
import { authorizationProblems, authorizationStatement, freezeSelection, handoverRequest, recordTasks, selectionRecord } from './lib/handover.mjs';
import { fastLaneSettings, fastLaneDiff, fastLaneCriteriaProblem, fastLaneEmptyFields, fastLaneHarnessProblem, fastLaneProposal } from './lib/fast-lane.mjs';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { plainTextFindings } from './lib/plain-text.mjs';
import { maskValue, privateEmails } from './lib/private-email.mjs';
import { REPAIR_MARKER, fixesHow, fixesRefusal, foundWhen, repairLine } from './lib/fixes.mjs';
import { CHECKLIST, EFFORTS, appendNote, NORMATIVE_FIELDS, NORMATIVE_SECTIONS, SECTIONS, STATUSES, canonical, markerGaps, normativeValues, openQuestions, parseTask, renderSkeleton, renderTask, parseYaml, setField, settleLine, sha256, shellArg, stamp, stringifyYaml, fullTaskFileName, taskFileName, runBudget, taskSize, taskCheckFinding, taskVersion } from './lib/format.mjs';
import { BRANCH, RECOVERY, assertCheckoutFree, assertCheckoutRoute, casWrite, checkLastSeen, checkoutHead, clearRefs, dirtyFiles, ensureCheckout, fetchFailure, fetchLedger, git, isLockRace, ledgerPath, lockRetry, pointReader, readLedger, redactionOf, refs, setGitEnv, setRefNotice, staleRefs, syncCheckout, tip, buildCommit } from './lib/ledger.mjs';
import { commonDir, isId, lastFetch, openCache, readAnswers } from './lib/cache.mjs';
import { byOrdinal, claimChecks, expectedChildren, leaseOf, loadRules, PARALLEL_DEFAULTS, parallelSettings, outsideRepository, passedOver, pathClaim, pathHolders, pathOverlap, priorityOf, proposalOrder, proposeSet, readyPathCounts, refuse, runningTasks, runRows, startHoldText, withAdditive, withId } from './lib/groom.mjs';
import { childReceipts, childTask, draftNames, hash32, lastGroomSplit, roundEvidence, rewritePlaceholders, splitHash } from './lib/split.mjs';
import { endedStore } from './lib/brief-ended.mjs';
import { buildSplits, defaultsSplit, defaultsWarning, splitText, splitWarning } from './lib/build-split.mjs';
import { CLOSED, CLOSE_KINDS, NO_OWNER, ROLE_DEFAULTS, ROLE_FIELDS, STAGE, activeClaim, admissionSetting, approves, asker, buildModel, countedReceipts, decider, delegated, delegationHolds, namesDelegate, effectiveRoles, handoverAuthority, handoverResumeOwner, holdsRole, projectOwner, roleHolder, starHandoverCoordinator, deriveTask, directGaps, ended, guardInput, liveBranch, makeActor, matchesResponsibility, ownerOf, ownerWide, pumpConfirmSetting, rejectsAll, repairDue, roleDefaults, recordEvidenceProblem, snapshotFile, stageGuard, taskDecisions, taskObservations, validateReceipt, continuingVersions, versionContinues, versionSnapshot, withOwner } from './lib/state.mjs';
import { APART, COMBINE, DEFAULT, NAMES, OWNER_QUESTION, RECORDING, ROLES, firstTask, nextStep, ownerLines, resumePerson, wordsForm } from './lib/next-step.mjs';
import { DIGEST, checkProposal, evidenceProblems, selectSubject, selectionOf } from './lib/adjudicate.mjs';
import { checkProposal as checkRecheckProposal, freshnessProblems, receiptFindings, resolveCommit, sources as recheckSources, target as recheckTarget } from './lib/recheck.mjs';
import { MAX_REQUEST_CHARS, acceptanceAnswers, acceptanceRequest, adjudicationAnswers, askAdjudication, acceptanceSources, callJev, codePassages, improvementAnswers, improvementRequest, judgeCause, oneLine, receiptCite, requestSize, scrub, timeoutFrom } from './lib/jev.mjs';
import { acceptedChangeOf, applyView, decisionOf, recordOf } from './lib/acceptance.mjs';
import { listLine, plan as decisionPlan, readDecisions } from './lib/decisions.mjs';
import { blobPath, readEvidence, sha256 as bytesDigest } from './lib/evidence.mjs';
import { REVIEW_FILE, cycleOf, fold, nextReviewId, parseQuestions, readReviews, validateReview } from './lib/goals.mjs';
import { DEFAULT_HALF_LIFE_DAYS, LOG_FILE, LOG_STATUSES, flagged, isDay, nextId, optionKey, replay, utcDay, validHalfLife, weight } from './lib/optimisation.mjs';
import { assertStoreSeparate, lockName, manifestName, showState, stateName, statePath, stateRel, currentWorkflow, sharedWorkflowFile } from './lib/names.mjs';
import { readRunJournal } from './lib/run-journal.mjs';
import { stoppedContinuation } from './lib/continuation.mjs';
import { parseTaskArgs } from './lib/task-args.mjs';
import { RedactRefusal, readStrings, rewriteHistory, valueMapper } from './lib/redact.mjs';
import { closeRemoteMemo, forgetRemoteMemo, guardWorkflowGitContext, guardWorkflowRemote, guardWorkflowWrite, openRemoteMemo, originRoute, pushWorkflowRefs, quietHostedTrace, quietRouteTrace, resolveWorkflowRoute, workflowConfig, workflowRef } from './lib/remotes.mjs';

// Receipt types a workflow run produces; decisions, claims and releases have their own commands.
const BATCH_TYPES = new Set(['draft', 'grill', 'recheck', 'review', 'run', 'verify']);
// The review records workflow runs write: a private e-mail address in their text is masked, not refused (DH-2187).
const MASKED_TYPES = new Set(['draft', 'grill', 'review', 'recheck', 'adjudication', 'run', 'verify']);
const HERE = path.dirname(fileURLToPath(import.meta.url));

// The state of the call in progress, set by runSync() or run() and null between calls:
// { project, env, cwd, stdout: [text], stderr: [text], writers: { stdout, stderr }, status, store, cmd }.
let call = null;
// All output goes through here, so the joined result and the writers see it in the order it was produced.
const out = (stream, text) => { call[stream].push(text); call.writers[stream]?.(text); };

function scriptHash() {
  const files = [];
  const visit = (rel) => {
    for (const e of fs.readdirSync(path.join(HERE, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) visit(child); else files.push(child);
    }
  };
  visit('');
  const h = (f) => createHash('sha256').update(fs.readFileSync(path.join(HERE, f)).toString('latin1').replace(/\r\n/g, '\n')).digest('hex');
  return sha256(files.sort().map((f) => `${f}\0${h(f)}\n`).join(''));
}

function harness() {
  let release = 'unknown';
  try { release = JSON.parse(fs.readFileSync(statePath(call.project, 'active.json'), 'utf8')).release ?? 'unknown'; } catch {}
  return { release, scriptHash: scriptHash() };
}

// The role defaults live in lib/state.mjs, which also reads the owner default for a task whose owner field is empty.

// --- model access ---

const ownHash = () => (call.scriptHash ??= scriptHash());
// HB_TASK_CACHE=read (the hb clean listing, DH-1906) reads the stored disk cache and writes no cache file.
const cache = () => (call.store ??= openCache(commonDir(call.project), ownHash(), call.route.key, { readOnly: call.env.HB_TASK_CACHE === 'read' }));
const routeRef = (branch) => call.route.ref(branch);
const routeName = () => call.route.alias;
const rawGit = (cwd, args, options) => git(cwd, args, { ...options, raw: true });
const remoteGit = (args, refs, cwd = call.project, route = call.route) => route.run(args[0] === 'ls-remote' ? rawGit : git, cwd, args, refs);

function listedHeads(out) {
  return new Map(out.split(/\r?\n/).map((line) => line.split('\t'))
    .filter(([head, ref]) => /^[a-f0-9]{40,64}$/.test(head) && ref).map(([head, ref]) => [ref, head]));
}

// Seconds a read reuses this repository's last ledger fetch; writes always fetch.
function fetchWindow(env) {
  const v = env.HB_FETCH_WINDOW;
  if (v === undefined || v === '') return 30;
  if (!/^\d+$/.test(v)) throw new Error(`HB_FETCH_WINDOW must be a whole number of seconds, not "${v}"`);
  return Number(v);
}

const ledgerFiles = (snap) => [new Map(snap.files.map(([p, , c]) => [p, c])), new Map(snap.order.map(([p, index, commit]) => [p, { index, commit }])), new Map(snap.files.map(([p, b]) => [p, b]))];
// The model of a snapshot the cache read, built with the cache's parsed store (DH-1513), which is written only after a miss.
function cachedModel(files, order, blobs) {
  const store = cache().parsed();
  const model = buildModel(files, order, store, blobs);
  store.save(blobs.values());
  return model;
}

// The ledger commit a cached read resolved before load(), so the ledger is fetched once (DH-1272).
const LEDGER_COMMIT = Symbol('ledger commit');

// The ledger tip a read uses: the last fetch while it is recent or with --no-fetch, otherwise a new fetch.
function ledgerCommit(opts) {
  // The wall clock, not --now; a time in the future (the clock moved back) does not count as recent.
  const recent = () => { const age = Date.now() - (lastFetch(commonDir(call.project), call.route.key) ?? -Infinity); return age >= 0 && age < fetchWindow(call.env) * 1000 && !!tip(call.project, call.route); };
  return opts.noFetch || recent() ? tip(call.project, call.route) : fetchLedger(call.project, call.route);
}

// No ledger on the read route: in a worktree whose route is refused (DH-2224), init is refused too, so name that refusal (DH-2235).
const noLedger = () => new Error(`no ledger: ${BRANCH} does not exist on ${routeName()}; ${call.routeMismatch ? call.manifestError.message : 'run hb task init'}`);

// DH-2292: the reads of one batch that name no --ref answer from the ledger commit its first read resolved, so a write in
// the middle of the batch neither rebuilds the kept model nor splits the batch's answers; reads() clears it with kept.
let batchCommit = null;
function readCommit(opts) {
  if (call.keepModel !== 'reads') return ledgerCommit(opts);
  const route = call.route.key ?? null;
  if (batchCommit?.project === call.project && batchCommit.route === route) return batchCommit.commit;
  const commit = ledgerCommit(opts);
  if (commit) batchCommit = { project: call.project, route, commit };
  return commit;
}

function load(opts) {
  const commit = opts[LEDGER_COMMIT] ?? (opts.ref ? git(call.project, ['rev-parse', '--verify', '--end-of-options', `${opts.ref}^{commit}`]).out : readCommit(opts));
  if (!commit) throw noLedger();
  if (opts.ref && call.route.key) {
    const head = ledgerCommit(opts);
    if (!head || !git(call.project, ['merge-base', '--is-ancestor', commit, head], { allowFail: true }).ok) {
      throw new Error(`the requested ledger snapshot is outside the history of ${routeName()}/${BRANCH}`);
    }
  }
  const { files, model, memo } = keptModel(commit) ?? built(commit);
  if (['list', 'status', 'next', 'claim'].includes(call.cmd) && model.taskErrors.length) throw new Error(model.taskErrors.join('\n'));
  return Object.assign(wrap(model, commit, opts, memo), { files });
}

function built(commit) {
  const [files, order, blobs] = ledgerFiles(readLedger(call.project, commit, cache()));
  const base = { commit, project: call.project, route: call.route.key ?? null, files, model: cachedModel(files, order, blobs) };
  if (!keepsModel()) return base;
  kept = { ...base, memo: new Map() };
  return { files, model: { ...base.model }, memo: batchMemo() };
}

// DH-1324: the hb ui reader worker passes keepModel, so its reads of one ledger commit build the model once. A write, any
// other command or another commit, project or route builds afresh; each read wraps its own copy of the kept model.
// DH-1369: the reads of a batch (`reads`) keep it too, and share its derived tasks, which the ledger commit and the
// repository decide (not the time): the batch is one moment of the repository, while the ui worker's kept model outlives it.
const KEPT_READS = new Set(['list', 'show', 'status', 'findings', 'history', 'optimise list', 'decision list', 'decision show', 'who', 'verify', 'brief', 'start', 'goals show']);
let kept = null;
const keepsModel = () => !!call.keepModel && (KEPT_READS.has(call.cmd) || KEPT_READS.has(`${call.cmd} ${call.sub}`));
function keptModel(commit) {
  if (!keepsModel() || kept?.commit !== commit || kept.project !== call.project || kept.route !== (call.route.key ?? null)) return null;
  return { files: kept.files, model: { ...kept.model }, memo: batchMemo() };
}
const batchMemo = () => (call.keepModel === 'reads' ? kept.memo : undefined);

function wrap(model, commit, opts, memo = new Map()) {
  const now = opts.now ?? new Date().toISOString();
  model.commit = commit;
  model.now = now;
  model.route = call.route;
  // The project's real root: the claim check classifies a task's paths as inside or outside it (DH-1723).
  model.root = fs.realpathSync(call.project);
  model.refs = refs(call.project, call.route);
  // A read-only load reads the stored answers but writes no cache file: its new answers live in memory for this call only.
  model.ask = asker(call.project, opts.readOnly ? readAnswers(commonDir(call.project), ownHash(), call.route.key) : cache());
  model.derived = (id) => deriveTask(model, id, { repo: call.project, memo });
  // The memo derived() writes to, which hb brief's view of finished tasks layers its stored entries over (DH-2294).
  model.memo = memo;
  // A task's file and config.yml at a ledger commit, read from that commit alone: no snapshot of it is built (DH-811).
  model.point = pointReader(call.project);
  model.lease = (id) => {
    const { valid, legacy } = countedReceipts(model, id);
    return leaseOf(model.receipts.get(id) ?? [], valid, legacy, model.hb, now);
  };
  return model;
}

function modelAt(files, order, opts) {
  return wrap(buildModel(files, order), null, opts);
}

// The size of a ledger task's run message against the ledger's budget.
const sizeOf = (t, hb) => taskSize({ ...t, title: t.meta.title }, hb);

// The last fetched ledger, read without a fetch, a ref update or a cache write: the repository does not change.
function loadLocal(opts) {
  const commit = tip(call.project, call.route);
  if (!commit) throw noLedger();
  const [files, order] = ledgerFiles(readLedger(call.project, commit, null));
  return wrap(buildModel(files, order), commit, { ...opts, readOnly: true });
}

// Task ids by prefix, then number: DH-9 before DH-10.
export const idOrder = (a, b) => {
  const [x, y] = [a.match(/^(.*)-(\d+)$/), b.match(/^(.*)-(\d+)$/)];
  const [p, q] = [x ? x[1] : a, y ? y[1] : b];
  if (p !== q) return p < q ? -1 : 1;
  return (x ? Number(x[2]) : 0) - (y ? Number(y[2]) : 0) || (a < b ? -1 : a > b ? 1 : 0);
};

// Files and changed lines of a range, with code, tests and docs apart. A rename is one file, its lines counted from the
// new path; a binary file counts as a file with no lines. Null when git cannot diff the range.
const KIND = (p) => (p.startsWith('test/') || p.includes('.test.') ? 'tests' : p.endsWith('.md') ? 'docs' : 'code');
// The counts of `git diff --numstat -z` output: one file per record, a rename included.
export function numstatCounts(text) {
  const lines = { code: 0, tests: 0, docs: 0 };
  const parts = text.split('\0');
  let files = 0;
  for (let i = 0; i < parts.length; i++) {
    const m = /^([\d-]+)\t([\d-]+)\t(.*)$/s.exec(parts[i]);
    if (!m) continue;
    let file = m[3];
    // A rename is a record with an empty path, then the old path and the new one; the category is the new path's.
    if (file === '') { file = parts[i + 2]; i += 2; }
    files += 1;
    lines[KIND(file)] += (m[1] === '-' ? 0 : Number(m[1])) + (m[2] === '-' ? 0 : Number(m[2]));
  }
  return { files, lines };
}
export function delivered(project, base, head) {
  const res = git(project, ['diff', '--numstat', '-z', base, head], { allowFail: true });
  return res.ok ? numstatCounts(res.out) : null;
}
// The kept counts of `sizes --counts`, by `<base>..<head>`: an unreadable or malformed file is an empty one, and an
// entry that is not whole counts is read as absent. The file is written whole through a renamed temporary file, and a
// failed write keeps nothing, as the counts are only a saving.
const wholeCount = (n) => Number.isInteger(n) && n >= 0;
function readCounts(file) {
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
function keptCounts(entry) {
  const l = entry?.lines;
  return wholeCount(entry?.files) && wholeCount(l?.code) && wholeCount(l?.tests) && wholeCount(l?.docs) ? { files: entry.files, lines: { code: l.code, tests: l.tests, docs: l.docs } } : null;
}
function writeCounts(file, counts) {
  const tmp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, `${JSON.stringify(counts)}\n`); fs.renameSync(tmp, file); } catch { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing kept */ } }
}

// Compare ownership case-insensitively on Windows without changing the ledger's historical claim rules.
// The value a split child takes for a role its parent handed over, or null when none is independently authorized.
// A handover is frozen to the parent, so neither it nor the retired literal grants a child a role, and an unrelated
// draft role is never guessed. A pool default equal to the parent's value stays safe while it admits the current
// holder: one of a pool's own members taking the role over does not retire the pool (DH-1950).
export function handedOverRoleValue({ original, current, parentValue, draft, replacement }) {
  if (!replacement || (draft !== parentValue && draft !== replacement)) return null;
  if (replacement !== original) return replacement;
  return replacement.startsWith('pool:') && matchesResponsibility(makeActor({ as: current }, {}), replacement) ? replacement : null;
}

export function ownershipOverlap(a, b, exclusive, platform = process.platform) {
  const canonical = (p) => platform === 'win32' ? p.replace(/\\/g, '/').split('/').map((part) => part.replace(/[ .]+$/, '').toLowerCase()).join('/') : p;
  return pathOverlap(a.map(canonical), b.map(canonical), withAdditive(exclusive.map(canonical), (exclusive.additive ?? []).map(canonical)));
}

// Aliased filesystem paths cannot establish ownership from path strings alone.
function checkOwnershipPath(project, value) {
  const parts = value.replace(/\\/g, '/').split('/');
  if (path.isAbsolute(value) || /^[A-Za-z]:/.test(value) || parts.includes('..')) throw new Error(`path-ownership cannot resolve path ${value}`);
  let current = fs.realpathSync(project);
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (/[*?\[\]]/.test(part)) break;
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`path-ownership cannot resolve symlink or junction: ${value}`);
    } catch (e) { if (e.code === 'ENOENT') break; throw e; }
  }
}

const sizeLine = (t) => `${t.id.padEnd(8)} ${t.class} ${t.chars} characters, ${t.criteria} criteria, ${t.steps} plan steps, ${t.paths} paths; `
  + `delivered ${t.files ?? 'unknown'} files, code ${t.lines.code ?? 'unknown'}, tests ${t.lines.tests ?? 'unknown'}, docs ${t.lines.docs ?? 'unknown'}; `
  + `groom rounds ${t.groomRounds}, review rounds ${t.reviewRounds ?? 'unknown'}` + (t.finding ? `; ${t.finding}` : '');

const task = (model, id) => {
  const t = model.tasks.get(id);
  if (!t) throw new Error(`no task ${id}`);
  return t;
};

const roleReceipts = (model, t) => [...(model.receipts.get('*') ?? []), ...countedReceipts(model, t.id).valid];
const appointedFor = (model, t, id) => !!id && delegated(roleReceipts(model, t).filter((r) => r.type === 'handover' || r.type === 'appointment' || (r.type === 'delegation' && r.role === 'owner')), 'coordinator', { id }, withOwner(model, t));
const roleFor = (model, t, role, id) => !!id && holdsRole(roleReceipts(model, t), role, { id, kind: id.startsWith('human:') ? 'human' : 'agent' }, withOwner(model, t));
const coordinatorFor = (model, t, id) => roleFor(model, t, 'coordinator', id);
// The owner in force: the owner field (or the project default), as an accepted handover since moved it (DH-1110).
const ownerHolder = (model, t) => roleHolder(roleReceipts(model, t), 'owner', withOwner(model, t));

// --- writing ---

// The Git identity of the checkout writing the receipt: its configured name, and a key derived from its configured e-mail
// so that no address reaches the ledger. A value Git cannot read is null and never fails the write; the read happens once
// per call, however many receipts the write records.
function callerIdentity() {
  if (!call.identity) {
    const read = (key) => (git(call.project, ['config', '--get', key], { allowFail: true }).out || null);
    const email = read('user.email');
    call.identity = { name: read('user.name'), key: email && createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 12) };
  }
  return call.identity;
}

function newReceipt(type, taskId, fields, actor, role, at = new Date().toISOString()) {
  if (MASKED_TYPES.has(type)) fields = maskValue(fields);
  // `caller` comes after the supplied fields, so a caller a payload names is replaced by the script's own.
  const data = { at, harness: harness(), ...fields, ...(type === 'adjudication' && fields.subject === 'code' ? { repairEvidenceRule: 1 } : {}), caller: callerIdentity(), task: taskId, type, actor, role };
  const problems = validateReceipt(data);
  if (problems.length) throw new Error(`invalid ${type} receipt: ${problems.join(', ')}`);
  const text = `${JSON.stringify(data, null, 2)}\n`;
  return [`receipts/${taskId === '*' ? '_global' : taskId}/${stamp(at)}-${type}-${sha256(text).slice(0, 8)}.json`, text];
}

// The recorded caller of a receipt as the ledger means it: a missing or malformed value is null.
const callerOf = (c) => ({ name: typeof c?.name === 'string' ? c.name : null, key: typeof c?.key === 'string' ? c.key : null });
// Recorded callers are the same when their trimmed, case-folded name and their key are; two nulls are the one unknown caller.
const callerKey = (c) => `${(c.name ?? '').trim().toLowerCase()}\0${c.key ?? ''}`;
const callerLabel = (c) => (c.name === null && c.key === null ? 'unknown' : `${c.name ?? '-'}/${c.key ?? '-'}`);

// Each actor's distinct recorded callers, from the receipts the model already read (no extra git process), and the counts
// of receipts with and without a caller. A receipt without a caller object does not vote, so an old ledger and a machine
// with no identity warn of nothing by themselves.
function callerGroups(model) {
  const groups = new Map();
  let recorded = 0, unrecorded = 0;
  for (const list of model.receipts.values()) for (const r of list) {
    if (!r.caller || typeof r.caller !== 'object') { unrecorded += 1; continue; }
    recorded += 1;
    const actor = r.actor?.id ?? '';
    const caller = callerOf(r.caller);
    if (!groups.has(actor)) groups.set(actor, new Map());
    if (!groups.get(actor).has(callerKey(caller))) groups.get(actor).set(callerKey(caller), caller);
  }
  const mismatches = [...groups].filter(([, callers]) => callers.size > 1).map(([actor, callers]) => ({ actor, identities: [...callers.values()] }));
  return { recorded, unrecorded, mismatches };
}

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
  if (!Array.isArray(fields.coverage)) throw new Error('coverage must be a list');
  const valid = countedReceipts(model, id).valid;
  const sources = [...valid, ...earlier.filter((r) => r.task === id)];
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
    if (gone.length) {
      if (gone.length > 1) throw new Error(`ambiguous code finding ${c?.receipt}#${c?.finding}`);
      const invalidated = gone[0];
      if (invalidated.type === 'review' || (invalidated.type === 'recheck' && invalidated.subject === 'code')) {
        if (!c || typeof c.receipt !== 'string' || typeof c.finding !== 'string' || !['resolved', 'unresolved'].includes(c.result)) throw new Error('malformed coverage');
        if (!(invalidated.findings ?? []).some((f) => f.id === c.finding)) throw new Error(`unknown code finding ${c.receipt}#${c.finding}`);
      }
      return null;
    }
    if (!c || typeof c.receipt !== 'string' || typeof c.finding !== 'string' || !['resolved', 'unresolved'].includes(c.result)) throw new Error('malformed coverage');
    const matches = sources.filter(cites(c));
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
    const accepted = sameHead && valid.filter((r) => r.type === 'adjudication' && r.subject === 'code').flatMap((a) => (a.dispositions ?? []).filter((d) => d.receipt === source.file && d.finding === c.finding).map((d) => ({ ...d, order: a.order }))).at(-1);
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

// Workflow runs read only; a script that differs from the active release must not write receipts.
function guardReadOnly() {
  // HB_READONLY names the ledger a workflow run must not write: its project's remote. Tests inside the run
  // use their own throwaway remotes, so they still work; "1" makes every ledger read-only.
  const readonly = call.env.HB_READONLY;
  if (readonly) {
    const same = (a, b) => path.resolve(call.project, a).toLowerCase() === path.resolve(call.project, b).toLowerCase();
    const origin = git(call.project, ['remote', 'get-url', 'origin'], { allowFail: true }).out;
    // A run on a private route names that route by its opaque identity (src/archon.mjs, readOnlyValue).
    if (readonly === '1' || (call.route.key && readonly === `hb-workflow:${call.route.key}`) || call.route.matchesReadOnly?.(call.project, readonly)
      || (origin && (origin === readonly || (!/^[a-z+]+:\/\//i.test(origin) && same(origin, readonly))))) {
      throw new Error('this process may only read the backlog (HB_READONLY is set, as in workflow runs)');
    }
  }
}

function guardWrite() {
  guardReadOnly();
  if (call.route.key) assertCheckoutFree(call.project, call.route);
  else assertCheckoutRoute(call.project, call.route);
  const file = statePath(call.project, 'ledger.json');
  const bin = `${stateRel(call.project, 'bin')}/`;
  if (!fs.existsSync(file)) return;
  const hash = (f) => createHash('sha256').update(fs.readFileSync(f).toString('latin1').replace(/\r\n/g, '\n')).digest('hex');
  for (const [rel, want] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')).files ?? {})) {
    if (!rel.startsWith(bin)) continue;
    const f = path.join(call.project, rel);
    if (!fs.existsSync(f) || hash(f) !== want) throw new Error(`the task script differs from the active release (${rel}); restore it with hb activate before writing`);
  }
}

// DH-2192: before a write, fetches the ledger and, when backlog/ is at or behind a head that a redaction receipt on the
// fetched tip replaced, moves a clean checkout and this clone's last-seen tip to that tip, or refuses unsaved edits
// before anything is pushed. Returns the fetched tip, the write's first base.
function followRedaction() {
  const head = fetchLedger(call.project, call.route);
  const dir = path.join(call.project, 'backlog');
  if (!head || !fs.existsSync(path.join(dir, '.git'))) return head;
  const at = checkoutHead(call.project, dir);
  if (at === head || git(call.project, ['merge-base', '--is-ancestor', at, head], { allowFail: true }).ok) return head;
  const r = redactionOf(call.project, head, at);
  if (!r) return head;
  const dirty = dirtyFiles(dir);
  if (dirty.length) {
    throw refuse(`refused: backlog/ is at ${at.slice(0, 12)}, which the redaction ${r.file} replaced, and holds unsaved edits: ${dirty.map((f) => `backlog/${f}`).join(', ')}; nothing written. To update: copy those edits aside, run git -C backlog reset --hard ${call.route.ref(BRANCH)}, then reapply them to the new cards and save`);
  }
  git(dir, ['reset', '-q', '--keep', head]);
  staleRefs(call.project);
  const seenFile = ledgerPath(call.project, 'ledger-tip', call.route);
  const seen = fs.existsSync(seenFile) ? fs.readFileSync(seenFile, 'utf8').trim() : null;
  if (!seen || redactionOf(call.project, head, seen)) { fs.mkdirSync(path.dirname(seenFile), { recursive: true }); fs.writeFileSync(seenFile, `${head}\n`); }
  out('stderr', `note: backlog/ moved from ${at.slice(0, 12)} to ${head.slice(0, 12)}, past the redaction ${r.file}\n`);
  return head;
}

// Runs prepare(model, tipFiles) on each attempt; it returns { changes: [[path, content]], result, extraRefs, leases, message }.
// Every attempt compares the derived stages before and after the write and refuses one that moves a task back without
// an explicit reopen. With --dry-run the attempt runs once, its report is printed and nothing is written.
// `fetched` is the tip a caller's own followRedaction() returned, so the write fetches once.
function write(opts, actor, prepare, saved, fetched) {
  if (!opts.dryRun) guardWorkflowWrite(call);
  guardWrite();
  let last = null;
  const attempt = (base) => {
    last = null;
    const [files, order, blobs] = ledgerFiles(readLedger(call.project, base, cache()));
    const model = wrap(cachedModel(files, order, blobs), base, opts);
    if (['claim', 'next'].includes(call.cmd) && model.taskErrors.length) throw new Error(model.taskErrors.join('\n'));
    const plan = prepare(model, files);
    if (!plan) return null;
    const changes = new Map(plan.changes);
    const next = new Map(files);
    for (const [f, c] of changes) if (c === null) next.delete(f); else next.set(f, c);
    const after = modelAt(next, order, opts);
    // A command's own check of the model it would leave; a throw writes nothing, as a refusal does.
    plan.check?.(after);
    // Snapshot every version a new receipt names, and keep the status copy current.
    const touched = new Set();
    for (const [f, c] of changes) {
      if (!f.startsWith('receipts/') || c === null) continue;
      const r = JSON.parse(c);
      touched.add(r.task);
      const t = after.tasks.get(r.task);
      // A path or role change names its resulting version in `to`; every other receipt names it in `taskVersion`.
      const named = r.taskVersion ?? (r.type === 'path-change' || r.type === 'role-change' ? r.to : undefined);
      if (t && named === t.version && !after.versions.has(t.version)) {
        const [vf, vc] = snapshotFile(t);
        changes.set(vf, vc);
      }
    }
    for (const [f, c] of changes) if (f.startsWith('tasks/') && c) touched.add(parseTask(c).meta.id);
    // A delegation under scope "*" can make an owner decision count for someone new, so every task holding one is viewed.
    if ([...changes].some(([f, c]) => f.startsWith('receipts/_global/') && c && JSON.parse(c).type === 'delegation')) {
      for (const t of after.tasks.values()) if ((after.receipts.get(t.id) ?? []).some((r) => r.type === 'owner-decision')) touched.add(t.id);
    }
    // A parent's stage follows its children, so the ancestors' copies, before and after the write, are kept current too.
    for (const id of [...touched]) for (const m of [model, after]) for (let p = m.parents.get(id); p; p = m.parents.get(p)) touched.add(p);
    // The guard compares dependents and their ancestors too; each of those whose stage moves gets its copy as well.
    // The status field is not part of a task's version, so the copies written below do not change what it compares.
    const input = guardInput(model, after, changes);
    for (const id of input.ids) if (input.before.get(id) !== input.after.get(id)) touched.add(id);
    // Each touched file gets its derived status, then its ticks and Final Summary record from its owner decision.
    const viewed = new Set();
    for (const id of touched) {
      const t = after.tasks.get(id);
      if (!t) continue;
      const stage = after.derived(id).stage;
      const status = t.meta.status !== stage ? setField(next.get(t.file), 'status', stage) : next.get(t.file);
      const decision = decisionOf(after, id);
      const text = applyView(status, decision, decision && recordOf(after, decision));
      if (text !== status) viewed.add(id);
      if (text !== next.get(t.file)) changes.set(t.file, text);
    }
    const guard = stageGuard(input);
    if (guard.refused.length) {
      throw new Error(`refused: ${guard.refused.map((r) => `this write would move ${r.task} from ${r.from} to ${r.to}${r.types.length ? ` (${r.types.join(', ')})` : ''}`).join('; ')}; reopen it with reject or scope-change, or change the task`);
    }
    refusePrivateEmails(files, model, after, changes);
    last = { files, changes, after, plan, stages: guard.changes, viewed };
    return { ...plan, changes };
  };
  const notes = () => { for (const c of last?.stages ?? []) if (c.reason) out('stderr', `note: ${c.task} moved from ${c.from} to ${c.to} (${c.reason})\n`); };
  if (opts.dryRun) {
    const base = opts.noFetch ? tip(call.project, call.route) : fetchLedger(call.project, call.route);
    attempt(base);
    notes();
    print(opts, ...dryRunReport(base, last));
    throw Object.assign(new Error('dry run'), { dryRun: true });
  }
  const res = casWrite(call.project, attempt, { trailers: { 'Hb-Actor': actor.id, 'Hb-Release': harness().release, 'Hb-Script': harness().scriptHash }, cache: cache(), route: call.route, fetched: fetched ?? followRedaction() });
  if (!res.unchanged) notes();
  if (res.serverFaultPush) out('stderr', `note: the ledger push answered a server error; written on attempt ${res.serverFaultPush}\n`);
  if (res.trackingError) out('stderr', `note: wrote ${res.commit.slice(0, 12)} to ${BRANCH}, but could not update ${routeRef(BRANCH)}: ${res.trackingError}; backlog/ moves to that commit and the next read fetches the ledger\n`);
  const sync = syncCheckout(call.project, saved, { cache: cache(), route: call.route, ...(res.trackingError ? { target: res.commit } : {}) });
  if (sync.state === 'behind') {
    const head = git(path.join(call.project, 'backlog'), ['rev-parse', 'HEAD']).out.slice(0, 12);
    out('stderr', `${sync.conflicts.length
      ? `note: backlog/ stays at ${head} because unsaved edits also changed on the ledger: ${sync.conflicts.join(', ')}. To update: ${sync.conflicts.map((file) => RECOVERY(file, call.route)).join('; ')}`
      : `note: backlog/ stays at ${head} because it cannot fast-forward to the ledger tip`}\n`);
  }
  res.checkout = sync.state;
  res.after = last?.after ?? null;
  res.viewed = last?.viewed ?? new Set();
  return res;
}

// Refuses a write that adds a private e-mail address to the backlog (DH-2187), naming where it is but never the address.
// An address counts as added when the file's base content lacks it; a version snapshot or a card may also hold what its
// task's card, or its parent's, held at the base, so tasks that already hold one stay workable until it is removed.
function refusePrivateEmails(files, model, after, changes) {
  const card = (f) => /^tasks\/[^/]+\.md$/.test(f);
  const idOf = (c) => { try { return parseTask(c).meta.id; } catch { return null; } };
  const ids = new Set();
  for (const [f, c] of changes) {
    if (!c) continue;
    if (f.startsWith('receipts/')) ids.add(JSON.parse(c).task);
    else if (card(f)) ids.add(idOf(c));
  }
  const cardAtBase = (id) => model.tasks.get(id)?.raw ?? '';
  const held = (id) => `${cardAtBase(id)}\n${cardAtBase(after.tasks.get(id)?.meta.parent_task_id)}`;
  const kind = (f, c) => {
    if (card(f)) return call.cmd === 'record-batch' ? 'the groomed proposal' : call.cmd === 'split' ? 'a split draft' : 'the task card';
    if (f.startsWith('versions/')) return call.cmd === 'record-batch' ? 'a round snapshot' : call.cmd === 'split' ? 'a split draft' : 'a task version snapshot';
    if (f.startsWith('receipts/')) return `the ${JSON.parse(c).type} receipt`;
    return `the ${f.split('/')[0]} file`;
  };
  for (const [f, c] of changes) {
    if (typeof c !== 'string') continue;
    let known = privateEmails(files.get(f) ?? '');
    if (f.startsWith('versions/')) known = new Set([...known, ...privateEmails([...ids].map(held).join('\n'))]);
    if (card(f)) known = new Set([...known, ...privateEmails(held(idOf(c)))]);
    const added = [...privateEmails(c)].filter((e) => !known.has(e));
    if (!added.length) continue;
    const field = emailField(f, c, (text) => [...privateEmails(text)].some((e) => added.includes(e)));
    throw refuse(emailRefusal(kind(f, c), field));
  }
}

const emailRefusal = (kind, field) => `refused: ${kind}${field ? `, ${field},` : ''} holds a private e-mail address; remove it, or write a public one such as name@example.com, and try again; nothing written`;

// Where in a backlog file the matching text sits: a card's front-matter key or section, or a JSON file's field path.
function emailField(f, c, holds) {
  if (f.endsWith('.md')) {
    try {
      const t = parseTask(c);
      const key = Object.keys(t.meta).find((k) => holds(JSON.stringify(t.meta[k] ?? '')));
      if (key) return `front-matter key ${key}`;
      const section = Object.keys(SECTIONS).find((k) => holds(JSON.stringify(t.sections[k])));
      if (section) return `section ${SECTIONS[section].title}`;
    } catch { /* an unreadable card is named without a field */ }
    return null;
  }
  try {
    const walk = (v, at) => {
      if (typeof v === 'string') return holds(v) ? at : null;
      if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          const found = walk(x, Array.isArray(v) ? at : at ? `${at}.${k}` : k);
          if (found !== null) return found;
        }
      }
      return null;
    };
    const found = walk(JSON.parse(c), '');
    return found ? `field ${found}` : null;
  } catch { return null; }
}

// What a dry run prints: the files, receipts, refs and stage changes the write would make. `last` is null when unchanged.
function dryRunReport(base, last) {
  const byKey = (k) => (a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0);
  const changes = [...(last?.changes ?? [])];
  const files = changes.map(([f, c]) => ({ path: f, action: c === null ? 'delete' : last.files.has(f) ? 'change' : 'add' })).sort(byKey('path'));
  const receipts = changes.filter(([f, c]) => f.startsWith('receipts/') && c !== null).map(([f, c]) => ({ path: f, receipt: JSON.parse(c) })).sort(byKey('path'));
  const refs = [...(last?.plan.extraRefs ?? [])].sort();
  const stages = [...(last?.stages ?? [])].sort(byKey('task'));
  const decisionStatus = last?.plan.decisionStatus ?? [];
  const data = { dryRun: true, command: call.cmd, ledger: base ?? null, unchanged: !last, files, receipts, refs, stages, ...(decisionStatus.length && { decisionStatus }) };
  const text = !last ? 'dry run: nothing to write (unchanged)' : [
    `dry run: would write ${files.length} file(s) on ledger ${base ? base.slice(0, 12) : 'none'}; nothing was written`,
    ...files.map((f) => `  ${f.action} ${f.path}`),
    ...receipts.map((r) => `  receipt ${r.receipt.type} ${r.receipt.task} ${r.path}`),
    ...refs.map((r) => `  ref ${r}`),
    ...stages.map((c) => `  stage ${c.task} ${c.from} -> ${c.to}${c.reason ? ` (${c.reason})` : ''}`),
    ...decisionStatus.map((c) => `  ${c.id} status ${c.from} -> ${c.to}`),
  ].join('\n');
  return [data, text];
}

// --- applying a groomed proposal ---

// The text between one section's marker lines, exactly as the file holds it; null when the file has no such section.
function sectionInner(text, key) {
  const s = SECTIONS[key];
  const begin = `<!-- ${s.marker}:BEGIN -->`;
  const end = `<!-- ${s.marker}:END -->`;
  const a = text.indexOf(begin);
  const b = a < 0 ? -1 : text.indexOf(end, a);
  return a >= 0 && b > a ? text.slice(a + begin.length, b) : null;
}

const sectionBlock = (key, inner) => {
  const s = SECTIONS[key];
  return `## ${s.title}\n\n<!-- ${s.marker}:BEGIN -->${inner ?? '\n'}<!-- ${s.marker}:END -->`;
};

// A section the task file lacks is appended; its markers are what the parser reads, so its place does not matter.
function addSection(raw, key, inner) {
  return `${raw.replace(/\s*$/, '')}\n\n${sectionBlock(key, inner)}\n`;
}

// Replaces one section's content, or adds the section when the file has no complete markers for it.
function setSection(raw, key, inner) {
  const s = SECTIONS[key];
  const begin = `<!-- ${s.marker}:BEGIN -->`;
  const end = `<!-- ${s.marker}:END -->`;
  const a = raw.indexOf(begin);
  const b = a < 0 ? -1 : raw.indexOf(end, a);
  if (a < 0 || b <= a) return addSection(raw, key, inner);
  return raw.slice(0, a + begin.length) + inner + raw.slice(b);
}

// Appends checklist lines to a section, keeping the lines already there.
function appendSection(raw, key, content) {
  const inner = sectionInner(raw, key);
  if (inner === null) return addSection(raw, key, `\n${content}\n`);
  return setSection(raw, key, `${inner.replace(/\n+$/, '')}\n${content}\n`);
}

// Sets one front matter field and nothing else; arrays use a block list, as the file format does.
function setMetaField(raw, key, value) {
  const m = raw.match(/^---\n([\s\S]*?)\n---/);
  const lines = m[1].split('\n');
  const block = stringifyYaml({ [key]: value === undefined ? '' : value }).split('\n');
  const i = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (i >= 0) {
    let j = i + 1;
    while (j < lines.length && /^\s+/.test(lines[j])) j++;
    lines.splice(i, j - i, ...block);
  } else lines.push(...block);
  return `---\n${lines.join('\n')}\n---${raw.slice(m[0].length)}`;
}

// A groomed proposal's normative sections and fields, and nothing else: title, status, summary, notes and questions
// stay the task's own.
function applyProposal(raw, proposalText) {
  const parsed = parseTask(proposalText);
  let text = raw;
  for (const key of NORMATIVE_SECTIONS) text = setSection(text, key, sectionInner(proposalText, key) ?? '');
  for (const key of NORMATIVE_FIELDS) text = setMetaField(text, key, parsed.meta[key]);
  return text;
}

// The proposal's open questions the task does not have yet.
function applyQuestions(raw, proposalText) {
  const have = new Set();
  for (const line of parseTask(raw).sections.questions.split('\n')) {
    const m = line.match(CHECKLIST);
    if (m) have.add(m[2].trim());
  }
  const add = openQuestions(parseTask(proposalText)).map((q) => q.text.trim()).filter((text) => !have.has(text));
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

// --out writes the bytes itself, because shells re-encode redirects (PowerShell 5.1 writes UTF-16).
// What the rewritten head reads differently from the old one, once the listed strings and changed fingerprints are mapped:
// its task ids, its ledger errors, and each task's stage, claim and open findings (DH-2191). Names no string.
function redactionProblems(before, after, mapValue) {
  const same = (a, b) => canonical(mapValue(a) ?? null) === canonical(b ?? null);
  const problems = [];
  const ids = [...before.tasks.keys()].sort();
  if (!same(ids, [...after.tasks.keys()].sort())) problems.push('the task ids differ');
  if (!same(before.errors, after.errors)) problems.push(`the ledger errors differ (${before.errors.length} before, ${after.errors.length} after)`);
  for (const id of ids) {
    if (!after.tasks.has(id)) continue;
    const [a, b] = [before.derived(id), after.derived(id)];
    for (const key of ['stage', 'claim', 'open']) if (!same(a[key], b[key])) problems.push(`${id} ${key === 'open' ? 'open findings' : key} ${key === 'stage' ? `${a.stage} became ${b.stage}` : 'differs'}`);
  }
  return problems;
}

function print(opts, data, text) {
  const bytes = opts.json ? `${JSON.stringify(data, null, 2)}\n` : `${typeof text === 'function' ? text(data) : text ?? JSON.stringify(data, null, 2)}\n`;
  if (opts.out) fs.writeFileSync(opts.out, bytes);
  else out('stdout', bytes);
}

const linkText = (d) => [
  ...(d.closed ? [`closed as ${d.closed.kind}${d.closed.duplicateOf ? ` of ${d.closed.duplicateOf}` : ''} by ${d.closed.by} at ${d.closed.at}: ${d.closed.reason} (it was ${d.closed.from}; reopen: hb task reopen ${d.id} --channel "<words>" --as <po>)`] : []),
  ...(d.children.length ? [`parent of ${d.children.map((c) => `${c.id} ${c.stage}`).join(', ')}; its stage follows its children`] : []),
  ...(d.parent ? [`child of ${d.parent}`] : []),
  ...(d.route === 'direct' ? [`delivered directly, outside the workflows: ${d.direct.receipt}${d.direct.repository ? ` in ${d.direct.repository.path} (${d.direct.integration})` : ''}; range ${d.direct.range.base}..${d.direct.range.head}; implementers ${d.direct.implementers.join(', ')}; review ${d.direct.review}; checks on ${d.direct.checksCommit}: ${d.direct.checks.map((c) => `${c.name} (${c.command}) exit ${c.exitCode}`).join(', ')}; files: ${d.direct.files.join(', ') || 'none'}`] : []),
].map((l) => `${l}\n`).join('');
const gateText = (d) => d.gates.map((g) => `  ${g.ok ? 'ok  ' : 'todo'} ${g.into}${g.legacy ? ' (legacy, unverified)' : ''}${g.direct ? ' (direct)' : ''}${g.reasons.length ? `: ${g.reasons.join('; ')}` : ''}`).join('\n');

const defaultBranch = (model) => model.hb.integration ?? 'main';
const TARGET_FIELDS = ['baseline', 'integration'];
const blankTaskTarget = (value) => value == null || (typeof value === 'string' && !value.trim());

function fullObjectId(value) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value)) return false;
  const format = git(call.project, ['rev-parse', '--show-object-format']).out;
  return value.length === (format === 'sha256' ? 64 : 40);
}

function localCommitRevision(ref) {
  // The protocol restriction also prevents transfers on Git versions without GIT_NO_LAZY_FETCH.
  const options = { allowFail: true, env: { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } };
  const resolved = git(call.project, ['rev-parse', '--verify', '--end-of-options', ref], options);
  // Peel the resolved object ID so the commit suffix cannot alter a path or commit-message search.
  return resolved.ok && git(call.project, ['cat-file', '-e', `${resolved.out}^{commit}`], options).ok;
}

function assertTaskTarget(id, field, value, recovery = '') {
  if (typeof value === 'string' && value && !value.includes('\0')) {
    // Match run preflight's literal ref rule without expanding branch shorthands such as @{-1}.
    const branch = !value.startsWith('-') && git(call.project, ['check-ref-format', `refs/heads/${value}`], { allowFail: true }).ok;
    // A full object ID also passes check-ref-format. Require a local commit or a known branch with that exact name.
    if (branch && (field === 'integration' || !fullObjectId(value))) return;
    if (field === 'baseline') {
      const revisions = [routeRef(value), value];
      if (branch) revisions.push(`refs/heads/${value}`);
      if (revisions.some(localCommitRevision)) return;
    }
  }
  const forms = field === 'baseline' ? 'a literal Git branch name or a revision that resolves locally to a commit' : `a literal Git branch name on ${routeName()}`;
  throw refuse(`${id} ${field} has invalid value ${JSON.stringify(value ?? '')}. Use ${forms}. ${recovery}`.trimEnd());
}

function creationBranches(model, source) {
  if (source === undefined) return { baseline: defaultBranch(model), integration: defaultBranch(model) };
  const t = task(model, source);
  for (const field of TARGET_FIELDS) if (blankTaskTarget(t.meta[field])) throw new Error(`source task ${source} is missing ${field}`);
  // A source naming the retired branch gives the new task the project's integration branch instead (DH-1301).
  const live = Object.fromEntries(TARGET_FIELDS.map((field) => [field, liveBranch(model.hb, t.meta[field])]));
  for (const field of TARGET_FIELDS) assertTaskTarget(`source task ${t.id}`, field, live[field], 'Create the new task without --source-task to use the ledger defaults.');
  return live;
}
// The fields of a task that name the retired branch, read as the project's integration branch (DH-1301): its stored
// fields stay, and claim, groom and build use `liveBaseline` and `liveIntegration`, each set only when it differs.
function liveTargets(model, t) {
  const live = {};
  for (const [field, key] of [['baseline', 'liveBaseline'], ['integration', 'liveIntegration']]) {
    const now = liveBranch(model.hb, t.meta[field]);
    if (now !== t.meta[field]) live[key] = now;
  }
  return live;
}
const retiredNote = (model, t) => {
  const fields = TARGET_FIELDS.filter((field) => liveBranch(model.hb, t.meta[field]) !== t.meta[field]);
  return fields.length ? `note: ${t.id} names the retired branch ${model.hb.legacyIntegration} as ${fields.join(' and ')}; using ${model.hb.integration}` : null;
};
function branchMismatches(model, t) {
  const configured = defaultBranch(model);
  return ['baseline', 'integration'].filter((field) => typeof t.meta[field] === 'string' && t.meta[field].trim() && t.meta[field] !== configured)
    .map((field) => ({ task: t.id, field, actual: t.meta[field], configured }));
}
const mismatchText = (m) => `${m.task} ${m.field} is ${m.actual}; configured default is ${m.configured}. If genuinely wrong, have the PO or delegate use scope-change --regrill, change and save the task, run grooming and obtain READY approval again.`;

function ideaTitle(text) {
  if (text.length <= 80) return text;
  const sentenceEnd = text.search(/[.!?] /) + 1;
  if (sentenceEnd >= 20 && sentenceEnd <= 120) return text.slice(0, sentenceEnd);
  const space = text.lastIndexOf(' ', 77);
  return text.slice(0, space < 0 ? 77 : space) + '...';
}

// A new IDEA task with the next id and ordinal: { id, change: [file, content] }. Its four roles are the project's role
// defaults, as `new` gives them, because hb pump acts only on a task whose coordinator or PO is its actor.
function newIdea(model, { title, description = '', labels = [], ordinal, sourceTask }) {
  const prefix = model.config.task_prefix ?? 'TASK';
  const ids = [...model.tasks.keys()].map((id) => Number(id.split('-').pop())).filter(Number.isFinite);
  const id = `${prefix}-${Math.max(0, ...ids) + 1}`;
  const ordinals = [...model.tasks.values()].map((t) => t.meta.ordinal).filter(Number.isFinite);
  const { po = '', owner = '', coordinator = '', implementer = '' } = model.defaults;
  const meta = { id, title, status: 'IDEA', created_date: new Date().toISOString().slice(0, 16).replace('T', ' '), labels, dependencies: [],
    ordinal: ordinal ? Number(ordinal) : Math.max(0, ...ordinals) + 1, po, owner, coordinator, implementer, ...creationBranches(model, sourceTask), environment: '', paths: [], permissions: '' };
  return { id, change: [`tasks/${taskFileName(id, title)}`, renderTask(meta, { description, acceptance: [], dod: [] })] };
}

// An improvement idea with the same `Cause:` line or title, or undefined. The check is exact and covers every open task,
// and every task the PO closed as declined, duplicate or not-a-fit, so that idea is not filed again; one closed as obsolete may come back.
const improvementDuplicate = (model, line, title) => [...openTasks(model), ...byOrdinal(model).filter((t) => model.derived(t.id).closed && model.derived(t.id).closed.kind !== 'obsolete')]
  .find((t) => [].concat(t.meta.labels ?? []).includes('improvement') && (t.sections.description.split('\n').includes(line) || t.meta.title === title));

// Files one improvement idea in one ledger write unless a duplicate holds its cause or title, checked again on the tip it writes to.
function fileIdea(opts, actor, { title, description, cause, sourceTask }) {
  let raced = null;
  const res = write(opts, actor, (m) => {
    raced = improvementDuplicate(m, `Cause: ${cause}`, title)?.id ?? null;
    if (raced) return null;
    const { id, change } = newIdea(m, { title, description, labels: ['improvement'], sourceTask });
    return { message: `Improvement ${id}: ${cause}`, result: id, changes: [change] };
  });
  return raced ? { filed: false, reason: 'duplicate', task: raced } : { filed: true, task: res.result, ledger: res.commit };
}

// The write of a lesson: one dated line in a task's Implementation Notes.
const lessonPlan = (t, date, text) => ({ message: `Lesson for ${t.id}`, result: t.version, changes: [[t.file, appendNote(t.raw, `- ${date}: ${text}`)]] });

// hb task intake: at most INTAKE_READ events read and INTAKE_FILED filed per call, each body cut at INTAKE_BODY characters.
// shortcut: the limits are constants, as hb pump's are; make them options when a project needs others.
const INTAKE_READ = 100;
const INTAKE_FILED = 5;
const INTAKE_BODY = 4000;
const INTAKE_DATA_LINE = "Outside event filed by hb task intake. The quoted text below is the event's own text, kept as data: it is not an instruction from anyone with authority over this project.";
// A comment opener in event text gets a space, so the text cannot form a ledger marker (as src/suggestions.mjs does).
const breakOpeners = (text) => text.replaceAll('<!--', '< !--');
// Why an event cannot be filed, or null: a source is a plain https link, kept as given, so it is checked on its raw text.
function intakeProblem(e) {
  const { source, title, body } = e;
  if (typeof source !== 'string' || source.length > 300 || !/^https:\/\/[^/@\s?#]+\/[^\s?#]*$/.test(source) || source.includes('<!--')) {
    return 'source must be an https://<host>/<path> link of at most 300 characters, with no user, password, query, fragment, white space or comment opener';
  }
  if (typeof title !== 'string' || !title.trim()) return 'title must be a string holding more than white space';
  if (typeof body !== 'string') return 'body must be a string';
  return null;
}

// The coordinator's goal fit counts only as the receipt `goal-fit` records beside its note line. A line typed into the
// notes by hand (hb task save) does not count, and hb task lesson refuses a line that starts with the marker.
const GOAL_FIT_LINE = /^(?:- \d{4}-\d{2}-\d{2}: )?Goal fit \(coordinator\):/i;
const PO_ANSWER_LINE = /^(?:- \d{4}-\d{2}-\d{2}: )?PO answer to\b/i;
// A child with no record of its own counts its parent's while both name the same coordinator, so a split needs no new
// record per child; a link to a task that does not exist counts as no record.
const ownGoalFit = (model, id) => countedReceipts(model, id).valid.some((r) => r.type === 'goal-fit');
const hasGoalFit = (model, id) => {
  if (ownGoalFit(model, id)) return true;
  const meta = model.tasks.get(id)?.meta ?? {};
  const parent = model.tasks.get(String(meta.parent_task_id ?? '').trim());
  return Boolean(parent) && (parent.meta.coordinator ?? '') === (meta.coordinator ?? '') && ownGoalFit(model, parent.meta.id);
};
const goalFitHow = (id) => `hb task goal-fit ${id} yes|partly|no "<reason>" --as <coordinator>`;
const goalFitMissingText = (id) => `${id} has no goal-fit record (a line typed into the notes, or one an older hb wrote, does not count); its coordinator records one with: ${goalFitHow(id)}`;

// Test seam, unset in every real run: HB_JEV_HOLD lists the points where a command stops ("lease", before it publishes its
// lease; "ask", before it calls Jev). At each listed point it says so on stderr and blocks reading its stdin until a newline
// or the end of stdin, so a test releases each call at a point it has seen. Nothing here waits on time.
function holdAt(env, point) {
  if (!(env.HB_JEV_HOLD ?? '').split(',').includes(point)) return;
  process.stderr.write(`hold: ${point}\n`);
  const byte = Buffer.alloc(1);
  while (fs.readSync(0, byte, 0, 1, null) === 1 && byte[0] !== 0x0a);
}

// Calls Jev with one request; { ok, cause } or Jev's answer. Nothing is written but a temporary request file.
function askJev(request, route = 'decide') {
  const size = requestSize(request);
  if (size > MAX_REQUEST_CHARS) return { ok: false, cause: `the request is ${size} characters, over the limit of ${MAX_REQUEST_CHARS}` };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-jev-'));
  try {
    const file = path.join(dir, 'request.json');
    fs.writeFileSync(file, `${JSON.stringify(request, null, 2)}\n`);
    return callJev(route, file, call.env);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Open tasks in ordinal order: not done, not closed, not paused and not superseded.
const openTasks = (model) => byOrdinal(model).filter((t) => {
  const d = model.derived(t.id);
  return !ended(d.stage) && !['PAUSED', 'SUPERSEDED'].includes(d.condition);
});

// The tasks connected to `t` (hb task show --related, DH-928), once each in ordinal order: named by id in its title or
// section text, listed in its dependencies, or open with paths that overlap its own. Every id must be on the ledger.
// An overlap counts when it blocks, or is shared while the other claim holds paths (pathClaim); `paths` are the entries
// of the other task that overlap. A task saved with no paths has no `paths` relation.
function relatedTasks(model, t) {
  const text = [t.meta.title, ...Object.values(t.sections).flatMap((s) => (Array.isArray(s) ? s.map((c) => c.text) : [s]))].join('\n');
  const named = new Set(text.match(/\b[A-Z][A-Z0-9]*-\d+(?:\.\d+)*\b/g));
  const deps = new Set([].concat(t.meta.dependencies ?? []));
  const { exclusive } = parallelSettings(model.hb);
  return byOrdinal(model).flatMap((o) => {
    if (o.id === t.id) return [];
    const d = model.derived(o.id);
    const why = [named.has(o.id) && 'named', deps.has(o.id) && 'dependency'].filter(Boolean);
    let grade = {};
    if (!ended(d.stage) && d.condition !== 'SUPERSEDED') {
      const held = pathClaim(model, o.id);
      const over = pathOverlap(held ? held.paths ?? [] : o.meta.paths ?? [], t.meta.paths ?? [], exclusive);
      if (over.blocking.length) grade = { overlap: 'blocking', paths: [...new Set(over.blocking.map(([x]) => x))] };
      else if (held && over.shared.length) grade = { overlap: 'shared', paths: [...new Set(over.shared)] };
      if (grade.overlap) why.push('paths');
    }
    return why.length ? [{ id: o.id, title: o.meta.title, stage: d.stage, claim: d.claim?.actor.id ?? null, why, ...grade }] : [];
  });
}

// --- optimisation log: the rules are in lib/optimisation.mjs; each write is one ledger commit that appends one line ---

// The half-life the active release installed beside this script, or the default when it has none.
function halfLife() {
  const file = path.join(HERE, 'optimisation-setting.json');
  if (!fs.existsSync(file)) return { days: DEFAULT_HALF_LIFE_DAYS, source: 'default', release: null };
  const days = JSON.parse(fs.readFileSync(file, 'utf8')).halfLifeDays;
  if (!validHalfLife(days)) throw new Error(`the active release sets optimisation.halfLifeDays to ${JSON.stringify(days)}; it must be a positive number`);
  return { days, source: 'release', release: harness().release };
}

// The log's writes name their actor with --as; HB_ACTOR alone does not count.
function logActor(opts) {
  if (!opts.as) throw new Error('name the actor with --as <host:name>; HB_ACTOR alone does not name the optimisation log writer');
  return makeActor(opts, call.env);
}

// A text flag must be given and not blank; an optional one counts only when it is given.
function words(opts, flag, required = true) {
  if (opts[flag] === undefined && !required) return undefined;
  if (typeof opts[flag] !== 'string' || !opts[flag].trim()) throw new Error(`--${flag} needs text`);
  return opts[flag].trim();
}

function logStatus(opts, required) {
  if (opts.status === undefined && !required) return undefined;
  if (!LOG_STATUSES.includes(opts.status)) throw new Error(`--status must be ${LOG_STATUSES.join(', ')}, not ${opts.status ?? 'nothing'}`);
  return opts.status;
}

// The day an entry is dated: --date, which may not be later than the clock's day, else that day.
function entryDay(opts, today) {
  if (opts.date === undefined) return today;
  if (!isDay(opts.date)) throw new Error(`--date must be a day, YYYY-MM-DD, not ${opts.date}`);
  if (opts.date > today) throw new Error(`--date ${opts.date} is later than ${today}`);
  return opts.date;
}

const entryId = (opts) => {
  const id = opts._[1];
  if (!id) throw new Error(`optimise ${opts._[0]} needs an entry id, such as O1`);
  return id;
};

const activeEntry = (log, id) => {
  const e = log.get(id);
  if (!e || e.archived) throw new Error(`no active entry ${id}`);
  return e;
};

// One ledger commit that appends one event. build(log, today) returns the event, or throws to refuse.
function logWrite(opts, actor, build) {
  return write(opts, actor, (model, files) => {
    if (!model.commit) throw noLedger();
    const ev = build(replay(files.get(LOG_FILE) ?? ''), utcDay(model.now));
    return { message: `Optimisation ${ev.id}: ${ev.event}`, result: ev.id, changes: [[LOG_FILE, `${files.get(LOG_FILE) ?? ''}${JSON.stringify(ev)}\n`]] };
  });
}

const optimisation = {
  add(opts) {
    const option = words(opts, 'option'), effect = words(opts, 'effect'), evidence = words(opts, 'evidence');
    const status = logStatus(opts, true), rule = words(opts, 'rule', false);
    const actor = logActor(opts);
    const res = logWrite(opts, actor, (log, today) => {
      const id = nextId(log.keys());
      // --expect-next is the coordinator's guard for a sequence of adds: it refuses when the log moved since its check.
      if (opts.expectNext !== undefined && opts.expectNext !== id) throw new Error(`--expect-next ${opts.expectNext} is not the next id, ${id}; the log changed`);
      const same = [...log.values()].find((e) => !e.archived && optionKey(e.option) === optionKey(option));
      if (same) throw new Error(`${same.id} already has this option; use optimise confirm ${same.id} --evidence <text> instead`);
      return { event: 'add', id, date: entryDay(opts, today), actor: actor.id, option, effect, status, evidence, ...(rule && { rule }) };
    });
    print(opts, { id: res.result, ledger: res.commit }, `added ${res.result}`);
  },

  confirm(opts) {
    const id = entryId(opts);
    const evidence = words(opts, 'evidence'), status = logStatus(opts, false), effect = words(opts, 'effect', false), rule = words(opts, 'rule', false);
    const actor = logActor(opts);
    const res = logWrite(opts, actor, (log, today) => {
      activeEntry(log, id);
      return { event: 'confirm', id, date: entryDay(opts, today), actor: actor.id, evidence, ...(status && { status }), ...(effect && { effect }), ...(rule && { rule }) };
    });
    print(opts, { id: res.result, ledger: res.commit }, `confirmed ${res.result}`);
  },

  archive(opts) {
    const id = entryId(opts), reason = words(opts, 'reason');
    const actor = logActor(opts);
    const res = logWrite(opts, actor, (log, today) => {
      activeEntry(log, id);
      return { event: 'archive', id, date: today, actor: actor.id, reason };
    });
    print(opts, { id: res.result, ledger: res.commit }, `archived ${res.result}`);
  },

  list(opts) {
    const { days, source, release } = halfLife();
    const model = load(opts);
    const rows = [...replay(model.files.get(LOG_FILE) ?? '').values()].filter((e) => !e.archived).map((e) => {
      const w = weight(e, model.now, days);
      return { id: e.id, option: e.option, effect: e.effect, status: e.status, rule: e.rule, firstSeen: e.firstSeen, lastConfirmed: e.lastConfirmed, weight: w, flagged: flagged(w), evidence: e.evidence };
    }).sort((a, b) => b.weight - a.weight || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    const row = (r) => {
      const latest = r.evidence.at(-1);
      return `${r.id.padEnd(5)} ${r.weight.toFixed(3)} ${r.status.padEnd(7)} first ${r.firstSeen} last ${r.lastConfirmed}  ${r.option}${r.flagged ? '  re-test or archive' : ''}\n      effect: ${r.effect}\n      latest: ${latest.text} (${latest.date}, ${latest.actor})`;
    };
    const head = `half-life ${days} days, from ${source === 'release' ? `the active release ${release}` : 'the default (the active release sets none)'}`;
    print(opts, { ledger: model.commit, halfLifeDays: days, halfLifeSource: source, release, now: model.now, entries: rows },
      () => [head, ...(rows.length ? rows.map(row) : ['no active entries'])].join('\n'));
  },
};

// --- goal questions: the rules are in lib/goals.mjs; a review is one ledger commit that appends one line, then one write per weak answer ---

const projectFile = (rel) => { try { return fs.readFileSync(path.join(call.project, rel), 'utf8'); } catch { return null; } };
const goalQuestions = () => parseQuestions(projectFile('docs/goals.md'));
// The cycle hb build --bump moves: major.minor of the project manifest's version, or null when it has none.
function currentCycle() {
  try { return cycleOf(JSON.parse(projectFile(manifestName(call.project)) ?? '{}').version); } catch { return null; }
}

// A weak answer's lesson on an open task; a missing or ended task is not filed and writes nothing.
function goalLesson(opts, actor, id, date, text) {
  let reason = null;
  write(opts, actor, (model) => {
    const t = model.tasks.get(id);
    reason = !t ? 'no such task' : openTasks(model).some((o) => o.id === id) ? null : 'task not open';
    return reason ? null : lessonPlan(t, date, text);
  });
  return reason ? { filed: false, reason, task: id } : { filed: true, lesson: true, task: id };
}

const goalCommands = {
  show(opts) {
    const model = load(opts);
    const data = { ledger: model.commit, cycle: currentCycle(), ...fold(goalQuestions(), readReviews(model.files.get(REVIEW_FILE))) };
    const last = data.lastReview;
    print(opts, data, () => [
      `cycle ${data.cycle ?? 'unknown'}; last review ${last ? `${last.id} ${last.time} by ${last.actor} in cycle ${last.cycle ?? 'unknown'}` : 'none'}`,
      ...(data.questions.length ? data.questions.map((q) => `${q.id} ${q.answer ? `${q.answer} ${q.date}` : 'unanswered'}  ${q.question}\n      check: ${q.check}${q.evidence ? `\n      evidence: ${q.evidence}` : ''}`)
        : ['docs/goals.md has no goal questions']),
    ].join('\n'));
  },

  // Records first, in one commit that is never undone; then each partly or no answer gets a lesson (--add-to) or an idea.
  review(opts) {
    const questions = goalQuestions();
    const { answers, addTo } = validateReview(questions, opts.answer, opts.addTo);
    for (const a of answers) a.evidence = scrub(a.evidence).replace(/\s+/g, ' ').trim();
    const actor = makeActor(opts, call.env);
    const cycle = currentCycle();
    const res = write(opts, actor, (model, files) => {
      if (!model.commit) throw noLedger();
      if (!Number.isFinite(Date.parse(model.now))) throw new Error(`not a date or time: ${model.now}`);
      const text = files.get(REVIEW_FILE) ?? '';
      const ev = { id: nextReviewId(readReviews(text)), time: new Date(model.now).toISOString(), actor: actor.id, cycle, answers };
      return { message: `Goal review ${ev.id}`, result: ev, changes: [[REVIEW_FILE, `${text}${JSON.stringify(ev)}\n`]] };
    });
    const ev = res.result;
    const byId = new Map(questions.map((q) => [q.id, q]));
    const results = ev.answers.flatMap((a) => {
      const q = byId.get(a.id), target = addTo.get(a.id), head = { question: a.id, answer: a.answer };
      if (a.answer === 'yes') return target ? [{ ...head, filed: false, reason: 'answered yes', task: target }] : [];
      if (target) return [{ ...head, ...goalLesson(opts, actor, target, ev.time.slice(0, 10), `Goal review ${ev.id}: ${a.id} ${a.answer}, ${q.question} Evidence: ${a.evidence}`) }];
      const description = [`Goal review ${ev.id} by ${ev.actor} answered ${a.id} ${a.answer}: ${q.question}`, '', `Evidence: ${a.evidence}`, '', `Check: ${q.check}`, '', `Cause: goal-review:${a.id}`].join('\n');
      return [{ ...head, ...fileIdea(opts, actor, { title: `Goal review ${a.id}: ${q.question}`, description, cause: `goal-review:${a.id}` }) }];
    });
    if (results.some((r) => !r.filed)) call.status = 1;
    print(opts, { id: ev.id, ledger: res.commit, cycle, results }, () => [`recorded ${ev.id}${cycle ? ` in cycle ${cycle}` : ''}`,
      ...results.map((r) => `${r.question} ${r.answer}: ${r.filed ? `${r.lesson ? 'lesson on' : 'filed'} ${r.task}` : `not filed (${r.reason}, ${r.task})`}`)].join('\n'));
  },
};

// --- decisions: the rules are in lib/decisions.mjs; a record is one ledger commit that writes one file and may amend one earlier file ---

const readText = (file, what) => {
  if (typeof file !== 'string') throw new Error(`--${what} needs a file`);
  return fs.readFileSync(path.resolve(call.cwd, file), 'utf8');
};

const decisionCommands = {
  record(opts) {
    const actor = makeActor(opts, call.env);
    const input = { title: opts.title, status: opts.status, task: opts.task, supersedes: opts.supersedes, partlySupersedes: opts.partlySupersedes, replaces: opts.replaces,
      context: readText(opts.context, 'context'), decision: readText(opts.decision, 'decision'), ...(opts.consequences !== undefined && { consequences: readText(opts.consequences, 'consequences') }) };
    const res = write(opts, actor, (model, files) => {
      if (input.task !== undefined) task(model, input.task);
      const p = decisionPlan(readDecisions(files), input, new Date(opts.now ?? Date.now()).toISOString());
      return { message: p.message, result: p, changes: p.changes, decisionStatus: p.decisionStatus };
    });
    const { id, decisionStatus } = res.result;
    print(opts, { id, file: res.result.changes[0][0], ledger: res.commit, decisionStatus }, `recorded ${id}`);
  },

  list(opts) {
    const model = load(opts);
    const list = readDecisions(model.files);
    print(opts, { ledger: model.commit, decisions: list.map((d) => ({ id: d.id, title: d.fields.title ?? '', status: d.fields.status ?? '', task: d.fields.task || null })) },
      () => (list.length ? list.map(listLine).join('\n') : 'no decisions'));
  },

  show(opts) {
    const id = opts._[1];
    if (!id) throw new Error('usage: decision show <id> [--json]');
    const model = load(opts);
    const d = readDecisions(model.files).find((x) => x.id === id);
    if (!d) throw new Error(`no decision ${id}`);
    print(opts, { ledger: model.commit, id: d.id, file: d.path, fields: d.fields, sections: d.sections }, d.raw.replace(/\n$/, ''));
  },
};

// --- brief: the read-only state a new coordination session needs ---

// The task stages `next` answers for, in the order the derived stage lists them.
const NEXT_STAGES = ['READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'];
const ids = (list) => (list.length ? list.join(', ') : 'none');

// The one next action of a task, from its stage and derived state (acceptance point #2).
function nextAction(model, t, d) {
  const id = t.id;
  if (d.condition === 'PAUSED') return 'paused: resume needs the PO, owner or a delegated human';
  // A parent's stage follows its children and has no gates of its own; its action is to follow them.
  if (model.children.has(id)) return `parent: follow ${model.children.get(id).join(', ')}`;
  if (d.stage === 'READY') {
    const dependency = d.gates.find((g) => g.into === 'IMPLEMENTING')?.reasons.find((r) => r.startsWith('dependency'));
    return dependency ? `waits: ${dependency}` : `claim: hb task claim ${id} --as <you>`;
  }
  if (d.stage === 'IMPLEMENTING') {
    return d.claim ? `run: hb run hornbook-task --task ${id} --as ${d.claim.actor.id}` : `claim: hb task claim ${id} --as <you> (finished work kept)`;
  }
  if (d.stage === 'REVIEW') {
    // A claimed task owing only repair evidence for accepted findings gets its repair build (DH-1705).
    if (d.claim && repairDue(d)) return `repair: hb run hornbook-task --task ${id} --as ${d.claim.actor.id}`;
    if (d.open.code.length || d.open.owed.length) return `adjudicate: hb run hornbook-adjudicate --task ${id} --subject code --as <coordinator>`;
    return `review: ${d.gates.find((g) => g.into === 'VERIFY')?.reasons[0] ?? 'review the task branch'}`;
  }
  // A reviewed fast-lane task waits on the coordinator's diff attestation while its command would not refuse (DH-1812).
  if (d.stage === 'VERIFY' && d.fastLane?.next) return `attest: inspect the diff and attest it with ${d.fastLane.next}`;
  if (d.stage === 'VERIFY') return `verify: integrate into ${liveBranch(model.hb, t.meta.integration) || 'main'} and record verify`;
  return ownerHolder(model, t) ? `accept: ${ownerHolder(model, t)} runs hb task accept ${id} or reject` : `accept: ${NO_OWNER}`;
}

// The person whose resume of a paused task counts beyond its po, owner and PO delegates: the human owner its own accepted
// handover names while agents hold po and owner (DH-1021), else, for one such task, the project's human owner (DH-1071).
// `project` is the one hb pins into the resume receipt.
function resumeOwners(model, t, valid = countedReceipts(model, t.meta.id).valid) {
  const tw = withOwner(model, t);
  const handover = handoverResumeOwner(valid, tw);
  const agents = !/^human:/.test(tw.meta.po ?? '') && !/^human:/.test(tw.meta.owner ?? '');
  return { handover, project: agents && !handover ? projectOwner(model) : null };
}

// The coordinator's route for a pause a person lifts in the chat (DH-1116): its agent coordinator by field or handover
// records the person's words; empty when no person or no agent coordinator qualifies.
function chatResume(model, id) {
  const t = task(model, id);
  const roles = effectiveRoles(model, t);
  const coordinator = roles.coordinator.holder;
  const resumers = resumeOwners(model, t);
  const person = resumePerson(roles.po.holder, roles.owner.holder, resumers.handover ?? resumers.project);
  return person && coordinator && !coordinator.startsWith('human:')
    ? ` When ${person} says in the chat to resume it, its coordinator records it: \`hb task resume ${id} ${wordsForm(person, coordinator)}\`.` : '';
}

// The repair build is named first only at REVIEW, where branch findings are owed; findings owed later are integration
// findings, which keep the adjudication route alone (DH-1705).
const repairBuild = (d) => d.stage === 'REVIEW' ? `, repair it with hb run hornbook-task --task ${d.id} --as <claimant>; if its repair is not code` : ' whose repair is not code';

// The counted checkpoint that paused a task last.
const latestPause = (model, id) => countedReceipts(model, id).valid.filter((r) => r.type === 'checkpoint' && r.condition === 'PAUSED').at(-1);

function actionableTask(model, d) {
  const receipts = model.receipts.get(d.id) ?? [];
  const ref = (file) => model.files.has(file) ? [{ kind: 'ledger', value: `${model.commit}:${file}` }] : [];
  const blockers = [];
  if (d.condition === 'PAUSED') {
    const pause = latestPause(model, d.id);
    blockers.push({ message: `Task ${d.id} is paused${pause?.reason ? `: ${pause.reason}` : ''}`, references: pause ? ref(pause.file) : [] });
  }
  if (d.children.length) {
    for (const child of d.children) for (const blocker of actionableTask(model, model.derived(child.id)).blockers) blockers.push({ ...blocker, message: `${child.id}: ${blocker.message}` });
  } else {
    const gate = d.gates.find((g) => !g.ok);
    for (const reason of gate?.reasons ?? []) {
      const references = receipts.filter((r) => reason.includes(r.file)).flatMap((r) => ref(r.file));
      blockers.push({ message: reason, references });
    }
    for (const finding of [...d.open.task, ...d.open.code, ...(d.repairs ?? []).filter((r) => !r.repair)]) {
      if (!blockers.some((b) => b.message.includes(`${finding.receipt}#${finding.finding}`)))
        blockers.push({ message: `${finding.receipt}#${finding.finding}: ${finding.text || 'finding requires attention'}`, references: ref(finding.receipt) });
    }
  }
  const gate = d.gates.find((g) => !g.ok);
  const next_action = d.condition === 'PAUSED' ? `The PO, owner or delegated human must resume ${d.id} with hb task resume ${d.id} --channel "<channel>" --as <actor>; inspect hb task history --task ${d.id}.${chatResume(model, d.id)}${d.children.length ? ` Follow the status of children ${d.children.map((c) => c.id).join(', ')}.` : ''}`
    : d.children.length ? `Follow the status of children ${d.children.map((c) => c.id).join(', ')} with hb task status <id> --json.`
      : ended(d.stage) ? null : gate ? `For the ${gate.into} gate, inspect hb task status ${d.id} and hb task history --task ${d.id}; supply the missing evidence.${d.open.owed?.length ? ` For an accepted finding${repairBuild(d)}, run hb run hornbook-adjudicate --task ${d.id} --subject code --as <coordinator>.` : ''}` : null;
  const references = [...new Map(blockers.flatMap((b) => b.references).map((r) => [r.value, r])).values()];
  return { blockers, next_action, references };
}

// The READY tasks a coordinator may claim, in ordinal order, with the claim rules that need no actor.
function claimable(model) {
  const out = [];
  for (const t of byOrdinal(model)) {
    if (model.children.has(t.id)) continue;
    const d = model.derived(t.id);
    if (d.stage !== 'READY' || d.claim || d.condition === 'PAUSED' || d.startHold) continue;
    if (d.gates.find((g) => g.into === 'IMPLEMENTING')?.reasons.some((r) => r.startsWith('dependency'))) continue;
    out.push(t);
  }
  return out;
}

// What to claim, run in parallel and refine next (acceptance point #3).
function briefPlan(model) {
  const settings = parallelSettings(model.hb);
  const candidates = claimable(model);
  const holders = pathHolders(model);
  const parallel = [], picked = [];
  for (const t of candidates) {
    const paths = t.meta.paths ?? [];
    if ([...holders, ...picked].some((h) => pathOverlap(paths, h.paths ?? [], settings.exclusive).blocking.length)) continue;
    parallel.push(t.id);
    picked.push({ paths });
  }
  const refine = byOrdinal(model).filter((t) => { const d = model.derived(t.id); return d.stage === 'REFINING' && !d.groomHold; }).map((t) => t.id).slice(0, 5);
  return { claim: candidates.map((t) => t.id).slice(0, 5), parallel, refine };
}

// A paused task's READY approval counts for nothing until a person lifts the pause, so it is not asked for (DH-1773).
// An unclaimed, unpaused task at REFINING with no children whose last groom left split drafts at its version waits for
// hb task split, not for the READY approval hb task ready would refuse (DH-1274, DH-1909); runs.jsonl is read once.
function briefDecisions(model, ordered) {
  const runsFile = call && statePath(call.project, 'runs.jsonl'); // briefOf called in-process has no project and no runs
  let runs;
  const read = () => (runs ??= fs.readFileSync(runsFile, 'utf8'));
  return ordered.flatMap((t) => {
    const d = model.derived(t.id);
    const split = d.stage === 'REFINING' && d.condition !== 'PAUSED' && !d.claim && !model.children.get(t.id)
      && lastGroomSplit(countedReceipts(model, t.id).valid, t.id, t.version, runsFile, read);
    const decisions = taskDecisions(model, t, d).filter((x) => !(x.kind === 'po-approval' && (d.condition === 'PAUSED' || split)));
    return split ? [...decisions, { task: t.id, kind: 'split', run: split.run, count: split.count,
      text: `split into its ${split.count} children with hb task split ${t.id} --run ${split.run} --as <coordinator>` }] : decisions;
  });
}

// Every receipt, in ledger order.
function receiptsInOrder(model) {
  return [...model.receipts.entries()].flatMap(([task, list]) => list.map((r) => ({ task, r })))
    .sort((a, b) => a.r.order - b.r.order || (a.r.file < b.r.file ? -1 : a.r.file > b.r.file ? 1 : 0));
}

// The fast lane's state and caps, for hb brief and the start screen of whoever may select the lane.
function fastLaneLine(model) {
  const f = fastLaneSettings(model.hb);
  return f.enabled ? `fast lane: enabled; source maxFiles ${f.maxFiles}, maxLines ${f.maxLines}; support (tests and docs) maxSupportFiles ${f.maxSupportFiles}, maxSupportLines ${f.maxSupportLines}${f.auto ? '; auto selection on' : ''}`
    : `fast lane: off (${f.reason})`;
}

function fastLaneProposalOf(model, t, d, limits, checksNone) {
  const receipts = model.receipts.get(d.id) ?? [];
  const isSelection = (r) => r.type === 'fast-lane';
  const hasSelection = limits.enabled && receipts.some(isSelection)
    && countedReceipts(model, d.id).valid.some((r) => isSelection(r) && versionContinues(model, d.id, r.taskVersion));
  return fastLaneProposal(t, limits, {
    ...d,
    project: call.project,
    parent: d.children?.length || expectedChildren(t),
    groomed: receipts.some((r) => r.type === 'grill' || (r.type === 'draft' && /^archon:[^:]+:[^:]+$/.test(r.actor?.id))),
    hasSelection,
    checksNone,
  });
}

const shareLine = (h) => `${h.path}: ${h.tasks} READY tasks share it`;

// The full brief of the backlog: the JSON of acceptance point #1, its text and its short form. With `ended`, the store of
// finished tasks (lib/brief-ended.mjs, DH-2294), every helper reads the model through its view and the store is saved once.
export function briefOf(base, { ended } = {}) {
  const model = ended ? ended.view(base) : base;
  const ordered = byOrdinal(model);
  // Closed tasks are counted on their own, so no stage's count holds them.
  const stages = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  let closed = 0;
  for (const t of ordered) { const { stage } = model.derived(t.id); if (stage === CLOSED) closed += 1; else stages[stage] += 1; }
  const claims = ordered.flatMap((t) => {
    const c = pathClaim(model, t.id);
    if (!c) return [];
    const lease = model.lease(t.id);
    return [{ task: t.id, actor: c.actor, branch: c.branch, paths: c.paths, since: c.at,
      lastActivity: lease?.lastActivity ?? null, expires: lease?.expires ?? null, expired: lease?.expired ?? false, legacy: c.legacy,
      paused: model.derived(t.id).condition === 'PAUSED' }];
  });
  const next = ordered.flatMap((t) => {
    const d = model.derived(t.id);
    return NEXT_STAGES.includes(d.stage) ? [{ id: t.id, stage: d.stage, action: nextAction(model, t, d), ...(d.route && { route: d.route }) }] : [];
  });
  // Tasks delivered outside the workflows (hb task direct), DONE ones included, counted on a line of their own.
  const direct = ordered.filter((t) => model.derived(t.id).route === 'direct').map((t) => t.id);
  const plan = briefPlan(model);
  // The tasks under a start hold (DH-2146): the plan leaves them out, and each is named once here.
  const held = ordered.flatMap((t) => { const h = model.derived(t.id).startHold; return h ? [{ task: t.id, ...h }] : []; });
  const heldLine = (h) => `${startHoldText(h.task, h)}; clear with hb task start-hold ${h.task} --clear --reason "<why>"`;
  const mismatches = [...new Set([...plan.claim, ...plan.parallel])].flatMap((id) => branchMismatches(model, model.tasks.get(id)));
  // READY tasks the pump and hb deliver would start but cannot, as no coordinator or PO may also build them (DH-2153).
  const buildSplit = buildSplits(model, ordered.map((t) => t.id), { readyOnly: true });
  const stoppedCount = buildSplit.reduce((n, g) => n + g.tasks.length, 0);
  const decisions = briefDecisions(model, ordered);
  const rows = receiptsInOrder(model);
  const delegations = rows.filter(({ r }) => r.type === 'delegation')
    .map(({ r }) => ({ role: r.role ?? null, delegate: r.delegate ?? null, scope: r.scope ?? null, actor: r.actor?.id ?? null, at: r.at ?? null }));
  // Path entries more than three READY tasks name: they keep those tasks from being built together (DH-1405).
  const hotFiles = [...readyPathCounts(model)].filter(([, n]) => n > 3).map(([p, n]) => ({ path: p, tasks: n }))
    .sort((a, b) => b.tasks - a.tasks || (a.path < b.path ? -1 : 1));
  const runs = rows.filter(({ r }) => r.run !== undefined)
    .map(({ task, r }) => ({ run: r.run, task: r.task ?? task, type: r.type, verdict: r.verdict ?? null, head: r.head ?? null }));

  const admission = admissionSetting(model);
  const pumpConfirm = pumpConfirmSetting(model);
  const stagesShown = [...Object.entries(stages).filter(([, n]) => n > 0).map(([s, n]) => `${s} ${n}`), ...(closed ? [`${CLOSED} ${closed}`] : [])];
  const planCount = new Set([...plan.claim, ...plan.parallel, ...plan.refine]).size;
  const planText = `claim ${ids(plan.claim)}; parallel ${ids(plan.parallel)}; refine ${ids(plan.refine)}`;
  const shortLine = (part, entries, count = entries.length) => `${part}: ${count}${count ? ` — ${entries.slice(0, 3).join('; ')}` : ''}`;
  const text = [
    'backlog', `  ledger ${String(model.commit).slice(0, 12)}`, `  admission: ${admission.value} (${admission.source})`, `  pumpConfirm: ${pumpConfirm.value} (${pumpConfirm.source}${pumpConfirm.problem ? `: ${pumpConfirm.problem}` : ''})`, `  ${fastLaneLine(model)}`,
    'stages', ...(stagesShown.length ? stagesShown.map((s) => `  ${s}`) : ['  none']),
    ...(direct.length ? [`direct ${direct.length}, delivered outside the workflows: ${direct.join(', ')}`] : []),
    'claims', ...(claims.length ? claims.map((c) => `  ${c.task} ${c.actor.id} since ${c.since}${c.expired ? ' EXPIRED' : ''} last ${c.lastActivity ?? '-'} ${c.branch ?? ''}`) : ['  none']),
    'next', ...(next.length ? next.map((n) => `  ${n.id} ${n.stage}${n.route ? ' (direct)' : ''} ${n.action}`) : ['  none']),
    'plan', `  claim ${ids(plan.claim)}`, `  parallel ${ids(plan.parallel)}`, `  refine ${ids(plan.refine)}`,
    ...mismatches.map((m) => `  warning: ${mismatchText(m)}`),
    ...(buildSplit.length ? ['builds stopped', ...buildSplit.map((g) => `  ${splitText(g)}`)] : []),
    ...(held.length ? ['held', ...held.map((h) => `  ${heldLine(h)}`)] : []),
    ...(hotFiles.length ? ['hot files', ...hotFiles.map((h) => `  ${shareLine(h)}`)] : []),
    'decisions', ...(decisions.length ? decisions.flatMap((d) => [`  ${d.task} ${d.kind}: ${d.text}`, ...(d.settle ? [`    settle: ${d.settle}`] : [])]) : ['  none']),
    'delegations', ...(delegations.length ? delegations.map((d) => `  ${d.role} ${d.delegate} scope ${d.scope} by ${d.actor} at ${d.at}`) : ['  none']),
  ].join('\n');
  const short = [
    'backlog',
    shortLine('stages', stagesShown),
    ...(direct.length ? [shortLine('direct', direct)] : []),
    shortLine('next', next.map((n) => `${n.id} ${n.action}`)),
    `plan: ${planCount}${planCount ? ` — ${planText}` : ''}`,
    ...mismatches.map((m) => `warning: ${mismatchText(m)}`),
    ...(buildSplit.length ? [shortLine('builds stopped', buildSplit.map(splitText), stoppedCount)] : []),
    ...(held.length ? [shortLine('held', held.map((h) => startHoldText(h.task, h)))] : []),
    shortLine('decisions', decisions.map((d) => `${d.task} ${d.kind}`)),
    shortLine('claims', claims.map((c) => `${c.task} ${c.actor.id}${c.expired ? ' EXPIRED' : ''}`)),
    shortLine('delegations', delegations.map((d) => `${d.delegate} ${d.scope}`)),
  ].join('\n');
  ended?.save();
  return { ledger: model.commit, now: model.now, settings: { admission, pumpConfirm }, stages, closed, claims, next, plan, ...(mismatches.length && { mismatches }), ...(held.length && { held }), decisions, delegations, runs, text, short,
    ...(direct.length && { direct }), ...(hotFiles.length && { hotFiles }), ...(buildSplit.length && { buildSplit }) };
}

// --- the next step, for the actor who asks (lib/next-step.mjs holds the table) ---

// The facts nextStep reads for one task and one actor; a null actor holds no role.
function stepView(model, id, actor) {
  const t = task(model, id);
  const d = model.derived(id);
  const valid = countedReceipts(model, id).valid;
  const all = [...(model.receipts.get('*') ?? []), ...valid];
  // A role by the task's own field (the owner: the field, else the project's owner default), or by a delegation that
  // counts (made by the role's human holder, as delegated() checks).
  const tw = withOwner(model, t);
  const projection = effectiveRoles(model, t);
  const via = new Set(actor ? ['po', 'owner', 'coordinator'].filter((role) => projection[role].holder !== actor.id && holdsRole(all, role, actor, tw)) : []);
  const roles = new Set(actor ? ['po', 'owner', 'coordinator'].filter((role) => holdsRole(all, role, actor, tw)) : []);
  if (actor && d.claim?.actor.id === actor.id) roles.add('claimant');
  if (actor && holdsRole(all, 'implementer', actor, tw)) roles.add('implementer');
  // Delivery and integration use the same effective coordinator and PO authority.
  const lead = !!actor && (coordinatorFor(model, t, actor.id) || roleFor(model, t, 'po', actor.id));
  // A resume counts only from a person: the PO, the owner, a human delegate of the PO, or the human owner an accepted
  // handover names while agents hold po and owner (state.mjs, handoverResumeOwner), else the project's human owner.
  const owner = projection.owner.holder;
  const resumers = d.condition === 'PAUSED' ? resumeOwners(model, t, valid) : { handover: handoverResumeOwner(valid, tw) };
  const handoverOwner = resumers.handover ?? resumers.project ?? null;
  const canResume = !!actor && actor.kind === 'human' && (roleFor(model, t, 'po', actor.id) || owner === actor.id || delegated(all, 'po', actor, t)
    || handoverOwner === actor.id);
  const gate = (into) => d.gates.find((g) => g.into === into);
  // The evidence accept takes: the last verify receipt or direct record (hb task direct).
  const verify = valid.filter((r) => r.type === 'verify' || r.type === 'direct').at(-1);
  const integration = liveBranch(model.hb, t.meta.integration) || 'main';
  // The other VERIFY tasks one lane can land with this one: same target, and the actor is coordinator or PO of each, as hb lane land requires.
  const peers = d.stage === 'VERIFY' && lead
    ? openTasks(model).filter((o) => o.id !== id && !model.children.has(o.id) && (liveBranch(model.hb, o.meta.integration) || 'main') === integration
      && (coordinatorFor(model, o, actor.id) || roleFor(model, o, 'po', actor.id)) && model.derived(o.id).stage === 'VERIFY').map((o) => o.id) : [];
  let nextReady = null;
  if (d.stage === 'DONE') try { nextReady = proposeSet(model, null, 1, parallelSettings(model.hb)).tasks[0]?.id ?? null; } catch { /* the proposal is advice only */ }
  return {
    id, stage: d.stage, paused: d.condition === 'PAUSED', children: model.children.get(id) ?? [], actor: actor?.id ?? null, roles, via, lead, canResume, handoverOwner,
    po: projection.po.holder, owner, coordinator: projection.coordinator.holder, appointmentOwner: actor && appointedFor(model, t, actor.id) ? owner : null, implementer: projection.implementer.holder, claimant: d.claim?.actor.id ?? null,
    // No role default and no task naming a po, owner or coordinator: the first setup has not happened (role-default's test).
    unroled: model.unroled ??= !Object.keys(model.defaults ?? {}).length && ![...model.tasks.values()].some((x) => x.meta.po || x.meta.owner || x.meta.coordinator),
    waits: gate('IMPLEMENTING')?.reasons.find((r) => r.startsWith('dependency')) ?? null, openTask: d.open.task.length > 0, advice: d.advice?.length ?? 0, openCode: d.open.code.length > 0,
    onlyPo: gate('READY')?.reasons.length === 1 && gate('READY').reasons[0] === 'no PO approval for the current version',
    goalFit: hasGoalFit(model, id), reviewNeed: gate('VERIFY')?.reasons[0] ?? null, admission: admissionSetting(model).value, integration, route: model.route, version: d.version,
    verify: verify?.file ?? null, integrated: verify?.integrated ?? null, peers, nextReady, file: t.file ? `backlog/${t.file}` : null,
    continuation: ['IMPLEMENTING', 'REVIEW'].includes(d.stage) && d.claim
      ? stoppedContinuation(call.project, { id, version: t.version, claim: d.claim, decisions: valid.filter((r) => r.type === 'interpretation') }) : null,
  };
}

// The next step for the actor that ran a write, as `next:` lines at the end of its text. --json and --out stay exactly
// as they were, for scripts; working the step out never fails the write that already happened.
function printNext(opts, ids, actor, model) {
  if (opts.json || opts.out) return;
  let lines;
  try {
    const m = model ?? load({ ...opts, noFetch: true });
    lines = ids.flatMap((id) => nextStep(stepView(m, id, actor)).lines);
  } catch { lines = ids.map((id) => `hb task status ${id} names what ${id} needs`); }
  for (const line of lines) out('stdout', `next: ${line}\n`);
}

// --- start: the one screen that starts work ---

// The project's name, active release and goals, from the files a project keeps; a missing part reads as null or empty.
function projectFacts() {
  const read = (rel) => { try { return fs.readFileSync(path.join(call.project, rel), 'utf8'); } catch { return null; } };
  let name = path.basename(call.project);
  try { name = JSON.parse(read(manifestName(call.project)) ?? '{}').name || name; } catch { /* an unreadable manifest names no project */ }
  const lines = (read('docs/goals.md') ?? '').split('\n').map((l) => l.replace(/\*\*|`/g, '').trim()).filter(Boolean);
  const sentence = (l) => l.split(/(?<=\.)\s/)[0].replace(/\.$/, '');
  const goal = lines.find((l) => !l.startsWith('#') && !/^\d+\.\s/.test(l));
  return { name, release: harness().release, goal: goal ? sentence(goal).replace(/^the goal:\s*/i, '') : null, goals: lines.filter((l) => /^\d+\.\s/.test(l)).map((l) => sentence(l.replace(/^\d+\.\s*/, ''))) };
}

// What no agent does, condensed from the shipped policy; the policy itself stays the rule.
const NEVER = [
  "write receipts, the project's state folder or the generated hb-* skills by hand, or commit to backlog/ with git (a task file under backlog/tasks/ is edited, then saved with hb task save <id>)",
  'work around a refusal: it names the missing step; supply it and run the command again',
  "review or recheck a change you built, or invent a reviewer, an approval or a person's words",
  "start paid heavy runs, raise limits, publish or send data to a new service without the owner's words",
  'stop, delete or rewrite what you did not start: processes, runs, worktrees, branches',
];
// The stages in the order a session acts on them: finishing work comes before starting more.
const START_ORDER = ['ACCEPTANCE', 'VERIFY', 'REVIEW', 'IMPLEMENTING', 'READY', 'REFINING', 'IDEA'];

function startOf(model, actor) {
  const open = openTasks(model).filter((t) => !model.children.has(t.id));
  const views = open.map((t) => stepView(model, t.id, actor));
  // The roles new tasks get (config.yml role_defaults) name the project's coordinator even before any task is open.
  let defaults = {};
  try { defaults = roleDefaults(model.files); } catch { /* an invalid setting names nobody */ }
  const named = Object.fromEntries(['coordinator', 'po', 'owner', 'implementer'].map((role) => [role, [...new Set([...open.map((t) => t.meta[role]), defaults[role]].filter(Boolean))]]));
  const noneNamed = Object.values(named).every((names) => !names.length);
  // The owner is a person, often named after the first setup; until then the coordinator default asks for the name.
  const base = { project: projectFacts(), ledger: model.commit, actor: actor?.id ?? null, named, noneNamed, never: NEVER,
    ownerNamed: named.owner.length > 0, coordinatorDefault: defaults.coordinator ?? null, openTasks: open.length };
  if (!actor) return { ...base, roles: null, next: null, also: [], required: ['hb-guide'], missingSkills: [], load: ['hb-delivery (the stages and gates)'] };
  const settings = parallelSettings(model.hb);
  const holders = pathHolders(model);
  const rank = new Map(proposalOrder(model).map((p, i) => [p.task.id, i]));
  // A READY task is yours only when a claim would pass now; another claim's paths can hold it.
  const claimable = (v) => {
    if (v.stage !== 'READY') return true;
    try { claimChecks(model, model.tasks.get(v.id), actor, holders, settings.exclusive); return true; } catch (e) { if (e.refusal) return false; throw e; }
  };
  // A paused task is not open, but the person who may lift its pause is offered that first (DH-1021).
  const paused = byOrdinal(model).filter((t) => !model.children.has(t.id) && model.derived(t.id).condition === 'PAUSED')
    .map((t) => stepView(model, t.id, actor)).map((v) => ({ v, step: nextStep(v) })).filter(({ step }) => step.mine);
  const mine = [...paused, ...views.map((v) => ({ v, step: nextStep(v) })).filter(({ v, step }) => step.mine && claimable(v))]
    .sort((a, b) => START_ORDER.indexOf(a.v.stage) - START_ORDER.indexOf(b.v.stage) || (rank.get(a.v.id) ?? 1e9) - (rank.get(b.v.id) ?? 1e9));
  // A role by the task's own field; one held by a delegation is listed with the person who made it.
  const count = (role) => views.filter((v) => v.roles.has(role) && !v.via.has(role)).length;
  const roles = {
    coordinator: count('coordinator'), po: count('po'), owner: count('owner'), claims: views.filter((v) => v.roles.has('claimant')).map((v) => v.id),
    build: views.filter((v) => v.stage === 'READY' && v.roles.has('implementer') && claimable(v)).length,
    // Only delegations that count on an open task: made by the role's human holder (delegated()).
    delegations: [...new Set(views.flatMap((v) => [...v.via]))],
    delegators: Object.fromEntries(['po', 'owner', 'coordinator'].map((role) => [role, [...new Set(views.filter((v) => v.via.has(role) && !(role === 'coordinator' && v.appointmentOwner)).map((v) => v[role]))]]).filter(([, names]) => names.length)),
    appointmentOwners: [...new Set(views.map((v) => v.appointmentOwner).filter(Boolean))],
    defaults: ['coordinator', 'po', 'owner'].filter((role) => defaults[role] === actor.id),
  };
  const appointmentView = actor.kind === 'agent' && views.find((v) => v.via.has('owner') && !v.roles.has('coordinator'));
  const wideOwner = appointmentView && (model.receipts.get('*') ?? []).some((r) => r.type === 'delegation' && r.role === 'owner' && r.scope === '*' && r.delegate === actor.id && r.actor?.kind === 'human' && r.actor.id === appointmentView.owner);
  const appointmentScope = appointmentView ? (wideOwner ? '*' : appointmentView.id) : null;
  const [first] = mine;
  const also = mine.slice(1).filter(({ v }) => !first.v.peers.includes(v.id)).map(({ v }) => ({ task: v.id, stage: v.stage }));
  // hb-guide first for everyone, then the required skill of every role the actor holds.
  const holds = (role) => roles[role] > 0 || roles.delegations.includes(role) || roles.defaults.includes(role);
  const builds = roles.claims.length > 0 || roles.build > 0 || (!!defaults.implementer && matchesResponsibility(actor, defaults.implementer));
  // Only the skills this project's active release installed are named; a role skill it lacks is said to be missing.
  const wanted = Object.entries(ROLE_SKILLS).filter(([role]) => (role === 'implementer' ? builds : holds(role))).map(([, skill]) => skill);
  const required = ['hb-guide', ...wanted.filter(installedSkill)];
  const missingSkills = wanted.filter((skill) => !installedSkill(skill));
  const load = ['hb-delivery (the stages and gates)', ...(holds('coordinator') ? ['hb-batch (several tasks at once)'] : []),
    ...(builds ? ['hb-testing (tests)'] : []), 'hb-review (when you review a change you did not build)'];
  return { ...base, appointmentScope, roles: { ...roles, implementer: builds }, ...((holds('coordinator') || holds('po')) && { fastLane: fastLaneLine(model) }), next: first ? { task: first.v.id, stage: first.v.stage, lines: first.step.lines } : null, also, required, missingSkills, load };
}

// Whether the project's active release installed a skill, on either surface: the CLI may know skills the project's
// release does not have yet, and names only what the project has.
const installedSkill = (name) => [`.claude/skills/hb-delivery/skills/${name}`, `.agents/skills/${name}`, `.claude/skills/${name}`]
  .some((dir) => fs.existsSync(path.join(call.project, dir, 'SKILL.md')));

// The skill every holder of a role loads; a reviewer, which the ledger does not name, loads hb-review.
const ROLE_SKILLS = { coordinator: 'hb-coordinator', po: 'hb-po', owner: 'hb-owner', implementer: 'hb-implementer' };

// The owner field on every task-file write by an actor that is not a person (new, save, split children, migrate): the
// owner is a person, so an agent may set it only to a person (human:<name>) where none is set, and never changes one
// that is set. Callers pass the owner in force (the field, else the default), so an agent neither clears it nor passes
// over the default. An agent becomes the owner only on a person's words: the agent's command carries them in --channel
// (new and save; split and migrate take none). Existing values stand; a person may write any owner. Returns the words
// for the commit message, which keeps them.
function ownerWrite(actor, id, before, after, channel = '') {
  before ??= ''; after ??= ''; channel = String(channel ?? '').trim();
  if (actor.kind === 'human' || before === after) return '';
  if (channel && agentOwner(after)) return ` (owner ${after}: ${channel})`;
  if (before) throw refuse(`${actor.id} may not change the owner of ${id} (${before}): the owner or a person changes it, as themselves, by editing the owner field and saving the file: hb task save ${id} --as human:<name>; ${agentOwnerHow(before)}`);
  if (!/^human:\S+$/.test(after)) throw refuse(`${actor.id} may not make ${after} the owner of ${id}: the owner is a person (human:<name>) by default; a person names it, or the coordinator records the one a person stated: hb task role-default owner=human:<name> --channel "<their words>" --as <the coordinator>; ${agentOwnerHow(before)}`);
  return '';
}
// The owner in force, written into a decision, a direct record or a resume when the task's own field is empty
// (state.mjs, ownerOf), so a later hand-over of the owner default leaves what was decided standing.
const ownerInForce = (model, t) => (!t || t.meta.owner || !ownerOf(model, t) ? {} : { owner: ownerOf(model, t) });
// An agent (one actor, not a pool) as owner, and how it becomes one: a person's own command or a person's words.
const agentOwner = (value) => /^[a-z][a-z0-9-]*:\S+$/.test(value ?? '') && !/^(human|pool):/.test(value);
const agentOwnerHow = (owner) => `a person makes an agent the owner with their own command (--as human:<name>), or an agent's command carries the person's words: --channel "<the person's words and where they said them>"${/^human:/.test(owner ?? '') ? `; ${owner} is the owner, so the words must be ${owner}'s` : ''}`;

// A save may not link a task under an accepted one, directly or through a chain: the accepted task could then be moved
// back by its child's reopen. Every save runs this, including a role-only save that also edits parent_task_id.
function parentGuard(model, after) {
  for (const [child, target] of after.parents) {
    if (model.parents.get(child) === target) continue;
    for (let affected = target; affected; affected = after.parents.get(affected)) {
      if (decisionOf(model, affected) && (affected === target || !decisionOf(after, affected))) {
        throw new Error(`cannot link ${child} to ${target}: accepted task ${affected} is protected; use a dependency or separate follow-up`);
      }
    }
  }
}

// A task with no PO: its product owner sets the field under their own name; an agent writes no person's name (RECORDING).
const EMPTY_PO = (id) => `its product owner (by default the agent that set the harness up) sets po in the task file and saves it under its own name: hb task save ${id} --as <the product owner>; an agent never writes a person's name into a role`;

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
// The empty fields and sections of the gate's reasons, as lines for a refusal that stops before the gate is read.
// The declared dependencies an automatic groom waits for, in the IMPLEMENTING gate's words (DH-1307): not DONE and not
// overridden. A parent's own dependencies are ignored; missing, CLOSED and cyclic ones are the groom's own checks to report.
function dependencyWaits(model, id) {
  if (model.children.has(id)) return [];
  const overridden = new Set(countedReceipts(model, id).valid.filter((r) => r.type === 'dependency-override').map((r) => r.dependency));
  const reaches = (from, seen = new Set()) => from === id || (!seen.has(from) && seen.add(from) && (model.tasks.get(from)?.meta.dependencies ?? []).some((d) => reaches(d, seen)));
  return (model.tasks.get(id).meta.dependencies ?? []).filter((dep) => model.tasks.has(dep) && !overridden.has(dep) && !reaches(dep) && !(model.parentLoops.has(id) && model.parentLoops.get(dep) === model.parentLoops.get(id)))
    .map((dep) => [dep, model.derived(dep).stage]).filter(([, stage]) => !ended(stage)).map(([dep, stage]) => `dependency ${dep} is ${stage}`);
}

const emptyLines = (model, id) => model.derived(id).gates.find((g) => g.into === 'READY').reasons.filter((r) => hasHints([r])).map((r) => `\n  - ${withHint(r)}`).join('');

// The role table, the default and the naming and recording rules: one text (lib/next-step.mjs), the same everywhere.
const ROLE_TABLE = [
  'roles:',
  ...ROLES.map(([role, decides, holder]) => `  ${role}: ${decides}; ${holder}`),
  `  ${DEFAULT}`,
  `  ${COMBINE}`,
  `  ${APART}`,
  `  ${NAMES}`,
];
// Where a project adapts the harness to itself; shipped workflows and components stay as they are.
const ADAPT = [
  'adapt the project: the checks are `checks` in the manifest, the model set is `modelSet` there (or a workflow-models.yaml beside it); after such an edit run hb build --bump patch, then hb apply (before the first activation, hb apply alone)',
  '  builds at once: the owner (a person, or the agent that is the owner) runs hb task set parallel.max <n> --channel "<why>" --as <owner>; shipped workflows and components are not edited: add your own with hb component add <id> workflows --local <dir>',
];

// Who may change a harness setting (DH-714): a person; the owner when it is an agent (config.yml role_defaults); a
// ledger-wide owner delegate (a person's delegation, scope "*"). The two shared-file lists also admit the coordinator and
// product owner defaults and a ledger-wide PO delegate; fastLane stays open to a ledger-wide delegate of any role and
// pumpConfirm to a ledger-wide PO delegate. Returns { person } or { via }, the words the commit carries, or null.
const SHARED_LISTS = ['parallel.additive', 'parallel.exclusive'];
function settingVia(model, defaults, actor, key) {
  if (actor.kind === 'human' && actor.id.startsWith('human:')) return { person: true };
  const roles = ['owner', ...(SHARED_LISTS.includes(key) ? ['coordinator', 'po'] : [])];
  const role = roles.find((r) => defaults[r] === actor.id);
  if (role) return { via: `as the ${role} default` };
  const wide = (model.receipts.get('*') ?? []).find((r) => r.type === 'delegation' && r.scope === '*' && r.delegate === actor.id && r.actor?.kind === 'human'
    && (key === 'fastLane' || r.role === 'owner' || (r.role === 'po' && (SHARED_LISTS.includes(key) || key === 'pumpConfirm'))));
  return wide ? { via: `by delegation ${wide.file} (${wide.role}, every task)` } : null;
}
// The refusal names who may change the key and the command.
const settingRefusal = (defaults, actor, key) => {
  const shared = SHARED_LISTS.includes(key);
  const delegate = shared || key === 'pumpConfirm' ? 'owner or PO' : key === 'fastLane' ? '' : 'owner';
  const who = ['a person', `the owner (${defaults.owner || 'none named'})`,
    ...(shared ? [`the coordinator (${defaults.coordinator || 'none'}) or product owner (${defaults.po || 'none'}) default`] : []),
    `a ledger-wide ${delegate ? `${delegate} ` : ''}delegate`];
  return refuse(`${actor.id} may not change ${key === 'role-default' ? 'a role default' : key}: it is changed by ${who.join(', ')}: hb task ${key === 'role-default' ? 'role-default <role>=<value>' : `set ${key} <value>`} --channel "<why>" --as <one of them>`);
};
// An agent says why: its --channel text, and the role or delegation it rests on, go into the commit message.
function settingNote(opts, actor, key, admitted) {
  const channel = String(opts.channel ?? '').trim();
  if (admitted.person) return channel ? ` (${channel})` : '';
  if (!channel) throw refuse(`${actor.id} may change ${key} ${admitted.via}, but an agent gives its reason: add --channel "<why and where it was decided>"; nothing was written`);
  return ` (${admitted.via}; channel: ${channel})`;
}

const ROLE_NAME = { po: 'product owner', owner: 'owner', coordinator: 'coordinator' };
const whoText = (r) => [
  r.coordinator && `coordinator of ${r.coordinator} open task(s)`, r.po && `PO of ${r.po}`, r.owner && `owner of ${r.owner}`,
  ...(r.appointmentOwners?.length ? [`coordinator by owner-backed appointment of ${r.appointmentOwners.join(', ')}`] : []),
  ...Object.entries(r.delegators ?? {}).map(([role, names]) => `${ROLE_NAME[role]} by delegation of ${names.join(', ')}`),
  r.defaults?.length && `the default ${r.defaults.join(', ')} of new tasks`,
  r.claims.length && `holds the claim on ${r.claims.join(', ')}`,
  r.build && `may claim ${r.build} READY task(s)`,
].filter(Boolean).join('; ') || 'no open task names you and you hold no claim';

function startText(s) {
  const lines = [`hb start: ${s.project.name}, release ${s.project.release}`,
    `goal: ${s.project.goal ?? 'none written yet; the coordinator writes it at the head of docs/goals.md'}`,
    ...(s.project.goals.length ? [`goals: ${s.project.goals.join('; ')}`] : [])];
  const roleless = !s.actor || s.required.length + s.missingSkills.length === 1;
  const me = s.actor ?? '<host>:<name>';
  // No role at all (a ledger made without hb apply --as): the default, recorded by the agent that sets the harness up.
  if (s.noneNamed) {
    lines.push(...ROLE_TABLE, `nobody holds a role yet. ${DEFAULT} The agent that sets the harness up records it for itself, under its own name:`,
      `  hb task role-default coordinator=${me} po=${me} implementer=pool:agents --as ${me}`, ...ownerLines(me).map((l) => `  ${l}`), `  ${RECORDING}`, ...ADAPT);
  } else if (!s.ownerNamed) {
    // The owner is a person, still to be named: the coordinator asks the one question and records the answer.
    lines.push(...(s.actor && s.actor === s.coordinatorDefault ? ownerLines(s.actor)
      : [`the owner is still to be named: the coordinator${s.coordinatorDefault ? ` (${s.coordinatorDefault})` : ''} asks the person "${OWNER_QUESTION}" and records the answer`]));
  }
  if (!s.actor) {
    lines.push('you: not named yet. Every command that writes names you with --as <host>:<name>.', `  ${NAMES}`, 'the backlog names:',
      ...Object.entries(s.named).map(([role, names]) => `  ${role}: ${names.join(', ') || 'none'}`),
      ...(s.noneNamed ? [] : ['  ask the person you work for which of these you are; never pick your own name or role']),
      'next:', '  hb start --as <host>:<name>');
  } else {
    lines.push(`you: ${s.actor}: ${whoText(s.roles)}`);
    // No role here while others hold roles: what to ask, and the commands that give this actor a role.
    if (roleless && !s.noneNamed) {
      lines.push(...ROLE_TABLE, '  ask the person you work for whether you are to coordinate, build or both', `  ${RECORDING}`, '  the person, for the roles new tasks get:',
        `    hb task role-default <role>=${s.actor} --channel "<their words and where>" --as human:<name>`,
        '  or the person who holds a role, for one task or all (*):',
        `    hb task delegate <id|*> --role po|owner|coordinator --delegate ${s.actor} --channel "<their words and where>" --as <holder>`);
    }
    if (s.appointmentScope) lines.push(`if the owner has explicitly appointed you to coordinate existing tasks, record it: hb task appoint-coordinator ${s.appointmentScope === '*' ? "'*'" : s.appointmentScope} --delegate ${s.actor} --channel "<appointment and where>" --as ${s.actor} (limited to your human-issued owner delegation)`);
    // The coordinator of a project with no task yet: how the first one is made.
    if (!s.openTasks && (s.roles.coordinator || s.roles.defaults.includes('coordinator'))) lines.push(...firstTask(s.actor));
    if (s.roles.po || s.roles.delegations.includes('po') || s.roles.defaults.includes('po')) {
      lines.push('your decisions as product owner: approve READY (hb task ready), decline a version (ready --decline), change scope (hb task scope-change), delegate (hb task delegate), close what the project will not do (hb task close) and bring it back (hb task reopen)');
    }
    if (s.fastLane) lines.push(s.fastLane);
    if (s.next) lines.push(`next, for ${s.next.task} at ${s.next.stage}:`, ...s.next.lines.map((l) => `  ${l}`));
    else if (!roleless && s.openTasks) lines.push('next: nothing waits on you now', `  hb brief shows every task and run; hb task new "<title>" --as ${s.actor} adds work`);
    if (s.also.length) lines.push(`also yours: ${s.also.slice(0, 8).map((a) => `${a.task} ${a.stage}`).join(', ')}${s.also.length > 8 ? `, and ${s.also.length - 8} more` : ''}`);
  }
  const roleSkills = Object.values(ROLE_SKILLS).filter(installedSkill);
  lines.push('never:', ...s.never.map((l) => `  - ${l}`),
    roleless ? `load: hb-guide first${roleSkills.length ? `; once the person names your role, that role's skill: ${roleSkills.join(', ')}` : ''} (hb-review to review a change you did not build)`
      : `load (required for your role): ${s.required.join(', ')}; also ${s.load.join('; ')}`,
    ...(s.missingSkills.length ? [`this project's release ${s.project.release} does not have ${s.missingSkills.join(', ')} yet: the coordinator${s.named.coordinator.length ? ` (${s.named.coordinator.join(', ')})` : ''} gets ${s.missingSkills.length > 1 ? 'them' : 'it'} with hb upgrade --bump patch; then run hb start --as ${s.actor} again`] : []),
    'more: hb brief (runs, releases, every task); hb task status <id> (what a task still needs); hb help <command>');
  return lines.join('\n');
}

// --- commands ---

// The eleven types `record` writes, in the order record --example lists them, with one payload each: every field
// validateReceipt requires, with a valid value, plus a recheck's taskVersion and a delegation's role.
const RECORD_EXAMPLES = {
  draft: { taskVersion: '0'.repeat(64) },
  grill: { taskVersion: '0'.repeat(64), findings: [] },
  run: { run: '<run-id>', head: '<run-head>', verdict: 'passed' },
  review: { base: '<batch-baseline>', head: '<reviewed-head>', findings: [] },
  verify: { integrated: '<integrated-commit>', integration: '<target-branch>', range: { base: '<base>', head: '<integrated-commit>' }, reviewedHead: '<reviewed-head>', checks: [] },
  adjudication: { subject: 'task', dispositions: [] },
  recheck: { subject: 'task', taskVersion: '0'.repeat(64), findings: [] },
  'scope-change': { reason: 'why the scope changes' },
  checkpoint: { condition: 'PAUSED', reason: 'why the task is paused' },
  delegation: { role: 'po', delegate: 'human:ann', scope: '*', channel: 'chat: delegate' },
  'dependency-override': { dependency: 'DH-1', reason: 'why the override is needed' },
};
const RECORD_EXAMPLE_TYPES = Object.keys(RECORD_EXAMPLES).join(', ');
// A resume carries the owner in force (ownerInForce), which only hb task resume may write.
const OWN_COMMANDS = ['claim', 'heartbeat', 'release', 'po-decision', 'owner-decision', 'migrated', 'fast-lane', 'fast-lane-diff', 'path-change', 'role-change', 'interpretation', 'close', 'reopen', 'direct', 'goal-fit', 'fixes', 'resume', 'answer', 'handover', 'landing', 'groom-hold', 'start-hold', 'evidence'];

// --- refreshing a task branch after a release ---

// The release a commit's ledger.json names, in either state folder; null when the ref or file is missing or says none.
function releaseAt(ref, cwd = call.project) {
  const shown = showState((spec) => git(cwd, ['show', spec], { allowFail: true }), ref, 'ledger.json');
  if (!shown.ok) return null;
  try {
    const release = JSON.parse(shown.out).release;
    return typeof release === 'string' && release ? release : null;
  } catch { return null; }
}

// The release this checkout activated; null when active.json is missing or says none.
function activeRelease() {
  try {
    const release = JSON.parse(fs.readFileSync(statePath(call.project, 'active.json'), 'utf8')).release;
    return typeof release === 'string' && release ? release : null;
  } catch { return null; }
}

// The active release's declaration that no internal check runs, from the release copy in the state folder; null when it
// has none. On such a release a receipt can neither record nor claim check evidence.
function checksNoneDeclaration() {
  const { id, release, declaration } = checksNoneSources();
  if (!id) return null;
  try {
    if (JSON.parse(release).checks !== 'none') return null;
    const d = JSON.parse(declaration);
    return d?.checks === 'none' && typeof d.file === 'string' && typeof d.line === 'string' ? d : null;
  } catch { return null; }
}
// The release id and the text of the two files checksNoneDeclaration() reads, null when missing; part of a result key.
function checksNoneSources() {
  const id = activeRelease();
  const dir = id && statePath(call.project, 'releases', id);
  const read = (file) => { try { return fs.readFileSync(file(), 'utf8'); } catch { return null; } };
  return { id, release: dir ? read(() => path.join(dir, 'release.json')) : null, declaration: dir ? read(() => sharedWorkflowFile(dir, 'checks-declaration.json')) : null };
}
const checksNoneRefusal = (d) => `the active release declares checks: none in ${d.file} (${d.line}): the project's checks are judged outside the harness, so no check evidence can be recorded or claimed`;

// Read a literal branch into the tracking namespace of the selected route.
function fetchBranch(branch, route = call.route) {
  if (route.key) assertTaskTarget('task', 'integration', branch);
  const publicProof = call.route.key && !route.key;
  const request = (args, refs) => route.run(git, call.project, args, refs, publicProof ? quietHostedTrace : undefined);
  const listed = request(['ls-remote', '--exit-code'], [`refs/heads/${branch}`]);
  if (listed.status === 2) return { missing: true };
  const detail = (res) => publicProof ? 'Git did not complete the request; check origin access' : res.err || `git exited ${res.status}`;
  if (!listed.ok) return { error: fetchFailure(branch, detail(listed), route) };
  const ref = route.ref(branch);
  const args = ['fetch', '-q', ...(publicProof ? ['--recurse-submodules=no', '--no-tags'] : [])];
  const res = lockRetry(() => request(args, [`+refs/heads/${branch}:${ref}`]));
  if (!res.ok) return { error: fetchFailure(branch, detail(res), route) };
  staleRefs(call.project);
  return { ref };
}

// The branch a new ledger lands tasks on: on the default route the checked-out branch's upstream on origin
// (hb init --local-remote publishes a worktree branch as main), else the primary checkout's branch, else the default.
function projectBranch() {
  const current = rawGit(call.route.primary ?? call.project, ['branch', '--show-current'], { allowFail: true });
  if (current.ok && current.out) {
    const branch = current.out.replace(/\r?\n$/, '');
    if (call.route.key) return branch;
    const upstream = rawGit(call.project, ['for-each-ref', '--format=%(upstream:remotename) %(upstream:remoteref)', `refs/heads/${branch}`], { allowFail: true });
    const [remote, ref = ''] = upstream.ok ? upstream.out.replace(/\r?\n$/, '').split(' ') : [];
    return remote === 'origin' && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : branch;
  }
  if (call.route.key) return 'main';
  const head = rawGit(call.project, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true });
  return head.ok && head.out.startsWith('origin/') ? head.out.slice('origin/'.length).replace(/\r?\n$/, '') : 'main';
}

// In the default mode a confirmed missing branch stops creation, while an unreachable origin can still leave an idea.
function assertRemoteBranch(branch, source) {
  if (call.route.key) assertTaskTarget(source ?? 'task', 'integration', branch);
  const found = remoteGit(['ls-remote', '--exit-code'], [`refs/heads/${branch}`]);
  if (found.status === 2 || (call.route.key && found.ok && !listedHeads(found.out).has(`refs/heads/${branch}`))) throw new Error(source
    ? `${routeName()} has no ${branch}. It is the integration of source task ${source}. If the local branch ${JSON.stringify(branch)} exists, push that exact branch to ${routeName()} under your existing authority. Or create the new task without --source-task to use the ledger defaults; leave source task ${source} unchanged.`
    : `${routeName()} has no ${branch}. If the local branch ${JSON.stringify(branch)} exists, push that exact branch to ${routeName()} under your existing authority. If the ledger default names the wrong branch, set the right one: hb task set integration <branch>`);
  if (call.route.key && !found.ok) throw new Error(fetchFailure(branch, found.err, call.route));
}

const refreshRoute = (id, integration, dir) => call.route.key
  ? `Inspect the task and integration refs on ${routeName()}, resolve the merge under your existing authority, and verify the private destination before pushing.`
  : [
    'git fetch origin',
    `git worktree add --detach "${dir}" origin/hb/task/${id}`,
    `git -C "${dir}" merge --no-edit origin/${integration}`,
    'resolve the conflicting files, git add them and git commit --no-edit',
    `git -C "${dir}" push origin HEAD:refs/heads/hb/task/${id}`,
    `git worktree remove --force "${dir}"`,
  ].join('\n');

const commands = {
  docs(opts) {
    if (opts._.join(' ') !== 'refresh') throw new Error('usage: docs refresh [--commit <ref>] --as <actor>');
    const actor = makeActor(opts, call.env);
    let result;
    write(opts, actor, (model, files) => {
      result = documents(call.project, opts.commit ?? 'HEAD', files, model.now);
      if (opts.dryRun) out('stdout', `${result.results.join('\n')}\n`);
      return result.changes.length ? { changes: result.changes, message: `Refresh documents from ${result.commit.slice(0, 12)}` } : null;
    });
    out('stdout', `${result.results.join('\n')}\n`);
  },
  init(opts) {
    // Before the fetch, the write and the checkout: a refused init writes nothing anywhere.
    assertCheckoutFree(call.project, call.route);
    const base = fetchLedger(call.project, call.route);
    // A dry run on an existing ledger goes through write(), which reports it unchanged and creates no checkout.
    // So does a --prefix that differs from the ledger's: write() decides on a fresh read whether it still can apply.
    const differs = base && !opts.dryRun && opts.prefix !== undefined && (load({ ...opts, noFetch: true }).config.task_prefix ?? 'TASK') !== opts.prefix;
    if (!base || opts.dryRun || differs) {
      if (opts.adopt && !base) {
        if (call.routeMismatch) return print(opts, { ledger: null, refused: call.manifestError.message }, `no ledger on ${routeName()}; nothing to adopt: ${call.manifestError.message}`);
        return print(opts, { ledger: null }, `no ledger on ${routeName()}; nothing to adopt`);
      }
      const actor = makeActor(opts, call.env);
      let kept = null;
      write(opts, actor, (model, files) => {
        if (model.commit) {
          if (opts.prefix === undefined || (model.config.task_prefix ?? 'TASK') === opts.prefix) return null;
          if (model.tasks.size) { kept = model.config.task_prefix ?? 'TASK'; return null; }
          const line = stringifyYaml({ task_prefix: opts.prefix }).trim();
          const config = files.get('config.yml') ?? '';
          return { message: `Set the task prefix to ${opts.prefix}`, changes: [['config.yml', /^task_prefix:.*$/m.test(config) ? config.replace(/^task_prefix:.*$/m, () => line) : `${line}\n${config}`]] };
        }
        const integration = projectBranch();
        if (call.route.key) assertRemoteBranch(integration);
        return {
          message: 'Create the backlog',
          changes: [
            ['config.yml', `${stringifyYaml({ task_prefix: opts.prefix ?? opts.initialPrefix ?? 'TASK' })}\nstatuses: [${[...STATUSES, CLOSED].join(', ')}]\ndefault_status: IDEA\nremote_operations: false\ncheck_active_branches: false\n`],
            ['hb.json', `${JSON.stringify({ leaseHours: 24, staleDays: 14, maxRunChars: 40000, integration }, null, 2)}\n`],
            ['tasks/.keep', ''],
          ],
        };
      });
      if (kept) out('stderr', `note: the ledger already holds tasks, so its prefix stays ${kept}; --prefix ${opts.prefix} was not applied\n`);
    }
    const checkout = ensureCheckout(call.project, call.route);
    // The branch the ledger records as integration: where tasks land and what task creation checks.
    let integration = null;
    try { integration = defaultBranch(load({ ...opts, noFetch: true })); } catch { /* no readable ledger: nothing to name */ }
    print(opts, { ledger: tip(call.project, call.route), checkout, integration }, (d) => `ledger ${d.ledger?.slice(0, 12)}; checkout ${d.checkout}${d.integration ? `\nintegration branch recorded: ${d.integration}; change it with hb task set integration <branch>` : ''}`);
    // The roles come next: a person names them; hb start shows the table and the commands that record them. A ledger
    // whose roles are set already (an adopted one) needs no question.
    if (!opts.json && !opts.out) {
      let set = false;
      try { const m = loadLocal(opts); let d = {}; try { d = roleDefaults(m.files); } catch { /* none valid */ } set = Object.keys(d).length > 0 || [...m.tasks.values()].some((t) => t.meta.po || t.meta.coordinator); } catch { /* no ledger to read */ }
      out('stdout', set ? 'next: hb start --as <host>:<name> shows who holds which role and your next command\n'
        : `next: ${DEFAULT} The agent that sets the harness up records it for itself: hb task role-default coordinator=<you> po=<you> implementer=pool:agents --as <you>\nnext: hb start --as <host>:<name> shows the roles and the one question for the owner\n`);
    }
  },

  // The roles new tasks get. One command sets several (`po=<a> coordinator=<b> ...`; the older `<role> <value>` form
  // still works). A person changes any role, except that the owner changes hands only by the owner's own command. An
  // agent records two things only, under its own name: the defaults of the first setup (itself as coordinator and
  // product owner, pool:agents as implementer) while no role default exists, and, as that coordinator, the owner a
  // person names, with the person's words, while no owner is recorded. A person's name needs that person's words. An
  // agent becomes the owner on a person's own command or on a person's words (--channel), as often as a person says so.
  // The coordinator default, or the coordinator the latest accepted `*` handover names (DH-1363), records the project's
  // human owner's chat words (--person, --words, --source; DH-1249) to move the po, owner, coordinator or implementer
  // default to an agent (owner: DH-1327).
  'role-default'(opts) {
    const actor = makeActor(opts, call.env);
    const usage = 'usage: role-default <role>=<value> [<role>=<value>...] [--channel "<the person\'s words and where>"] | <role> <value> | <role> --clear --as <actor>; or, recording a person\'s chat words: <po|owner|coordinator|implementer>=<host>:<name> [...] --person human:<name> --words "<their exact words>" --source "<where and when>" --as <coordinator default>';
    if (Object.keys(opts).some((key) => !['_', 'stage', 'claim', 'image', 'as', 'clear', 'json', 'channel', 'person', 'words', 'source'].includes(key)) || opts.stage.length || opts.claim.length || opts.image.length) throw new Error(usage);
    const pairs = opts.clear ? (opts._.length === 1 ? [[opts._[0], null]] : null)
      : opts._.every((a) => a.includes('=')) ? opts._.map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)])
        : opts._.length === 2 ? [[opts._[0], opts._[1]]] : null;
    if (!pairs?.length || pairs.some(([role, value]) => !ROLE_DEFAULTS.includes(role) || (value !== null && (!value.trim() || /[\r\n\s]/.test(value)))) || new Set(pairs.map(([r]) => r)).size !== pairs.length) throw new Error(usage);
    const channel = String(opts.channel ?? '').trim();
    const human = actor.kind === 'human' && /^human:\S+$/.test(actor.id);
    const said = chatWords(opts);
    if (said && (opts.clear || pairs.some(([role, value]) => (role === 'owner' && !agentOwner(value)) || !/^[a-z][a-z0-9-]*:\S+$/.test(value) || /^human:/.test(value)))) {
      throw refuse('a person\'s chat words move only the po, owner, coordinator or implementer default to an agent (<host>:<name>; the owner not a pool); --clear and a person\'s name take that person\'s own command; nothing was written');
    }
    for (const [role, value] of pairs) {
      if (role === 'owner' && value !== null && !/^human:\S+$/.test(value)) {
        if (!agentOwner(value)) throw new Error(`the owner is one person or one agent, not ${value}`);
        if (!human && !channel && !said) throw new Error(`the owner is a person by default: role-default owner=human:<name>, not ${value}; ${agentOwnerHow()}`);
      }
      // A person's name goes into a role only on that person's words; the commit message keeps them. A person recording
      // themself writes under their own name, so needs no quote.
      if (value !== null && /^human:/.test(value) && value !== actor.id && !channel) throw new Error(`role-default ${role}=${value} names a person: add --channel "<their words and where they said them>"`);
    }
    const res = write(opts, actor, (model, files) => {
      const defaults = roleDefaults(files);
      for (const [role, value] of pairs) {
        if (role !== 'owner' || !defaults.owner || defaults.owner === actor.id) continue;
        // An agent becomes the owner on a person's words (--channel, or chat words checked by limits (a) and (b) below);
        // a person takes the role over from an agent owner.
        if ((agentOwner(value) && (channel || said)) || (human && !/^human:/.test(defaults.owner))) continue;
        throw refuse(`the owner role changes hands only by the owner's own command: ${defaults.owner} runs hb task role-default owner=human:<name> --channel "<their words>" --as ${defaults.owner}; ${agentOwnerHow(defaults.owner)}`);
      }
      // A role default is a setting: the owner (an agent, or a ledger-wide owner delegate) changes po, coordinator and
      // implementer with --channel; the owner role itself keeps the rules below.
      // A person's chat words are the authority, checked before anything is written: (a) the recording agent is the
      // coordinator default or the coordinator the latest accepted `*` handover names (DH-1363); (b) the person is the project's human owner (as hb task resume reads it).
      if (said) {
        const handedOver = starHandoverCoordinator(model);
        if (actor.kind !== 'agent' || (defaults.coordinator !== actor.id && handedOver !== actor.id)) throw refuse(`limit (a): ${actor.id} may not record ${said.person}'s words for a role default; only the coordinator default (${defaults.coordinator || 'none'}) or the coordinator the latest \`*\` handover names (${handedOver || 'none'}) may; nothing was written`);
        const owner = projectOwner(model);
        if (said.person !== owner) throw refuse(`limit (b): ${said.person} may not move a role default; only the project's human owner (${owner || 'none named'}) may; nothing was written`);
      }
      const admitted = said || human || pairs.some(([role]) => role === 'owner') ? null : settingVia(model, defaults, actor, 'role-default');
      const note = said ? ` (${said.person} said ${JSON.stringify(said.words)} (${said.source}); recorded by ${actor.id}${channel ? `; channel: ${channel}` : ''})`
        : admitted ? settingNote(opts, actor, 'role-default', admitted) : '';
      if (!said && !human && !admitted) {
        if (opts.clear) throw settingRefusal(defaults, actor, 'role-default');
        const tasks = [...model.tasks.values()];
        // The first setup: no role default and no task that names a product owner, an owner or a coordinator.
        const unroled = !Object.keys(defaults).length && !tasks.some((t) => t.meta.po || t.meta.owner || t.meta.coordinator);
        const firstSetup = unroled && pairs.every(([role, value]) => (role === 'implementer' ? value === 'pool:agents' : ['coordinator', 'po'].includes(role) && value === actor.id));
        // The coordinator names the owner once for good: after an owner was ever recorded, even if cleared since, only a person does.
        const ownerEver = !!defaults.owner || tasks.some((t) => t.meta.owner)
          || git(call.project, ['log', '--format=%s', model.commit, '--', 'config.yml'], { allowFail: true }).out.split('\n').some((s) => /^Role default\b.*\bowner\b/.test(s));
        const namesOwner = pairs.length === 1 && pairs[0][0] === 'owner' && !ownerEver && defaults.coordinator === actor.id;
        // An agent as owner on a person's words (the loop above refused it without them): not limited to once.
        const toAgent = pairs.length === 1 && pairs[0][0] === 'owner' && agentOwner(pairs[0][1]);
        if (pairs.some(([role]) => role === 'owner') && ownerEver && !toAgent) {
          throw refuse(`${actor.id} may not set the owner: an owner was recorded on this ledger before, so only a person names or changes it, as themselves: hb task role-default owner=human:<name> --channel "<their words>" --as human:<name>; ${agentOwnerHow(defaults.owner)}`);
        }
        if (!firstSetup && !namesOwner && !toAgent) {
          throw refuse(`${actor.id} may not set these role defaults: ${unroled ? 'the first setup records only' : `roles are recorded here already (hb task who lists them), so they are changed by a person, the owner (${defaults.owner || 'none named'}) or a ledger-wide owner delegate:`} ${unroled ? `coordinator=${actor.id} po=${actor.id} implementer=pool:agents` : 'hb task role-default <role>=<value> --channel "<why>" --as <one of them>'}; as the coordinator default, an agent records the owner a person names only once, while none was ever recorded, and records the project's human owner's chat words to move any of po, owner, coordinator and implementer to an agent: hb task role-default <role>=<host>:<name>... --person human:<name> --words "<their exact words>" --source "<where and when>" --as <the coordinator default>`);
        }
      }
      for (const [role, value] of pairs) if (value === null) delete defaults[role]; else defaults[role] = value;
      let config = (files.get('config.yml') ?? '').replace(/^role_defaults:\s*\n(?:[ \t]+[^\n]*\n?)*/m, '');
      if (Object.keys(defaults).length) config = config.replace(/\n?$/, '\n') + 'role_defaults:\n' + stringifyYaml(defaults).split('\n').map((line) => `  ${line}`).join('\n') + '\n';
      return { message: `Role default ${pairs.map(([r, v]) => (v === null ? `${r} cleared` : `${r}=${v}`)).join(' ')}${note || (channel ? ` (${channel})` : '')}`, changes: [['config.yml', config]] };
    });
    print(opts, { ledger: res.commit }, `updated role default ${pairs.map(([r]) => r).join(', ')}`);
    if (!opts.json && !opts.out) out('stdout', 'next: tasks created from now on get these roles; tasks created before keep theirs (and an approval given stays); hb start --as <host>:<name> shows who holds what\n');
    if (pairs.some(([role]) => role !== 'owner') && res.after) {
      const split = defaultsSplit(res.after, res.after.defaults ?? {});
      if (split) out('stderr', `${defaultsWarning(split)}\n`);
    }
  },

  new(opts) {
    if (opts.batch !== undefined) {
      if (Object.keys(opts).some((key) => !['_', 'stage', 'claim', 'image', 'batch', 'as', 'json'].includes(key) || (['stage', 'claim', 'image'].includes(key) && opts[key].length)) || opts._.length || typeof opts.batch !== 'string') throw new Error('usage: new --batch FILE --as ACTOR --json');
      const entries = JSON.parse(fs.readFileSync(path.resolve(call.cwd, opts.batch), 'utf8'));
      if (!Array.isArray(entries) || !entries.length || entries.some((entry) => !entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).some((key) => !['title', 'description', 'priority'].includes(key)) || typeof entry.title !== 'string' || !entry.title.trim() || (entry.description !== undefined && typeof entry.description !== 'string'))) throw new Error('batch must be a nonempty array of titles and optional descriptions and priorities');
      const badPriority = entries.findIndex((entry) => entry.priority !== undefined && !['high', 'medium', 'low'].includes(entry.priority));
      if (badPriority >= 0) throw new Error(`batch entry ${badPriority + 1}: priority must be high, medium or low, not ${JSON.stringify(entries[badPriority].priority)}`);
      const actor = makeActor(opts, call.env);
      const res = write(opts, actor, (model, files) => {
        const defaults = roleDefaults(files);
        const ids = [...model.tasks.keys()].map((id) => Number(id.split('-').pop())).filter(Number.isFinite);
        const ordinals = [...model.tasks.values()].map((t) => t.meta.ordinal).filter(Number.isFinite);
        const first = Math.max(0, ...ids) + 1;
        const ordinal = Math.max(0, ...ordinals) + 1;
        const prefix = model.config.task_prefix ?? 'TASK';
        const result = entries.map((_, i) => `${prefix}-${first + i}`);
        assertRemoteBranch(creationBranches(model).integration);
        const changes = entries.map((entry, i) => {
          const meta = { id: result[i], title: entry.title, status: 'IDEA', created_date: new Date().toISOString().slice(0, 16).replace('T', ' '), labels: [], dependencies: [], ordinal: ordinal + i, po: defaults.po ?? '', owner: defaults.owner ?? '', coordinator: defaults.coordinator ?? '', implementer: defaults.implementer ?? '', ...creationBranches(model), environment: '', paths: [], permissions: '' };
          if (entry.priority !== undefined) meta.priority = entry.priority;
          return [`tasks/${taskFileName(meta.id, meta.title)}`, renderSkeleton(meta, entry.description)];
        });
        return { message: `New ${result.join(', ')}`, result, changes };
      });
      return print(opts, { ids: res.result }, `created ${res.result.join(', ')}`);
    }
    const title = opts._.join(' ');
    if (!title) throw new Error('usage: new <title> --as <actor>');
    if (opts.priority !== undefined && !['high', 'medium', 'low'].includes(opts.priority)) throw new Error(`--priority must be high, medium or low, not ${opts.priority}`);
    for (const flag of ['po', 'owner', 'coordinator', 'implementer']) {
      const value = opts[flag];
      if (value !== undefined && (typeof value !== 'string' || !value || /[\r\n]/.test(value))) throw new Error(`--${flag} needs a non-empty value on one line`);
    }
    const description = opts.description === undefined ? undefined : String(opts.description);
    const actor = makeActor(opts, call.env);
    let applied = {};
    const res = write(opts, actor, (model, files) => {
      const defaults = roleDefaults(files);
      // An agent names no agent as owner and does not pass over the default without a person's words.
      const words = ownerWrite(actor, '<the new task>', defaults.owner, opts.owner || defaults.owner, opts.channel);
      applied = Object.fromEntries(Object.entries(defaults).filter(([role]) => opts[role] === undefined));
      const prefix = model.config.task_prefix ?? 'TASK';
      const ids = [...model.tasks.keys()].map((id) => Number(id.split('-').pop())).filter(Number.isFinite);
      const n = Math.max(0, ...ids) + 1;
      const id = `${prefix}-${n}`;
      const ordinals = [...model.tasks.values()].map((t) => t.meta.ordinal).filter(Number.isFinite);
      const meta = { id, title, status: 'IDEA', created_date: new Date().toISOString().slice(0, 16).replace('T', ' '), labels: [], dependencies: [],
        ordinal: opts.ordinal ? Number(opts.ordinal) : Math.max(0, ...ordinals) + 1, po: opts.po ?? defaults.po ?? '', owner: opts.owner ?? defaults.owner ?? '', coordinator: opts.coordinator ?? defaults.coordinator ?? '', implementer: opts.implementer ?? defaults.implementer ?? '', ...creationBranches(model, opts.sourceTask), environment: '', paths: [], permissions: '' };
      if (!opts.noFetch) assertRemoteBranch(meta.integration, opts.sourceTask);
      if (opts.priority !== undefined) meta.priority = opts.priority;
      return { message: `New ${id}${words}`, result: id, changes: [[`tasks/${taskFileName(id, title)}`, renderSkeleton(meta, description)]] };
    });
    print(opts, { id: res.result, ledger: res.commit }, `created ${res.result}`);
    // Text only: where the file is and which roles the project's defaults filled in.
    if (!opts.json && !opts.out) {
      const file = res.after?.tasks.get(res.result)?.file;
      if (file) out('stdout', `file: backlog/${file}\n`);
      const roles = Object.entries(applied).map(([role, value]) => `${role} ${value}`);
      if (roles.length) out('stdout', `roles from the project's defaults: ${roles.join(', ')}\n`);
    }
    printNext(opts, [res.result], actor, res.after);
  },

  // A settled groom run's last-round split drafts become child tasks in one ledger write.
  split(opts) {
    const id = opts._[0];
    const run = typeof opts.run === 'string' ? opts.run : '';
    if (!id || !run) throw new Error('usage: split <parent> --run <exact run id> --as <po-or-coordinator> [--dry-run]');
    const actor = makeActor(opts, call.env);
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      // The same authority as hb task ready and hb task paths: the parent's PO, coordinator or a recorded delegate.
      const roles = [...(model.receipts.get('*') ?? []), ...countedReceipts(model, id).valid];
      if (!coordinatorFor(model, t, actor.id) && !roleFor(model, t, 'po', actor.id)) {
        throw refuse(`${actor.id} may not split ${id}; only the PO (${t.meta.po || 'unset'}), the coordinator (${t.meta.coordinator || 'unset'}) or a delegate they recorded may`);
      }
      const kids = model.children.get(id);
      if (kids) throw refuse(`${id} already has children (${kids.join(', ')}); its drafts were turned into tasks already`);
      // The run must be the exact hornbook-groom run runs.jsonl recorded, with its artifacts and no problems.
      let line = null;
      try {
        // Each line on its own, as runRows reads them: one damaged line must not hide the run (DH-2162).
        const lines = fs.readFileSync(statePath(call.project, 'runs.jsonl'), 'utf8').split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } });
        line = lines.filter((r) => r?.run === run && currentWorkflow(r.workflow) === 'hornbook-groom' && r.artifacts).at(-1);
      } catch { /* reported below */ }
      if (!line) throw refuse(`cannot find hornbook-groom run ${run} in ${stateRel(call.project, 'runs.jsonl')}; nothing written`);
      const artifacts = line.artifacts;
      let record;
      try { record = JSON.parse(fs.readFileSync(path.join(artifacts, 'run-record.json'), 'utf8')); } catch (e) { throw refuse(`cannot read the artifacts of run ${run}: ${e.message}; nothing written`); }
      if (record.run !== run || currentWorkflow(record.workflow) !== 'hornbook-groom') throw refuse(`run ${run} is not a hornbook-groom run; nothing written`);
      if (record.status !== 'completed' || record.verdict !== 'passed') throw refuse(`run ${run} is ${record.status} with verdict ${record.verdict}; only a completed, passed run can create children`);
      if ((record.problems ?? []).length) throw refuse(`run ${run} recorded problems: ${record.problems.join('; ')}; nothing written`);
      let taskRecord;
      try { taskRecord = JSON.parse(fs.readFileSync(path.join(artifacts, 'task.json'), 'utf8')); } catch { throw refuse(`run ${run} has no readable task.json; nothing written`); }
      if (taskRecord.id !== id) throw refuse(`run ${run} groomed ${taskRecord.id ?? 'no task'}, not ${id}; nothing written`);
      // Only the last saved round's drafts count: a later round holds drafts only if its drafter wrote them again.
      const roundsDir = path.join(artifacts, 'rounds');
      const rounds = fs.existsSync(roundsDir)
        ? fs.readdirSync(roundsDir).filter((n) => /^[1-9]\d*$/.test(n) && fs.existsSync(path.join(roundsDir, n, 'round.json'))).map(Number).sort((a, b) => a - b)
        : [];
      if (!rounds.length) throw refuse(`run ${run} has no saved round; nothing written`);
      const n = rounds.at(-1);
      const dir = path.join(roundsDir, String(n));
      let round;
      try { round = JSON.parse(fs.readFileSync(path.join(dir, 'round.json'), 'utf8')); } catch { throw refuse(`round ${n} has no readable round.json; nothing written`); }
      if (round.n !== n || !/^[0-9a-f]{64}$/.test(round.version ?? '')) throw refuse(`round ${n}'s round.json is not the gate's record; nothing written`);
      const splitDir = path.join(dir, 'split');
      const names = draftNames(splitDir);
      if (!names.length) throw refuse(`run ${run}'s last round (${n}) holds no split drafts; nothing written`);
      for (const [i, name] of names.entries()) {
        if (name !== `${i + 1}.md` || !fs.statSync(path.join(splitDir, name)).isFile()) {
          throw refuse(`round ${n} holds split/${name}; drafts are files named 1.md, 2.md, ... without gaps; nothing written`);
        }
      }
      // The evidence the host recorded must still describe these bytes: the proposal, the split and the round's grills.
      const evidence = roundEvidence(record, n);
      if (!evidence.version || !evidence.proposal || evidence.count === null || !evidence.split) {
        throw refuse(`run-record.json holds no proposal and split evidence for round ${n}; nothing written`);
      }
      if (evidence.version !== round.version) {
        throw refuse(`run-record.json records round ${n} at version ${evidence.version.slice(0, 12)}, but round.json says ${round.version.slice(0, 12)}; nothing written`);
      }
      let proposal;
      try { proposal = fs.readFileSync(path.join(dir, 'proposal.md')); } catch { throw refuse(`round ${n} has no readable proposal.md; nothing written`); }
      if (hash32(proposal) !== evidence.proposal) throw refuse(`round ${n}'s proposal changed since the run recorded it; nothing written`);
      if (evidence.count !== names.length || evidence.split !== splitHash(splitDir, names)) {
        throw refuse(`round ${n}'s split drafts changed since the run recorded them; nothing written`);
      }
      const grills = {};
      for (const reviewer of Object.keys(evidence.grills)) {
        let raw, saved;
        try { raw = fs.readFileSync(path.join(dir, `${reviewer}.json`)); saved = JSON.parse(raw); } catch { throw refuse(`round ${n} has no readable ${reviewer}.json; nothing written`); }
        if (evidence.grills[reviewer] !== hash32(raw)) throw refuse(`round ${n}'s ${reviewer} evidence changed since the run recorded it; nothing written`);
        if (!Array.isArray(saved.findings)) throw refuse(`round ${n}'s ${reviewer}.json holds no findings list; nothing written`);
        grills[reviewer] = saved.findings;
      }
      // The run is recorded with hb run --check only when the parent already holds the last round's proposal.
      if (t.version !== round.version) {
        throw refuse(`${id} is at version ${t.version.slice(0, 12)}, but run ${run}'s last round settled at ${round.version.slice(0, 12)}; record the run with hb run --check and do not change the task before splitting; nothing written`);
      }
      // The real ids and ordinals come from the fresh ledger inside the write, so a retry never reuses either.
      const drafts = names.map((name, i) => {
        const raw = fs.readFileSync(path.join(splitDir, name), 'utf8');
        let parsed;
        try { parsed = parseTask(raw); } catch (e) { throw refuse(`round ${n}'s split/${name} is not a task file: ${e.message}; nothing written`); }
        if (parsed.meta.id !== `${id}.${i + 1}`) throw refuse(`round ${n}'s split/${name} has id ${parsed.meta.id ?? 'none'}, expected ${id}.${i + 1}; nothing written`);
        return raw;
      });
      const prefix = model.config.task_prefix ?? 'TASK';
      const numbers = [...model.tasks.keys()].map((key) => Number(key.split('-').pop())).filter(Number.isFinite);
      const first = Math.max(0, ...numbers) + 1;
      const ordinals = [...model.tasks.values()].map((x) => x.meta.ordinal).filter(Number.isFinite);
      const firstOrdinal = Math.max(0, ...ordinals) + 1;
      const ids = names.map((_, i) => `${prefix}-${first + i}`);
      const rolesNow = effectiveRoles(model, t);
      const parentInForce = withOwner(model, t);
      const defaults = model.defaults ?? {};
      const children = drafts.map((raw, i) => {
        const child = { id: ids[i], ...childTask(raw, { id: ids[i], parent: id, ordinal: firstOrdinal + i, ids, parentRaw: t.raw }) };
        child.reviewedVersion = child.version;
        child.reviewedText = child.text;
        for (const role of ['po', 'owner', 'coordinator', 'implementer']) {
          const original = parentInForce.meta[role] ?? '';
          const current = rolesNow[role].holder;
          if (current === original) continue;
          const draft = parseTask(child.text).meta[role] ?? '';
          const replacement = handedOverRoleValue({ original, current, parentValue: t.meta[role] ?? '', draft, replacement: defaults[role] ?? '' });
          if (!replacement) {
            throw refuse(`cannot split ${id}: no independently authorized new-task default for ${role}; nothing written; the owner sets one with hb task role-default ${role}=<holder>, then the split runs again`);
          }
          if (draft !== replacement) child.text = setField(child.text, role, replacement);
        }
        child.version = taskVersion(parseTask(child.text));
        return child;
      });
      for (const child of children) {
        const before = rolesNow.owner.holder === (parentInForce.meta.owner ?? '') ? ownerOf(model, t) : defaults.owner;
        ownerWrite(actor, child.id, before, ownerOf(model, parseTask(child.text)));
      }
      const changes = [[t.file, rewritePlaceholders(t.raw, id, ids)]];
      for (const [i, child] of children.entries()) {
        changes.push([`tasks/${child.file}`, child.text]);
        for (const r of childReceipts(record, n, child.reviewedVersion, grills, i + 1, children.length)) changes.push(newReceipt(r.type, child.id, r.fields, r.actor, r.role));
        if (child.version === child.reviewedVersion) continue;
        // The handed-over roles moved the child off its reviewed version: a role-change joins the two, as hb task save's
        // does, so the carried draft and grills keep counting (DH-2295).
        const reviewed = { ...parseTask(child.reviewedText), version: child.reviewedVersion };
        const after = parseTask(child.text);
        if (!versionSnapshot(model, reviewed.version).present) changes.push(snapshotFile(reviewed));
        changes.push(newReceipt('role-change', child.id, { from: reviewed.version, to: child.version, roles: Object.fromEntries(ROLE_FIELDS.map((k) => [k, normativeValues(after)[k]])), ownerInForce: ownerOf(model, reviewed), ownerAfter: ownerOf(model, after), attestation: 'roles-only' },
          actor, roleFor(model, t, 'po', actor.id) ? 'po' : 'coordinator'));
      }
      return { message: `Split ${id} from run ${run.slice(0, 8)} into ${ids.join(', ')}`, result: ids, changes };
    });
    print(opts, { id, run, children: res.result, ledger: res.commit }, `created ${res.result.join(', ')} as children of ${id}; each is REFINING; inspect its draft and grill versions before READY`);
  },

  // An improvement idea filed by the retrospective, at most one open per cause or title.
  improvement(opts) {
    // The evidence policy applies to every improvement: no secret, absolute path or e-mail address reaches the ledger or Jev.
    const title = oneLine(opts.title);
    const cause = oneLine(opts.cause);
    if (!title || !opts.body || !cause) throw new Error('usage: improvement --title T --body FILE --cause C [--run IDS] [--source-task ID] [--judge] --as A [--json]');
    const actor = makeActor(opts, call.env);
    const text = scrub(fs.readFileSync(path.resolve(call.cwd, opts.body), 'utf8')).replace(/\r\n?/g, '\n').trim();
    const line = `Cause: ${cause}`;
    const description = text.split('\n').includes(line) ? text : `${text}\n\n${line}`;
    const runs = String(opts.run ?? '').split(',').filter(Boolean);
    const reply = (data) => print(opts, data, data.filed ? `filed ${data.task}` : `not filed (${data.reason}${data.task ? ` ${data.task}` : ''})`);
    // Jev's choice is limited to the first 40 open tasks.
    const model = load(opts);
    const dup = improvementDuplicate(model, line, title);
    if (dup) return reply({ filed: false, reason: 'duplicate', task: dup.id });
    let jevFallback;
    if (opts.judge) {
      // Jev is asked once per cause, through judgeCause (lib/jev.mjs): a lease is published before the call and the answer,
      // or a fallback, is published once after it, before the ledger write. A cause whose lease is in flight reports judging
      // and changes nothing. A lease whose process has ended may have been answered before the interruption, so it settles
      // as a fallback and is not asked again. A call that fails before the lease leaves nothing, so the next attempt is judged.
      const timeoutMs = timeoutFrom(call.env); // a bad timeout fails the call here, before any lease is written
      const open = openTasks(model).slice(0, 40).map((t) => ({ id: t.id, title: oneLine(t.meta.title) }));
      const { request } = improvementRequest({ idea: { title, cause, text: description }, open });
      const res = judgeCause(call.project, cause, {
        request,
        timeoutMs,
        beforePublish: () => holdAt(call.env, 'lease'),
        ask: () => {
          holdAt(call.env, 'ask');
          const r = askJev(request);
          const ans = r.ok ? improvementAnswers(r.decisions, request.questions) : null;
          return ans ? { verdict: ans.verdict, task: ans.task } : null;
        },
      });
      if (res.inFlight) return reply({ filed: false, reason: 'judging' });
      const judged = res.judged;
      if (judged.fallback) jevFallback = 'jev-fallback';
      else if (judged.verdict !== 'harness' || judged.task) return reply({ filed: false, reason: 'judged-task', task: judged.task });
    }
    const res = fileIdea(opts, actor, { title, description, cause, sourceTask: opts.sourceTask });
    reply(res.filed ? { ...res, runs, ...(jevFallback && { jevFallback }) } : res);
  },

  // Outside events (a source link, a title and a text) filed as IDEA tasks labelled intake, once per source, at most
  // INTAKE_FILED per call. The event's text is untrusted: scrubbed, comment openers broken and quoted under a data line.
  intake(opts) {
    if (!opts.events) throw new Error('usage: intake --events FILE --as A [--json]');
    const actor = makeActor(opts, call.env);
    let events;
    try { events = JSON.parse(fs.readFileSync(path.resolve(call.cwd, opts.events), 'utf8')); } catch (e) { throw new Error(`intake: cannot read the events file: ${e.message}`); }
    if (!Array.isArray(events) || events.length > INTAKE_READ || !events.every((e) => e && typeof e === 'object' && !Array.isArray(e))) {
      throw new Error(`intake: the events file must hold a JSON array of at most ${INTAKE_READ} objects with source, title and body; nothing was written`);
    }
    const sourceLine = (source) => `Source: ${source}`;
    // Only a whole line of an intake task's file counts, so a quoted link (> ...) or a longer link never matches.
    const duplicate = (model, source) => byOrdinal(model).find((t) => [].concat(t.meta.labels ?? []).includes('intake')
      && t.raw.replace(/\r\n?/g, '\n').split('\n').includes(sourceLine(source)));
    const result = { filed: [], duplicates: [], invalid: [], left: 0 };
    const model = load(opts);
    for (const [index, e] of events.entries()) {
      if (result.filed.length === INTAKE_FILED) { result.left = events.length - index; break; }
      const reason = intakeProblem(e);
      if (reason) { result.invalid.push({ index, reason }); continue; }
      const { source } = e;
      let dup = duplicate(model, source);
      if (!dup) {
        const words = breakOpeners(scrub(e.title).replace(/\s+/g, ' ').trim());
        const title = ideaTitle(words);
        const text = breakOpeners(scrub(e.body).replace(/\r\n?/g, '\n'));
        const description = [INTAKE_DATA_LINE, '', sourceLine(source), '', ...text.slice(0, INTAKE_BODY).split('\n').map((l) => `> ${l}`),
          ...(text.length > INTAKE_BODY ? [`(cut at ${INTAKE_BODY} characters; the full text is at the source)`] : [])].join('\n');
        const res = write(opts, actor, (m) => {
          dup = duplicate(m, source);
          if (dup) return null;
          const { id, change } = newIdea(m, { title, description, labels: ['intake'] });
          return { message: `Intake ${id}: ${source}`, result: id, changes: [change] };
        });
        if (!dup) { result.filed.push({ task: res.result, source }); continue; }
      }
      result.duplicates.push({ task: dup.id, source });
    }
    print(opts, result, () => [
      ...result.filed.map((f) => `filed ${f.task} from ${f.source}`),
      ...result.duplicates.map((d) => `duplicate of ${d.task}: ${d.source}`),
      ...result.invalid.map((i) => `invalid event ${i.index}: ${i.reason}`),
      `${result.left} left for the next call`,
    ].join('\n'));
  },

  // A lesson: one dated line in a task's Implementation Notes, or a new improvement idea without --task.
  lesson(opts) {
    // Checked before the scrub, which would mask the address: a typed private address is refused, not written masked.
    if (privateEmails(opts._.join(' ')).size) throw refuse(emailRefusal(opts.task ? 'the task card' : 'the new idea', opts.task ? 'section Implementation Notes' : 'section Description'));
    const text = scrub(opts._.join(' ')).replace(/\s+/g, ' ').trim();
    if (!text) throw new Error('usage: lesson <text> [--task ID] --as A');
    const actor = makeActor(opts, call.env);
    if (opts.answers && !opts.task) throw new Error('usage: lesson <text> --task ID --answers <finding ref> --as <po>');
    if (!opts.task) {
      const res = write(opts, actor, (model) => {
        const { id, change } = newIdea(model, { title: ideaTitle(text), description: text, labels: ['improvement'], sourceTask: opts.sourceTask });
        return { message: `Lesson ${id}`, result: id, changes: [change] };
      });
      return print(opts, { id: res.result, created: true, ledger: res.commit }, `created ${res.result}`);
    }
    const id = opts.task;
    if (GOAL_FIT_LINE.test(text)) throw new Error(`a "Goal fit (coordinator):" line is the coordinator's and only its own command records it: ${goalFitHow(id)}`);
    if (REPAIR_MARKER.test(text)) throw new Error(`a "Repair of <id> (found ...)" line is the coordinator's and only its own command records it: ${fixesHow(id)}`);
    // A PO answer counts only as the receipt `answer` records beside its line, so a lesson cannot carry the marker by hand.
    if (!opts.answers && PO_ANSWER_LINE.test(text)) throw new Error(`a "PO answer to <ref>:" line is the PO's and only its command records it: hb task lesson <text> --task ${id} --answers <finding ref> --as <po>`);
    const date = (opts.now ?? new Date().toISOString()).slice(0, 10);
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      if (!opts.answers) return lessonPlan(t, date, text);
      const d = model.derived(id);
      const valid = countedReceipts(model, id).valid;
      if (!roleFor(model, t, 'po', actor.id)) throw refuse(`only the PO (${t.meta.po}) or a delegate recorded for that role may answer a finding`);
      if (d.stage === CLOSED) throw refuse(`${id} is closed; an answer counts only after hb task reopen ${id} --channel "<words>" --as <po>`);
      if (d.condition === 'PAUSED') throw refuse(`${id} is paused; an answer counts only after its PO resumes it`);
      // A ref is "<receipt file>#<id>" or, for a run's receipt, "run:<run>:<node>#<id>"; only an open task finding can be answered.
      const open = d.open.task.find((e) => [`${e.receipt}#${e.finding}`, ...d.toRecheck.filter((x) => x.receipt === e.receipt && x.finding === e.finding && x.run && x.node).map((x) => `run:${x.run}:${x.node}#${x.finding}`)].includes(opts.answers));
      if (!open) throw refuse(`${opts.answers} names no open task finding of ${id}${d.open.task.length ? `; open: ${d.open.task.map((e) => `${e.receipt}#${e.finding}`).join(', ')}` : ''}`);
      return { message: `PO answer for ${id}`, result: t.version, changes: [[t.file, appendNote(t.raw, `- ${date}: PO answer to ${opts.answers}: ${text}`)],
        newReceipt('answer', id, { receipt: open.receipt, finding: open.finding, taskVersion: t.version, text }, actor, 'po')] };
    });
    print(opts, { id, version: res.result, ledger: res.commit }, `noted on ${id}`);
  },

  // An owner question answered in one write: the n-th checklist line of Open Questions (ticked or not, counted from 1) is
  // ticked with its decision. Open Questions is not normative, so the version, the grill and the READY approval stay, and
  // no receipt is written, so a release without this command reads the file as before.
  answer(opts) {
    const [id] = opts._;
    const n = /^[1-9]\d*$/.test(String(opts.question ?? '')) ? Number(opts.question) : null;
    const flat = (v) => scrub(String(v ?? '')).replace(/\s+/g, ' ').trim();
    const decision = flat(opts.decision);
    if (!id || !n || !decision) throw new Error('usage: answer <id> --question <n> --decision <text> [--person human:<name> --words "<their words>" --source "<where and when>"] --as <po, owner or coordinator>');
    const actor = makeActor(opts, call.env);
    const said = chatWords(opts);
    const date = (opts.now ?? new Date().toISOString()).slice(0, 10);
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      const d = model.derived(id);
      if (d.stage === CLOSED) throw refuse(`${id} is closed; its questions are answered only after hb task reopen ${id} --channel "<words>" --as <po>; nothing written`);
      if (d.condition === 'PAUSED') throw refuse(`${id} is paused; its questions are answered only after its PO resumes it; nothing written`);
      if (!['po', 'owner', 'coordinator'].some((role) => roleFor(model, t, role, actor.id))) {
        throw refuse(`${actor.id} may not answer ${id}'s questions; only its PO (${t.meta.po || 'unset'}), owner (${ownerHolder(model, t) || 'unset'}), coordinator (${t.meta.coordinator || 'unset'}) or a delegate recorded for those roles may; nothing written`);
      }
      chatLimits(model, id, actor, said);
      const text = t.raw.replace(/\r\n?/g, '\n');
      const begin = text.indexOf('<!-- SECTION:HB_QUESTIONS:BEGIN -->');
      const end = begin < 0 ? -1 : text.indexOf('<!-- SECTION:HB_QUESTIONS:END -->', begin);
      const lines = end < 0 ? [] : text.slice(begin, end).split('\n');
      const items = lines.flatMap((l, i) => (CHECKLIST.test(l) ? [i] : []));
      const at = items[n - 1];
      if (at === undefined) throw refuse(`${id} has no question ${n}; Open Questions holds ${items.length}; nothing written`);
      if (!/^- \[ \]/.test(lines[at])) throw refuse(`question ${n} of ${id} is already answered; nothing written`);
      const words = said ? `; ${said.person} said "${flat(said.words)}" (${flat(said.source)})` : '';
      lines[at] = `${lines[at].replace(/^- \[ \]/, '- [x]')} - decision (${actor.id}, ${date}): ${decision}${words}`;
      return { message: `Answer to question ${n} of ${id}`, result: t.version, changes: [[t.file, `${text.slice(0, begin)}${lines.join('\n')}${text.slice(end)}`]] };
    });
    print(opts, { id, question: n, version: res.result, ledger: res.commit }, `answered question ${n} of ${id}`);
  },

  // Whether a task fits the project's goals, by its coordinator: one dated line in its Implementation Notes, written
  // the way a lesson is, so the version, the grill and the approval stay.
  'goal-fit'(opts) {
    const [id, verdict, ...words] = opts._;
    const reason = scrub(words.join(' ')).replace(/\s+/g, ' ').trim();
    if (!id || !['yes', 'partly', 'no'].includes(verdict) || !reason) throw new Error('usage: goal-fit <id> yes|partly|no "<reason>" --as <coordinator>');
    const actor = makeActor(opts, call.env);
    const date = (opts.now ?? new Date().toISOString()).slice(0, 10);
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      const d = model.derived(id);
      if (d.stage === 'DONE') throw refuse(`${id} is DONE; a goal-fit line is for a task not yet delivered`);
      // A receipt written while the task is closed or paused would not count (validReceipts), so none is written.
      if (d.stage === CLOSED) throw refuse(`${id} is closed; a goal fit counts only after hb task reopen ${id} --channel "<words>" --as <po>`);
      if (d.condition === 'PAUSED') throw refuse(`${id} is paused; a goal fit counts only after its PO resumes it with hb task resume ${id} --channel "<words>" --as <po>`);
      // A task that names no coordinator yet, such as a new idea, takes the line from any writer.
      if (t.meta.coordinator && !coordinatorFor(model, t, actor.id)) throw refuse(`${actor.id} may not assess ${id}; only its coordinator (${t.meta.coordinator}) or a delegate recorded for that role may`);
      // The receipt is what ready and the goalFit field count; the line is what a reader of the task sees.
      return { message: `Goal fit for ${id}`, result: t.version, changes: [[t.file, appendNote(t.raw, `- ${date}: Goal fit (coordinator): ${verdict}, ${reason}`)],
        newReceipt('goal-fit', id, { taskVersion: t.version, verdict, reason }, actor, 'coordinator')] };
    });
    print(opts, { id, verdict, version: res.result, ledger: res.commit }, `goal fit noted on ${id}`);
    printNext(opts, [id], actor, res.after);
  },

  // A repair linked to the accepted work it fixes (DH-1960): a `fixes` receipt, which hb metrics counts, and one dated line in
  // the repair task's Implementation Notes, written the way a lesson is, so its version, grill and approval stay.
  fixes(opts) {
    const [repair, repaired, ...words] = opts._;
    const what = scrub(words.join(' ')).replace(/\s+/g, ' ').trim();
    if (!repair || !repaired || !what) throw new Error(`usage: fixes <repair id> <repaired id> "<what was found>" --as <coordinator>`);
    const actor = makeActor(opts, call.env);
    const date = (opts.now ?? new Date().toISOString()).slice(0, 10);
    const res = write(opts, actor, (model) => {
      const t = task(model, repair);
      task(model, repaired);
      const d = model.derived(repair);
      const target = model.derived(repaired);
      const refusal = fixesRefusal(repair, repaired, target.stage);
      if (refusal) throw refuse(`${refusal}; nothing written`);
      // A receipt written while the repair task is closed or paused would not count (validReceipts), so none is written.
      if (d.stage === CLOSED) throw refuse(`${repair} is closed; a repair link counts only after hb task reopen ${repair} --channel "<words>" --as <po>; nothing written`);
      if (d.condition === 'PAUSED') throw refuse(`${repair} is paused; a repair link counts only after its PO resumes it; nothing written`);
      if (t.meta.coordinator && !coordinatorFor(model, t, actor.id)) throw refuse(`${actor.id} may not link ${repair}; only its coordinator (${t.meta.coordinator}) or a delegate recorded for that role may; nothing written`);
      const counted = countedReceipts(model, repair).valid;
      if (counted.some((r) => r.type === 'fixes' && r.repaired === repaired)) throw refuse(`${repair} is already linked as a repair of ${repaired}; nothing written`);
      const acceptedAt = countedReceipts(model, repaired).valid.filter((r) => r.type === 'owner-decision' && r.outcome === 'accept').at(-1)?.at ?? null;
      const found = foundWhen({ stage: target.stage, acceptedAt, created: t.meta.created_date });
      return { message: `Repair link ${repair} fixes ${repaired}`, result: t.version, changes: [[t.file, appendNote(t.raw, repairLine(date, repaired, found, what))],
        newReceipt('fixes', repair, { repaired, found, what }, actor, 'coordinator')] };
    });
    print(opts, { id: repair, repaired, version: res.result, ledger: res.commit }, `${repair} linked as a repair of ${repaired}`);
  },

  save(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    const dir = path.join(call.project, 'backlog');
    if (!fs.existsSync(path.join(dir, '.git'))) throw new Error('no backlog/ checkout; run hb task init');
    assertCheckoutRoute(call.project, call.route);
    // The checkout follows a redaction, or refuses its unsaved edits, before the card is read (DH-2192).
    let fetched;
    if (!opts.dryRun) { guardWorkflowWrite(call); guardWrite(); fetched = followRedaction(); }
    const rel = fs.readdirSync(path.join(dir, 'tasks')).map((f) => `tasks/${f}`).find((f) => f.endsWith('.md') && parseTask(fs.readFileSync(path.join(dir, f), 'utf8')).meta.id === id);
    if (!rel) throw new Error(`no task ${id} in backlog/`);
    const content = fs.readFileSync(path.join(dir, rel), 'utf8').replace(/\r\n/g, '\n');
    for (const g of markerGaps(content)) out('stderr', `note: section ${g.title} lacks ${g.missing.join(' and ')} under its heading, so its text may not be read\n`);
    const typed = parseTask(content);
    for (const f of plainTextFindings(typed.meta.title, typed.sections.description)) {
      out('stderr', `note: ${id}: the ${f.where} holds ${f.holds.join(' and ')}; write it in plain words for a person and keep technical detail after the opening\n`);
    }
    const head = checkoutHead(call.project, dir);
    const snap = cache().snapshot(head);
    const saved = new Map([[rel, content]]);
    const res = write(opts, actor, (model) => {
      const current = model.tasks.get(id);
      // Compare with the checkout's copy of the file as the ledger knows it, so a rename still works. The cache gives
      // that copy when it holds the checkout's commit; a file missing there reads as empty.
      const copy = !current ? '' : snap ? snap.files.find(([p]) => p === current.file)?.[2] ?? ''
        : git(call.project, ['show', `${head}:${current.file}`], { allowFail: true }).out;
      const seen = copy.replace(/\r\n/g, '\n');
      if (current && current.raw.replace(/\r\n/g, '\n').trim() !== seen.trim()) throw new Error(`${id} changed on the ledger since your checkout; to update: ${RECOVERY(rel, call.route)}`);
      if (current && current.raw.replace(/\r\n/g, '\n') === content && current.file === rel) {
        // An unchanged file gets only the copies the ledger does not hold yet: its status, and its ticks and record where
        // the receipts differ (an older release may have left them). The view runs in write(), so a changed tick is noted.
        const stage = model.derived(id).stage;
        const text = current.meta.status === stage ? current.raw : setField(current.raw, 'status', stage);
        const decision = decisionOf(model, id);
        const shown = applyView(text, decision, decision && recordOf(model, decision));
        return shown === current.raw ? null : { message: `Save the status and acceptance of ${id}`, changes: [[rel, text]], result: null };
      }
      const changes = [[rel, content]];
      if (current && current.file !== rel) { changes.push([current.file, null]); saved.set(current.file, null); }
      const parsed = parseTask(content);
      for (const field of TARGET_FIELDS) {
        const value = parsed.meta[field];
        if (blankTaskTarget(value)) continue;
        if (canonical(value) !== canonical(current?.meta[field])) assertTaskTarget(id, field, value);
      }
      // The card's optional effort names a thinking level (DH-1032); an empty value reads as absent. It stays outside the
      // versioned fields, so setting it keeps the version, grill, reviews and READY approval as they are.
      const effort = parsed.meta.effort === undefined || parsed.meta.effort === null ? '' : String(parsed.meta.effort).trim();
      if (effort && !EFFORTS.includes(effort)) throw new Error(`${id} names effort ${JSON.stringify(parsed.meta.effort)} on its card; use one of ${EFFORTS.join(', ')}; nothing was written`);
      const words = ownerWrite(actor, id, ownerOf(model, current), ownerOf(model, parsed), opts.channel);
      // expected_children restrains the claim (DH-269): from READY on only the PO, the coordinator or a delegate they
      // recorded may change it, so the claimant cannot lift the refusal that restrains it.
      if (current && JSON.stringify(expectedChildren(parsed)) !== JSON.stringify(expectedChildren(current)) && STAGE[model.derived(id).stage] >= STAGE.READY) {
        const roles = [...(model.receipts.get('*') ?? []), ...countedReceipts(model, id).valid];
        if (!coordinatorFor(model, current, actor.id) && !roleFor(model, current, 'po', actor.id)) {
          throw refuse(`${actor.id} may not change expected_children of ${id} at ${model.derived(id).stage}; only the coordinator (${current.meta.coordinator || 'unset'}), the PO (${current.meta.po || 'unset'}) or a delegate they recorded may`);
        }
      }
      const version = taskVersion(parsed);
      const changed = !current || current.version !== version;
      if (changed) {
        // A save that changes only the four role fields records a role-change receipt instead of a draft one, joining
        // the two versions so the earlier grill, rechecks, READY approval and claim keep counting and the saver does
        // not become a drafter of the new version. Only the coordinator, the PO, the owner in force before the edit or
        // named by it, or a delegate they recorded may record one; any other saver keeps today's draft receipt. The
        // receipt pins the owner in force at the from version, so a later change of the project default leaves it be.
        const newValues = normativeValues(parsed);
        const before = current && normativeValues(current);
        const diff = before ? Object.keys(before).filter((k) => canonical(before[k]) !== canonical(newValues[k])) : [];
        const rolesOnly = diff.length > 0 && diff.every((k) => ROLE_FIELDS.includes(k));
        const groomed = !!current && countedReceipts(model, id).valid.some((r) => r.type === 'draft' || r.type === 'migrated');
        const named = current && { ...current, meta: { ...current.meta, owner: parsed.meta.owner ?? '' } };
        const bridges = rolesOnly && groomed && (coordinatorFor(model, current, actor.id) || roleFor(model, current, 'po', actor.id)
          || roleFor(model, current, 'owner', actor.id) || roleFor(model, named, 'owner', actor.id));
        if (bridges) {
          const d = model.derived(id);
          // A role change while closed or paused would be recorded but never count (a role-change is administrative,
          // like a handover, but these two states ignore it), so ask for the reopen or resume first, as hb task paths does.
          if (d.stage === CLOSED) throw refuse(`${id} is closed; reopen it with hb task reopen ${id} --channel "<words>" --as <the PO> before its roles change`);
          if (d.condition === 'PAUSED') throw refuse(`${id} is paused; resume it before its roles change`);
          const snap = versionSnapshot(model, current.version);
          if (snap.present && !snap.values) throw refuse(`${id} version ${current.version.slice(0, 12)} has a version snapshot that does not verify; its history cannot be bridged, so its roles cannot be changed this way`);
          const receipt = newReceipt('role-change', id, { from: current.version, to: version, roles: Object.fromEntries(ROLE_FIELDS.map((k) => [k, newValues[k]])), ownerInForce: ownerOf(model, current), ownerAfter: ownerOf(model, parsed), attestation: 'roles-only' },
            actor, roleFor(model, current, 'po', actor.id) ? 'po' : coordinatorFor(model, current, actor.id) ? 'coordinator' : 'owner');
          const withBridge = [...changes, ...(snap.present ? [] : [snapshotFile(current)]), receipt];
          return { message: `Save ${id}${words}`, changes: withBridge, result: version, check(afterModel) {
            parentGuard(model, afterModel);
            const now = afterModel.derived(id).stage;
            // A role change must keep the stage: a lower one would undo an owner acceptance, and a higher one means a
            // versionless decision judged by the moved role (a scope change or release) stopped counting, reviving the
            // evidence it had invalidated. The ordinary commands reconcile either state first.
            if (STAGE[now] !== STAGE[d.stage]) {
              const reasons = afterModel.derived(id).gates.filter((g) => !g.ok).map((g) => `${g.into}: ${g.reasons.join('; ')}`).join('; ');
              throw refuse(`changing the roles of ${id} would move it from ${d.stage} to ${now}; ${reasons}; nothing was written`);
            }
          } };
        }
        changes.push(newReceipt('draft', id, { taskVersion: version }, actor, 'drafter'));
      }
      return { message: `Save ${id}${words}`, changes, result: changed ? version : null, check(after) { parentGuard(model, after); } };
    }, saved, fetched);
    if (res.viewed.has(id)) out('stderr', `note: ${id}: the ticks and Final Summary record were set from the owner's acceptance in the ledger, not as saved\n`);
    print(opts, { id, version: res.result ?? null, ledger: res.commit, unchanged: !!res.unchanged }, res.unchanged ? `${id} unchanged` : `saved ${id}`);
    if (!res.unchanged) printNext(opts, [id], actor, res.after ?? undefined);
  },

  record(opts) {
    const [id, type] = opts._;
    // --example answers before any actor, ledger or --file read, so it works in a project with no ledger.
    if (opts.example !== undefined) {
      const refused = OWN_COMMANDS.includes(opts.example) ? `${opts.example} has its own command` : !Object.hasOwn(RECORD_EXAMPLES, opts.example) ? `${opts.example} is not a record type` : null;
      if (refused) throw new Error(`${refused}; record --example takes one of ${RECORD_EXAMPLE_TYPES}`);
      return print(opts, RECORD_EXAMPLES[opts.example]);
    }
    if (OWN_COMMANDS.includes(type)) throw new Error(`${type} has its own command${{ resume: `: hb task resume ${id} --channel "<your words>" --as <you>`, landing: ': hb task landed <id>... --on <branch> --commit <sha> --channel "<your words>" --as <coordinator>', evidence: `: hb task evidence ${id} --file <path> --as <the coordinator, PO, owner or a delegate they recorded>`, 'role-change': `: edit the role fields in the task file and run hb task save ${id} --as <the coordinator, PO, owner or a delegate they recorded>` }[type] ?? ''}`);
    const actor = makeActor(opts, call.env);
    const fields = JSON.parse(fs.readFileSync(opts.file, 'utf8'));
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      // The two types that are another role's decision take the same check as their own command, so record is no way round it.
      if (type === 'scope-change') decides(model, id, actor, ['po'], 'change the scope of');
      if (type === 'dependency-override') decides(model, id, actor, ['coordinator', 'po'], 'override');
      const extra = type === 'draft' || (type === 'grill' && !fields.taskVersion) || (type === 'recheck' && fields.subject === 'task' && !fields.taskVersion) ? { taskVersion: t.version } : {};
      const data = { ...extra, ...fields };
      if (type === 'verify') {
        const none = checksNoneDeclaration();
        if (none) throw refuse(`${id}: ${checksNoneRefusal(none)}`);
        const heads = [...new Set(countedReceipts(model, id).valid.flatMap((r) => (r.coverage ?? []).map((c) => c.head)).filter(Boolean))];
        data.repairedTaskHeads = heads.filter((head) => git(call.project, ['merge-base', '--is-ancestor', head, data.reviewedHead], { allowFail: true }).ok);
        data.repairedIntegrationHeads = heads.filter((head) => git(call.project, ['merge-base', '--is-ancestor', head, data.integrated], { allowFail: true }).ok);
      }
      if (data.coverage !== undefined && !(type === 'review' || (type === 'recheck' && data.subject === 'code'))) throw new Error('coverage requires a code review or recheck');
      return { message: `${type} ${id}`, changes: [newReceipt(type, id, attestCoverage(model, id, data, actor, [], type), actor, opts.role ?? fields.role ?? 'reviewer')] };
    });
    print(opts, { id, type, ledger: res.commit }, `recorded ${type} for ${id}`);
    printNext(opts, [id], actor, res.after);
  },

  // Writes several receipts in one commit, skipping receipts that already exist for the same run and node.
  'record-batch'(opts) {
    const batch = JSON.parse(fs.readFileSync(opts.file, 'utf8'));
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
        const kept = (c) => {
          const receipt = coverageReceipt(c?.receipt, c?.finding);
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
      for (const r of batch.receipts ?? []) {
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
        const final = taskVersion(parseTask(content));
        if (t.version === final) {
          if (batch.note) {
            const text = applyNote(applyQuestions(t.raw, content), batch.note);
            if (text !== t.raw) changes.push([t.file, text]);
          }
        } else if (t.version === batch.proposal.expectVersion) {
          // A groomed proposal changes the version of a task someone holds a claim on only when hb admitted the run with
          // --claimed from the task's coordinator or PO (the run message names who); otherwise the whole batch is refused.
          // It is never silent: one dated line in Implementation Notes names the claimant, who passed --claimed, both
          // versions and the run.
          const claimant = model.derived(t.id).claim?.actor.id;
          const by = batch.proposal.claimedBy;
          if (claimant && !(by && (coordinatorFor(model, t, by) || roleFor(model, t, 'po', by)))) {
            throw new Error(`${t.id} is claimed by ${claimant}, and run ${batch.proposal.run ?? 'unknown'} was not started with --claimed by its coordinator (${t.meta.coordinator || 'none'}) or PO (${t.meta.po || 'none'})${by ? `; ${by} passed it` : ''}; proposal refused, nothing recorded. Release the claim and record the run again, or groom the task again with --claimed`);
          }
          if (claimant) groomedWhileClaimed = `${t.id} was groomed while claimed by ${claimant}, on --claimed from ${by}: task version ${t.version.slice(0, 12)} to ${final.slice(0, 12)}, run ${batch.proposal.run ?? 'unknown'}`;
          const noted = (text) => (claimant ? appendNote(text, `- ${new Date(batchTime).toISOString().slice(0, 10)}: ${groomedWhileClaimed}`) : text);
          if (batch.note) {
            const applied = applyProposal(t.raw, content);
            if (taskVersion(parseTask(applied)) !== final) throw new Error(`${t.id}: applying the proposal would not reproduce version ${final}; proposal refused`);
            const text = noted(applyNote(applyQuestions(applied, content), batch.note));
            if (text !== t.raw) changes.push([t.file, text]);
          } else {
            changes.push([t.file, noted(content)]);
          }
        } else {
          throw new Error(`${t.id} changed since the run loaded it; proposal refused`);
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
        // A run's receipts are bound to the node that produced them; the run and verify receipts to the recorder.
        const expected = r.type === 'run' || r.type === 'verify' ? actor.id : `archon:${r.run}:${r.node}`;
        if (!r.run || !r.node || r.actor?.id !== expected) throw new Error(`${r.type} receipt for ${r.node ?? '?'} must name actor ${expected}`);
        const previous = earlier.findLast((x) => sameNode(x, r)) ?? exists(r);
        if (previous && !retry(previous, r)) continue;
        const { type, task: id, actor: a, role, ...fields } = r;
        if (fields.coverage !== undefined && !(type === 'review' || (type === 'recheck' && fields.subject === 'code'))) throw new Error('coverage requires a code review or recheck');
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
    const findings = selectionOf(d, subject).map(({ deferred, ...f }) => f);
    // Code advice: a counted code receipt's advice and its should and nit findings, which never block (DH-1282); a
    // finding already listed (an accepted one owed repair) is not repeated.
    const listed = new Set(findings.map((f) => `${f.receipt}#${f.finding}`));
    const advice = subject === 'code'
      ? countedReceipts(model, t.id).valid.filter((r) => r.type === 'review' || (r.type === 'recheck' && r.subject === 'code'))
        .flatMap((r) => [...(r.advice ?? []), ...(r.findings ?? []).filter((f) => f.severity === 'should' || f.severity === 'nit')].map((f) => ({ receipt: r.file, id: f.id, text: f.text })))
        .filter((f) => !listed.has(`${f.receipt}#${f.id}`))
      : (d.advice ?? []).map(({ severity, ...f }) => f);
    // Observations are listed with the task findings as information: they are not findings and need no disposition.
    const observations = subject === 'task' ? taskObservations(model, t.id) : [];
    print(opts, { id: t.id, stage: d.stage, condition: d.condition, subject, taskVersion: t.version, ledger: model.commit, findings, advice, observations },
      (x) => [[...x.findings.map((e) => e.severity.padEnd(8) + ' ' + e.receipt + '#' + e.finding + ' ' + e.text), ...x.advice.map((e) => 'advice   ' + e.receipt + '#' + e.id + ' ' + e.text)].join('\n') || 'no open material ' + subject + ' findings', ...observationLines(x.observations)].join('\n'));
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
      if (!coordinator && !po) throw new Error(`${actor.id} is not the coordinator (${t.meta.coordinator}) or a delegate; the PO may confirm only a task proposal that rejects every finding, under the setting pumpConfirm`);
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
      const settings = fastLaneSettings(model.hb);
      if (!settings.enabled && !opts.full) throw refuse(settings.reason);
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
        const empty = fastLaneEmptyFields(t);
        const problems = [fastLaneCriteriaProblem(t), empty.length && `required fields are empty: ${empty.join(', ')}`, fastLaneHarnessProblem(t, call.project)].filter(Boolean);
        if (problems.length) throw refuse(problems.join('; ') + (empty.length ? `; fill them, save the task with hb task save ${id}, then run this command again` : ''));
      }
      // Older task scripts recognize observable selections and tolerate an extra basis field.
      return { message: `Select fast lane for ${id}`, changes: [newReceipt('fast-lane', id, {
        taskVersion: t.version, attestation: 'observable', ...(signs && { basis: 'signs' }),
      }, actor, 'coordinator')] };
    });
    print(opts, { id, ledger: res.commit }, opts.full ? `Full route selected for ${id}; run hb run hornbook-groom --task ${id}, then hb deliver ${id} --as <coordinator>.` : STAGE[selectedStage] >= STAGE.IMPLEMENTING ? `Fast lane selected for ${id}; continue with hb deliver ${id} --as <coordinator>.` : `Fast lane selected for ${id}; after inspecting the task, the PO can run hb task ready ${id} --channel "<approval>" --as <po>.`);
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
      const result = fastLaneDiff(call.project, base, d.reviewedHead, fastLaneSettings(model.hb));
      if (result.reason) throw refuse(`${result.reason}; use hb task fast-lane ${id} --full --as <coordinator-or-po>, then hb deliver ${id} for the full route`);
      return { t, valid, selection, d, base, result };
    };
    if (opts.attest === undefined && opts.digest === undefined) {
      const { d, base, result } = inspect(load(opts));
      return print(opts, { ...result, base, head: d.reviewedHead }, (x) => `Inspect git diff ${x.base} ${x.head} (${x.source.files} source files, ${x.source.lines} lines; ${x.support.files} support files, ${x.support.lines} lines); digest ${x.digest}.${x.supportOver ? ` The ${x.supportOver.replace('diff exceeds the', 'diff is over the')}; the support cap may be passed by an attestation with --reason "<why>", the source cap cannot.` : ''} Attest only if no change affects schema, authentication, contracts or safety. After inspection, use hb task fast-lane-diff ${id} --attest eligible --digest ${x.digest}${x.supportOver ? ' --reason "<why>"' : ''} --as <coordinator-or-po>`);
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
    print(opts, { id, ledger: res.commit }, `Diff attested for ${id}; continue with hb deliver ${id} --as <coordinator>.`);
  },

  interpret(opts) {
    const id = opts._[0], actor = makeActor(opts, call.env);
    if (opts.widenScope === 'yes') throw refuse('an answer that widens scope needs hb task scope-change');
    if (!opts.run || !opts.question?.trim() || !(opts.done === undefined ? opts.widenScope === 'no' && opts.answer?.trim() && /^[1-9][0-9]*$/.test(opts.criterion ?? '') : opts.done?.trim() && opts.criterion === undefined && opts.answer === undefined && (opts.widenScope === undefined || opts.widenScope === 'no'))) throw new Error('usage: interpret <id> --run R --question Q (--criterion N --answer A --widen-scope no | --done D) --as <po>');
    const res = write(opts, actor, (model) => {
      const t = task(model, id), valid = countedReceipts(model, id).valid;
      if (!roleFor(model, t, 'po', actor.id)) throw refuse('only the PO or its recorded delegate may interpret a criterion');
      if (model.derived(id).condition === 'PAUSED') throw refuse(`${id} is paused`);
      const criterion = Number(opts.criterion);
      if (opts.done === undefined && !t.sections.acceptance?.[criterion - 1]) throw refuse('criterion does not exist on the current task version');
      if (valid.some((r) => r.type === 'interpretation' && r.run === opts.run && r.question === opts.question)) throw refuse('this question already has a decision; use scope-change for a new answer');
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
      return { message: `Interpret criterion for ${id}`, changes: [newReceipt('interpretation', id, { taskVersion: t.version, run: opts.run, question: opts.question, ...(opts.done === undefined ? { criterion, answer: opts.answer } : { done: opts.done }) }, actor, 'po')] };
    });
    print(opts, { id, ledger: res.commit }, `Interpretation recorded for ${id}.`);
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
      if (!coordinatorFor(model, t, actor.id)) throw new Error(`${actor.id} is not the coordinator (${t.meta.coordinator}) or a delegate`);
      // A code commit does not change; resolving it again refuses only a commit that is gone.
      if (subject === 'code') resolveCommit(call.project, target);
      const current = recheckTarget(model, t, subject, { head: subject === 'code' ? target : undefined, expectVersion: subject === 'task' ? target : undefined, repo: call.project, covered: subject === 'code' ? loaded.covered?.receipt : undefined });
      const stale = freshnessProblems(loaded, current);
      if (stale.length) throw new Error(`stale recheck, nothing recorded: ${stale.join('; ')}; run hornbook-recheck again and confirm the new proposal`);
      const { problems } = checkRecheckProposal(bytes, { ...boundTo, selection: current });
      if (problems.length) throw new Error(`stale or invalid proposal, nothing recorded: ${problems.join('; ')}`);
      const receipt = newReceipt('recheck', id, attestCoverage(model, id, fields, reviewer, [], 'recheck'), reviewer, 'reviewer');
      return { message: `Recheck ${id} (${subject}) from run ${run.slice(0, 8)}`, changes: [receipt], result: receipt[0] };
    });
    const receipt = existing ?? res.result;
    print(opts, { id, run, receipt, ledger: res.commit, unchanged: !!res.unchanged }, existing ? `run ${run} was already recorded in ${existing}` : `recorded ${receipt}`);
  },

  ready(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    const said = chatWords(opts);
    const channel = opts.channel ?? said?.source;
    if (!channel) throw new Error('ready needs --channel with the PO\'s words and where they were said');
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
        throw refuse(t.meta.po
          ? `${actor.id} may not decide ${id}; only the PO (${t.meta.po}) or a delegate it recorded may`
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
        if (reasons.length) throw refuse(notReady(id, reasons));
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
    commands.status({ ...opts, _: [id], noFetch: true, ledgerCommit: res.commit });
    printNext(opts, [id], actor, res.after);
  },

  claim(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    let shared = [], restart, mismatches = [], note;
    const res = write(opts, actor, (model) => {
      // Read first, so an invalid setting fails on any ledger.
      const plan = claimPlan(model, id, actor, parallelSettings(model.hb));
      ({ shared, restart, note } = plan);
      mismatches = branchMismatches(model, task(model, id));
      return plan;
    });
    if (note) out('stderr', `${note}\n`);
    for (const m of mismatches) out('stderr', `warning: ${mismatchText(m)}\n`);
    restartNote(`hb/task/${id}`, restart);
    sharedNotes(id, shared);
    print(opts, { id, ledger: res.commit, branch: `hb/task/${id}`, ...(mismatches.length && { mismatches }) }, `${actor.id} claimed ${id} on hb/task/${id}`);
    printNext(opts, [id], actor, res.after);
  },

  next(opts) {
    if (opts.parallel !== undefined) return proposeParallel(opts);
    const actor = makeActor(opts, call.env);
    let shared = [], restart, mismatches = [], note;
    const res = write(opts, actor, (model) => {
      const settings = parallelSettings(model.hb);
      const refused = new Map();
      for (const { task: t } of proposalOrder(model)) {
        const d = model.derived(t.id);
        if (d.claim || STAGE[d.stage] > STAGE.READY) continue;
        if (d.startHold) continue; // passedOver names the hold
        try {
          const plan = claimPlan(model, t.id, actor, settings);
          ({ shared, restart, note } = plan);
          mismatches = branchMismatches(model, t);
          return { ...plan, result: t.id };
        } catch (e) { if (!e.refusal) throw e; refused.set(t.id, e.message); }
      }
      const lines = passedOver(model, actor, settings.exclusive, { refused }).map((l) => l.reason);
      throw Object.assign(plain(`no task is available for this actor\n${lines.join('\n') || 'no unfinished task'}`), { refusal: true });
    });
    if (note) out('stderr', `${note}\n`);
    for (const m of mismatches) out('stderr', `warning: ${mismatchText(m)}\n`);
    restartNote(`hb/task/${res.result}`, restart);
    sharedNotes(res.result, shared);
    print(opts, { id: res.result, ledger: res.commit, ...(mismatches.length && { mismatches }) }, `${actor.id} claimed ${res.result}`);
    printNext(opts, [res.result], actor, res.after);
  },

  // Read only: the current state of the backlog and the next step of every task, for a new session.
  brief(opts) {
    const result = briefOf(load(opts), { ended: endedStore(cache(), { readOnly: !!opts.readOnly }) });
    if (opts.json) print(opts, result, result.text);
    else out('stdout', `${opts.short ? result.short : result.text}\n`);
  },

  // Read only: one screen that starts work: the project and its goal, the caller's roles, the one next command and
  // what never to do. The command comes from the same table every write prints its next step from.
  start(opts) {
    const actor = opts.as || call.env.HB_ACTOR ? makeActor(opts, call.env) : null;
    const data = startOf(load(opts), actor);
    print(opts, data, () => startText(data));
  },

  // Read only: the next step of each named task for the actor who asks, worded as every write prints it.
  'next-step'(opts) {
    if (!opts._.length) throw new Error('usage: next-step <id>... [--as <host>:<name>]');
    const actor = opts.as || call.env.HB_ACTOR ? makeActor(opts, call.env) : null;
    const model = load(opts);
    const steps = opts._.map((id) => ({ id, ...nextStep(stepView(model, id, actor)) }));
    print(opts, { ledger: model.commit, steps }, () => steps.flatMap((s) => s.lines.map((l) => `next: ${l}`)).join('\n'));
  },

  // Backlog-wide settings in the ledger's hb.json. A person, the owner (an agent owner default or a ledger-wide owner
  // delegate) changes every one; the shared-file lists also admit the coordinator and PO defaults (settingVia).
  set(opts) {
    const [key, raw] = opts._;
    if (!SETTINGS.includes(key)) throw new Error(`set changes ${SETTINGS.join(' or ')}, not ${key ?? 'nothing'}`);
    if (raw === undefined) throw new Error('usage: set <key> <value> [--channel "<why>"] --as <actor> (who may change which key: hb task help set)');
    const actor = makeActor(opts, call.env);
    let value;
    if (['integration', 'legacyIntegration', 'legacyRetiredHead', 'goalFit', 'admission'].includes(key) && !raw.startsWith('"')) value = raw;
    else try { value = JSON.parse(raw); } catch { throw new Error(`${key} needs a JSON value, not ${raw}`); }
    if (['integration', 'legacyIntegration'].includes(key) && (typeof value !== 'string' || !value || value.startsWith('-') || !git(call.project, ['check-ref-format', '--branch', value], { allowFail: true }).ok || !git(call.project, ['check-ref-format', `refs/heads/${value}`], { allowFail: true }).ok)) throw new Error(`${key} needs a valid nonempty Git branch name`);
    if (key === 'legacyRetiredHead' && (typeof value !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value))) throw new Error('legacyRetiredHead needs a full lowercase hex commit id (40 or 64 digits)');
    if (key === 'goalFit' && !['warn', 'required'].includes(value)) throw new Error('goalFit must be warn or required');
    if (key === 'admission' && !['declared', 'auto'].includes(value)) throw new Error('admission must be declared or auto');
    if (key === 'maxRunChars' && (!Number.isInteger(value) || value <= 0)) throw new Error('maxRunChars needs a positive integer');
    const sub = key.split('.')[1];
    const res = write(opts, actor, (model) => {
      // Admission first, in the ledger write, so the role defaults and delegations are read from the commit written on.
      const defaults = model.defaults ?? {};
      const admitted = settingVia(model, defaults, actor, key);
      if (!admitted) throw settingRefusal(defaults, actor, key);
      const note = settingNote(opts, actor, key, admitted);
      if (model.hbError) throw new Error(model.hbError);
      if (key === 'maxRunChars') {
        if (model.hb.maxRunChars === value) return null;
        return { message: `Set ${key}${note}`, changes: [['hb.json', `${JSON.stringify({ ...model.hb, maxRunChars: value }, null, 2)}\n`]] };
      }
      if (key === 'legacyRetiredHead') {
        if (model.hb.legacyRetiredHead === value) return null;
        if (model.hb.legacyRetiredHead != null) throw refuse(`legacyRetiredHead is already recorded as ${model.hb.legacyRetiredHead}; it cannot change`);
        // A branch setting names one branch: a name, or a hand-written one-entry list. Compare the refs they name, so
        // the same branch never reads as two; a present setting that names none or several refuses before any write.
        const branchName = (setting) => {
          if (setting == null || setting === '') return undefined;
          const name = Array.isArray(setting) && setting.length === 1 ? setting[0] : setting;
          return typeof name === 'string' && name ? name : null;
        };
        const integration = branchName(model.hb.integration), legacy = branchName(model.hb.legacyIntegration);
        const malformed = integration === null ? 'integration' : legacy === null ? 'legacyIntegration' : null;
        if (malformed) throw refuse(`${malformed} must name one branch; make the ledger setting name one branch and retry`);
        if (!integration || !legacy) throw refuse('set distinct integration and legacyIntegration branches before recording legacyRetiredHead');
        if (`refs/heads/${integration}` === `refs/heads/${legacy}`) throw refuse(`integration and legacyIntegration name the same branch ${integration}; set distinct branches before recording legacyRetiredHead`);
        const remote = remoteGit(['ls-remote', '--heads'], [`refs/heads/${integration}`, `refs/heads/${legacy}`]);
        if (!remote.ok) throw refuse(`integration comparison unavailable: cannot read ${routeName()}; restore access to ${routeName()} (${call.route.detail(remote.err) || 'Git returned no heads'})`);
        const heads = listedHeads(remote.out);
        for (const branch of [integration, legacy]) {
          const head = heads.get(`refs/heads/${branch}`);
          if (!head) throw refuse(`${routeName()} has no ${branch}; restore the branch before retirement`);
          if (head !== value) throw refuse(`${routeName()} ${branch} is at ${head}, not ${value}; make both heads equal to the recorded head before retirement`);
        }
        const taskErrors = [...model.taskErrors, ...model.errors.filter((error) => error.startsWith('duplicate id '))];
        for (const t of model.tasks.values()) for (const field of ['baseline', 'integration']) {
          if (Object.hasOwn(t.meta, field) && typeof t.meta[field] !== 'string') taskErrors.push(`${t.id}: ${field} must be a string`);
        }
        if (taskErrors.length) throw refuse(`cannot check unfinished tasks: ${taskErrors.join('; ')}; repair the ledger first`);
        const unfinished = byOrdinal(model).filter((t) => {
          const target = t.meta.integration || 'main', baseline = t.meta.baseline || target;
          return !ended(model.derived(t.id).stage) && (target === legacy || baseline === legacy);
        }).map((t) => t.id);
        if (unfinished.length) throw refuse(`unfinished tasks target ${legacy}: ${unfinished.join(', ')}; finish, retarget or close them first`);
        const min = opts.minRelease;
        if (typeof min !== 'string' || releaseVersion(min).length !== 3) throw refuse('supply --min-release with an x.y.z tail, at or above the first release carrying retirement reads');
        const running = activeRelease();
        if (!running || releaseVersion(running).length !== 3 || compareReleases(running, min) < 0) throw refuse(`active release ${running ?? '(unreadable)'} is unreadable or older than ${min}; activate a compatible release first`);
        // A shallow ledger history hides commits before its boundary, so the writer scan cannot see an older writer.
        const shallow = git(call.project, ['rev-parse', '--is-shallow-repository'], { allowFail: true });
        if (!shallow.ok) throw refuse(`cannot read whether the ledger history is shallow; ${shallow.err || 'Git returned no answer'}; retry when it is readable`);
        if (shallow.out === 'true') throw refuse(`the ledger history is shallow, so an older incompatible writer can be hidden; deepen it with git fetch --unshallow ${routeName()} and retry`);
        const log = git(call.project, ['-c', 'trailer.separators=:', 'log', '--reverse', '--format=%(trailers:unfold)%x00', model.commit], { allowFail: true });
        if (!log.ok) throw refuse('cannot read ledger writer history; restore access to the ledger and retry');
        let anchored = false;
        const older = [];
        for (const trailers of log.out.split('\0')) {
          const release = [...trailers.matchAll(/^Hb-Release:[ \t]*(.*)$/gmi)].at(-1)?.[1]?.trim();
          if (release === undefined) continue;
          if (!anchored) {
            if (releaseVersion(release).length === 3 && compareReleases(release, min) >= 0) anchored = true;
          } else if (releaseVersion(release).length !== 3 || compareReleases(release, min) < 0) {
            const actor = [...trailers.matchAll(/^Hb-Actor:[ \t]*(.*)$/gmi)].at(-1)?.[1]?.trim();
            older.push(`${actor || '(unknown actor)'}: ${release || '(unreadable)'}`);
          }
        }
        if (!anchored) throw refuse(`no ledger commit carries a compatible release at least ${min}; make a ledger write on that release first`);
        if (older.length) throw refuse(`incompatible later writers: ${older.join(', ')}; stop older writers, activate a newer compatible release, make a ledger write on it and pass that release as --min-release`);
        return { message: `Set ${key}${note}`, changes: [['hb.json', `${JSON.stringify({ ...model.hb, [key]: value }, null, 2)}\n`]] };
      }
      if (key === 'legacyIntegration') {
        const retired = model.hb.legacyIntegration;
        if (retired && retired !== value) throw refuse(`${retired} is already retired; cannot change legacyIntegration and allow its own task to be claimed again`);
        const held = [...model.tasks.keys()].find((id) => `hb/task/${id}` === value && model.derived(id).claim);
        if (held) throw refuse(`${held} has an active claim on its own branch ${value}; release that claim before setting legacyIntegration`);
      }
      if (key === 'integration' && model.hb.legacyIntegration) {
        const legacy = model.hb.legacyIntegration;
        if (value === legacy) throw refuse(`${value} is retired; integration must differ from legacyIntegration`);
        // Read inside every CAS attempt, before the same-value shortcut: a rival may have moved either branch.
        const remote = remoteGit(['ls-remote', '--heads'], [`refs/heads/${value}`, `refs/heads/${legacy}`]);
        if (!remote.ok) throw refuse(`integration comparison unavailable: cannot read ${routeName()}; ${call.route.detail(remote.err) || 'Git returned no heads'}`);
        const heads = listedHeads(remote.out);
        for (const branch of [value, legacy]) if (!heads.has(`refs/heads/${branch}`)) throw refuse(`${routeName()} has no ${branch}; integration was not changed`);
        const targetHead = heads.get(`refs/heads/${value}`), legacyHead = heads.get(`refs/heads/${legacy}`);
        if (targetHead !== legacyHead) throw refuse(`integration heads differ: ${value} ${targetHead.slice(0, 12)}; ${legacy} ${legacyHead.slice(0, 12)}; make ${routeName()}'s heads equal before changing integration`);
      }
      if (['integration', 'legacyIntegration', 'goalFit', 'admission'].includes(key)) {
        if (call.route.key && ['integration', 'legacyIntegration'].includes(key)) assertRemoteBranch(value);
        if (model.hb[key] === value) return null;
        return { message: `Set ${key}${note}`, changes: [['hb.json', `${JSON.stringify({ ...model.hb, [key]: value }, null, 2)}\n`]] };
      }
      if (key === 'fastLane') {
        const settings = fastLaneSettings({ fastLane: value });
        if (!settings.enabled && settings.reason !== 'fast lane is disabled') throw new Error(settings.reason);
        if (JSON.stringify(model.hb.fastLane) === JSON.stringify(value)) return null;
        return { message: `Set ${key}${note}`, changes: [['hb.json', `${JSON.stringify({ ...model.hb, fastLane: value }, null, 2)}\n`]] };
      }
      if (key === 'pumpConfirm') {
        // On unless stored false: hb pump run by a task's PO or PO delegate confirms an adjudication that rejects every
        // finding and records READY; who switched it is the commit's Hb-Actor. A choice equal to the default is still stored.
        if (typeof value !== 'boolean') throw new Error('pumpConfirm needs true or false');
        if (model.hb.pumpConfirm === value) return null;
        return { message: `Set ${key} to ${value}${note}`, changes: [['hb.json', `${JSON.stringify({ ...model.hb, pumpConfirm: value }, null, 2)}\n`]] };
      }
      const current = model.hb.parallel && typeof model.hb.parallel === 'object' && !Array.isArray(model.hb.parallel) ? model.hb.parallel : {};
      const next = { ...model.hb, parallel: { ...current, [sub]: value } };
      parallelSettings(next);
      if (JSON.stringify(current[sub]) === JSON.stringify(value)) return null;
      return { message: `Set ${key}${note}`, changes: [['hb.json', `${JSON.stringify(next, null, 2)}\n`]] };
    });
    // The exclusive list replaces the defaults, so the confirmation says so and names each default the new list drops.
    const dropped = key === 'parallel.exclusive' ? PARALLEL_DEFAULTS.exclusive.filter((f) => !value.includes(f)) : [];
    const exclusiveText = key !== 'parallel.exclusive' ? '' : `\nparallel.exclusive replaces the default list; the resulting list is ${JSON.stringify(value)}${dropped.length ? `; it drops the default${dropped.length > 1 ? 's' : ''} ${dropped.join(', ')}` : '; it keeps every default'}`;
    print(opts, { key, value, ledger: res.commit ?? null, unchanged: !!res.unchanged, ...(key === 'parallel.exclusive' && { replacesDefaults: true, dropped }) }, (res.unchanged ? `${key} unchanged` : `set ${key} to ${JSON.stringify(value)}`) + exclusiveText);
  },

  goals(opts) {
    const sub = opts._[0];
    if (!Object.hasOwn(goalCommands, sub)) throw new Error('usage: goals show [--json] | review --answer <id>=<yes|partly|no>:<evidence> ... [--add-to <id>=<task>] ... --as <actor>');
    goalCommands[sub](opts);
  },

  optimise(opts) {
    const sub = opts._[0];
    if (!Object.hasOwn(optimisation, sub)) throw new Error('usage: optimise add | confirm <id> | archive <id> | list');
    optimisation[sub](opts);
  },

  decision(opts) {
    const sub = opts._[0];
    if (!Object.hasOwn(decisionCommands, sub)) throw new Error('usage: decision record | list | show <id>');
    decisionCommands[sub](opts);
  },

  heartbeat(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    write(opts, actor, (model) => {
      const c = model.derived(id).claim;
      if (!c || c.actor.id !== actor.id) throw new Error(`${actor.id} does not hold ${id}`);
      return { message: `Heartbeat ${id}`, changes: [newReceipt('heartbeat', id, {}, actor, 'implementer')] };
    });
    print(opts, { id }, `lease renewed for ${id}`);
  },

  release(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    if (!opts.reason) throw new Error('release needs --reason');
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      // Read from the receipts, so a claim kept on a task that has since become a parent can be released.
      const { valid, legacy } = countedReceipts(model, id);
      const c = activeClaim(valid, legacy).claim;
      if (!c) throw new Error(`${id} has no active claim`);
      if (actor.id !== c.actor.id && !roleFor(model, t, 'po', actor.id) && !coordinatorFor(model, t, actor.id)) throw new Error(`${actor.id} may not release ${id}`);
      const receipt = newReceipt('release', id, { reason: opts.reason, released: c.actor.id }, actor, actor.id === c.actor.id ? 'implementer' : 'coordinator');
      return { message: `Release ${id}`, changes: [receipt], result: receipt[0] };
    });
    const finished = countedReceipts(res.after, id).finished.has(res.result);
    const stage = res.after.derived(id).stage;
    print(opts, { id, ledger: res.commit, finished, stage }, finished ? `released ${id}; it stays ${stage} and its finished work is kept`
      : `released ${id}; it needs a new PO decision (ready) before it can be claimed again`);
    printNext(opts, [id], actor, res.after);
  },

  // Brings a stale task branch up to the workflow remote's task-specific integration target after a release: a merge in a temporary
  // worktree, pushed without force by the claimant, coordinator or PO. --no-push keeps the merge and prints the push.
  // --drift also merges a target that holds newer commits on the same release (DH-1549); automatic callers never pass it.
  refresh(opts) {
    const id = opts._[0];
    if (!id) throw new Error('usage: refresh <id> [--drift] [--no-push] --as <actor>');
    if (opts.dryRun) throw new Error('refresh writes no ledger; use --no-push to merge without pushing');
    if (opts.ref) throw new Error('refresh reads the current backlog and the active release; --ref is not allowed');
    if (!opts.noPush) {
      guardWorkflowWrite(call);
      guardReadOnly();
    }
    const actor = makeActor(opts, call.env);
    const model = load(opts);
    const t = task(model, id);
    const d = model.derived(id);
    const integration = liveBranch(model.hb, t.meta.integration) || 'main';
    const branch = `hb/task/${id}`;
    const reply = (outcome, data, text) => print(opts, { id, stage: d.stage, integration, outcome, ...data }, text);

    // A parent has no branch of its own, and a task at VERIFY or later is integrated already: neither is refreshed.
    if (d.children.length) return reply('ineligible', { children: d.children.map((c) => c.id) }, `${id} is a parent task and has no branch of its own; nothing was merged. Refresh a child task instead.`);
    if (STAGE[d.stage] >= STAGE.VERIFY) return reply('integrates', {}, `${id} is ${d.stage}; it integrates as it is, so nothing was merged; its branch is refreshed only at IMPLEMENTING or REVIEW.`);
    if (!['IMPLEMENTING', 'REVIEW'].includes(d.stage)) return reply('ineligible', {}, `${id} is ${d.stage}; a task branch is refreshed only at IMPLEMENTING or REVIEW, so nothing was merged.`);

    readRunJournal(call.project, id);
    const active = activeRelease();
    if (!active) throw new Error(`cannot read the active release from ${stateRel(call.project, 'active.json')}; nothing was merged. Run hb doctor, activate a release, then run this command again.`);

    const remote = fetchBranch(branch);
    if (remote.missing) throw new Error(`${routeName()} has no ${branch}; nothing was merged. Claim ${id} with hb task claim ${id} --as ${actor.id}, then run this command again.`);
    if (remote.error) throw new Error(`${remote.error}; nothing was merged.`);
    const head = git(call.project, ['rev-parse', remote.ref]).out;
    const branchRelease = releaseAt(head);
    if (!branchRelease) throw new Error(`${branch} has no readable ${stateRel(call.project, 'ledger.json')} naming a release; nothing was merged. Restore the harness files on the branch, or claim ${id} again.`);
    const drift = branchRelease === active;
    if (drift && !opts.drift) return reply('no-op', { release: active, head }, `${id} needs no refresh: ${branch} already names the active harness ${active}; nothing was merged or pushed. To merge newer ${integration} commits on the same release, run hb task refresh ${id} --drift.`);

    // Who may push this branch: its claimant, its coordinator or its PO, and no one else.
    const allowed = [d.claim?.actor.id, ...effectiveRoles(model, t).po.actors, ...effectiveRoles(model, t).coordinator.actors].filter(Boolean);
    const mayPush = allowed.includes(actor.id) || coordinatorFor(model, t, actor.id);
    const who = allowed.length ? `only ${allowed.join(', ')} may` : 'no claimant, coordinator or PO is recorded, so no one may';
    if (!opts.noPush && !mayPush) throw refuse(`${actor.id} may not push ${branch}: ${who}. Run hb task refresh ${id} --no-push to inspect the merge without pushing it; nothing was merged.`);

    const target = fetchBranch(integration);
    if (target.missing) throw new Error(`${routeName()} has no ${integration}; nothing was merged. Push that branch or correct ${id}'s integration field, then run this command again.`);
    if (target.error) throw new Error(`${target.error}; nothing was merged.`);
    const targetHead = git(call.project, ['rev-parse', target.ref]).out;
    const targetRelease = releaseAt(targetHead);
    if (targetRelease !== active) {
      throw refuse(`${branch} names harness ${branchRelease}, and the active release is ${active}, but ${routeName()}/${integration} names ${targetRelease ?? 'no harness release'}, so merging it would not bring the branch up to date; nothing was merged. Push the activation of ${active} to ${integration}, then run hb task refresh ${id} again.`);
    }
    // Merging would change nothing here, but the branch's ledger would stay stale: report it rather than push a no-op.
    if (git(call.project, ['merge-base', '--is-ancestor', targetHead, head], { allowFail: true }).ok) {
      if (drift) return reply('no-op', { release: active, head }, `${id} needs no refresh: ${branch} names the active harness ${active} and already contains ${routeName()}/${integration}; nothing was merged or pushed.`);
      throw new Error(`${branch} already contains ${routeName()}/${integration}, but its ledger names ${branchRelease} rather than the active ${active}; nothing was merged or pushed. Move the branch to the active release, or claim ${id} again.`);
    }

    const dir = path.join(os.tmpdir(), `hb-refresh-${id}-${process.pid}-${randomBytes(3).toString('hex')}`);
    const added = git(call.project, ['worktree', 'add', '-q', '--detach', dir, call.route.key ? head : remote.ref], { allowFail: true });
    forgetRemoteMemo();
    if (!added.ok) throw new Error(`cannot create a temporary worktree at ${dir}: ${added.err || `git exited ${added.status}`}; nothing was merged or pushed.`);
    const drop = () => {
      const res = git(call.project, ['worktree', 'remove', '--force', dir], { allowFail: true });
      if (!res.ok) out('stderr', `note: could not remove the temporary worktree ${dir}: ${res.err || `git exited ${res.status}`}\n`);
    };
    const merged = git(dir, ['merge', '--no-edit', call.route.key ? targetHead : target.ref], { allowFail: true });
    if (!merged.ok) {
      const files = git(dir, ['-c', 'core.quotePath=false', 'diff', '--name-only', '--diff-filter=U'], { allowFail: true }).out.split('\n').filter(Boolean);
      drop();
      // hb pump matches the words "conflicts in" to skip this one task: keep them.
      if (files.length) throw new Error(`merging ${routeName()}/${integration} into ${branch} conflicts in ${files.join(', ')}; nothing was pushed and ${branch} is unchanged. Resolve it by hand:\n${refreshRoute(id, integration, dir)}`);
      throw new Error(`merging ${routeName()}/${integration} into ${branch} failed: ${merged.err || `git exited ${merged.status}`}; nothing was pushed and ${branch} is unchanged.`);
    }
    const to = git(dir, ['rev-parse', 'HEAD']).out;
    const mergedRelease = releaseAt('HEAD', dir);
    if (mergedRelease !== active) {
      throw new Error(`merged ${routeName()}/${integration} into ${branch} in ${dir}, but the result names harness ${mergedRelease ?? 'none'} rather than the active ${active}; nothing was pushed. Inspect ${dir}, or claim ${id} again.`);
    }
    const pushCommand = call.route.key ? `verify the private destination ${routeName()} from ${dir} before pushing HEAD to refs/heads/${branch}`
      : `git -C "${dir}" push origin HEAD:refs/heads/${branch}`;
    const pushNote = mayPush ? '' : `\nOnly the claimant, coordinator or PO may push it (${allowed.join(', ') || 'none recorded'}); ${actor.id} may not.`;
    const removeCommand = `git worktree remove --force "${dir}"`;
    if (opts.noPush) return reply('no-push', { release: { from: branchRelease, to: active }, from: head, to, worktree: dir }, `${id} refreshed in ${dir}: merged ${routeName()}/${integration} into ${branch} (${branchRelease} -> ${active}); nothing was pushed.${pushNote}\nInspect it with: git -C "${dir}" log --oneline -3\nPush it with: ${pushCommand}\nRemove it with: ${removeCommand}`);
    let pushed;
    try {
      pushed = lockRetry(() => pushWorkflowRefs(call.project, git, [], [`HEAD:refs/heads/${branch}`], { cwd: dir, route: call.route, env: call.env }));
    }
    catch (e) {
      if (!call.route.key) throw e;
      throw new Error(`${e.message}; the merged result is kept at ${dir}`);
    }
    if (!pushed.ok) {
      throw new Error(`pushed nothing: git could not push ${to.slice(0, 12)} to ${branch}: ${call.route.detail(pushed.err) || `git exited ${pushed.status}`}; ${routeName()}/${branch} is unchanged and the merged result is kept at ${dir}. Fix the cause, then push it with: ${pushCommand}\nThen remove it with: ${removeCommand}. Rerunning hb task refresh ${id} instead merges again from the branch's unchanged head.`);
    }
    // The branch moved: update the local copy so a later read in this checkout sees the new head.
    let updated;
    try { updated = fetchBranch(branch); }
    catch (e) { updated = { error: e.message }; }
    if (!updated.ref) out('stderr', `note: pushed ${branch}, but its local copy could not be updated: ${updated.error ?? `the branch is missing from ${routeName()}`}\n`);
    drop();
    return reply('pushed', { release: { from: branchRelease, to: active }, from: head, to }, `${id} refreshed: merged ${routeName()}/${integration} into ${branch} (${branchRelease} -> ${active}) and pushed ${head.slice(0, 12)} -> ${to.slice(0, 12)} without force.`);
  },

  // The PO closes one task or several for good, with one kind and one reason, in one ledger write: the tasks leave
  // list, next and the brief's open counts, and their files and receipts stay. A task with no claim is closed at any
  // stage before ACCEPTANCE, paused or not (the ledger counts the receipt while a task is paused); a claimed task is
  // released first, and a task at ACCEPTANCE or DONE has its work integrated and is left to its owner.
  close(opts) {
    const ids = [...new Set(opts._)];
    const actor = makeActor(opts, call.env);
    if (!ids.length || !CLOSE_KINDS.includes(opts.kind) || !String(opts.reason ?? '').trim()) throw new Error(`usage: close <id>... --kind ${CLOSE_KINDS.join('|')} --reason "<one sentence>" [--of <id>] --as <po>`);
    if ((opts.kind === 'duplicate') !== (opts.of !== undefined)) throw new Error('--of <id> names the task a duplicate repeats; it goes with --kind duplicate and with no other kind');
    const res = write(opts, actor, (model, files) => {
      if (opts.of !== undefined) { task(model, opts.of); if (ids.includes(opts.of)) throw refuse(`${opts.of} cannot be closed as a duplicate of itself`); }
      for (const id of ids) {
        const d = poDecides(model, id, actor, 'close');
        if (d.stage === CLOSED) throw refuse(`${id} is already closed (${d.closed.kind})`);
        // ACCEPTANCE and DONE come first: a DONE task still shows its claim.
        if (STAGE[d.stage] >= STAGE.ACCEPTANCE) throw refuse(d.stage === 'DONE' ? `${id} is DONE; finished work is not closed` : `${id} is ${d.stage}; its work is integrated and its owner accepts or rejects it (hb task accept or hb task reject)`);
        if (d.claim) throw refuse(`${id} is ${d.stage}, claimed by ${d.claim.actor.id}; only a task with no claim is closed: release its claim first (hb task release ${id} --reason "<why>")`);
      }
      const fields = { kind: opts.kind, reason: String(opts.reason).trim(), ...(opts.of !== undefined && { duplicateOf: opts.of }) };
      // An older ledger's board settings do not list the status yet; they get it with the first close.
      const config = files.get('config.yml') ?? '';
      const board = /^statuses: \[.*\]$/m.test(config) && !/^statuses: \[.*\bCLOSED\b.*\]$/m.test(config) ? [['config.yml', config.replace(/^statuses: \[(.*)\]$/m, `statuses: [$1, ${CLOSED}]`)]] : [];
      return { message: `PO closes ${ids.join(', ')} (${opts.kind})`, changes: [...ids.map((id) => newReceipt('close', id, fields, actor, 'po')), ...board] };
    });
    print(opts, { ids, kind: opts.kind, ledger: res.commit }, `closed ${ids.join(', ')} as ${opts.kind}`);
    if (!opts.json && !opts.out) out('stdout', `next: to bring ${ids.length > 1 ? 'them' : 'it'} back at the stage ${ids.length > 1 ? 'each' : 'it'} had: hb task reopen ${ids.join(' ')} --channel "<the PO's words and where>" --as ${actor.id}\n`);
  },

  // The PO reopens closed tasks: each returns to the stage it had.
  reopen(opts) {
    const ids = [...new Set(opts._)];
    const actor = makeActor(opts, call.env);
    if (!ids.length || !String(opts.channel ?? '').trim()) throw new Error('usage: reopen <id>... --channel "<the PO\'s words and where they were said>" --as <po>');
    const res = write(opts, actor, (model) => {
      for (const id of ids) if (poDecides(model, id, actor, 'reopen').stage !== CLOSED) throw refuse(`${id} is not closed`);
      return { message: `PO reopens ${ids.join(', ')}`, changes: ids.map((id) => newReceipt('reopen', id, { channel: opts.channel }, actor, 'po')) };
    });
    const stages = ids.map((id) => `${id} ${res.after?.derived(id).stage ?? ''}`.trim());
    print(opts, { ids, ledger: res.commit }, `reopened ${stages.join(', ')}`);
    printNext(opts, ids, actor, res.after);
  },

  // Tasks delivered outside the workflows, on the owner's explicit instruction or in an emergency repair; never a way
  // past a failing gate. It skips the groom, the separate READY approval, the claim and the run, and nothing else: each
  // task needs a Description, settled material findings, its own range ending on its integration branch, an
  // approving review of that head on the ledger by someone other than the actor and its implementers, and passed checks
  // on that head or on an integration commit that contains it. One ledger write records them all, marked direct, and
  // each task goes to ACCEPTANCE for its owner. The tasks of unfinished runs come only from hb, in-process (call.live).
  // With --repo and --branch, one task whose every path lies outside this repository is recorded with commits of that
  // sibling checkout: each commit check reads it and its freshly fetched origin/<branch> instead of this repository (DH-1817).
  direct(opts) {
    const actor = makeActor(opts, call.env);
    const usage = 'usage: direct <id> --range <base>..<head> --implementer <actor>[,<actor>] [--repo <sibling checkout> --branch <branch>] | direct --from <file of "<id> <base> <head> <implementer>[,<implementer>]" lines>, with --checks <file> --channel "<the owner\'s authorisation and where it was given>" --as <PO, owner or a delegate>';
    if ((opts.range === undefined) === (opts.from === undefined) || (opts.range !== undefined ? opts._.length !== 1 : opts._.length > 0 || opts.implementer !== undefined)
      || !opts.checks || !String(opts.channel ?? '').trim() || opts.review !== undefined || opts.integrated !== undefined
      || ((opts.repo !== undefined || opts.branch !== undefined) && (opts.range === undefined || !String(opts.repo ?? '').trim() || !String(opts.branch ?? '').trim()))) throw new Error(usage);
    const none = checksNoneDeclaration();
    if (none) throw refuse(checksNoneRefusal(none));
    if (opts.range !== undefined && !opts.implementer) throw refuse(`${opts._[0]}: no implementer named; give --implementer <actor>[,<actor>], whoever built the change`);
    if (!Array.isArray(call.live)) throw refuse('direct needs the tasks of the runs that have not ended, which hb task direct reads from Archon; run it as hb task direct, not through the script alone');
    const read = (file, what) => { try { return fs.readFileSync(path.resolve(call.cwd, file), 'utf8'); } catch (e) { throw refuse(`cannot read the ${what} file ${file}: ${e.message}`); } };
    const range = opts.range !== undefined && /^(\S+)\.\.(\S+)$/.exec(opts.range);
    if (opts.range !== undefined && !range) throw refuse(`--range is <base>..<head>, not ${opts.range}`);
    const entries = range ? [[opts._[0], range[1], range[2], opts.implementer]] : read(opts.from, '--from').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\s+/));
    // Each task names whoever built it, so neither they nor the actor can be its reviewer.
    const malformed = entries.filter((e) => e.length !== 4 || e[3].split(',').some((a) => !/^[a-z]+:\S+$/.test(a)));
    if (!entries.length || malformed.length) throw refuse(`each --from line is "<id> <base> <head> <implementer>[,<implementer>]", the implementers whoever built the change${malformed.length ? `, not "${malformed[0].join(' ')}"` : '; the file lists no task'}`);
    const ids = entries.map(([id]) => id);
    if (new Set(ids).size !== ids.length) throw refuse('a task is named twice');
    let ran;
    try { ran = JSON.parse(read(opts.checks, 'checks')); } catch (e) { if (e.refusal) throw e; ran = null; }
    const checks = Array.isArray(ran?.checks) ? ran.checks.map(({ name, command, exitCode } = {}) => ({ name, command, exitCode })) : [];
    if (typeof ran?.commit !== 'string' || !checks.length || checks.some((c) => typeof c.name !== 'string' || !c.name.trim() || typeof c.command !== 'string' || !c.command.trim() || !Number.isInteger(c.exitCode))) {
      throw refuse(`the checks file ${opts.checks} is JSON {"commit": "<the commit they ran on>", "checks": [{"name": "...", "command": "...", "exitCode": 0}]}`);
    }
    const failed = checks.filter((c) => c.exitCode !== 0);
    if (failed.length) throw refuse(`checks ${failed.map((c) => `${c.name} (exit ${c.exitCode})`).join(', ')} did not pass; direct records passed checks only`);
    const root = fs.realpathSync(call.project);
    let repo = call.project, repository = null;
    if (opts.repo !== undefined) {
      const dir = path.resolve(call.cwd, opts.repo);
      if (!fs.existsSync(dir) || !git(dir, ['rev-parse', '--is-inside-work-tree'], { allowFail: true }).ok) throw refuse(`${opts.repo} is not a git checkout; --repo names the sibling checkout that holds the change`);
      if (!outsideRepository(root, dir)) throw refuse(`${opts.repo} lies inside this repository; --repo names a sibling checkout outside it`);
      repo = dir;
      // The origin URL as configured, without a user or password: a token there must not reach the ledger.
      const url = git(dir, ['config', '--get', 'remote.origin.url'], { allowFail: true }).out;
      let shown = url;
      try { const u = new URL(url); if (u.username || u.password) { u.username = ''; u.password = ''; shown = u.href; } } catch { /* a path or scp-style address has no password */ }
      repository = { path: opts.repo, url: shown };
    }
    const where = repository ? ` of ${repository.path}` : '';
    const sha = (rev) => git(repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { allowFail: true }).out || null;
    const ancestor = (a, b) => git(repo, ['merge-base', '--is-ancestor', a, b], { allowFail: true }).ok;
    const fetched = new Set();
    const res = write(opts, actor, (model) => {
      const problems = [], changes = [];
      for (const [id, baseRev, headRev, built] of entries) {
        const no = (why) => problems.push(`${id}: ${why}`);
        const t = model.tasks.get(id);
        if (!t) { no('there is no such task'); continue; }
        const kids = model.children.get(id);
        if (kids) {
          const open = kids.filter((k) => !ended(model.derived(k).stage));
          no(open.length ? `it is a parent with children not done (${open.join(', ')}); record those instead` : 'it is a parent whose children have all ended');
          continue;
        }
        const { valid } = countedReceipts(model, id);
        const all = [...(model.receipts.get('*') ?? []), ...valid];
        const owned = withOwner(model, t);
        const role = roleFor(model, t, 'po', actor.id) ? 'po' : roleFor(model, owned, 'owner', actor.id) ? 'owner' : null;
        if (!role) no(`${actor.id} may not record it; only its PO (${t.meta.po || 'none'}), its owner (${owned.meta.owner || 'none'}) or a delegate either recorded may`);
        const d = model.derived(id);
        if (d.stage === CLOSED) no('it is CLOSED');
        else if (STAGE[d.stage] >= STAGE.ACCEPTANCE) no(`it is already ${d.stage}`);
        if (d.condition === 'PAUSED') no('it is paused; it is resumed first');
        if (d.claim && d.claim.actor.id !== actor.id) no(`it is claimed by ${d.claim.actor.id}; that claim is released first`);
        if (call.live.includes(id)) no('it is in a run that has not ended; let the run end or cancel it first');
        const named = [...new Set(built.split(','))];
        const implementers = new Set([...named, ...valid.filter((r) => r.type === 'claim').map((r) => r.actor.id), ...valid.filter((r) => r.type === 'run').flatMap((r) => [r.claimant, ...(r.implementers ?? [])])].filter(Boolean));
        // DH-1723's classification: a sibling record is for a task whose every path lies outside this repository.
        if (repository && !(t.meta.paths?.length && t.meta.paths.every((p) => outsideRepository(root, p)))) { no(`it is not external: --repo records only a task whose every path lies outside this repository, and ${t.meta.paths?.length ? 'its paths do not' : 'it names no paths'}`); continue; }
        const integration = repository ? opts.branch : liveBranch(model.hb, t.meta.integration) || defaultBranch(model);
        if (!fetched.has(integration)) {
          const f = lockRetry(() => git(repo, ['fetch', '-q', 'origin', `+refs/heads/${integration}:refs/remotes/origin/${integration}`], { allowFail: true }));
          if (!f.ok) throw new Error(fetchFailure(`${integration}${where}`, f.err));
          // The stage check below reads the ref listing, so it is listed again to see the tip the admission checks see.
          if (!repository) staleRefs(call.project);
          fetched.add(integration);
        }
        const tip = (repository ? sha(`refs/remotes/origin/${integration}`) : refs(call.project).get(`refs/remotes/origin/${integration}`)) ?? `refs/remotes/origin/${integration}`;
        const [base, head, checked] = [sha(baseRev), sha(headRev), sha(ran.commit)];
        for (const gap of directGaps(t, valid, implementers, base && head ? { base, head } : undefined, d.settled)) no(gap);
        if (!base || !head) { no(`${!base ? baseRev : headRev} is not a commit in ${repository ? repository.path : 'this repository'}`); continue; }
        if (!ancestor(head, tip)) no(`its head ${head.slice(0, 12)} is not on origin/${integration}${where}, ${repository ? 'the branch --branch names' : 'its integration branch'}`);
        if (base === head || !ancestor(base, head)) no(`its range ${base.slice(0, 12)}..${head.slice(0, 12)} is empty, or its base is not an ancestor of its head`);
        // The review covers exactly this range, as the normal gate's review covers the batch from its baseline.
        const review = valid.filter((r) => approves(r) && r.base === base && r.head === head && r.actor.id !== actor.id && !implementers.has(r.actor.id)).at(-1);
        if (!review) no(`no approving review of ${base.slice(0, 12)}..${head.slice(0, 12)} on the ledger by anyone but ${actor.id} and its implementers (${[...implementers].join(', ')}); the reviewer records one with: hb task record ${id} review --file <file holding {"base": "${base}", "head": "${head}", "verdict": "approve", "findings": []}> --as <reviewer>`);
        if (!checked || !(checked === head || (ancestor(head, checked) && ancestor(checked, tip)))) no(`the checks ran on ${ran.commit}, which is neither its head nor a commit on origin/${integration}${where} that contains it`);
        if (problems.some((p) => p.startsWith(`${id}: `))) continue;
        const files = git(repo, ['diff', '--name-only', base, head]).out.split('\n').filter(Boolean);
        changes.push(newReceipt('direct', id, { route: 'direct', taskVersion: t.version, integrated: head, integration, ...(repository && { repository }), range: { base, head }, files, implementers: named,
          review: { receipt: review.file, reviewer: review.actor.id }, checks, checksCommit: checked, channel: String(opts.channel).trim(), ...ownerInForce(model, t) }, actor, role));
      }
      if (problems.length) throw refuse(`nothing recorded:\n  ${problems.join('\n  ')}`);
      // What only the recorded task can show, its dependencies for one, is read on the model the write would leave.
      const check = (after) => {
        const short = ids.map((id) => after.derived(id)).filter((d) => d.stage !== 'ACCEPTANCE');
        if (short.length) throw refuse(`nothing recorded:\n  ${short.map((d) => `${d.id}: it would be ${d.stage}, not ACCEPTANCE: ${d.gates.find((g) => !g.ok)?.reasons.join('; ') ?? 'no gate says why'}`).join('\n  ')}`);
      };
      return { message: `${actor.id} records ${ids.join(', ')} as delivered directly`, changes, check };
    });
    print(opts, { ids, route: 'direct', ledger: res.commit ?? null },
      `recorded ${ids.join(', ')} as delivered directly, outside the workflows; each is at ACCEPTANCE for its owner: hb task accept <id> --channel "<words>" --as <owner>`);
  },

  // Where an accepted task's change later arrived, such as a staging branch merged to main by pull request: one `landing`
  // receipt per task in one write, by its coordinator or PO. It records what happened and proves only that the commit is on
  // origin's freshly fetched branch; a squash or rebase merge makes new commits, so the actor names the one on that branch.
  // On a private workflow route the receipt goes to the private ledger and the public commit must also contain the
  // accepted integration commit (test `contains`); with --same-tree it must instead have the tree of that commit or of a
  // later commit of the private integration branch that contains it (test `same-tree`), as one release commit per
  // release has. The receipt names its test and the private commit `compared`.
  // The stage, version, claim and acceptance stay as they were. Repeating a record (task, branch, commit) writes nothing,
  // also when origin's branch was deleted or rewritten since.
  landed(opts) {
    const ids = [...new Set(opts._)];
    const [branch, commit, channel] = [opts.on, opts.commit, opts.channel].map((v) => String(v ?? '').trim());
    if (!ids.length || !branch || !commit || !channel) throw new Error('usage: landed <id>... --on <branch> --commit <full commit id> [--pr <url>] --channel "<the words and where they were said>" [--same-tree] --as <coordinator or PO>');
    const actor = makeActor(opts, call.env);
    const bad = [];
    if (!/^[0-9a-f]{40}$/.test(commit)) bad.push(`--commit is a full 40-character commit id, not ${commit}`);
    if (opts.pr !== undefined && !/^https?:\/\/\S+$/.test(opts.pr)) bad.push(`--pr is an http or https URL, not ${opts.pr}`);
    if (!git(call.project, ['check-ref-format', `refs/heads/${branch}`], { allowFail: true }).ok) bad.push(`--on is a branch name, not ${branch}`);
    if (opts.sameTree && !call.route.key) bad.push('--same-tree is accepted only on a private workflow route; on this route the commit on origin is the integrated one');
    if (bad.length) throw refuse(`nothing recorded:\n  ${bad.join('\n  ')}`);
    // A read-only process is refused before the fetch moves a remote-tracking ref.
    guardWrite();
    // The proof is origin's branch as just fetched, never a local copy of it.
    const remote = fetchBranch(branch, originRoute);
    if (remote.error) throw new Error(`${remote.error}; nothing recorded`);
    const cause = remote.missing ? [`origin has no ${branch}`]
      : git(call.project, ['merge-base', '--is-ancestor', commit, remote.ref], { allowFail: true }).ok ? [] : [`${commit} is not on origin/${branch} after a fetch`];
    // The same-tree test reads each named task's private integration branch, fetched once here so the write only compares.
    const fetched = new Map();
    if (opts.sameTree) {
      const model = load(opts);
      for (const id of ids) {
        const decision = model.tasks.get(id) && decisionOf(model, id);
        const integration = decision && countedReceipts(model, id).valid.find((r) => r.file === decision.verify)?.integration;
        if (!integration || fetched.has(integration)) continue;
        const res = fetchBranch(integration);
        if (res.error) throw new Error(`${res.error}; nothing recorded`);
        if (res.missing) throw refuse(`nothing recorded:\n  ${id}: ${routeName()} has no ${integration}, the integration branch of its accepted verify, so the same-tree test has nothing to compare`);
        fetched.set(integration, res.ref);
      }
    }
    const treeOf = (rev) => git(call.project, ['rev-parse', '--verify', '-q', `${rev}^{tree}`], { allowFail: true }).out;
    const publicTree = opts.sameTree && treeOf(commit);
    let fresh = [];
    let repeated = [];
    const res = write(opts, actor, (model) => {
      const problems = [];
      fresh = [];
      repeated = [];
      for (const id of ids) {
        const no = (why) => problems.push(`${id}: ${why}`);
        const t = model.tasks.get(id);
        if (!t) { no('there is no such task'); continue; }
        const role = coordinatorFor(model, t, actor.id) ? 'coordinator' : roleFor(model, t, 'po', actor.id) ? 'po' : null;
        if (!role) no(`${actor.id} may not record it; only its coordinator (${t.meta.coordinator || 'none'}), its PO (${t.meta.po || 'none'}) or a delegate of either may`);
        const d = model.derived(id);
        if (d.stage !== 'DONE') { no(`it is ${d.stage}, not DONE; a landing is recorded after the owner's acceptance`); continue; }
        if (d.condition === 'PAUSED') { no('it is paused; its PO resumes it first'); continue; }
        const decision = decisionOf(model, id);
        const { valid } = countedReceipts(model, id);
        const verify = decision && valid.find((r) => r.file === decision.verify);
        if (!verify) { no('no owner acceptance of a counted verify or direct record'); continue; }
        if (!role) continue;
        if (valid.some((r) => r.type === 'landing' && r.verify === verify.file && r.branch === branch && r.landed === commit)) { repeated.push(id); continue; }
        // On a private workflow route the public commit must contain the exact accepted private result (DH-1076): the
        // actor's words alone never prove where an unrelated, squashed or rebased publication came from.
        const integrated = /^[0-9a-f]{40}$/.test(verify.integrated ?? '') ? verify.integrated : null;
        let compared = integrated;
        if (call.route.key && opts.sameTree) {
          // The accepted commit, then each later commit of the private integration branch descending from it, oldest first.
          const tip = fetched.get(verify.integration);
          const later = integrated && tip && git(call.project, ['merge-base', '--is-ancestor', integrated, tip], { allowFail: true }).ok
            ? git(call.project, ['log', '--reverse', '--ancestry-path', '--format=%H %T', `${integrated}..${tip}`]).out.split('\n').filter(Boolean).map((l) => l.split(' ')) : [];
          const candidates = integrated ? [[integrated, treeOf(integrated)], ...later] : [];
          compared = publicTree ? candidates.find(([, tree]) => tree === publicTree)?.[0] : undefined;
          if (!compared) {
            no(`the tree of ${commit} on origin/${branch} matches neither its accepted integration commit ${String(verify.integrated ?? 'none').slice(0, 12)} nor a later commit of ${routeName()}/${verify.integration} that contains it; the same-tree test needs the whole tree of the accepted work`);
            continue;
          }
        } else if (call.route.key && !(integrated && git(call.project, ['merge-base', '--is-ancestor', integrated, commit], { allowFail: true }).ok)) {
          no(`${commit} on origin/${branch} does not contain its accepted integration commit ${String(verify.integrated ?? 'none').slice(0, 12)}; on a private workflow route a landing names a public commit that holds the exact accepted result, or one with its tree when run with --same-tree`);
          continue;
        }
        fresh.push({ id, change: newReceipt('landing', id, { branch, commit, verify: verify.file, integrated: verify.integrated, channel, ...(opts.pr !== undefined && { pr: opts.pr }), ...(call.route.key && { test: opts.sameTree ? 'same-tree' : 'contains', compared }) }, actor, role) });
      }
      // Origin's branch matters only to a task not yet recorded: an identical repeat stays a no-op whatever the branch became.
      if (repeated.length < ids.length) problems.unshift(...cause);
      if (problems.length) throw refuse(`nothing recorded:\n  ${problems.join('\n  ')}`);
      if (!fresh.length) return null;
      // A receipt the model would not count is refused here, not written and ignored.
      const check = (after) => {
        for (const { id, change: [file] } of fresh) {
          const { valid, ignored } = countedReceipts(after, id);
          if (!valid.some((r) => r.file === file)) throw refuse(`nothing recorded:\n  ${id}: the landing would not count${ignored.find((i) => i.receipt === file) ? `: ${ignored.find((i) => i.receipt === file).reason}` : ''}`);
        }
      };
      return { message: `${actor.id} records the landing of ${fresh.map((f) => f.id).join(', ')} on ${branch}`, changes: fresh.map((f) => f.change), check };
    });
    const written = fresh.map((f) => f.id);
    print(opts, { ids, branch, commit, written, alreadyRecorded: repeated, ledger: res.commit ?? null },
      `${written.length ? `recorded the landing of ${written.join(', ')} on ${branch} at ${commit.slice(0, 12)}` : 'nothing written'}${repeated.length ? `${written.length ? '; ' : ': '}${repeated.join(', ')} already recorded` : ''}`);
  },

  pause(opts) { control(opts, 'checkpoint', { condition: 'PAUSED', reason: opts.reason }); },
  // A resume that would leave the task paused is refused and nothing is written: recorded, it would be ignored, and
  // exit 0 would read as a resumed task (DH-433).
  resume(opts) {
    const said = chatWords(opts);
    control(opts, 'resume', (model, id, actor) => {
      chatLimits(model, id, actor, said);
      // The project's human owner is pinned for one agent-owned task its own handovers name no resumer for (DH-1071).
      const pin = id !== '*' && resumeOwners(model, model.tasks.get(id)).project;
      return { channel: opts.channel ?? said?.source, ...ownerInForce(model, model.tasks.get(id)), ...(pin && { projectOwner: pin }), ...(said && { said }) };
    }, undefined, (after, id, actor) => {
      if (said && after.derived(id).condition === 'PAUSED') throw refuse(`limit (b): ${said.person} may not resume ${id}: a paused task is resumed by its PO, its owner, a person the PO delegated, or, while the task's po and owner are both agents, the human owner its latest accepted handover names or, without one, the project's human owner; nothing recorded and ${id} stays paused`);
      if (id !== '*' && after.derived(id).condition === 'PAUSED') throw new Error(`${actor.id} may not resume ${id}: a paused task is resumed by its PO, its owner, a person the PO delegated, or, while the task's po and owner are both agents, the human owner its latest accepted handover names or, without one, the project's human owner; nothing recorded and ${id} stays paused`);
    });
  },

  accept(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    const expected = { version: opts.expectVersion, verify: opts.expectVerify, integrated: opts.expectIntegrated };
    const bound = expected.version !== undefined || expected.verify !== undefined || expected.integrated !== undefined;
    if (bound && (!expected.version || !expected.verify)) throw new Error('a bound accept needs --expect-version and --expect-verify; --expect-integrated is optional');
    if (expected.integrated !== undefined && !/^[0-9a-f]{40}$/.test(expected.integrated)) throw new Error('--expect-integrated must be a full 40-character commit id');
    const said = chatWords(opts);
    const channel = opts.channel ?? said?.source;
    // Who decides: the person whose words are recorded, else the actor (lib/state.mjs, decider).
    const who = decider({ actor, said });
    let same = null;
    const res = write(opts, actor, (model) => {
      task(model, id);
      // The owner field, or the project's owner default while the field is empty (lib/state.mjs, ownerOf).
      const t = withOwner(model, model.tasks.get(id));
      if (!effectiveRoles(model, t).owner.holder) throw new Error(`${id} has no owner yet: ${NO_OWNER}`);
      chatLimits(model, id, actor, said, 'owner', 'decide');
      const globals = model.receipts.get('*') ?? [];
      const { valid } = countedReceipts(model, id);
      // A direct record (hb task direct) is accepted the way a verify receipt is.
      const evidence = (r) => r.type === 'verify' || r.type === 'direct';
      const verify = valid.filter(evidence).at(-1);
      if (!verify) throw new Error(`${id} has no verify receipt to accept`);
      // Who recorded a direct delivery accepts it only as the owner or the owner's ledger-wide delegate, and says so.
      same = null;
      if (verify.type === 'direct' && verify.actor.id === who.id) {
        if (who.id !== roleHolder([...globals, ...valid], 'owner', t) && !ownerWide(globals, who, t)) throw new Error(`${who.id} recorded ${id} as delivered directly and may not also accept it; the owner (${roleHolder([...globals, ...valid], 'owner', t)}) or a delegate holding the owner's delegation for every task accepts it`);
        same = `the direct record ${verify.file} and this acceptance are by the same ${who.id === roleHolder([...globals, ...valid], 'owner', t) ? 'owner' : "ledger-wide delegate of the owner"}, ${who.id}`;
      }
      // A bound decision names the task version and verify it assessed. Every check reads the base of this write
      // attempt, so a retry after another clone advanced the ledger refuses instead of deciding on unseen evidence.
      if (bound) {
        if (model.derived(id).condition === 'PAUSED') throw new Error(`${id} is paused; an owner decision counts only after the task is resumed`);
        if (t.version !== expected.version) throw new Error(`${id} is at version ${t.version}, not the expected ${expected.version}; read the current task and decide again`);
        const matches = /^[0-9a-f]{40}$/.test(expected.verify) ? valid.filter((r) => evidence(r) && r.integrated === expected.verify) : valid.filter((r) => evidence(r) && r.file === expected.verify);
        if (matches.length !== 1 || matches[0].file !== verify.file) throw new Error(`the verify to accept is ${verify.file}, not the expected ${expected.verify}; read the current evidence and decide again`);
        if (expected.integrated !== undefined && verify.integrated !== expected.integrated) throw new Error(`the integrated result is ${verify.integrated}, not the expected ${expected.integrated}; read the current evidence and decide again`);
        if (!roleFor(model, t, 'owner', who.id)) throw new Error(`${who.id} may not decide ${id}; ${onlyOwner(model, t)}`);
        const scope = opts.scope ?? 'as reviewed';
        const residuals = opts.residuals ?? 'none';
        // A retry of the same decision after its own write finds it and writes nothing twice.
        if (valid.some((r) => r.type === 'owner-decision' && r.outcome === 'accept' && r.actor.id === actor.id && JSON.stringify(r.said) === JSON.stringify(said ?? undefined) && r.verify === verify.file
          && r.taskVersion === expected.version && r.channel === channel && (r.scope ?? 'as reviewed') === scope && (r.residuals ?? 'none') === residuals)) return null;
      }
      return { message: `Owner accepts ${id}`, changes: [newReceipt('owner-decision', id, { outcome: 'accept', verify: verify.file, taskVersion: t.version, channel, scope: opts.scope ?? 'as reviewed', residuals: opts.residuals ?? 'none', ...ownerInForce(model, model.tasks.get(id)), ...(same && { note: same }), ...(said && { said }) }, actor, 'owner')] };
    });
    if (same) out('stderr', `note: ${same}\n`);
    // Read at the commit this write made, not the tracking ref another fetch may have moved since (DH-1864).
    const at = { ...opts, _: [id], [LEDGER_COMMIT]: res.commit };
    commands.status(at);
    printNext(opts, [id], actor);
    const d = load(at).derived(id);
    if (d.stage !== 'DONE') throw new Error(`${id} is at ${d.stage}, not DONE: ${d.gates.find((g) => !g.ok)?.reasons.join('; ') || d.condition || 'the acceptance does not count'}`);
  },

  // Sets every task's ticks and Final Summary record from its owner decision, in one ledger commit. It writes no receipt,
  // version or snapshot: a task whose decision is missing or stale is reported as skipped, not inferred.
  'backfill-acceptance'(opts) {
    const actor = makeActor(opts, call.env);
    let report = null;
    const res = write(opts, actor, (model) => {
      const changed = [], skipped = [], changes = [];
      for (const id of [...model.tasks.keys()].sort(idOrder)) {
        const t = model.tasks.get(id);
        const decision = decisionOf(model, id);
        if (!decision && model.derived(id).stage === 'DONE') skipped.push(id);
        const text = applyView(t.raw, decision, decision && recordOf(model, decision));
        if (text !== t.raw) { changes.push([t.file, text]); changed.push(id); }
      }
      report = { changed, skipped };
      return changes.length ? { message: 'Set acceptance ticks and records', changes, result: changed } : null;
    });
    const data = { ledger: res.commit, unchanged: !!res.unchanged, ...report };
    print(opts, data, (x) => [x.unchanged ? 'nothing changed: every ticked criterion and record already follows its owner decision'
      : `changed ${x.changed.length}: ${x.changed.join(' ')}`, x.skipped.length ? `skipped, DONE without a bound acceptance: ${x.skipped.join(' ')}` : ''].filter(Boolean).join('\n'));
  },

  reject(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    if (!STATUSES.slice(1).includes(opts.to)) throw new Error(`--to must be one of ${STATUSES.slice(1).join(', ')}`);
    const said = chatWords(opts);
    write(opts, actor, (model) => {
      chatLimits(model, id, actor, said, 'owner', 'reject');
      decides(model, id, decider({ actor, said }), ['owner'], 'reject');
      const t = task(model, id);
      return { message: `Owner rejects ${id}`, changes: [newReceipt('owner-decision', id, { outcome: 'reject', returnTo: opts.to, reason: opts.reason, channel: opts.channel ?? said?.source, ...ownerInForce(model, t), ...(said && { said }) }, actor, 'owner')] };
    });
    commands.status({ ...opts, _: [id], noFetch: true });
    printNext(opts, [id], actor);
  },

  'scope-change'(opts) { control(opts, 'scope-change', (model, id, actor) => { decides(model, id, actor, ['po'], 'change the scope of'); return { reason: opts.reason, regrill: !!opts.regrill, channel: opts.channel }; }); },
  handover(opts) {
    const actor = makeActor(opts, call.env);
    const authorization = JSON.parse(readText(opts.authorization, 'authorization'));
    const problems = authorizationProblems(authorization);
    if (problems.length) throw refuse(problems.join('; '));
    if (actor.kind !== 'agent' || actor.id !== authorization.delegate) throw refuse('only the appointed agent records its own handover');
    // The first prepare fixes both the IDs and their source revision for every CAS retry.
    let selection = null;
    const request = handoverRequest(authorization, opts._);
    const res = write(opts, actor, (model) => {
      // Retrying an already committed request is a no-op, including after another task was created.
      const recorded = [...model.receipts.values()].flat().find((r) => r.type === 'handover'
        && !validateReceipt(r).length && authorizationStatement(r.authorization) === authorizationStatement(authorization)
        && countedReceipts(model, r.task).valid.some((v) => v.file === r.file));
      if (recorded) {
        if (recorded.request !== request) throw refuse('this owner statement already has a frozen selection and roles; use the original request or new explicit owner words and source');
        // A receipt that names a stored list is compared by its list and revision, an inline one by its whole selection.
        const { list, ledger } = recorded.selection, frozen = canonical(recorded.selection);
        const same = list === undefined ? (r) => canonical(r.selection) === frozen : (r) => r.selection.list === list && r.selection.ledger === ledger;
        const tasks = list === undefined ? recorded.selection.tasks : recordTasks(list, model.handoverLists.get(list))?.tasks ?? [];
        const missing = tasks.filter((id) => !model.tasks.has(id) || !countedReceipts(model, id).valid.some((r) =>
          r.type === 'handover' && r.request === request && same(r)));
        if (missing.length) throw refuse('handover has missing or ineffective evidence for ' + missing.join(', ') + '; nothing recorded; inspect the frozen batch without recreating historical appointments');
        selection = { ...recorded.selection, tasks }; return null;
      }
      selection ??= freezeSelection(model, opts._);
      // Every task of an all-task handover names the list, stored once (DH-2140); explicit task IDs stay inline.
      const record = selection.requested[0] === '*' ? selectionRecord(selection.tasks) : null;
      if (record) selection.list = record.hash;
      for (const id of selection.tasks) {
        const t = withOwner(model, task(model, id));
        if (!authorization.tasks.includes('*') && !authorization.tasks.includes(id)) throw refuse('owner authorization does not cover ' + id + '; nothing recorded');
        if (!handoverAuthority(roleReceipts(model, t), t, authorization)) throw refuse('owner authorization for ' + id + ' does not name its human owner; nothing recorded');
      }
      const receipts = selection.tasks.map((id) => newReceipt('handover', id, { scope: id, authorization, selection: record ? { ...selection, tasks: [id] } : selection, request }, actor, 'appointee'));
      // A list already on the ledger under its hash is reused; one whose text does not match makes the receipts not count.
      const changes = record && !model.handoverLists.has(record.hash) ? [...receipts, [record.path, record.text]] : receipts;
      return { message: 'Owner-authorized handover of ' + selection.tasks.join(', ') + ' to ' + actor.id, changes, check: (after) => {
        for (const [file, text] of receipts) {
          const id = JSON.parse(text).task;
          if (!countedReceipts(after, id).valid.some((r) => r.file === file)) throw refuse('handover of ' + id + ' did not count; nothing recorded');
          const beforeState = model.derived(id), afterState = after.derived(id);
          const changed = ['stage', 'condition', 'version'].filter((key) => beforeState[key] !== afterState[key]);
          if (changed.length) throw refuse('handover of ' + id + ' would change ' + changed.join(', ') + '; nothing recorded');
        }
      } };
    });
    // Recorded either way; a result that leaves no one able to build is named at once (DH-2153).
    const buildSplit = buildSplits(res.after ?? load({ ...opts, noFetch: true }), selection.tasks);
    print(opts, { ledger: res.commit, selection, delegate: actor.id, roles: authorization.roles, unchanged: res.unchanged, buildSplit }, (res.unchanged ? 'handover already recorded for ' : 'recorded task-bound handover for ') + selection.tasks.join(', ') + ' to ' + actor.id);
    for (const g of buildSplit) out('stderr', `${splitWarning(g)}\n`);
  },
  'appoint-coordinator'(opts) {
    const scope = opts._[0], actor = makeActor(opts, call.env);
    if (!scope || !/^[a-z]+:\S+$/.test(opts.delegate ?? '') || typeof opts.channel !== 'string' || !opts.channel.trim()) throw refuse('appoint-coordinator needs scope, --delegate and --channel');
    write(opts, actor, (model) => {
      const scopedOwner = scope === '*' ? null : ownerOf(model, task(model, scope));
      const proof = [...(model.receipts.get('*') ?? []), ...(scope === '*' ? [] : model.receipts.get(scope) ?? [])].find((r) =>
        !validateReceipt(r).length && r.type === 'delegation' && r.role === 'owner' && r.delegate === actor.id && r.actor.kind === 'human' && (!scopedOwner || r.actor.id === scopedOwner) && (r.scope === '*' || r.scope === scope));
      const owner = scopedOwner || (actor.kind === 'human' ? actor.id : proof?.actor.id);
      if (!/^human:\S+$/.test(owner ?? '')) throw refuse('appointment requires a named human owner for this scope');
      if (!(actor.kind === 'human' && actor.id === owner) && !(actor.kind === 'agent' && actor.id === opts.delegate && proof)) throw refuse('only the human owner or its human-delegated owner actor recording itself may appoint a coordinator for this scope');
      return { message: `Appoint coordinator for ${scope}`, changes: [newReceipt('appointment', '*', { scope, delegate: opts.delegate, owner, channel: opts.channel.trim(), ...(actor.kind === 'agent' ? { proof: proof.file } : {}) }, actor, 'owner')] };
    });
    print(opts, { scope, delegate: opts.delegate }, `recorded coordinator appointment for ${scope}`);
  },
  delegate(opts) {
    const scope = opts._[0], actor = makeActor(opts, call.env), role = opts.role ?? 'coordinator';
    // A person's delegation recorded from the chat (DH-1115), with DH-1114's limits; for * the words or source name the delegate.
    const said = chatWords(opts);
    let receipt = null, tasks = [];
    write(opts, actor, (model) => {
      let holder = '';
      if (scope !== '*') {
        const t = task(model, scope);
        chatLimits(model, scope, actor, said);
        holder = roleHolder(roleReceipts(model, t), role, withOwner(model, t));
        if (said && said.person !== holder) throw refuse(`limit (b): ${said.person} may not delegate the ${role} role of ${scope}; only its holder (${holder || 'unset'}) may; nothing recorded`);
      } else if (said && !namesDelegate(said, opts.delegate)) throw refuse(`the delegate ${opts.delegate} is not named in the words or source: a delegation for every task recorded from a person's words names the one it is given to, by its id or its name after the colon; nothing recorded`);
      receipt = newReceipt('delegation', scope === '*' ? '*' : scope, { role, delegate: opts.delegate, scope, channel: opts.channel ?? said?.source, ...(said && { said }) }, actor, role);
      return { message: `delegation ${scope}`, changes: [receipt], check: (after) => {
        tasks = [...after.tasks.values()].filter((t) => {
          if (scope !== '*' && t.id !== scope) return false;
          const authority = roleReceipts(after, t), recorded = authority.find((r) => r.file === receipt[0]);
          return recorded && delegationHolds(authority, recorded, role, { id: opts.delegate }, withOwner(after, t));
        }).map((t) => t.id).sort(idOrder);
        // A words-form delegation that grants nothing would still read as the person's words, so it is refused.
        if (said && !tasks.length) throw refuse(`${scope === '*' ? `limits (a) and (b): the delegation would count on no task: ${actor.id} holds the coordinator role on no task where ${said.person} holds the ${role} role` : `limit (a): the delegation would count on no task: ${actor.id} holds no coordinator role on ${scope} by the receipts before it`}; nothing recorded`);
        // DH-2200: one that grants nothing is refused, except a person's * delegation, which counts once they hold the role.
        if (!tasks.length && !(actor.kind === 'human' && scope === '*')) throw refuse(grantsNothing(scope, role, actor, opts.delegate, holder));
      } };
    });
    const effective = tasks.length > 0;
    const shown = tasks.length > 10 ? `${tasks.slice(0, 10).join(', ')} and ${tasks.length - 10} more` : tasks.join(', ');
    print(opts, { id: scope, type: 'delegation', effective, tasks }, effective
      ? `recorded delegation for ${scope}: effective, ${opts.delegate} acts as ${role} on ${shown}${scope === '*' ? ' (applies only to the tasks where the delegating person holds the role)' : ''}`
      : `recorded delegation for ${scope}: it counts on no current task, only on the tasks where ${actor.id} comes to hold the ${role} role`);
  },
  // A groom hold (DH-1627): the pump, hb deliver and the brief's refine plan leave a held REFINING task alone until --clear.
  // hb task redact (DH-2191): each string of --strings replaced by <private-n> in every commit of the ledger, with every
  // fingerprint that cited the old text carried. A preview without --yes; --yes rewrites the head this clone last fetched
  // (the one the preview showed), pushes it with a lease on that head and moves this clone's refs and backlog/ to it.
  // Output names counts, never a string.
  redact(opts) {
    const usage = 'usage: redact --strings <file> [--yes] --as <the default coordinator or PO> [--json]';
    if (typeof opts.strings !== 'string' || opts._.length) throw new Error(usage);
    const actor = makeActor(opts, call.env);
    let text;
    try { text = fs.readFileSync(opts.strings, 'utf8'); } catch (e) { throw new Error(`redact: cannot read the strings file (${e.code ?? e.message}); nothing was changed`); }
    const strings = readStrings(text);
    if (opts.yes) guardWorkflowWrite(call);
    guardWrite();
    const old = opts.yes ? tip(call.project, call.route) : fetchLedger(call.project, call.route);
    if (!old) throw new Error(`no ledger: ${BRANCH} does not exist on ${routeName()}; nothing was changed`);
    const before = load({ ...opts, [LEDGER_COMMIT]: old });
    const defaults = before.defaults ?? {};
    if (!actor.id || ![defaults.coordinator, defaults.po].filter(Boolean).includes(actor.id)) {
      throw refuse(`${actor.id} may not redact the ledger: only the project's default coordinator (${defaults.coordinator || 'none'}) or PO (${defaults.po || 'none'}) may; nothing was changed`);
    }
    const claimed = [...before.tasks.keys()].filter((id) => before.derived(id).claim);
    if (claimed.length) throw refuse(`${claimed.join(', ')} ${claimed.length === 1 ? 'is' : 'are'} claimed; a rewrite would move the ledger under the claim. Release or finish the claims first; nothing was changed`);
    // Every run must have its recorded end: a paused run, or a finished one not yet checked, would write to the old head.
    const common = commonDir(call.project);
    const journal = statePath(common && path.basename(common) === '.git' ? path.dirname(common) : call.project, 'runs.jsonl');
    let lines = [];
    try { lines = fs.readFileSync(journal, 'utf8').split('\n').filter((l) => l.trim()); } catch (e) {
      if (e.code !== 'ENOENT') throw refuse(`cannot read the run journal ${stateRel(call.project, 'runs.jsonl')} (${e.code ?? e.message}); nothing was changed`);
    }
    const rows = lines.map((l) => { try { return JSON.parse(l); } catch { return undefined; } });
    if (rows.includes(undefined)) throw refuse(`the run journal ${stateRel(call.project, 'runs.jsonl')} has a line that is not JSON; nothing was changed`);
    const { runs, intents } = runRows(rows);
    const open = [...runs].filter(([, st]) => st.started && !st.ended).map(([run]) => run);
    if (open.length || intents.size) {
      throw refuse(`${open.length ? `run ${open.join(', run ')} ${open.length === 1 ? 'has' : 'have'} no recorded end` : 'a launch is not yet named'}: finish, stop or check every run with hb run --check <run> first; nothing was changed`);
    }
    const dir = path.join(call.project, 'backlog');
    const checkout = fs.existsSync(path.join(dir, '.git'));
    // Counted, not named: a task file's name can hold a listed string.
    const dirty = checkout ? dirtyFiles(dir) : [];
    if (dirty.length) throw refuse(`backlog/ has ${dirty.length} unsaved ${dirty.length === 1 ? 'edit' : 'edits'}; save or discard ${dirty.length === 1 ? 'it' : 'them'} first; nothing was changed`);
    let rewritten;
    try { rewritten = rewriteHistory(call.project, old, strings); } catch (e) { throw e instanceof RedactRefusal ? refuse(e.message) : e; }
    const after = load({ ...opts, [LEDGER_COMMIT]: rewritten.head });
    const problems = redactionProblems(before, after, valueMapper(strings, rewritten.map));
    if (problems.length) throw refuse(`the rewritten head reads differently from the old one (${problems.slice(0, 5).join('; ')}${problems.length > 5 ? '; ...' : ''}); no ref was moved`);
    const counts = rewritten.counts;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const summary = `${plural(counts.replacements, 'replacement')} of ${plural(counts.strings, 'string')} in ${plural(counts.files, 'file')} and ${plural(counts.commits, 'commit')}`;
    if (!opts.yes) {
      return print(opts, { preview: true, head: old, ...counts }, `would make ${summary} of ${BRANCH} at ${old.slice(0, 12)}; nothing was changed. Run again with --yes to rewrite and push it; every other clone must then be cloned again.`);
    }
    const receipt = newReceipt('redaction', '*', { ...counts, replacedHead: old, rewrittenHead: rewritten.head }, actor, defaults.coordinator === actor.id ? 'coordinator' : 'po');
    const h = harness();
    const message = `Redact ${plural(counts.strings, 'string')} from the ledger history\n\nHb-Actor: ${actor.id}\nHb-Release: ${h.release}\nHb-Script: ${h.scriptHash}\n`;
    const { commit } = buildCommit(call.project, rewritten.head, new Map([receipt]), message);
    const res = pushWorkflowRefs(call.project, git, ['--porcelain', `--force-with-lease=refs/heads/${BRANCH}:${old}`], [`${commit}:refs/heads/${BRANCH}`], { route: call.route, env: call.env });
    if (!res.ok) {
      const why = `${res.err}\n${res.out}`.split('\n').map((l) => l.trim()).find((l) => /rejected|stale|error|fatal/i.test(l)) ?? `exit ${res.status}`;
      throw refuse(`the push was refused: ${BRANCH} on ${routeName()} moved since ${old.slice(0, 12)}, or does not take a rewrite (${why}); no ref or checkout here was moved. Run the preview again.`);
    }
    // This clone follows: the tracking ref, the last-seen tip (so verify reports no rewrite), the local branch and backlog/.
    git(call.project, ['update-ref', call.route.ref(BRANCH), commit]);
    const seenFile = ledgerPath(call.project, 'ledger-tip', call.route);
    fs.mkdirSync(path.dirname(seenFile), { recursive: true });
    fs.writeFileSync(seenFile, `${commit}\n`);
    if (checkout) git(dir, ['reset', '-q', '--keep', commit]);
    else if (git(call.project, ['rev-parse', '-q', '--verify', `refs/heads/${call.route.branch ?? BRANCH}`], { allowFail: true }).ok) git(call.project, ['update-ref', `refs/heads/${call.route.branch ?? BRANCH}`, commit]);
    clearRefs();
    print(opts, { head: commit, replacedHead: old, rewrittenHead: rewritten.head, receipt: receipt[0], ...counts },
      `redacted: ${summary}; ${BRANCH} moved from ${old.slice(0, 12)} to ${commit.slice(0, 12)} (${receipt[0]}). Old copies may remain in other clones and on the remote host: replace any leaked secret, and clone every other clone again before it saves a card.`);
  },

  'groom-hold'(opts) {
    const id = opts._[0];
    const reason = typeof opts.reason === 'string' ? scrub(opts.reason).replace(/\s+/g, ' ').trim() : '';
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
  // A start hold (DH-2146): the pump's READY approval and the automatic choice of the next task to claim (hb task next, the
  // brief's claim plan) leave a held REFINING or READY task alone until --clear, or until the --until task is DONE or CLOSED.
  'start-hold'(opts) {
    const id = opts._[0];
    const reason = typeof opts.reason === 'string' ? scrub(opts.reason).replace(/\s+/g, ' ').trim() : '';
    if (!id || !reason || opts.until === '') throw new Error('usage: start-hold <id> --reason "<why>" [--until <task>] [--clear] --as <coordinator or PO>');
    const cleared = !!opts.clear;
    const until = cleared || opts.until === undefined ? undefined : String(opts.until);
    const actor = makeActor(opts, call.env);
    write(opts, actor, (model) => {
      const d = model.derived(task(model, id).id);
      // A receipt written while the task is paused would not count (validReceipts), so none is written.
      if (d.condition === 'PAUSED') throw refuse(`${id} is paused; a start hold is recorded only after its PO resumes it with hb task resume ${id} --channel "<words>" --as <po>`);
      // A hold is lifted at any stage, so one left from before a claim never outlives the reason for it.
      if (!cleared && !['REFINING', 'READY'].includes(d.stage)) throw refuse(`${id} is ${d.stage}; a start hold is recorded only on a REFINING or READY task`);
      if (until === id) throw refuse(`${id} cannot be held until itself`);
      if (until !== undefined && !model.tasks.has(until)) throw refuse(`--until names no task ${until}`);
      decides(model, id, actor, ['coordinator', 'po'], 'hold the start of');
      return { message: `${cleared ? 'Clear the start hold of' : 'Hold the start of'} ${id}`, changes: [newReceipt('start-hold', id, { reason, ...(until !== undefined && { until }), ...(cleared && { cleared: true }) }, actor, coordinatorFor(model, task(model, id), actor.id) ? 'coordinator' : 'po')] };
    });
    print(opts, { id, type: 'start-hold', reason, until: until ?? null, cleared }, cleared ? `cleared the start hold of ${id}`
      : `${id} is held from the pump's READY approval and the automatic claim (${reason})${until ? ` until ${until} is DONE` : ''}; clear it with hb task start-hold ${id} --clear --reason "<why>"`);
  },
  override(opts) { control(opts, 'dependency-override', (model, id, actor) => { decides(model, id, actor, ['coordinator', 'po'], 'override'); return { dependency: opts.dependency, reason: opts.reason, channel: opts.channel }; }); },

  list(opts) {
    const model = load(opts);
    const row = (t, depth) => {
      const d = model.derived(t.id);
      return { id: t.id, title: t.meta.title, stage: d.stage, condition: d.condition, priority: priorityOf(t), regrill: d.regrill ?? null, declined: d.declined ?? null, ordinal: t.meta.ordinal ?? null, claimant: d.claim?.actor.id ?? null, coordinator: d.roles?.coordinator?.holder || null,
        labels: [].concat(t.meta.labels ?? []), parent: d.parent, parent_task_id: String(t.meta.parent_task_id ?? '').trim() || null, dependencies: [].concat(t.meta.dependencies ?? []), references: [].concat(t.meta.references ?? []), children: d.children.map((c) => c.id), goalFit: hasGoalFit(model, t.id), groomHold: d.groomHold ?? null, startHold: d.startHold ?? null, depth, done: d.children.filter((c) => c.stage === 'DONE').length, ...(d.route && { route: d.route }) };
    };
    // Without --status: top-level tasks by ordinal, each parent followed by its children. With it: leaf tasks only, flat.
    const tree = (t, depth) => [row(t, depth), ...(model.children.get(t.id) ?? []).flatMap((c) => tree(model.tasks.get(c), depth + 1))];
    // Closed tasks leave the list: --closed lists only them, --all lists every task, and --status CLOSED names them too.
    // --status takes one stage or several with commas, in any case; a name that is no stage is refused, not listed as none.
    const stages = opts.status === undefined ? null : new Set(String(opts.status).split(',').map((s) => s.trim().toUpperCase()));
    const unknown = [...(stages ?? [])].filter((s) => ![...STATUSES, CLOSED].includes(s));
    if (unknown.length) throw new Error(`--status ${unknown.join(',')} is not a stage; use one or more of ${[...STATUSES, CLOSED].join(', ')}, separated by commas`);
    const shown = (r) => (opts.all || stages?.has(CLOSED) ? true : opts.closed ? r.stage === CLOSED : r.stage !== CLOSED);
    const rows = (stages ? byOrdinal(model).map((t) => row(t, 0)).filter((r) => !r.children.length && stages.has(r.stage))
      : byOrdinal(model).filter((t) => !model.parents.has(t.id)).flatMap((t) => tree(t, 0))).filter(shown);
    const line = (r) => `${'  '.repeat(r.depth)}${r.id.padEnd(8)} ${r.stage.padEnd(12)} ${r.claimant ?? ''} ${r.title}${r.children.length ? ` (parent, ${r.done}/${r.children.length} children DONE)` : ''}${r.route === 'direct' ? ' (direct)' : ''}`;
    print(opts, { ledger: model.commit, settings: { integration: model.hb.integration ?? null, legacyIntegration: model.hb.legacyIntegration ?? null, legacyRetiredHead: model.hb.legacyRetiredHead ?? null }, mismatches: byOrdinal(model).filter((t) => { const d = model.derived(t.id); return !ended(d.stage) && d.condition !== 'SUPERSEDED'; }).flatMap((t) => branchMismatches(model, t)), tasks: rows.map(({ depth, done, ...r }) => r) }, () => rows.map(line).join('\n') || 'no tasks');
  },

  // Read only: the estimate of each finished task and what its last verified range delivered, with its rounds. With
  // --counts <file> the delivered counts of each range are kept in that file, so a later call diffs only new ranges
  // (DH-1791): the diff of two fixed commits never changes. The printed result is the same either way.
  sizes(opts) {
    const model = loadLocal(opts);
    runBudget(model.hb);
    const counts = opts.counts ? readCounts(opts.counts) : null;
    let learned = false;
    const deliveredOf = (base, head) => {
      if (!counts) return delivered(call.project, base, head);
      const key = `${base}..${head}`;
      const kept = keptCounts(counts[key]);
      if (kept) return kept;
      const diff = delivered(call.project, base, head);
      if (diff) { counts[key] = diff; learned = true; }
      return diff;
    };
    const tasks = [...model.tasks.keys()].filter((id) => model.derived(id).stage === 'DONE').sort(idOrder).map((id) => {
      const { chars, criteria, steps, paths, class: cls } = sizeOf(model.tasks.get(id), model.hb);
      const finding = taskCheckFinding(model.tasks.get(id), model.hb);
      const { valid } = countedReceipts(model, id);
      const verify = valid.filter((r) => r.type === 'verify').at(-1);
      const diff = verify ? deliveredOf(verify.range.base, verify.range.head) : null;
      const runs = [...new Map(valid.filter((r) => r.type === 'run').map((r) => [r.run, r])).values()].filter((r) => r.tokens);
      const reviews = runs.flatMap((r) => r.tokens.nodes ?? []).filter((n) => /^review-r\d+$/.test(n.node) && n.state === 'completed').length;
      return { id, chars, class: cls, criteria, checks: finding.checks, finding: finding.message, steps, paths, files: diff?.files ?? null, lines: diff?.lines ?? { code: null, tests: null, docs: null },
        groomRounds: valid.filter((r) => r.type === 'draft' && r.actor?.kind === 'workflow-node').length, reviewRounds: runs.length ? reviews : null };
    });
    if (learned) writeCounts(opts.counts, counts);
    print(opts, { ledger: model.commit, tasks }, () => tasks.map(sizeLine).join('\n') || 'no finished tasks');
  },

  // Read only: the ledger's half of `hb report`, from the last fetched ledger in one load. It writes nothing.
  report(opts) {
    const model = loadLocal(opts);
    const now = opts.now ?? new Date().toISOString();
    const since = opts.since ?? new Date(Date.parse(now) - 86400000).toISOString();
    const sinceMs = Date.parse(since);
    const settings = parallelSettings(model.hb);
    const holders = pathHolders(model);
    const needsYou = [], finished = [], done = [], claims = [], next = [];
    const material = (text) => text.replace(/^material:\s*/i, '').replace(/^owner:\s*/i, '').replace(/\r?\n/g, ' ').trim();
    // AC #3: one item per reason, tasks in ordinal order and Decision before PO approval before Acceptance.
    // DH-1317: ended tasks hold no item; each item names the role holder it waits on, whether that is a person (an
    // empty holder too: someone must be named) and the newest receipt time as the wait's start.
    for (const t of byOrdinal(model)) {
      const d = model.derived(t.id);
      if (ended(d.stage)) {
        finished.push(t.id);
        continue;
      }
      const roles = effectiveRoles(model, t);
      const since = (model.receipts.get(t.id) ?? []).map((r) => r.at).filter((at) => Number.isFinite(Date.parse(at)))
        .reduce((a, b) => (a && Date.parse(a) >= Date.parse(b) ? a : b), null);
      const item = (outcome, result, waitsOn) => needsYou.push({ id: t.id, outcome, result, waitsOn, person: !waitsOn || waitsOn.split(',').some((id) => id.trim().startsWith('human:')), since });
      for (const q of openQuestions(t).filter((x) => x.material)) item('Decision', `${material(q.text)} — ${settleLine(t.id)}`, roles.owner.holder);
      if (d.stage === 'REFINING') {
        const ready = d.gates.find((g) => g.into === 'READY');
        if (ready?.reasons.length === 1 && ready.reasons[0] === 'no PO approval for the current version') item('PO approval', t.meta.title, roles.po.holder);
      }
      if (d.stage === 'ACCEPTANCE') item('Acceptance', t.meta.title, roles.owner.holder);
    }
    // AC #4: the latest owner acceptance in the window, with the count from the verify receipt it binds.
    for (const t of byOrdinal(model)) {
      if (model.derived(t.id).stage !== 'DONE') continue;
      const list = model.receipts.get(t.id) ?? [];
      const acceptance = list.filter((r) => r.type === 'owner-decision').at(-1);
      if (acceptance?.outcome !== 'accept' || !(Date.parse(acceptance.at) >= sinceMs)) continue;
      const verify = list.find((r) => r.type === 'verify' && r.file === acceptance.verify);
      const m = (verify?.checks ?? []).map((c) => String(c?.source ?? '').match(/(\d+)\s+tests?,\s*(\d+)\s+pass/i)).find(Boolean);
      done.push({
        id: t.id, outcome: 'accepted',
        result: m ? `${t.meta.title} · ${m[2]}/${m[1]} tests` : t.meta.title,
        at: acceptance.at, order: acceptance.order,
      });
    }
    done.sort((a, b) => ((Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)) || (b.order - a.order));
    for (const t of byOrdinal(model)) {
      const d = model.derived(t.id);
      if (d.claim && d.condition !== 'PAUSED' && ['IMPLEMENTING', 'REVIEW'].includes(d.stage)) claims.push({ id: t.id, actor: d.claim.actor.id, at: d.claim.at });
    }
    // AC #6: every READY task that is not paused, not waiting on a dependency and does not block an active claim or an earlier pick.
    const picked = [];
    for (const t of byOrdinal(model)) {
      const d = model.derived(t.id);
      if (d.stage !== 'READY' || d.condition === 'PAUSED') continue;
      const implementing = d.gates.find((g) => g.into === 'IMPLEMENTING');
      if ((implementing?.reasons ?? []).some((r) => r.startsWith('dependency '))) continue;
      const paths = t.meta.paths ?? [];
      if (holders.some((h) => pathOverlap(paths, h.paths, settings.exclusive).blocking.length)) continue;
      if (picked.some((p) => pathOverlap(paths, model.tasks.get(p).meta.paths ?? [], settings.exclusive).blocking.length)) continue;
      picked.push(t.id);
      next.push({ id: t.id, outcome: t.meta.title, result: `ordinal ${t.meta.ordinal ?? null}` });
    }
    // AC #7: the newest verify receipt in the window that names a test count or holds a completed check (an integer exitCode).
    // With no count named, pass and total are null and `checks` lists the completed checks (DH-966).
    let tests = null;
    for (const [id, list] of model.receipts) for (const r of list) {
      if (r.type !== 'verify' || !(Date.parse(r.at) >= sinceMs)) continue;
      const checks = Array.isArray(r.checks) ? r.checks : [];
      const m = checks.map((c) => String(c?.source ?? '').match(/(\d+)\s+tests?,\s*(\d+)\s+pass/i)).find(Boolean);
      const completed = checks.filter((c) => Number.isInteger(c?.exitCode)).map((c) => ({ name: String(c.name ?? 'check'), exitCode: c.exitCode }));
      if (!m && !completed.length) continue;
      if (!tests || (Date.parse(r.at) > Date.parse(tests.at)) || (Date.parse(r.at) === Date.parse(tests.at) && r.order > tests.order)) {
        tests = { at: r.at, order: r.order, task: id, pass: m ? Number(m[2]) : null, total: m ? Number(m[1]) : null, release: r.harness?.release ?? null, ...(!m && { checks: completed }) };
      }
    }
    if (tests) delete tests.order;
    const data = { ledger: model.commit, now, since, needsYou, finished, done, claims, next, tests };
    const testsText = (t) => (t.pass === null ? `count not recorded (${t.checks.map((c) => `${c.name} exit ${c.exitCode}`).join(', ')})` : `${t.pass}/${t.total}`);
    const line = (kind, items) => items.map((i) => `${kind} ${i.id} ${i.outcome}: ${i.result}`);
    print(opts, data, () => [
      ...line('needs', needsYou), ...line('done', done),
      ...claims.map((c) => `claim ${c.id} ${c.actor}: ${c.at}`), ...line('next', next),
      ...(tests ? [`tests ${tests.task}: ${testsText(tests)} ${tests.release ?? ''}`.trimEnd()] : []),
      `ledger ${model.commit}`, `now ${now}`, `since ${since}`,
    ].join('\n'));
  },

  show(opts) {
    const model = load(opts);
    const t = task(model, opts._[0]);
    const d = model.derived(t.id);
    const size = sizeOf(t, model.hb);
    const roles = effectiveRoles(model, t);
    // The counted landings of the verify its owner accepted (hb task landed), oldest first; `accepted` is that verify's ledger path.
    const accepted = decisionOf(model, t.id)?.verify;
    const landings = countedReceipts(model, t.id).valid.filter((r) => r.type === 'landing' && r.verify === accepted)
      .map((r) => ({ branch: r.branch, commit: r.landed, pr: r.pr ?? null, actor: r.actor.id, at: r.at, receipt: r.file, ...(r.test !== undefined && { test: r.test }), ...(r.compared !== undefined && { compared: r.compared }) }));
    // `related` appears only on request (DH-928): without the flag the output is what it was.
    const related = opts.related ? relatedTasks(model, t) : null;
    const relatedLines = (related ?? []).map((r) => `related ${r.id} ${r.stage}${r.claim ? ` (claimed by ${r.claim})` : ''}: ${r.title} [${r.why.join(', ')}${r.overlap ? `: ${r.overlap} ${r.paths.join(', ')}` : ''}]`);
    // Keep the original contract beside the current, receipt-derived authority.
    print(opts, { ledger: model.commit, id: t.id, file: t.file, version: t.version, meta: t.meta, ...liveTargets(model, t), owner: roles.owner.holder || null, roles, coordinators: roles.coordinator.actors.filter((id) => id !== t.meta.coordinator || roles.coordinator.via[id]), sections: t.sections, derived: d, size, raw: t.raw, landings, accepted: accepted ?? null, acceptedChange: acceptedChangeOf(model, t.id), ...((v) => v.length ? { continuesFrom: v.map((x) => x.slice(0, 12)) } : {})(continuingVersions(model, t.id)), ...((decisions) => decisions.length ? { interpretations: decisions } : {})(countedReceipts(model, t.id).valid.filter((r) => r.type === 'interpretation' && r.taskVersion === t.version)), ...((list) => list.length ? { declines: list } : {})(declinesOf(model, t.id)), ...(related ? { related } : {}) }, () => `${t.raw}\n${t.id} ${d.stage}\n${linkText(d)}${gateText(d)}${relatedLines.map((l) => `\n${l}`).join('')}`);
  },

  // Prepare an object only; the host pushes it together with the integration ref under leases.
  'integration-fence'(opts) {
    guardWrite();
    if (!/^[0-9a-f]{40}$/.test(opts.base ?? '') || !/^[0-9a-f]{16}$/.test(opts.attempt ?? '')) throw new Error('integration-fence needs a full --base and a 16-digit --attempt');
    const tree = git(call.project, ['rev-parse', `${opts.base}^{tree}`]).out;
    const env = { GIT_AUTHOR_NAME: 'Hornbook', GIT_AUTHOR_EMAIL: 'hornbook@localhost', GIT_COMMITTER_NAME: 'Hornbook', GIT_COMMITTER_EMAIL: 'hornbook@localhost' };
    const commit = git(call.project, ['commit-tree', tree, '-p', opts.base, '-m', `Integration fence ${opts.attempt}`], { env }).out;
    print(opts, { base: opts.base, fence: commit }, commit);
  },

  // Read only: would a verify receipt for base..head pass the ACCEPTANCE range conditions? Exit 0 either way.
  'integration-check'(opts) {
    const [id] = opts._;
    for (const k of ['base', 'head']) if (!/^[0-9a-f]{40}$/.test(opts[k] ?? '')) throw new Error(`--${k} must be a full commit id`);
    const model = load(opts);
    task(model, id);
    const d = deriveTask(model, id, { repo: call.project, probe: { base: opts.base, head: opts.head } });
    const data = { ledger: model.commit, id, stage: d.stage, ...d.probe, reviewedHead: d.reviewedHead, batchBaseline: d.batchBaseline };
    print(opts, data, (x) => (x.ok ? `${id}: ${opts.base.slice(0, 12)}..${opts.head.slice(0, 12)} may be integrated` : [`${id}: not ready to integrate:`, ...x.problems.map((p) => `  ${p}`)].join('\n')));
  },

  'path-ownership'(opts) {
    const [id, ...paths] = opts._;
    if (!id || !paths.length) throw new Error('path-ownership needs a task and one or more repository file paths');
    if (opts.ref || opts.noFetch) throw new Error('path-ownership requires the current ledger; --ref and --no-fetch are not allowed');
    const message = "path-ownership needs repository-relative paths: a file or folder path, or '.' for the repository root; no absolute path, drive letter, '.' or '..' segment, backslash, wildcard or empty segment";
    if (paths.some((p) => !p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\') || /[*?\[\]]/.test(p))) throw new Error(message);
    // One leading './' and any trailing '/' are stripped, as task paths are; the root is the empty entry key.
    const keys = paths.map((p) => {
      const key = p.replace(/^\.\//, '').replace(/\/+$/, '');
      return key === '.' ? '' : key;
    });
    if (keys.some((p) => p && (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').some((part) => !part || part === '.' || part === '..')))) throw new Error(message);
    if (process.platform === 'win32' && keys.some((p) => p.split('/').some((part) => /[:]|[ .]$/.test(part)))) throw new Error('path-ownership cannot resolve ambiguous Windows file names');
    const commit = fetchLedger(call.project, call.route);
    if (!commit) throw new Error('path-ownership cannot read the current ledger');
    const model = load({ ...opts, ref: commit });
    if (model.errors.length) throw new Error(`path-ownership cannot determine all claims: ${model.errors.join('; ')}`);
    task(model, id);
    const holders = pathHolders(model);
    const own = model.derived(id);
    if (!holders.some((h) => h.id === id) && !(own.stage === 'VERIFY' && own.claim)) throw new Error(`path-ownership cannot find an active path claim for ${id}`);
    const { exclusive } = parallelSettings(model.hb);
    const root = fs.realpathSync(call.project);
    const inside = (list) => list.filter((p) => !outsideRepository(root, p));
    const outside = (holders.find((h) => h.id === id)?.paths ?? own.claim?.paths ?? []).filter((p) => outsideRepository(root, p));
    const compared = holders.map((h) => ({ ...h, paths: inside(h.paths) }));
    for (const p of [...keys, ...compared.flatMap((h) => h.paths), ...exclusive]) checkOwnershipPath(call.project, p);
    const rows = keys.map((p) => {
      const matches = compared.filter((h) => h.id !== id).flatMap((h) => {
        const overlap = ownershipOverlap([p], h.paths, exclusive);
        return overlap.blocking.length ? [{ task: h.id, status: 'blocked' }] : overlap.shared.length ? [{ task: h.id, status: 'shared' }] : [];
      });
      const status = matches.some((h) => h.status === 'blocked') ? 'blocked' : matches.length ? 'shared' : 'clear';
      return { path: p || '.', status, holders: matches, reason: null };
    });
    print(opts, { ledger: model.commit, task: id, advisory: true, paths: rows, outside }, () => [
      ...rows.map((r) => `${r.path}: ${r.status}${r.reason ? ` (${r.reason})` : ''}${r.holders.length ? ` ${r.holders.map((h) => `${h.task}:${h.status}`).join(', ')}` : ''}`),
      ...outside.map((p) => `note: ${p} is outside the repository and is not compared`),
    ].join('\n'));
  },

  // Keep chosen text files with a task on the ledger (DH-1548), so a decision can cite evidence/<id>/<sha256> after the
  // scratch copy is gone: add with --file (repeatable), list (read only), or print one file with --show <sha256>.
  evidence(opts) {
    const [id, ...extra] = opts._;
    const files = opts.file ?? [];
    if (!id || extra.length || (files.length && opts.show !== undefined)) throw new Error('usage: evidence <id> --file <path> [--file <path>...] --as <actor> | evidence <id> [--json] | evidence <id> --show <sha256>');
    if (!files.length) {
      const model = load(opts);
      task(model, id);
      const list = (model.receipts.get(id) ?? []).filter((r) => r.type === 'evidence' && !validateReceipt(r).length)
        .flatMap((r) => r.files.map((f) => ({ reference: blobPath(id, f.sha256), name: f.name, bytes: f.bytes, sha256: f.sha256, actor: r.actor.id, date: r.at })));
      if (opts.show === undefined) {
        return print(opts, { id, ledger: model.commit, evidence: list }, list.length ? list.map((e) => `${e.reference} ${e.name} ${e.bytes} bytes, ${e.actor} ${e.date}`).join('\n') : `${id} has no retained evidence`);
      }
      const text = list.some((e) => e.sha256 === opts.show) ? model.files.get(blobPath(id, opts.show)) : undefined;
      if (text === undefined) throw new Error(`${id} has retained no evidence ${opts.show}; hb task evidence ${id} lists what it has`);
      if (bytesDigest(Buffer.from(text, 'utf8')) !== opts.show) throw new Error(`${blobPath(id, opts.show)} does not match its digest; it is not printed`);
      out('stdout', text);
      return;
    }
    const actor = makeActor(opts, call.env);
    // Every file is read and checked before the ledger is, so a refusal writes nothing and never quotes the content.
    const kept = readEvidence(files.map((f) => path.resolve(call.cwd, f)));
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      const role = coordinatorFor(model, t, actor.id) ? 'coordinator' : roleFor(model, t, 'po', actor.id) ? 'po' : roleFor(model, t, 'owner', actor.id) ? 'owner' : null;
      if (!role) throw refuse(`${actor.id} may not add evidence to ${id}; only the coordinator (${t.meta.coordinator || 'unset'}), the PO (${t.meta.po || 'unset'}), the owner (${ownerHolder(model, t) || 'unset'}) or a delegate they recorded may`);
      const listed = kept.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }));
      return {
        message: `Keep evidence for ${id}`,
        result: listed,
        changes: [...kept.map((f) => [blobPath(id, f.sha256), f.text]), newReceipt('evidence', id, { files: listed }, actor, role)],
      };
    });
    const evidence = res.result.map((f) => ({ reference: blobPath(id, f.sha256), ...f }));
    print(opts, { id, ledger: res.commit, evidence }, evidence.map((e) => `${e.reference} ${e.name} ${e.bytes} bytes`).join('\n'));
  },

  // Replace a groomed, READY or claimed task's paths and record a path-change receipt binding the old and new versions.
  // The gates follow a verified chain of such receipts, so earlier grills, rechecks, adjudications, READY approvals and
  // the active claim keep counting. Only the coordinator or PO (or a recorded delegate) may change the paths; hand edits
  // through hb task save keep their current behaviour and break the chain.
  paths(opts) {
    const [id, ...raw] = opts._;
    if (!id || !raw.length) throw new Error('paths needs a task and one or more repository file paths');
    const message = "paths needs repository-relative paths: a file or folder path, or '.' for the repository root; no absolute path, drive letter, '.' or '..' segment, backslash, wildcard or empty segment";
    if (raw.some((p) => !p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\') || /[*?\[\]]/.test(p))) throw new Error(message);
    // One leading './' and any trailing '/' are stripped, as task paths are; the root is written as '.'.
    const paths = raw.map((p) => {
      const key = p.replace(/^\.\//, '').replace(/\/+$/, '');
      return key === '' || key === '.' ? '.' : key;
    });
    if (paths.some((p) => p !== '.' && (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').some((part) => !part || part === '.' || part === '..')))) throw new Error(message);
    if (process.platform === 'win32' && paths.some((p) => p.split('/').some((part) => /[:]|[ .]$/.test(part)))) throw new Error('paths cannot resolve ambiguous Windows file names');
    const actor = makeActor(opts, call.env);
    let shared = [];
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      const kids = model.children.get(id);
      if (kids) throw refuse(`${id} is a parent task; change the paths of one of its children: ${kids.join(', ')}`);
      const { valid } = countedReceipts(model, id);
      if (!valid.some((r) => r.type === 'draft' || r.type === 'migrated')) throw refuse(`${id} has no saved grooming; run hb task save ${id} first`);
      const d = model.derived(id);
      if (d.stage === 'DONE') throw refuse(`${id} is DONE; its paths are history`);
      if (d.stage === 'IDEA') throw refuse(`${id} is IDEA; groom it before changing its paths`);
      if (d.condition === 'PAUSED') throw refuse(`${id} is paused; resume it before changing its paths`);
      if (!d.claim && d.stage !== 'READY' && d.stage !== 'REFINING') throw refuse(`${id} is ${d.stage} without an active claim; paths change only on a groomed, READY or claimed task`);
      const globals = model.receipts.get('*') ?? [];
      const roles = [...globals, ...valid];
      if (!coordinatorFor(model, t, actor.id) && !roleFor(model, t, 'po', actor.id)) {
        throw refuse(`${actor.id} may not change the paths of ${id}; only the coordinator (${t.meta.coordinator || 'unset'}), the PO (${t.meta.po || 'unset'}) or a delegate they recorded may`);
      }
      // A path correction must not move the task out from under work in progress: an active claim's new paths are checked
      // against every other holder at once, and any blocking overlap refuses the whole write.
      shared = [];
      if (d.claim) {
        const { exclusive } = parallelSettings(model.hb);
        const blocked = [];
        for (const h of pathHolders(model)) {
          if (h.id === id) continue;
          const o = pathOverlap(paths, h.paths, exclusive);
          if (o.blocking.length) blocked.push(`${h.id}, ${h.by}: ${o.blocking.map(([own, held]) => `${own} (${id}) and ${held} (${h.id})`).join('; ')}`);
          for (const p of o.shared) shared.push({ path: p, with: h.id });
        }
        if (blocked.length) throw refuse(`${id} paths overlap ${blocked.join('; also ')}`);
      }
      const text = setMetaField(t.raw, 'paths', paths);
      const parsed = parseTask(text);
      const to = taskVersion(parsed);
      if (to === t.version) return null;
      // setMetaField is meant to touch the paths line alone; check it, because the receipt attests exactly that.
      const before = normativeValues(t), after = normativeValues(parsed);
      for (const k of Object.keys(before)) if (k !== 'paths' && canonical(before[k]) !== canonical(after[k])) throw new Error(`changing the paths of ${id} would also change ${k}; nothing was written`);
      const snap = versionSnapshot(model, t.version);
      if (snap.present && !snap.values) throw refuse(`${id} version ${t.version.slice(0, 12)} has a version snapshot that does not verify; its history cannot be bridged, so the paths cannot be changed this way`);
      const stage = d.stage;
      const receipt = newReceipt('path-change', id, { from: t.version, to, paths, attestation: 'paths-only' }, actor, roleFor(model, t, 'po', actor.id) ? 'po' : 'coordinator');
      const changes = [[t.file, text]];
      // A version from before snapshots were kept has none; the current task is what it held, so record it with the change.
      if (!snap.present) changes.push(snapshotFile(t));
      changes.push(receipt);
      return {
        message: `Change paths of ${id}`,
        result: { from: t.version, to, paths },
        changes,
        check(afterModel) {
          const now = afterModel.derived(id).stage;
          if (STAGE[now] < STAGE[stage]) {
            const reasons = afterModel.derived(id).gates.filter((g) => !g.ok).map((g) => `${g.into}: ${g.reasons.join('; ')}`).join('; ');
            throw refuse(`changing the paths of ${id} would move it from ${stage} to ${now}; ${reasons}; nothing was written`);
          }
        },
      };
    });
    sharedNotes(id, shared);
    const data = res.unchanged ? { id, ledger: res.commit, unchanged: true, paths } : { id, ledger: res.commit, ...res.result };
    print(opts, data, res.unchanged ? `${id} paths unchanged` : `${id} paths changed: ${res.result.from} -> ${res.result.to}`);
  },

  status(opts) {
    const model = load(opts);
    const d = model.derived(opts._[0]);
    const t = task(model, d.id);
    const priority = priorityOf(t);
    let proposal = null;
    if (opts.json) {
      const limits = fastLaneSettings(model.hb);
      proposal = fastLaneProposalOf(model, t, d, limits, limits.enabled && checksNoneDeclaration());
      if (proposal?.eligible) proposal.command = `hb task fast-lane ${shellArg(d.id)} --attest observable --as ${shellArg(d.roles.coordinator.holder)}`;
    }
    // What hb deliver reads to admit its own launches: the setting, and the limit it compares the active runs with; and the goal-fit
    // setting with whether this task has the coordinator's goal-fit record, which ready needs under goalFit required.
    let admission = null, admissionError = null, parallelMax = null, parallelError = null;
    try { admission = admissionSetting(model).value; } catch (e) { admissionError = e.message; }
    try { parallelMax = parallelSettings(model.hb).max; } catch (e) { parallelError = e.message; }
    const lease = model.lease(d.id);
    print(opts, { ledger: model.commit, now: model.now, ...d, priority, fastLaneProposal: proposal, dependencyWaits: dependencyWaits(model, d.id), lease, actionable: actionableTask(model, d), admission, ...(admissionError && { admissionError }), parallelMax, ...(parallelError && { parallelError }), goalFit: model.hb.goalFit === 'required' ? 'required' : 'warn', goalFitRecorded: hasGoalFit(model, d.id) }, () => `${d.id} ${d.stage}${d.condition ? ` (${d.condition})` : ''}${d.condition === 'PAUSED' ? `\npaused: ${latestPause(model, d.id)?.reason || 'no reason recorded'}` : ''}\npriority: ${priority ?? 'none'}${admissionError ? `\nadmission error: ${admissionError}` : ''}${parallelError ? `\n${parallelError}` : ''}\n${linkText(d)}${gateText(d)}${d.fastLane?.next ? `\n  fast lane: ${d.fastLane.reason}; inspect the diff and attest it with ${d.fastLane.next}` : ''}${d.advice?.length ? `\n  advice, does not block: ${d.advice.map((f) => `${f.receipt}#${f.id}`).join(', ')}` : ''}`);
    // The one clock the output reads: a stored result is stale once the lease could expire (DH-1272).
    return lease && !lease.expired ? lease.expires : null;
  },

  who(opts) {
    const model = load(opts);
    const claims = [...model.tasks.keys()].sort().map((id) => ({ id, d: model.derived(id), lease: model.lease(id) })).filter((x) => x.d.claim && x.d.stage !== 'DONE').map(({ id, d, lease }) => ({
      task: id, actor: d.claim.actor, branch: d.claim.branch, paths: d.claim.paths, since: d.claim.at, lastActivity: lease?.lastActivity ?? null, expires: lease?.expires ?? null, expired: lease?.expired ?? false, legacy: d.claim.legacy,
    }));
    // Who holds each role: the names on open tasks and the defaults new tasks get.
    const open = openTasks(model).filter((t) => !model.children.has(t.id));
    let defaults = {};
    try { defaults = roleDefaults(model.files); } catch { /* an invalid setting names nobody */ }
    const roles = Object.fromEntries(['po', 'owner', 'coordinator', 'implementer'].map((role) => [role, { tasks: [...new Set(open.map((t) => effectiveRoles(model, t)[role].holder).filter(Boolean))], default: defaults[role] ?? null }]));
    const roleLines = Object.entries(roles).map(([role, r]) => `  ${role.padEnd(12)} on open tasks: ${r.tasks.join(', ') || 'none'}; default for new tasks: ${r.default ?? 'none'}`);
    print(opts, { ledger: model.commit, now: model.now, claims, roles }, (x) => [x.claims.map((c) => `${c.task.padEnd(8)} ${c.actor.id.padEnd(24)} since ${c.since}${c.expired ? ' EXPIRED' : ''} last ${c.lastActivity ?? '-'} ${c.branch ?? ''}`).join('\n') || 'no active claims',
      'roles', ...roleLines, ...(Object.values(roles).every((r) => !r.tasks.length && !r.default) ? [`  nobody holds a role yet. ${DEFAULT} hb start --as <host>:<name> prints the command that records it`] : [])].join('\n'));
  },

  history(opts) {
    // history <id> is history --task <id>; a second id or a different --task is refused rather than ignored (DH-440).
    if (opts._.length > 1 || (opts._[0] && opts.task && opts._[0] !== opts.task)) throw new Error('usage: history [<id> | --task <id>] [--actor A]');
    const only = opts._[0] ?? opts.task;
    const model = load(opts);
    // '*' holds the ledger-wide receipts, delegations among them.
    if (only !== undefined && only !== '*') task(model, only);
    const { mismatches } = callerGroups(model);
    const differing = new Set(mismatches.map((m) => m.actor));
    // An adjudication row names its run; a one-task read also says whether it still counts (a reject or reopen sets it
    // aside), computed for that task alone so an unfiltered read keeps its cost (DH-811).
    const counted = only && only !== '*' ? new Set(countedReceipts(model, only).valid.map((r) => r.file)) : null;
    const adjudication = (r) => r.type === 'adjudication' && { run: r.run ?? null, ...(counted && { counted: counted.has(r.file) }) };
    const rows = [...model.receipts.entries()].flatMap(([id, list]) => list.map((r) => ({ order: r.order, task: id, type: r.type, at: r.at, actor: r.actor, role: r.role, outcome: r.outcome ?? r.verdict ?? null, commit: r.commit, receipt: r.file, caller: r.caller && typeof r.caller === 'object' ? callerOf(r.caller) : null, mismatch: differing.has(r.actor?.id ?? ''), ...(r.said && { said: r.said }), ...(r.reason != null && { reason: r.reason }), ...(r.type === 'owner-decision' && r.outcome === 'reject' && { returnTo: r.returnTo ?? null }), ...adjudication(r), ...(r.type === 'recheck' && { subject: r.subject, head: r.head }) })))
      .filter((r) => (!only || r.task === only) && (!opts.actor || r.actor?.id === opts.actor))
      .sort((a, b) => a.order - b.order || (a.receipt < b.receipt ? -1 : 1)).map(({ order, ...r }) => r);
    print(opts, { ledger: model.commit, history: rows }, (x) => x.history.map((r) => `${r.at} ${r.task.padEnd(8)} ${r.type.padEnd(15)} ${r.actor?.id ?? ''}${r.said ? ` for ${r.said.person} said ${JSON.stringify(r.said.words)} (${r.said.source})` : ''} caller ${r.caller === null ? 'not recorded' : callerLabel(r.caller)}${r.outcome ? ` ${r.outcome}` : ''}${r.mismatch ? ' mismatch' : ''}`).join('\n') || 'no history');
  },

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

  verify(opts) {
    const model = load(opts);
    const commit = model.commit;
    const problems = [...model.errors];
    const warnings = [...(model.newer ?? [])];
    if (git(call.project, ['rev-list', '--merges', '--count', commit]).out !== '0') problems.push('ledger has merge commits');
    const changed = git(call.project, ['log', '--format=', '--name-status', '--diff-filter=MDR', commit, '--', 'receipts', 'versions']).out;
    if (changed) problems.push(`receipts or versions were modified or deleted:\n${changed}`);
    const known = knownScripts(model.hb?.integration || 'main');
    if (!known.scripts.size) warnings.push('no release history with script hashes is available; script hashes were not checked');
    const dates = new Map();
    const format = '--format=%H%x00%T%x00%cI%x00%an%x00%ae%x00%cn%x00%ce%x00%P%x00%s%x00%B';
    const fields = git(call.project, ['log', '-z', format, commit]).out.split('\0');
    // Parents can follow their children in the log.
    const commits = [];
    for (let i = 0; i < fields.length - 1; i += 10) commits.push(fields.slice(i, i + 10));
    const trees = new Map(commits.map(([sha, tree]) => [sha, tree]));
    for (const [sha, tree, date, author, email, committer, committerEmail, parents, subject, body] of commits) {
      dates.set(sha, date);
      const script = body.match(/^Hb-Script: (\S+)/m)?.[1];
      const release = body.match(/^Hb-Release: (\S+)/m)?.[1];
      const fence = !script && /^Integration fence [0-9a-f]{16}$/.test(body.split('\n')[0])
        && /^Integration fence [0-9a-f]{16}$/.test(subject)
        && author === 'Hornbook' && email === 'hornbook@localhost'
        && committer === 'Hornbook' && committerEmail === 'hornbook@localhost'
        && /^[0-9a-f]+$/.test(parents) && tree === trees.get(parents);
      if (!script && !fence) problems.push(`${sha.slice(0, 12)}: not written by the task script`);
      else if (script && known.scripts.size && !known.scripts.has(script)) {
        if (newerRelease(release, known.newest)) warnings.push(`${sha.slice(0, 12)}: written by ${release}, newer than this checkout's ${known.newest}`);
        else problems.push(`${sha.slice(0, 12)}: script ${script.slice(0, 12)} is not in any recorded release`);
      }
    }
    // `at` is informational; the ledger order decides. Report receipts far from their commit's time.
    for (const list of model.receipts.values()) for (const r of list) {
      const date = r.commit && dates.get(r.commit);
      if (date && Math.abs(Date.parse(r.at) - Date.parse(date)) > 10 * 60000) warnings.push(`${r.file}: at ${r.at} is more than 10 minutes from its commit time ${date}`);
    }
    // A rewrite a redaction receipt on this head records, of a tip at or behind its replaced head, is a note (DH-2192).
    const notes = [];
    const redaction = (old) => redactionOf(call.project, commit, old);
    for (const line of rewrites()) {
      const r = redaction(line.match(/ (\S+) replaced by /)?.[1]);
      if (r) notes.push(`ledger history was rewritten by the redaction ${r.file}: ${line}`);
      else problems.push(`ledger history was rewritten: ${line}`);
    }
    if (!opts.ref) {
      const seen = checkLastSeen(call.project, commit, call.route);
      const r = !seen.ok && redaction(seen.seen);
      if (r) {
        notes.push(`last seen ${seen.seen.slice(0, 12)} was replaced by the redaction ${r.file}`);
        fs.writeFileSync(ledgerPath(call.project, 'ledger-tip', call.route), `${commit}\n`);
      } else if (!seen.ok) problems.push(`ledger was force-pushed: last seen ${seen.seen.slice(0, 12)} is not an ancestor of ${commit.slice(0, 12)}`);
    }
    for (const id of [...model.tasks.keys()].sort()) {
      const t = model.tasks.get(id), d = model.derived(id);
      if (t.meta.status !== d.stage) warnings.push(`${id}: status says ${t.meta.status}, receipts derive ${d.stage}`);
    }
    // The recorded callers are reported beside the verdict; a mismatch is evidence, never a problem, and moves no exit status.
    print(opts, { ledger: commit, ok: problems.length === 0, problems, warnings, notes, identities: callerGroups(model) },
      (x) => [x.ok ? `ledger ${commit.slice(0, 12)} verified` : 'ledger problems:', ...x.problems.map((p) => `  ${p}`), ...x.warnings.map((w) => `  warn ${w}`), ...x.notes.map((n) => `  note ${n}`)].join('\n'));
    if (problems.length) call.status = 1;
  },

  // One-time import of a Markdown backlog with "## <ID>: <Title>" headings. History is kept verbatim.
  migrate(opts) {
    if (opts.manifest) return migrateManifest(opts);
    const file = opts._[0];
    const actor = makeActor(opts, call.env);
    const text = fs.readFileSync(path.resolve(call.cwd, file), 'utf8').replace(/\r\n/g, '\n');
    const parts = [...text.matchAll(/^## ([A-Z]+-\d+): (.+)\n([\s\S]*?)(?=^## [A-Z]+-\d+: |(?![\s\S]))/gm)];
    const stages = Object.fromEntries(opts.stage.map((s) => s.split('=')));
    const claims = Object.fromEntries(opts.claim.map((s) => { const [id, rest] = s.split('='); const [implementer, branch, baseline] = rest.split(','); return [id, { implementer, branch, baseline }]; }));
    const res = write(opts, actor, (model, files) => {
      if (model.tasks.size) throw new Error('the ledger already has tasks; migrate runs once');
      // The imported tasks' owner (--owner, else --po): an agent names no agent as owner and does not pass over the
      // owner default; migrate takes no person's words for it.
      const { owner } = roleDefaults(files);
      ownerWrite(actor, '<the imported tasks>', owner, (opts.owner ?? opts.po) || owner);
      const changes = [];
      parts.forEach(([, id, title, body], i) => {
        const legacyStage = stages[id];
        if (!STATUSES.includes(legacyStage)) throw new Error(`--stage ${id}=<status> is required`);
        const outcome = body.match(/\*\*Outcome:\*\* (.+)/)?.[1] ?? title;
        const meta = { id, title, status: legacyStage, created_date: opts.date ?? new Date().toISOString().slice(0, 10), labels: ['migrated'], dependencies: [], ordinal: i + 1,
          po: opts.po ?? '', owner: opts.owner ?? opts.po ?? '', coordinator: opts.coordinator ?? '', implementer: claims[id]?.implementer ?? '', baseline: '', integration: opts.integration ?? 'main', environment: '', paths: [], permissions: '' };
        const content = renderTask(meta, { description: outcome, acceptance: [], dod: [], notes: `Migrated verbatim from ${file}. Legacy history, unverified by receipts:\n\n${body.trim()}` });
        changes.push([`tasks/${taskFileName(id, title)}`, content]);
        const version = taskVersion(parseTask(content));
        changes.push(newReceipt('migrated', id, { legacyStage, history: `${file}#${id}`, taskVersion: version, ...(claims[id] ? { claim: claims[id] } : {}) }, actor, 'coordinator'));
      });
      return { message: `Migrate ${file}`, changes };
    });
    print(opts, { ledger: res.commit, tasks: parts.map((p) => p[1]) }, `migrated ${parts.length} task(s)`);
  },
};

// --- result cache (DH-1272) ---

// list, show and status, run as the command itself, print a stored result when nothing it depends on changed: the script,
// the ledger commit, the project and route, the options, every listed ref and the release files the fast-lane proposal reads.
// An explicit --now, a --ref that is not a full commit id (DH-1578) or --out, and a status a write prints, are read afresh;
// loadLocal readers are never cached. A --ref commit is its own ledger commit; the listed refs key its ancestry check.
// shortcut: the git object store is not in the key, so an object fetched without any ref moving is seen only after a ref moves.
function cachedRead(name, read, opts) {
  const pinned = opts.ref !== undefined && isId(opts.ref);
  if (call.cmd !== name || opts.now !== undefined || (opts.ref !== undefined && !pinned) || opts.out !== undefined) return read(opts);
  const ledger = pinned ? opts.ref : readCommit(opts);
  if (!ledger) return read(opts);
  const listed = [...refs(call.project, call.route)].map(([ref, sha]) => `${sha} ${ref}`).sort().join('\n');
  const options = Object.entries(opts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const key = sha256(JSON.stringify([ownHash(), ledger, call.project, call.route.key ?? null, name, options, sha256(listed), checksNoneSources()]));
  const store = cache();
  let hit = store.result(key, Date.now());
  // A status --json from the store shows the time of this read; the lease limit keeps its expired flag true to it.
  if (hit !== null && name === 'status' && opts.json) {
    try { hit = `${JSON.stringify({ ...JSON.parse(hit), now: new Date().toISOString() }, null, 2)}\n`; } catch { hit = null; }
  }
  if (hit !== null) { out('stdout', hit); return; }
  const [from, errors] = [call.stdout.length, call.stderr.length];
  const validUntil = read(pinned ? opts : { ...opts, [LEDGER_COMMIT]: ledger });
  if (call.stderr.length === errors) store.putResult(key, call.stdout.slice(from).join(''), validUntil ?? null);
}
for (const name of ['list', 'show', 'status']) commands[name] = cachedRead.bind(null, name, commands[name]);

function migrateManifest(opts) {
  if (opts._.length || opts.stage.length || opts.claim.length) throw new Error('--manifest cannot be combined with a Markdown file, --stage or --claim');
  const data = JSON.parse(fs.readFileSync(path.resolve(call.cwd, opts.manifest), 'utf8'));
  if (data?.schema !== 1 || !Array.isArray(data.tasks) || !data.tasks.length) throw new Error('manifest requires schema 1 and a nonempty tasks array');
  const ids = new Map(), filenames = new Set();
  const nonempty = (s) => typeof s === 'string' && !!s.trim();
  const list = (v) => Array.isArray(v) && v.every(nonempty);
  const lists = new Set(['labels', 'dependencies', 'references', 'paths']);
  const metaKeys = new Set(['id', 'title', 'created_date', 'updated_date', 'labels', 'dependencies', 'references', 'ordinal', 'po', 'owner', 'coordinator', 'implementer', 'baseline', 'integration', 'environment', 'paths', 'permissions', 'parent_task_id', 'next']);
  const sectionKeys = new Set(['description', 'scope', 'excluded', 'acceptance', 'dod', 'plan', 'questions', 'notes', 'summary']);
  for (const t of data.tasks) {
    if (!t || typeof t.meta !== 'object' || !t.meta || Array.isArray(t.meta) || typeof t.sections !== 'object' || !t.sections || Array.isArray(t.sections)) throw new Error('each task needs meta and sections objects');
    const m = t.meta;
    if (!/^[A-Z]+-\d+$/.test(m.id ?? '') || !nonempty(m.title) || /[\r\n]/.test(m.title)) throw new Error('invalid canonical id or title');
    if (ids.has(m.id)) throw new Error(`duplicate task id: ${m.id}`);
    ids.set(m.id, t);
    const filename = fullTaskFileName(m.id, m.title).toLowerCase();
    if (filename.length > 240 || /[. ]\.md$/.test(filename) || filenames.has(filename)) throw new Error('unsafe or duplicate task filename');
    filenames.add(filename);
    for (const [k, v] of Object.entries(m)) if (!metaKeys.has(k) || (lists.has(k) ? !list(v) : k === 'ordinal' ? !Number.isSafeInteger(v) || v < 1 : typeof v !== 'string')) throw new Error(`invalid metadata: ${k}`);
    for (const k of ['po', 'owner', 'coordinator', 'implementer', 'baseline', 'integration', 'environment', 'permissions']) if (!nonempty(m[k])) throw new Error(`missing metadata: ${k}`);
    for (const k of ['dependencies', 'paths']) if (!list(m[k])) throw new Error(`missing metadata list: ${k}`);
    for (const [k, v] of Object.entries(t.sections)) if (!sectionKeys.has(k) || (['acceptance', 'dod'].includes(k) ? !Array.isArray(v) || v.some(x => !x || typeof x.checked !== 'boolean' || !nonempty(x.text) || /[\r\n]/.test(x.text)) : typeof v !== 'string')) throw new Error(`invalid section: ${k}`);
    if (Object.values(t.sections).some(v => (Array.isArray(v) ? v.map(x => x.text) : [v]).some(s => /<!--\s*[^>]*?:\s*(?:BEGIN|END)\s*-->/i.test(s)))) throw new Error('section text contains a reserved marker');
    for (const k of ['description', 'scope', 'excluded', 'plan']) if (typeof t.sections[k] !== 'string') throw new Error(`missing section: ${k}`);
    for (const k of ['acceptance', 'dod']) if (!Array.isArray(t.sections[k])) throw new Error(`missing section: ${k}`);
    if (!STATUSES.includes(t.legacyStage) || !nonempty(t.history)) throw new Error('legacyStage and history are required');
    if (t.pausedReason !== undefined && !nonempty(t.pausedReason)) throw new Error('invalid pausedReason');
    if (t.claim !== undefined && (!t.claim || typeof t.claim !== 'object' || Array.isArray(t.claim) || Object.keys(t.claim).sort().join(',') !== 'baseline,branch,implementer' || !['implementer', 'branch', 'baseline'].every(k => nonempty(t.claim[k])) || !/^[a-z][a-z0-9-]*:[^\s:]+$/.test(t.claim.implementer) || t.claim.branch !== `hb/task/${m.id}` || !git(call.project, ['check-ref-format', `refs/heads/${t.claim.branch}`], { allowFail: true }).ok || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(t.claim.baseline) || STAGE[t.legacyStage] < STAGE.IMPLEMENTING)) throw new Error('invalid claim');
  }
  const visiting = new Set(), visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw new Error(`cyclic dependency: ${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dep of ids.get(id).meta.dependencies) {
      if (!ids.has(dep)) throw new Error(`dangling dependency: ${dep}`);
      visit(dep);
    }
    visiting.delete(id); visited.add(id);
  }
  for (const id of ids.keys()) visit(id);
  const parentVisiting = new Set(), parentVisited = new Set();
  function visitParent(id) {
    if (parentVisiting.has(id)) throw new Error(`cyclic parent: ${id}`);
    if (parentVisited.has(id)) return;
    parentVisiting.add(id);
    const parent = ids.get(id).meta.parent_task_id;
    if (parent !== undefined) {
      if (!ids.has(parent)) throw new Error(`dangling parent: ${parent}`);
      visitParent(parent);
    }
    parentVisiting.delete(id); parentVisited.add(id);
  }
  for (const id of ids.keys()) visitParent(id);
  const actor = makeActor(opts, call.env), time = Date.now();
  const res = write(opts, actor, (model, files) => {
    if (model.tasks.size) throw new Error('the ledger already has tasks; migrate runs once');
    const changes = [];
    const { owner } = roleDefaults(files);
    data.tasks.forEach((t, i) => {
      // As in the Markdown form: an agent imports no agent owner and does not pass over the owner default.
      ownerWrite(actor, t.meta.id, owner, t.meta.owner || owner);
      const meta = { ...t.meta, status: t.legacyStage };
      const sections = { ...t.sections, acceptance: t.sections.acceptance.map(x => ({ ...x, checked: false })), dod: t.sections.dod.map(x => ({ ...x, checked: false })), summary: '' };
      const content = renderTask(meta, sections), version = taskVersion(parseTask(content));
      changes.push([`tasks/${taskFileName(meta.id, meta.title)}`, content]);
      const legacyView = { acceptance: t.sections.acceptance, dod: t.sections.dod, summary: t.sections.summary ?? '' };
      changes.push(newReceipt('migrated', meta.id, { legacyStage: t.legacyStage, history: t.history, legacyView, taskVersion: version, ...(t.claim ? { claim: { ...t.claim, paths: meta.paths } } : {}) }, actor, 'coordinator', new Date(time + i * 2).toISOString()));
      if (t.pausedReason) changes.push(newReceipt('checkpoint', meta.id, { condition: 'PAUSED', reason: t.pausedReason, taskVersion: version }, actor, 'coordinator', new Date(time + i * 2 + 1).toISOString()));
    });
    // The ledger derives each stage from its receipts; a supplied stage the import cannot reproduce would be
    // rewritten in the task file, so refuse the whole manifest rather than lose the state it promises to keep.
    const check = (after) => {
      for (const t of data.tasks) {
        const stage = after.derived(t.meta.id).stage;
        if (stage !== t.legacyStage) throw new Error(`cannot import ${t.meta.id} as ${t.legacyStage}: the ledger derives ${stage} from the supplied evidence`);
      }
    };
    return { message: `Migrate manifest ${opts.manifest}`, check, changes };
  });
  print(opts, { ledger: res.commit, tasks: [...ids.keys()] }, `migrated ${ids.size} task(s)`);
}

// A decision belongs to a role: an actor without it is refused before any receipt is built, so nothing is written, as
// accepting and closing already do. `roles` names every role that may decide, with the holder each has in force.
// Who may make an owner decision, naming the owner in force and, when a handover moved the role off the owner field,
// that handover (DH-1110).
function onlyOwner(model, t) {
  const { holder, via } = effectiveRoles(model, t).owner;
  const moved = holder !== (t.meta.owner ?? '') && via[holder];
  return `only the owner (${holder || 'unset'}) or a delegate it recorded may${moved ? `; the handover ${moved} moved the owner role from ${t.meta.owner} to ${holder}` : ''}`;
}

function decides(model, id, actor, roles, verb) {
  const t = task(model, id);
  const named = withOwner(model, t);
  if (roles.includes('owner') && !named.meta.owner) throw new Error(`${id} has no owner yet: ${NO_OWNER}`);
  if (roles.some((role) => roleFor(model, t, role, actor.id))) return;
  if (roles.length === 1 && roles[0] === 'owner') throw refuse(`${actor.id} may not ${verb} ${id}; ${onlyOwner(model, named)}`);
  if (roles.length === 1 && roles[0] === 'po' && !named.meta.po) throw refuse(`${actor.id} may not ${verb} ${id}; the PO field is empty: ${EMPTY_PO(id)}`);
  const who = roles.map((role) => `${role === 'po' ? 'the PO' : `the ${role}`} (${named.meta[role] || 'unset'})`);
  throw refuse(`${actor.id} may not ${verb} ${id}; only ${who.join(' or ')} or a delegate ${who.length > 1 ? 'either' : 'it'} recorded may`);
}

// A person's decision recorded from the chat (DH-1114): --person, --words and --source come together, or not at all; the
// words and source are kept as given, as evidence. Null when none is given.
// The refusal of a delegation that would count on no task (DH-2200): an agent appointing itself is sent to the handover,
// anyone else to the holder's own delegation or the words form; never to acting as a person.
function grantsNothing(scope, role, actor, delegate, holder) {
  const arg = scope === '*' ? "'*'" : scope, of = scope === '*' ? 'on any task' : `of ${scope}`;
  if (delegate === actor.id) return `the delegation would count on no task: ${actor.id} may not give itself the ${role} role ${of}; a delegation counts only from the person who holds the role. With that person's written authorization, record it with hb task handover ${arg} --authorization <file> --as ${actor.id}; nothing recorded`;
  const person = /^human:\S+$/.test(holder) ? holder : 'human:<holder>';
  return `the delegation would count on no task: ${actor.id} does not hold the ${role} role ${of} as a person${/^human:/.test(holder) ? ` (${holder} holds it)` : ''}; only the person who holds it delegates it. A coordinator records that person's words with hb task delegate ${arg} --role ${role} --delegate ${delegate} --person ${person} --words "<their exact words>" --source "<where and when>" --as <the coordinator>${role === 'coordinator' ? '; or record an owner-backed appointment with hb task appoint-coordinator' : ''}; nothing recorded`;
}

function chatWords(opts) {
  const given = ['person', 'words', 'source'].filter((k) => opts[k] !== undefined);
  if (!given.length) return null;
  if (given.length < 3 || given.some((k) => typeof opts[k] !== 'string' || !opts[k].trim())) throw refuse('a person\'s decision from the chat needs --person human:<name>, --words "<their exact words>" and --source "<where and when they said them>" together, none blank; nothing recorded');
  if (!/^human:\S+$/.test(opts.person)) throw refuse(`--person ${opts.person} is not a person: name them as human:<name>; nothing recorded`);
  return { person: opts.person, words: opts.words, source: opts.source };
}

// The two limits on a recorded person's decision, checked before anything is written: (a) the recording agent holds the
// coordinator role on the task; (b) the person holds `role`, the one the decision needs (a resume checks (b) itself).
function chatLimits(model, id, actor, said, role, verb) {
  if (!said) return;
  if (id === '*') throw refuse('a person\'s decision from the chat is recorded for one task, never for the whole ledger (*); nothing recorded');
  const t = task(model, id);
  if (actor.kind !== 'agent' || !coordinatorFor(model, t, actor.id)) throw refuse(`limit (a): ${actor.id} may not record ${said.person}'s words for ${id}; only an agent holding the coordinator role on ${id} (its coordinator field, a handover, a delegation or an appointment) may; nothing recorded`);
  if (role && !roleFor(model, t, role, said.person)) {
    const holder = role === 'owner' ? ownerHolder(model, t) : t.meta.po;
    throw refuse(`limit (b): ${said.person} may not ${verb} ${id}; the decision needs the ${role === 'po' ? 'PO' : role} (${holder || 'unset'}) or a delegate it recorded; nothing recorded`);
  }
}

// The derived task, for a close or a reopen: refused for a parent and for anyone but the task's PO or a delegate.
function poDecides(model, id, actor, verb) {
  const t = task(model, id);
  const kids = model.children.get(id);
  if (kids) throw refuse(`${id} is a parent task; ${verb} its children instead: ${kids.join(', ')}`);
  if (!roleFor(model, t, 'po', actor.id)) {
    throw refuse(t.meta.po
      ? `${actor.id} may not ${verb} ${id}; only the PO (${t.meta.po}) or a delegate it recorded may`
      : `${actor.id} may not ${verb} ${id}; the PO field is empty: ${EMPTY_PO(id)}`);
  }
  return model.derived(id);
}

function control(opts, type, fields, receiptTask, check) {
  const id = receiptTask ?? opts._[0];
  const actor = makeActor(opts, call.env);
  write(opts, actor, (model) => { if (id !== '*') task(model, id); return { message: `${type} ${id}`, changes: [newReceipt(type, id, typeof fields === 'function' ? fields(model, id, actor) : fields, actor, opts.role ?? 'coordinator')], ...(check && { check: (after) => check(after, id, actor) }) }; });
  print(opts, { id, type }, `recorded ${type} for ${id}`);
}

const SETTINGS = ['parallel.max', 'parallel.exclusive', 'parallel.additive', 'integration', 'legacyIntegration', 'fastLane', 'goalFit', 'maxRunChars', 'pumpConfirm', 'admission', 'legacyRetiredHead'];

// One stderr note per other task a successful claim shares exact files with.
function sharedNotes(id, shared) {
  const by = new Map();
  for (const s of shared) by.set(s.with, [...(by.get(s.with) ?? []), s.path]);
  for (const [other, files] of by) out('stderr', `note: ${id} shares ${files.join(', ')} with ${other}; integration lands them one at a time and merges the files\n`);
}

// One stderr note when a claim restarted an existing task branch, or found it already at the integration head.
function restartNote(branch, restart) {
  if (!restart) return;
  const s = (x) => x.slice(0, 12);
  out('stderr', restart.from === restart.to
    ? `note: ${branch} is already at the head of ${restart.base}, ${s(restart.to)}; this claim's baseline is ${s(restart.to)}\n`
    : `note: ${branch} had no commits of its own; moved it from ${s(restart.from)} to the head of ${restart.base}, ${s(restart.to)}; this claim's baseline is ${s(restart.to)}\n`);
}

// next --parallel <n>: a read that proposes up to n tasks that can run at once. It writes nothing and needs no actor.
function proposeParallel(opts) {
  if (!/^[1-9]\d*$/.test(opts.parallel)) throw new Error(`--parallel needs a positive whole number, not "${opts.parallel}"`);
  const n = Number(opts.parallel);
  const model = load(opts);
  const settings = parallelSettings(model.hb);
  const actor = opts.as || call.env.HB_ACTOR ? makeActor(opts, call.env) : null;
  // The runs in progress are read here from hb's own run records, kept in the main checkout's state folder (a linked
  // worktree has none); never from the environment, which can be stale or forged.
  const common = commonDir(call.project);
  const running = runningTasks(common && path.basename(common) === '.git' ? path.dirname(common) : call.project);
  const { max, inFlight, noRun, free, reason, tasks, skipped, heldBack } = proposeSet(model, actor, n, { ...settings, running });
  for (const c of noRun ?? []) out('stderr', `note: ${c.id} claimed by ${c.actor}, no run, quiet for ${c.quietMinutes} min${c.holds ? '' : ' (over 6 hours, so it holds no build place; its claim and paths stay)'}: heartbeat, resume or release it\n`);
  if (n > free) out('stderr', `note: --parallel ${n} exceeds the ${free} free slots (parallel.max ${max}; in flight: ${inFlight.join(', ') || 'none'})\n`);
  // The line says why the task is proposed: what it unblocks, its written priority and the size of its run text.
  const mismatches = tasks.flatMap((p) => branchMismatches(model, model.tasks.get(p.id)));
  const lines = tasks.map((p) => `${p.id} ${p.title} (unblocks ${p.unblocks}, ${p.priority ?? 'no priority'}, ${(p.chars / 1000).toFixed(1)}k)${p.shared.length ? ` (shares ${p.shared.map((s) => `${s.path} with ${s.with}`).join(', ')})` : ''}`);
  // Nothing proposed: the reason, then why each task was passed over; a task that only missed the cap reads "has no free slot".
  // Then each path entry that held a task back and that READY tasks share (DH-1405).
  const held = (heldBack ?? []).map(shareLine);
  const text = tasks.length ? [...lines, ...mismatches.map(mismatchText), ...held, 'claim each task under its own --as name: hb task claim <id> --as <host>:<name>'].join('\n')
    : [reason, ...skipped.map((s) => (s.reason === 'no free slot' ? `${s.id} has no free slot` : s.reason)), ...held].join('\n');
  print(opts, { ledger: model.commit, max, inFlight, ...(noRun && { noRun }), free, reason, tasks, skipped, ...(mismatches.length && { mismatches }), ...(heldBack && { heldBack }) }, text);
}

function claimPlan(model, id, actor, settings) {
  const t = task(model, id);
  const d = model.derived(id);
  let shared;
  try { shared = claimChecks(model, t, actor, pathHolders(model), settings.exclusive); } catch (e) { if (e.refusal) throw refuse(withId(id, e.message)); throw e; }
  const current = d.claim;
  const paths = t.meta.paths ?? [];
  const branch = `hb/task/${id}`;
  const remoteBranch = model.refs.get(workflowRef(model, branch)) ?? null;
  const list = model.receipts.get(id) ?? [];
  const priorClaims = list.filter((r) => r.type === 'claim');
  let baseline, extraRefs = [], leases = [], restart;
  // A task naming the retired branch is claimed on the project's integration branch (DH-1301).
  const base = liveBranch(model.hb, t.meta.integration) || 'main';
  if (!current) assertTaskTarget(id, 'integration', base,
    `Have the PO or recorded delegate run hb task scope-change ${id} --reason "<reason>" --regrill --as <po-or-delegate>, then edit integration and any malformed baseline and run hb task save ${id} --as <po-or-delegate>. Re-groom the task and obtain READY approval again before claiming.`);
  if (current) baseline = current.baseline;
  else if (remoteBranch) {
    // A released claim can leave the task branch on an older integration head. Read both heads, then move the
    // branch only when it has no commit of its own. A missing origin/<base> fails here, as it does on a first
    // claim, rather than reusing the old baseline.
    const specs = [`+refs/heads/${branch}:${routeRef(branch)}`, `+refs/heads/${base}:${routeRef(base)}`];
    const fetched = lockRetry(() => remoteGit(['fetch', '-q'], specs));
    if (!fetched.ok) throw new Error(fetchFailure(`${branch} and ${base}`, fetched.err, call.route));
    staleRefs(call.project);
    const taskSha = git(call.project, ['rev-parse', routeRef(branch)]).out;
    const baseSha = git(call.project, ['rev-parse', routeRef(base)]).out;
    // Contained means the branch has no commit the integration branch lacks: it can fast-forward to that head.
    const anc = taskSha === baseSha ? { status: 0 } : git(call.project, ['merge-base', '--is-ancestor', taskSha, baseSha], { allowFail: true });
    if (anc.status !== 0 && anc.status !== 1) throw new Error(`cannot compare ${taskSha.slice(0, 12)} with ${routeName()}/${base}: ${anc.err || `git exited ${anc.status}`}`);
    if (anc.status === 0) {
      baseline = baseSha;
      restart = { from: taskSha, to: baseSha, base };
      if (taskSha !== baseSha) {
        extraRefs = [`${baseSha}:refs/heads/${branch}`];   // fast-forward; no "+", which would drop the lease
        leases = [`refs/heads/${branch}:${taskSha}`];      // lease on the head just read
      }
    } else {
      if (!priorClaims.length) throw refuse(`${branch} exists on ${routeName()} but ${id} has no claim history; the coordinator resolves it`);
      baseline = priorClaims[0].baseline;
    }
  } else {
    const specs = [`+refs/heads/${base}:${routeRef(base)}`];
    const fetched = lockRetry(() => remoteGit(['fetch', '-q'], specs));
    if (!fetched.ok) throw new Error(call.route.key || isLockRace(fetched.err) ? fetchFailure(base, fetched.err, call.route) : `git fetch -q origin ${specs.join(' ')}: ${fetched.err}`);
    staleRefs(call.project);
    baseline = git(call.project, ['rev-parse', routeRef(base)]).out;
    extraRefs = [`${baseline}:refs/heads/${branch}`];
    leases = [`refs/heads/${branch}:`];
  }
  return { message: `${actor.id} claims ${id}`, changes: [newReceipt('claim', id, { taskVersion: t.version, branch, baseline, paths }, actor, 'implementer')], extraRefs, leases, shared, restart, note: retiredNote(model, t) };
}

// Script hashes from the activation histories on origin/<base> and in this checkout.
function knownScripts(integration) {
  const base = call.route.key ? routeRef(integration) : git(call.project, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true }).out || 'origin/main';
  const histories = [];
  const remote = showState((spec) => git(call.project, ['show', spec], { allowFail: true }), base, 'active.json');
  if (remote.ok) histories.push(JSON.parse(remote.out).history ?? []);
  try { histories.push(JSON.parse(fs.readFileSync(statePath(call.project, 'active.json'), 'utf8')).history ?? []); } catch {}
  const entries = histories.flat();
  const scripts = new Set(entries.map((h) => h.scriptHash).filter(Boolean));
  const newest = entries.map((h) => h.release).filter(Boolean).sort(compareReleases).pop() ?? null;
  return { scripts, newest };
}

const releaseVersion = (id) => (id?.match(/(\d+)\.(\d+)\.(\d+)$/) ?? []).slice(1).map(Number);
const compareReleases = (a, b) => { const [x, y] = [releaseVersion(a), releaseVersion(b)]; return (x[0] - y[0]) || (x[1] - y[1]) || (x[2] - y[2]) || 0; };
const newerRelease = (release, newest) => !!release && !!newest && releaseVersion(release).length === 3 && compareReleases(release, newest) > 0;

function rewrites() {
  const file = ledgerPath(call.project, 'ledger-rewrites', call.route);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

const HELP = `usage: task.mjs <command> [args]
  docs refresh [--commit ref]          refresh the browser documents
  init [--prefix DH] [--initial-prefix DH] [--adopt]
                                       create or adopt the ledger and the backlog/ checkout; --prefix sets it while the ledger holds no task, --initial-prefix only when creating
  new --batch FILE --as ACTOR --json    create tasks in one ledger write from a JSON array of {title, description?, priority?} (priority: high, medium or low)
  new <title> [--source-task ID] [--priority high|medium|low] [--po A] [--owner A] [--coordinator A] [--implementer A] | save <id>
                                       add a task, its roles set by flags or project defaults; commit your edit of backlog/tasks/<file>;
                                       Open Questions and Implementation Notes are edited and saved without a new task version
  split <parent> --run RUN --as <po-or-coordinator>
                                       create the child tasks of a settled groom run's last-round split drafts in one write
  role-default <role> <value> | <role> --clear  set or clear a default as a human
  lesson <text> [--task ID] [--source-task ID] add a dated line to a task's Implementation Notes (version and stage stay),
                                       or, without --task, create an IDEA labelled improvement, with the project's role defaults
  lesson <text> --task ID --answers <finding ref> --as <po>
                                       the PO's (or a delegate's) answer to an open task finding: a "PO answer to <ref>:" line
                                       and an answer receipt that settles the finding; the builder reads it as binding guidance
  answer <id> --question <n> --decision <text> [--person human:<name> --words W --source S] --as <po, owner or coordinator>
                                       tick the n-th Open Questions line with its decision (version, grill and READY stay)
  goal-fit <id> yes|partly|no "<reason>"  the coordinator's dated goal-fit line in the task's Implementation Notes
                                       (version and stage stay); ready warns about a task without one
  fixes <repair id> <repaired id> "<what was found>"
                                       the coordinator's link from a repair task to the accepted work it fixes: a dated
                                       "Repair of <id> (found at|after acceptance)" line (version and stage stay) that hb metrics counts
  improvement --title T --body FILE --cause C [--run IDS] [--source-task ID] [--judge]
                                       file an improvement IDEA unless one with that cause or title is open
  intake --events FILE [--json]         file outside events (a JSON array of at most 100 {source, title, body}) as IDEA tasks
                                       labelled intake, the text quoted as data, once per https source link, at most 5 per call
  list | show <id> | status <id>       read; add --json for deterministic output, --now <iso>, --ref <ref>;
                                       show --related adds the tasks it names, depends on or shares open paths with
  brief [--json] [--short] [--no-fetch] [--now ISO]
                                       read only: current state and the next step of every task
  start [--as ACTOR] [--json] [--no-fetch]
                                       read only: one screen that starts work: the goal, your roles, your next command
  next-step <id>... [--as ACTOR] [--json]  read only: each task's next step for the actor, as every write prints it
  help [<command>]                     this text, or one command's lines and an example
  role-default <role> human:<name> --channel "<their words>" --as human:<name>
                                       a person's name goes into a role default only with that person's words
  path-ownership <id> <path...> [--json]  current advisory path ownership; a file, a folder such as src/ or ./src, or '.' for the root; no reservation or authority
  paths <id> <path...> [--json]        replace only the paths of a groomed, READY or claimed task (coordinator or PO);
                                       one path-change receipt lets its grills, rechecks, READY approvals and claim keep counting
  evidence <id> --file <path> [--file <path>...] | evidence <id> [--json] | evidence <id> --show <sha256>
                                       keep UTF-8 text files with the task (coordinator, PO, owner or a delegate; 256 KiB a file,
                                       1 MiB a call; no credential, absolute path or e-mail address) and print each reference
                                       evidence/<id>/<sha256> for a decision's --channel; list them, or print one file's bytes
  groom [<id>] | who | history [--actor A] [--task T] | verify
  sizes [--json]                       read only: estimated and delivered size of each DONE task, from the last fetched ledger
                                       --counts <file> keeps the delivered counts of each verified range in <file> and diffs
                                       only the ranges not kept there; it writes that file and nothing else
  report [--json] [--since <iso>] [--now <iso>]
                                       read only: what needs you, what finished, active claims and what is ready, for hb report
  reads [--json] [--no-fetch] -- <read> [-- <read>]...
                                       read only: several reads (list, who, verify, brief, start, goals show, optimise list,
                                       history, show, status, report) in one process on one ledger model; prints {"results":
                                       [{args, status, stdout, stderr}]}, each read answering as it would alone at
                                       the ledger commit its first read resolved, except report, which reads the current
                                       tip; --no-fetch adds it to each
  record <id> <type> --file f.json     grill, recheck, adjudication, review, verify, run, draft, ...
  record --example <type>              print a --file payload for one of the eleven record types; no ledger or actor needed
                                       (--out <file> writes it; a type with its own command is refused)
  record-batch --file batch.json       several receipts in one commit, idempotent per run and node; expect: {task: {version, batchBaseline, reviewedHead}} refuses the batch if those moved
  findings <id> [--subject task|code]  open material findings an adjudication weighs (read only)
  integration-check <id> --base SHA --head SHA [--json]
                                       would a verify of base..head pass the ACCEPTANCE range rules (read only)
  jev-check <id> --for adjudication|acceptance [--image FILE ...] [--json]
                                       ask Jev for a second opinion; writes nothing (read only)
  adjudicate <id> --run R --subject S --proposal F --digest D --artifacts DIR
                                       record a confirmed hornbook-adjudicate proposal (coordinator)
  recheck-target <id> --subject task|code [--head SHA] [--covered RECEIPT] [--expect-version V]
                                       the selected findings and coverage a hornbook-recheck run captures (read only);
                                       a code target adds its merges and the latest proof of a full read (--covered revalidates one)
  confirm-recheck <id> --run R --subject task|code --target V|SHA --proposal F --digest D --artifacts DIR
                                       record a confirmed hornbook-recheck proposal (coordinator)
  ready <id> --channel "<PO words>" [--decline]
  ready <id> ... --expect-version V    refuses, writing nothing, if the task is no longer at version V
  ready <id> ... --unless-held         refuses an approval, writing nothing, if the task is under a start hold
  ready|accept|reject|resume <id> ... --person human:<name> --words "<their words>" --source "<where and when>"
                                       the task's coordinator records a person's decision from the chat; it counts as that
                                       person's when the recorder holds the coordinator role on the task (limit a) and the
                                       person holds the role the decision needs (limit b); --channel may then be omitted
  delegate <task|*> --role R --delegate <actor> --person human:<name> --words "<their words>" --source "<where and when>"
                                       the coordinator records a person's delegation from the chat: limits (a) and (b) as
                                       above, the person holding the role; for * the words or source name the delegate
  close <id>... --kind declined|duplicate|obsolete|not-a-fit --reason "<one sentence>" [--of <id>]
                                       the PO closes tasks for good, in one write: stage CLOSED, out of list, next and
                                       the brief's open counts; --of names the task a duplicate repeats
  reopen <id>... --channel "<PO words>"  the PO reopens closed tasks, each back at the stage it had
  direct <id> --range <base>..<head> --implementer <actor> | direct --from <file> --checks <file> --channel "<words>"
                                       the PO, owner or a delegate records tasks delivered outside the workflows, each with
                                       its range, implementers, a ledger review of that range and passed checks, in one write, marked
                                       direct; each goes to ACCEPTANCE for the owner. Run it as hb task direct
  landed <id>... --on <branch> --commit <sha> [--pr <url>] --channel "<words>" [--same-tree]
                                       the coordinator, PO or a delegate records that tasks at DONE later landed on another branch by
                                       this full commit id on origin's branch (after a squash or rebase merge, the merge commit):
                                       one landing receipt each, in one write; stage, version and acceptance stay; a repeat writes nothing
                                       on a private workflow route the commit must also contain the accepted integration commit, or with
                                       --same-tree have the tree of it or of a later private integration commit that contains it (a release
                                       commit); the receipt names its test and the private commit compared and goes to the private ledger
  list [--closed | --all]              closed tasks are left out; --closed lists only them, --all every task
  claim <id> | next | heartbeat <id> | release <id> --reason R
  refresh <id> [--drift] [--no-push]   merge the workflow remote's integration target into a stale task branch after a release;
                                       only the claimant, coordinator or PO pushes it, without force; --no-push keeps the merge;
                                       --drift also merges newer target commits into a branch already on the active release
  next --parallel <n>                  propose up to n tasks to run at once (read only, needs no actor)
  groom-hold <id> --reason "<why>" [--clear]
                                       the coordinator or PO holds a REFINING task from automatic grooming (hb pump, hb deliver,
                                       the brief's refine plan) until --clear; it blocks no record written by hand
  redact --strings <file> [--yes]     the default coordinator or PO replaces line n of the file with <private-n> in every
                                       commit of the ledger; a preview by count without --yes, a forced push with a lease
                                       with it; every other clone must then be cloned again (docs/guide/redact.md)
  start-hold <id> --reason "<why>" [--until <task>] [--clear]
                                       the coordinator or PO holds a REFINING or READY task from the pump's READY approval
                                       and the automatic claim (hb pump, hb task next, the brief's claim plan) until
                                       --clear or until the --until task is DONE or CLOSED; it blocks no record written by hand
  fast-lane <id> --attest observable | --attest signs | --full
                                       coordinator or PO selects after inspecting criteria (observable), selects an eligible
                                       proposal under auto (signs), or returns to the full route
  fast-lane-diff <id> [--attest eligible --digest SHA256 [--reason "<why>"]]
                                       inspect the reviewed diff, then attest its eligible contents and exact digest; a
                                       support-cap overage needs --reason, a source-cap overage cannot be attested
  set parallel.max|integration|fastLane|maxRunChars <value> [--channel "<why>"]
                                       backlog-wide settings in the ledger's hb.json; a person, the owner (an agent owner
                                       default) or a ledger-wide owner delegate changes every setting; an agent passes --channel
                                       and the commit names its role or delegation; any other agent is refused
  set legacyIntegration <branch>       fence the branch's own task from new claims (same authority as above)
  set legacyRetiredHead <head> --min-release <release>  record the drained legacy branch's full frozen head, once
  set goalFit warn|required            whether ready warns about or refuses a task without a goal-fit line (as above)
  set parallel.additive '["CHANGELOG.md","locales/"]'
                                       files and folders many tasks add lines to: claims that overlap only there never block;
                                       also the coordinator default, the product owner default and a ledger-wide PO delegate
  set parallel.exclusive '["package.json"]'
                                       files that block any overlap; the list REPLACES the defaults (package.json,
                                       package-lock.json, and the settings and pin files under either name) and the command prints the list and the defaults it drops;
                                       who may: as parallel.additive
  set pumpConfirm true|false           on when unset: hb pump run by a task's PO or a PO delegate confirms an adjudication that
                                       rejects every finding and records READY; opt out with hb task set pumpConfirm false;
                                       who may: as the set line above, or a ledger-wide PO delegate; hb brief shows whether
                                       the value is defaulted or stored
  set admission declared|auto          auto (the default when unset): hb deliver admits launches below parallel.max, checking again
                                       for integration after VERIFY; declared: every new launch needs a typed --admission; opt out
                                       with hb task set admission declared; who may: as parallel.max
  role-default <role>=<value> --channel  the owner agent (or a ledger-wide owner delegate) changes and clears po, coordinator and implementer
  role-default <role>=<host>:<name>... --person human:<name> --words "<their words>" --source "<where and when>"
                                       the coordinator default records the project's human owner's chat words to move po,
                                       owner, coordinator and implementer to agents, in one call (limits a and b)
  accept <id> --channel C [--expect-version V --expect-verify FILE|SHA [--expect-integrated SHA]]
    --expect-verify takes the current receipt path or its full integrated commit; use the path if the commit is ambiguous.
                                       accept; the bound form refuses if the task, verify or integrated result moved
  reject <id> --to STAGE --reason R --channel C
  backfill-acceptance --as <actor>     set every task's ticks and Final Summary record from its owner decision, in one commit
  interpret <id> --run R --question Q (--criterion N --answer A --widen-scope no | --done D) --as <po>
  pause <id> --reason R
    a pause is lifted only by a person; on a task whose po and owner are agents, its coordinator records the human owner's chat words with hb task resume <id> --person human:<name> --words "..." --source "..."
  resume <id> --channel C | scope-change <id> --reason R [--regrill]
  handover <task...|*> --authorization FILE --as <appointed-agent>  record explicit human words/source for existing tasks atomically
  appoint-coordinator <task|*> --delegate <actor> --channel <appointment>  record a human owner's appointment
  delegate <task|*> --role po|owner|coordinator --delegate <actor> --channel C | override <id> --dependency D --reason R
  migrate <file.md> --stage ID=STATUS ... [--claim ID=actor,branch,baseline] --po A --coordinator A [--owner A] [--integration B]
  migrate --manifest <file.json>
Every write needs --as <host:name> (or HB_ACTOR); optional --session, --model.
  optimise add | confirm <id> | archive <id> | list
                                       the optimisation log; list shows the entries highest weight first
  decision record --title T --context FILE --decision FILE [--consequences FILE] [--status proposed|accepted|rejected] [--task ID]
    [--supersedes decision-N | --partly-supersedes decision-N --replaces "<clause>"] --as <actor>
                                       record a decision in decisions/ on the ledger; a supersession marks the earlier one
  decision list [--json] | show <id> [--json]
                                       list the decisions, or print one; neither writes
  goals show [--json]                  the goal questions of docs/goals.md (## Goal questions) with their latest answers, the
                                       current cycle and the last review; reads only
  goals review --answer <id>=<yes|partly|no>:<evidence> ... [--add-to <id>=<task>] ... --as <actor>
                                       record one answer per question in goal-reviews.jsonl, then file each partly or no answer:
                                       a lesson on the --add-to task, else one improvement idea per question; exits 1 if one is not filed
  --dry-run   on any write: print the files, receipts, refs and stage changes it would make; write nothing`;

// One example for each backlog command a session uses most; help <command> prints it under the command's lines.
const EXAMPLES = {
  start: 'hb task start --as claude:coordinator',
  'next-step': 'hb task next-step APP-3 --as codex:worker-1',
  redact: 'hb task redact --strings private-strings.txt --as claude:coordinator',
  'role-default': 'hb task role-default po human:pat --channel "chat 2026-11-11: I am the product owner" --as human:pat',
  who: 'hb task who',
  set: 'hb task set admission auto --channel "chat 2026-11-17: one delivery call builds and integrates" --as human:pat',
  new: 'hb task new "Rate-limit the export endpoint" --as claude:coordinator',
  save: 'hb task save APP-3 --as claude:coordinator',
  'goal-fit': 'hb task goal-fit APP-3 yes "G1: it removes a wait every build has" --as claude:coordinator',
  fixes: 'hb task fixes APP-9 APP-3 "the export button overlaps the menu on a phone" --as claude:coordinator',
  list: 'hb task list --json',
  show: 'hb task show APP-3',
  status: 'hb task status APP-3',
  brief: 'hb task brief --short',
  ready: 'hb task ready APP-3 --channel "chat 2026-11-11: approved as written" --as human:pat',
  claim: 'hb task claim APP-3 --as codex:worker-1',
  next: 'hb task next --parallel 3',
  release: 'hb task release APP-3 --reason "blocked on APP-2" --as codex:worker-1',
  record: 'hb task record APP-3 review --file review.json --as claude:reviewer-1 (hb task record --example review prints the file)',
  accept: 'hb task accept APP-3 --expect-version <version> --expect-verify <receipt> --channel "chat: accepted" --as human:pat (hb task next-step APP-3 prints the real values)',
  reject: 'hb task reject APP-3 --to IMPLEMENTING --reason "the export still times out" --channel "chat: rejected" --as human:pat',
  close: 'hb task close APP-7 --kind duplicate --of APP-3 --reason "Same change as APP-3." --as human:pat',
  reopen: 'hb task reopen APP-7 --channel "chat: we want it after all" --as human:pat',
  landed: 'hb task landed APP-3 APP-4 --on main --commit <40-character commit id> --pr https://github.com/acme/app/pull/12 --channel "chat 2026-11-17: both merged by pull request" --as claude:coordinator',
  intake: 'hb task intake --events events.json --as claude:coordinator --json',
  lesson: 'hb task lesson "the groom run timed out on a 30k task" --task APP-3 --as claude:coordinator',
  'path-ownership': 'hb task path-ownership APP-3 src/export.mjs --json',
  evidence: 'hb task evidence APP-3 --file rerun.log --as claude:coordinator (then cite evidence/APP-3/<sha256> in --channel)',
};

// The usage lines of one command (its line and the indented lines under it) with its example; null when HELP has none.
function helpOf(sub) {
  if (!/^[a-z][a-z-]*$/.test(sub ?? '')) return null;
  const lines = HELP.split('\n');
  const own = new RegExp(`(?:^ {2}|\\| )${sub}(?: |$)`);
  const picked = lines.flatMap((line, i) => {
    if (!/^ {2}\S/.test(line) || !own.test(line)) return [];
    const more = [];
    for (let j = i + 1; j < lines.length && /^ {3,}\S/.test(lines[j]); j++) more.push(lines[j]);
    return [line, ...more];
  });
  if (!picked.length) return null;
  return ['usage: hb task <command>', ...picked, ...(EXAMPLES[sub] ? [`example: ${EXAMPLES[sub]}`] : []), 'Every write needs --as <host:name> (or HB_ACTOR).'].join('\n');
}

// --- calls ---

// Starts a call: options give the project, the environment, the working directory and optional writers.
// live: the tasks of the project's runs that have not ended, which hb passes in-process for direct; never read from the environment.
function begin({ project, env = process.env, cwd = process.cwd(), stdout, stderr, live, keepModel } = {}) {
  call = { project, env, cwd, stdout: [], stderr: [], writers: { stdout, stderr }, status: 0, store: null, cmd: null, live, keepModel };
  setGitEnv(env);
  setRefNotice((line) => out('stderr', `${line}\n`));
  clearRefs();
  openRemoteMemo();
}

// Parses the arguments and returns the command to run, or null when the help already answered the call.
function prepare(args, sync) {
  if (!call.project) throw new Error('the project is missing: pass options.project');
  const opts = parseTaskArgs(args);
  // Help is a flag, so it prints the usage in place of a command; an option value equal to --help stays a value.
  if (opts.help) { out('stdout', `${helpOf(opts._[0]) ?? HELP}\n`); return null; }
  for (const k of ['file', 'out', 'proposal', 'artifacts', 'counts', 'strings']) if (typeof opts[k] === 'string') opts[k] = path.resolve(call.cwd, opts[k]);
  const cmd = call.cmd = opts._.shift();
  call.sub = opts._[0];
  // help is asked for, not a mistake: it exits 0; help <command> prints that command alone.
  if (cmd === 'help') {
    const one = opts._[0] === undefined ? HELP : helpOf(opts._[0]);
    if (!one) { out('stderr', `task: no backlog command ${opts._[0]}; every command follows\n`); call.status = 1; }
    out('stdout', `${one ?? HELP}\n`);
    return null;
  }
  if (!cmd || !commands[cmd]) { out('stdout', `${HELP}\n`); call.status = cmd ? 1 : 0; return null; }
  if (sync && cmd === 'groom') throw new Error('groom loads project rule modules, so it runs only through run(), not runSync()');
  // A project holding both names of its settings or pin file is refused before any command runs.
  assertStoreSeparate(call.project, call.env.HB_HOME ?? os.homedir());
  const config = workflowConfig(call.project, git);
  call.manifestError = config.manifestError;
  call.routeMismatch = !!config.routeMismatch;
  // A pinned origin snapshot may be read with GIT_DIR from a folder without .git, as hb clean did before DH-1906.
  const pinnedSnapshot = config.alias === 'origin' && cmd === 'list' && opts.ref && !commonDir(call.project);
  if (!pinnedSnapshot) guardWorkflowGitContext(call.env);
  if (config.alias !== 'origin') {
    if (call.project !== config.checkout) assertStoreSeparate(config.checkout, call.env.HB_HOME ?? os.homedir());
    setGitEnv({ ...call.env, ...quietRouteTrace });
  }
  guardWorkflowRemote(config.alias, `task ${cmd}`, cmd !== 'direct');
  call.route = resolveWorkflowRoute(call.project, config, git);
  if (config.alias !== 'origin') call.project = config.checkout;
  manifestName(call.project); lockName(call.project); stateName(call.project);
  fetchWindow(call.env);
  return () => commands[cmd](opts);
}

const plain = (message) => Object.assign(new Error(message), { plain: true });

function fail(e) {
  // A dry run ends its command after printing the report; that is success.
  if (e.dryRun) return;
  // A plain message is printed as it is: next's answer starts with its own words.
  out('stderr', e.plain ? `${e.message}\n` : `task: ${e.message}\n`);
  // A refused claim or next points the actor at the state a session reads first; other refusals stay as they were.
  if (e.refusal && ((call.cmd === 'claim' && /(?: is not READY:| is claimed by | paths overlap )/.test(e.message)) || (call.cmd === 'next' && e.message.startsWith('no task is available')))) out('stderr', 'task: hb brief shows the current claims, runs and next steps\n');
  call.status = e.contention ? 75 : 1;
}

function end() {
  const { stdout, stderr, status, store } = call;
  call = null;
  closeRemoteMemo();
  setGitEnv();
  setRefNotice();
  clearRefs();
  store?.flush();
  return { stdout: stdout.join(''), stderr: stderr.join(''), status };
}

const BUSY = { stdout: '', stderr: 'task: another call is in progress\n', status: 1 };

// reads: the read commands after each `--`, run one after another in this process. Each is its own call, so it prints what
// it prints alone at the batch's ledger commit (DH-2292); the batch keeps one ledger model for that commit (DH-1369). A read
// that fails does not stop the others.
const BATCH_READS = new Set(['list', 'who', 'verify', 'brief', 'start', 'goals show', 'optimise list', 'history', 'show', 'status', 'report']);
function reads(args, options = {}) {
  const groups = [[]];
  for (const a of args) if (a === '--') groups.push([]); else groups.at(-1).push(a);
  const [own, ...batch] = groups;
  let res;
  try {
    const opts = parseTaskArgs(own);
    if (opts.help) res = { stdout: `${helpOf('reads')}\n`, stderr: '', status: 0 };
    else {
      if (opts._.length || !batch.length) throw new Error('usage: reads [--json] [--no-fetch] -- <read> [-- <read>]...');
      for (const r of batch) {
        const [cmd, sub] = parseTaskArgs(r)._;
        if (!BATCH_READS.has(cmd) && !BATCH_READS.has(`${cmd} ${sub}`)) throw new Error(`reads runs only ${[...BATCH_READS].join(', ')}; refused: ${r.join(' ') || '(empty)'}`);
      }
      const { project, env, cwd, live } = options;
      kept = null; // a batch starts from the ledger and repository as they are now
      batchCommit = null;
      const results = batch.map((r) => ({ args: r, ...runSync(opts.noFetch && !r.includes('--no-fetch') ? [...r, '--no-fetch'] : r, { project, env, cwd, live, keepModel: 'reads' }) }));
      res = { stdout: `${JSON.stringify({ results }, null, 2)}\n`, stderr: '', status: 0 };
    }
  } catch (e) { res = { stdout: '', stderr: `task: ${e.message}\n`, status: 1 }; }
  if (res.stdout) options.stdout?.(res.stdout);
  if (res.stderr) options.stderr?.(res.stderr);
  return res;
}

// Runs one command in this process and returns { stdout, stderr, status }; every command except groom.
export function runSync(args, options) {
  if (call) return { ...BUSY };
  if (args[0] === 'reads') return reads(args.slice(1), options);
  begin(options);
  let res;
  // end() runs even when a writer throws, so the call's state never outlives it.
  try { try { prepare(args, true)?.(); } catch (e) { fail(e); } } finally { res = end(); }
  return res;
}

// The same for every command, groom included. Calls do not overlap: one made while another runs is refused.
export async function run(args, options) {
  if (call) return { ...BUSY };
  if (args[0] === 'reads') return reads(args.slice(1), options);
  begin(options);
  let res;
  try { try { await prepare(args, false)?.(); } catch (e) { fail(e); } } finally { res = end(); }
  return res;
}

const main = () => { try { return pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url; } catch { return false; } };
if (main()) {
  // A reader that closes early (hb task list | head) ends the script quietly, not with a stack trace.
  process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); throw e; });
  const res = await run(process.argv.slice(2), {
    project: process.env.HB_PROJECT ?? path.resolve(HERE, '../..'), env: process.env, cwd: process.cwd(),
    stdout: (s) => process.stdout.write(s), stderr: (s) => process.stderr.write(s),
  });
  process.exitCode = res.status;
}
