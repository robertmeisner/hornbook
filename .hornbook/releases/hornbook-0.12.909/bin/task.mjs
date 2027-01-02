#!/usr/bin/env node
// hb task: backlog management on the hb/backlog ledger branch. Zero dependencies; shipped inside the pinned release.
// Run it as a program, or call runSync() or run() to run one command in the calling process.
import { fastLaneProposal, fastLaneSettings } from './lib/fast-lane.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { maskValue, privateEmails } from './lib/private-email.mjs';
import { scrub } from './lib/jev.mjs';
import { appendNote, SECTIONS, parseTask, renderTask, setField, sha256, shellArg, sizeWord, stamp, stringifyYaml, taskFileName, taskSize, BUILD_MODEL } from './lib/format.mjs';
import { BRANCH, RECOVERY, assertCheckoutFree, assertCheckoutRoute, casWrite, checkoutHead, clearRefs, dirtyFiles, fetchFailure, fetchLedger, git, ledgerPath, pointReader, readLedger, redactionOf, refs, setGitEnv, setRefNotice, staleRefs, syncCheckout, tip } from './lib/ledger.mjs';
import { commonDir, isId, lastFetch, openCache, readAnswers } from './lib/cache.mjs';
import { byOrdinal, expectedChildren, groomFailed, journalRuns, leaseOf, parallelSettings, pausedRuns, proposeSet, refinementLeft, refuse, runningGrooms, runningTasks } from './lib/groom.mjs';
import { admissionSetting, asker, buildModel, confirmationDue, countedReceipts, delegated, dependencyWaits, effectiveRoles, handoverResumeOwner, holdsRole, keepQuotesSetting, projectOwner, roleHolder, deriveTask, ended, failedMergeText, guardInput, landed, liveBranch, makeActor, noOwner, ownerOf, quotesForm, quotesProblem, repairNext, snapshotFile, stageGuard, storedType, validateReceipt, versionContinues, withOwner } from './lib/state.mjs';
import { takenBackStep } from './lib/pump-landing.mjs';
import { CHANNEL_SUMMARY, nextStep, stepText } from './lib/next-step.mjs';
import { afterLandingWait, openCheck } from './lib/after-landing-wait.mjs';
import { NO_CHECK } from './lib/no-checks.mjs';
import { nearest, noteCommand, rightId } from './lib/nearest.mjs';
import { noHarnessProject, NO_HARNESS_LINE } from './lib/no-harness.mjs';
import { applyView, decisionOf, recordOf } from './lib/acceptance.mjs';
import { assertStoreSeparate, lockName, manifestName, stateName, statePath, stateRel, sharedWorkflowFile, within } from './lib/names.mjs';
import { stoppedContinuation } from './lib/continuation.mjs';
import { checkTaskArgs, checkTaskId, flags, isTypedText, parseTaskArgs, retypeTask, taskWritesWorkflowRefs } from './lib/task-args.mjs';
import { closeRemoteMemo, guardWorkflowGitContext, guardWorkflowRemote, guardWorkflowWrite, openRemoteMemo, quietRouteTrace, resolveWorkflowRoute, workflowConfig } from './lib/remotes.mjs';
import setupCommands from './commands/setup.mjs';
import editingCommands from './commands/editing.mjs';
import groomingCommands from './commands/grooming.mjs';
import deliveryCommands from './commands/delivery.mjs';
import closingCommands from './commands/closing.mjs';
import readingCommands from './commands/reading.mjs';
import rejoinCommands from './commands/rejoin.mjs';
import retargetCommands from './commands/retarget.mjs';
import logCommands from './commands/log.mjs';
export { briefOf, delivered, numstatCounts } from './commands/reading.mjs';
export { handedOverRoleValue, ownershipOverlap } from './commands/editing.mjs';

// The review records workflow runs write: a private e-mail address in their text is masked, not refused (DH-2187).
export const MASKED_TYPES = new Set(['draft', 'grill', 'review', 'recheck', 'adjudication', 'run', 'verify', 'repair-owed']);
export const HERE = path.dirname(fileURLToPath(import.meta.url));
// Says that this script can be loaded at once and answers hb's reads in hb's own process (src/task-reads.mjs, DH-2829).
export const IN_PROCESS_READS = 1;
// A report can share its read-only ledger with the other reads in a batch.
export const SHARED_REPORT = 1;

// The state of the call in progress, set by runSync() or run() and null between calls:
// { project, env, cwd, stdout: [text], stderr: [text], writers: { stdout, stderr, notice }, status, store, cmd }.
export let call = null;
// All output but the line of longRead goes through here, so the joined result and the writers see it in the order it was produced.
export const out = (stream, text) => { call[stream].push(text); call.writers[stream]?.(text); };

// Says once, while the call still works, that its first read of git can take long (DH-2780). The reads of a batch are
// printed together at its end, too late for the line.
function longRead(saved) {
  if (call.long || call.batch) return;
  call.long = `task: still reading the backlog from Git; the first time in a copy this can take minutes${saved ? ', and a stopped command goes on when you run it again' : ''}\n`;
  call.stderr.push(call.long);
  (call.writers.notice ?? call.writers.stderr)?.(call.long);
}

// The hash of the named files of the script folder `dir`, each by its path and its text with CRLF line ends as LF.
const filesHash = (dir, files) => {
  const h = (f) => createHash('sha256').update(fs.readFileSync(path.join(dir, f)).toString('latin1').replace(/\r\n/g, '\n')).digest('hex');
  return sha256(files.map((f) => `${f}\0${h(f)}\n`).join(''));
};

function scriptHash() {
  const files = [];
  const visit = (rel) => {
    for (const e of fs.readdirSync(path.join(HERE, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) visit(child); else files.push(child);
    }
  };
  visit('');
  return filesHash(HERE, files.sort());
}

// The mark of the code that decides the owner and version answers (DH-2333): another script version's folder with the
// same mark lends them (cache.mjs, storedAnswers).
export const answerMark = (dir = HERE) => filesHash(dir, ['lib/format.mjs', 'lib/ledger.mjs', 'lib/state.mjs']);
// The mark of the code that decides the delivered-diff answers and the ledger file lists (DH-2348): another script
// version's folder with the same mark lends them (cache.mjs, storedAnswers and openCache).
export const readMark = (dir = HERE) => filesHash(dir, ['lib/fast-lane.mjs', 'lib/ledger.mjs']);

export function harness() {
  let release = 'unknown';
  // The script inside a release folder is that release's, active or not; the installed script has no such file beside it.
  try { return { release: JSON.parse(fs.readFileSync(path.join(HERE, '../release.json'), 'utf8')).id, scriptHash: scriptHash() }; } catch {}
  try { release = JSON.parse(fs.readFileSync(statePath(call.project, 'active.json'), 'utf8')).release ?? 'unknown'; } catch {}
  return { release, scriptHash: scriptHash() };
}

// The role defaults live in lib/state.mjs, which also reads the owner default for a task whose owner field is empty.

// --- model access ---

const ownHash = () => (call.scriptHash ??= scriptHash());
const ownMark = () => (call.answerMark ??= answerMark());
const ownReadMark = () => (call.readMark ??= readMark());
// A store that holds the backlog without the code (hb ui --remote, DH-3071): see wrap.
const recorded = () => call.env.HB_RECORDED === '1';
// HB_TASK_CACHE=read (the hb clean listing, DH-1906) reads the stored disk cache and writes no cache file. So does a command
// that opens the call's cache with readOnly before anything else does (sizes without --counts, DH-2886).
export const cache = ({ readOnly = false } = {}) => (call.store ??= openCache(commonDir(call.project), ownHash(), call.route.key, { readOnly: readOnly || call.env.HB_TASK_CACHE === 'read', mark: ownMark(), readMark: ownReadMark(), long: longRead, recorded: recorded() }));
export const routeRef = (branch) => call.route.ref(branch);
export const routeName = () => call.route.alias;
export const rawGit = (cwd, args, options) => git(cwd, args, { ...options, raw: true });
export const remoteGit = (args, refs, cwd = call.project, route = call.route) => route.run(args[0] === 'ls-remote' ? rawGit : git, cwd, args, refs);

export function listedHeads(out) {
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
export const LEDGER_COMMIT = Symbol('ledger commit');

// The ledger tip a read uses: the last fetch while it is recent or with --no-fetch, otherwise a new fetch.
function ledgerCommit(opts) {
  if (call.cmd === 'integration-check' && opts.batch !== undefined) return fetchLedger(call.project, call.route);
  // The wall clock, not --now; a time in the future (the clock moved back) does not count as recent.
  const recent = () => { const age = Date.now() - (lastFetch(commonDir(call.project), call.route.key) ?? -Infinity); return age >= 0 && age < fetchWindow(call.env) * 1000 && !!tip(call.project, call.route); };
  return opts.noFetch || recent() ? tip(call.project, call.route) : fetchLedger(call.project, call.route);
}

// No ledger on the read route: in a worktree whose route is refused (DH-2224), init is refused too, so name that refusal (DH-2235).
export const noLedger = () => new Error(`no ledger: ${BRANCH} does not exist on ${routeName()}; ${call.routeMismatch ? call.manifestError.message : 'run hb task init'}`);

// DH-2292: the reads of one batch that name no --ref answer from the ledger commit its first read resolved, so a write in
// the middle of the batch neither rebuilds the kept model nor splits the batch's answers; reads() clears it with kept.
let batchCommit = null;
function readCommit(opts) {
  if (!call.batch) return ledgerCommit(opts);
  const route = call.route.key ?? null;
  if (batchCommit?.project === call.project && batchCommit.route === route) return batchCommit.commit;
  const commit = ledgerCommit(opts);
  if (commit) batchCommit = { project: call.project, route, commit };
  return commit;
}

export function load(opts) {
  const commit = opts[LEDGER_COMMIT] ?? (opts.ref ? git(call.project, ['rev-parse', '--verify', '--end-of-options', `${opts.ref}^{commit}`]).out : readCommit(opts));
  if (!commit) throw noLedger();
  if (opts.ref && call.route.key) {
    const head = ledgerCommit(opts);
    if (!head || !git(call.project, ['merge-base', '--is-ancestor', commit, head], { allowFail: true }).ok) {
      throw new Error(`the requested ledger snapshot is outside the history of ${routeName()}/${BRANCH}`);
    }
  }
  const { files, model, shared } = keptModel(commit) ?? built(commit);
  if (['list', 'status', 'next', 'claim'].includes(call.cmd) && model.taskErrors.length) throw new Error(model.taskErrors.join('\n'));
  return Object.assign(wrap(model, commit, opts, shared), { files });
}

function built(commit, keep = keepsModel()) {
  const [files, order, blobs] = ledgerFiles(readLedger(call.project, commit, cache()));
  const base = { commit, project: call.project, route: call.route.key ?? null, files, model: cachedModel(files, order, blobs) };
  if (!keep) return base;
  kept = { ...base, memo: new Map(), refs: null };
  return { files, model: { ...base.model }, shared: sharedReads() };
}

// DH-1324: the hb ui reader worker passes keepModel, so its reads of one ledger commit build the model once. A write, any
// other command or another commit, project or route builds afresh; each read wraps its own copy of the kept model.
// DH-1369: the reads of a batch (`reads`) keep it too, and share its derived tasks, which the ledger commit and the
// repository decide (not the time): the batch is one moment of the repository.
// DH-2799: the ui worker's report and lists ('reads') share the derived tasks too, and the ref listing they were derived
// from, for as long as the worker keeps that commit's model: they show one moment even when a branch moves between them.
// Its other reads (true) share the model alone, so a task's page is derived when it is asked for.
const KEPT_READS = new Set(['list', 'report', 'show', 'status', 'findings', 'history', 'integration-check', 'optimise list', 'decision list', 'decision show', 'who', 'verify', 'brief', 'start', 'goals show']);
let kept = null;
// Lets the kept model go, for a process that lives on after its reads.
export function dropModel() { kept = null; batchCommit = null; }
const keepsModel = () => !!call.keepModel && (KEPT_READS.has(call.cmd) || KEPT_READS.has(`${call.cmd} ${call.sub}`));
function keptModel(commit) {
  if (!keepsModel() || kept?.commit !== commit || kept.project !== call.project || kept.route !== (call.route.key ?? null)) return null;
  return { files: kept.files, model: { ...kept.model }, shared: sharedReads() };
}
function sharedReads() {
  if (call.keepModel !== 'reads') return undefined;
  return { memo: kept.memo, refs: call.batch ? undefined : (kept.refs ??= refs(call.project, call.route)) };
}

function wrap(model, commit, opts, { memo = new Map(), refs: listed = refs(call.project, call.route) } = {}) {
  const now = opts.now ?? new Date().toISOString();
  model.commit = commit;
  model.now = now;
  model.actorKind = opts.kind;
  model.route = call.route;
  if (model.hb) model.hb[BUILD_MODEL] = defaultBuilder();
  // The project's real root: the claim check classifies a task's paths as inside or outside it (DH-1723).
  model.root = fs.realpathSync(call.project);
  model.refs = listed;
  // A read-only load reads the stored answers but writes no cache file: its new answers live in memory for this call only.
  model.ask = asker(call.project, opts.readOnly ? readAnswers(commonDir(call.project), ownHash(), call.route.key, ownMark(), ownReadMark(), longRead, recorded()) : cache());
  // A recorded store asks Git nothing about the code: the card names the stage.
  model.recorded = recorded();
  if (model.recorded) model.ask = { ...Object.fromEntries(Object.entries(model.ask).map(([k, v]) => [k, typeof v === 'function' ? () => null : v])), hasCommit: () => false, shallow: () => true };
  model.derived = (id) => deriveTask(model, id, { repo: model.recorded ? undefined : call.project, memo, historical: model.recorded });
  // The memo derived() writes to, which the view of finished tasks (lib/brief-ended.mjs) layers its stored entries over (DH-2294).
  model.memo = memo;
  // A task's file and config.yml at a ledger commit, read from that commit alone: no snapshot of it is built (DH-811).
  model.point = pointReader(call.project);
  model.lease = (id) => {
    const { valid, legacy } = countedReceipts(model, id);
    return leaseOf(model.receipts.get(id) ?? [], valid, legacy, model.hb, now);
  };
  return model;
}

// The model a write would leave (DH-2715): `blobs` names only the files the write leaves alone, so a changed one is worked
// out afresh and enters no store.
function modelAt(files, order, blobs, opts) {
  return wrap(buildModel(files, order, cache().parsed(), blobs), null, opts);
}

// The size of a ledger task's run message against the ledger's budget.
export const sizeOf = (t, hb) => taskSize({ ...t, title: t.meta.title }, hb);

// The last fetched ledger, read without a fetch, a ref update or a cache write: the repository does not change. For
// hb report and init; hb task sizes loads through the cache instead, read-only without --counts (DH-2886).
// DH-2799: only the report of the hb ui reader worker takes the kept model, or builds it from the stored texts and keeps
// it for the lists that follow, and stores its answers as they do: lists that share its derived tasks ask git nothing, so
// answers left in memory would never be stored. A report that names another revision than the tip it reads keeps nothing,
// so the kept model of the revision the page shows stays.
export function loadLocal(opts) {
  // A read-only report batch shares the first local revision and its model with status and history (DH-3206).
  if (call.cmd === 'report' && call.batch && call.env.HB_TASK_CACHE === 'read') return load({ ...opts, noFetch: true });
  const commit = tip(call.project, call.route);
  if (!commit) throw noLedger();
  if (call.cmd === 'report' && call.keepModel === 'reads' && !call.batch) {
    const { model, shared } = keptModel(commit) ?? built(commit, opts.ref === undefined || opts.ref === commit);
    return wrap(model, commit, opts, shared);
  }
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

// What follows "no such task" when the backlog holds the id in other letters; '' when it holds none like it (DH-3072).
export const otherCase = (model, id) => {
  const right = [...model.tasks.keys()].find((known) => known.toLowerCase() === String(id).toLowerCase());
  return right && right !== id ? `; this project writes it ${right}, so run the same command with ${right}` : '';
};

// Refuses a `dep` that is no dependency of the task, before anything is recorded, and names the ones there are (DH-3085).
// `command` gives the typed command with another dependency in it; the only one there is, or the place to fill in. An
// override gives none: pasted unread, it would lift the gate of a dependency nobody named (DH-3101).
export function checkDependency(model, id, dep, command, done = 'recorded') {
  const deps = task(model, id).meta.dependencies ?? [];
  if (dep === undefined || deps.includes(dep)) return;
  const known = deps.length ? `${id} depends on ${deps.join(', ')}` : `${id} has none`;
  throw refuse(`${dep} is no dependency of ${id}, and nothing was ${done}; ${known}${command && deps.length ? `; run ${command(deps.length === 1 ? deps[0] : '<id>')}` : ''}`);
}

export const task = (model, id) => {
  const t = model.tasks.get(id);
  if (!t) throw new Error(`no task ${id}${otherCase(model, id)}`);
  return t;
};

export const roleReceipts = (model, t) => [...(model.receipts.get('*') ?? []), ...countedReceipts(model, t.id).valid];
const appointedFor = (model, t, id) => !!id && delegated(roleReceipts(model, t).filter((r) => r.type === 'handover' || r.type === 'appointment' || (r.type === 'delegation' && r.role === 'owner')), 'coordinator', { id }, withOwner(model, t));
export const roleFor = (model, t, role, id) => !!id && holdsRole(roleReceipts(model, t), role, { id, kind: id.startsWith('human:') ? 'human' : 'agent' }, withOwner(model, t));
export const coordinatorFor = (model, t, id) => roleFor(model, t, 'coordinator', id);
// Who holds a role now: the task's field (for the owner also the project default), as an accepted handover since moved it
// (DH-1110, DH-2767). Every refusal that names a role holder reads it here; '' when nobody holds the role.
export const holderOf = (model, t, role) => roleHolder(roleReceipts(model, t), role, withOwner(model, t));
export const ownerHolder = (model, t) => holderOf(model, t, 'owner');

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

export function newReceipt(type, taskId, fields, actor, role, at = new Date().toISOString()) {
  if (MASKED_TYPES.has(type)) fields = maskValue(fields);
  type = storedType(type, fields.said);
  // `caller` comes after the supplied fields, so a caller a payload names is replaced by the script's own.
  const data = { at, harness: harness(), ...fields, ...(type === 'adjudication' && fields.subject === 'code' ? { repairEvidenceRule: 1 } : {}), ...(type === 'release' ? { acceptedFindingsRule: 1 } : {}), caller: callerIdentity(), task: taskId, type, actor, role };
  const problems = validateReceipt(data);
  if (problems.length) throw new Error(`invalid ${type} receipt: ${problems.join(', ')}`);
  const text = `${JSON.stringify(data, null, 2)}\n`;
  return [`receipts/${taskId === '*' ? '_global' : taskId}/${stamp(at)}-${type}-${sha256(text).slice(0, 8)}.json`, text];
}

// The recorded caller of a receipt as the ledger means it: a missing or malformed value is null.
export const callerOf = (c) => ({ name: typeof c?.name === 'string' ? c.name : null, key: typeof c?.key === 'string' ? c.key : null });
// Recorded callers are the same when their trimmed, case-folded name and their key are; two nulls are the one unknown caller.
const callerKey = (c) => `${(c.name ?? '').trim().toLowerCase()}\0${c.key ?? ''}`;

// Each actor's distinct recorded callers, from the receipts the model already read (no extra git process), and the counts
// of receipts with and without a caller. A receipt without a caller object does not vote, so an old ledger and a machine
// with no identity warn of nothing by themselves.
export function callerGroups(model) {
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

// Workflow runs read only; a script that differs from the active release must not write receipts.
export function guardReadOnly() {
  if (recorded()) throw new Error('this copy holds the backlog without the code, so it can only be read; make this change from a checkout of the project');
  // HB_READONLY names the ledger a workflow run must not write: its project's remote. Tests inside the run
  // use their own throwaway remotes, so they still work; "1" makes every ledger read-only.
  const readonly = call.env.HB_READONLY;
  if (readonly) {
    const same = (a, b) => path.resolve(call.project, a).toLowerCase() === path.resolve(call.project, b).toLowerCase();
    const origin = git(call.project, ['remote', 'get-url', 'origin'], { allowFail: true }).out;
    // A run on a private route names that route by its opaque identity (src/run-prepare.mjs, readOnlyValue).
    if (readonly === '1' || (call.route.key && readonly === `hb-workflow:${call.route.key}`) || call.route.matchesReadOnly?.(call.project, readonly)
      || (origin && (origin === readonly || (!/^[a-z+]+:\/\//i.test(origin) && same(origin, readonly))))) {
      throw new Error('this process may only read the backlog (HB_READONLY is set, as in workflow runs)');
    }
  }
}

export function guardWrite() {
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
export function followRedaction() {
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
export function write(opts, actor, prepare, saved, fetched) {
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
    const after = modelAt(next, order, new Map([...blobs].filter(([f]) => !changes.has(f))), opts);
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
    if ([...changes].some(([f, c]) => f.startsWith('receipts/_global/') && c && /^delegation(-summary)?$/.test(JSON.parse(c).type))) {
      for (const t of after.tasks.values()) if ((after.receipts.get(t.id) ?? []).some((r) => r.type === 'owner-decision')) touched.add(t.id);
    }
    // A parent's stage follows its children, so the ancestors' copies, before and after the write, are kept current too.
    for (const id of [...touched]) for (const m of [model, after]) for (let p = m.parents.get(id); p; p = m.parents.get(p)) touched.add(p);
    // The guard compares dependents and their ancestors too; each of those whose stage moves gets its copy as well.
    // The status field is not part of a task's version, so the copies written below do not change what it compares.
    // It reads the stages before the stale copies below do: in a circle of dependencies the task read first decides what the
    // others read, so a read of `after` alone would look like a move that this write makes.
    const input = guardInput(model, after, changes);
    for (const id of input.ids) if (input.before.get(id) !== input.after.get(id)) touched.add(id);
    // An open copy of a task that has landed, or of its parent, may come from an older release that let a dependency hold it
    // back (DH-3136). The names of the receipts tell the few that can have landed, and a parent, which has none of its own,
    // is looked at when the copies of all its children say so; every other copy stays as it is, also in a shallow clone,
    // which may read another stage.
    const settled = (t) => landed(t.meta.status) || ended(t.meta.status);
    for (const t of after.tasks.values()) {
      if (settled(t) || !(after.children.get(t.id)?.every((id) => settled(after.tasks.get(id))) || after.receipts.marks(t.id).some(([file]) => /-(?:verify|direct)-[^/]*$/.test(file)))) continue;
      for (let id = t.id; id && landed(after.derived(id).stage); id = after.parents.get(id)) touched.add(id);
    }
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
    plan.finalize?.(changes);
    last = { files, changes, after, plan, stages: guard.changes, viewed };
    return { ...plan, changes };
  };
  const notes = () => { for (const c of last?.stages ?? []) if (c.reason) out('stderr', `note: ${c.task} moved from ${c.from} to ${c.to} (${c.reason})\n`); };
  if (opts.dryRun) {
    const base = opts.noFetch ? tip(call.project, call.route) : fetchLedger(call.project, call.route);
    attempt(base);
    notes();
    if (last) call.saves = true;
    if (last?.plan.preview) return last.plan.preview;
    print(opts, ...dryRunReport(base, last));
    throw Object.assign(new Error('dry run'), { dryRun: true });
  }
  const res = casWrite(call.project, attempt, { trailers: { 'Hb-Actor': actor.id, 'Hb-Release': harness().release, 'Hb-Script': harness().scriptHash }, cache: cache(), route: call.route, fetched: fetched ?? followRedaction() });
  if (!res.unchanged) { notes(); call.saves = true; }
  if (res.serverFaultPush) out('stderr', `note: the ledger push answered a server error; written on attempt ${res.serverFaultPush}\n`);
  if (res.trackingError) out('stderr', `note: wrote ${res.commit.slice(0, 12)} to ${BRANCH}, but could not update ${routeRef(BRANCH)}: ${res.trackingError}; backlog/ moves to that commit and the next read fetches the ledger\n`);
  const sync = syncCheckout(call.project, saved, { cache: cache(), route: call.route, ...(res.trackingError ? { target: res.commit } : {}) });
  if (sync.state === 'behind') {
    const head = git(path.join(call.project, 'backlog'), ['rev-parse', 'HEAD']).out.slice(0, 12);
    out('stderr', `${sync.conflicts.length
      ? `note: backlog/ stays at ${head} because unsaved edits also changed on the ledger: ${sync.conflicts.join(', ')}. To update: ${sync.conflicts.map(updateStep).join('; ')}`
      : `note: backlog/ stays at ${head} because it cannot fast-forward to the ledger tip`}\n`);
  }
  res.checkout = sync.state;
  res.after = last?.after ?? null;
  res.viewed = last?.viewed ?? new Set();
  return res;
}

// How an unsaved edit that also changed on the ledger is brought up to date: saving a task joins the two (DH-2679).
function updateStep(file) {
  let id;
  try { if (file.startsWith('tasks/')) id = parseTask(fs.readFileSync(path.join(call.project, 'backlog', file), 'utf8')).meta.id; } catch { /* deleted or unreadable: the steps by hand */ }
  return id ? `hb task save ${id} --as <who made the edit>, which joins the edit with the ledger` : RECOVERY(file, call.route);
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

export const emailRefusal = (kind, field) => `refused: ${kind}${field ? `, ${field},` : ''} holds a private e-mail address; remove it, or write a public one such as name@example.com, and try again; nothing written`;

// A text somebody typed, as hb compares and saves it (DH-3178): absolute paths, public addresses and secrets replaced. A
// private address is refused first, because the cleaning would hide it.
export function cleanText(text, kind, field) {
  if (privateEmails(text).size) throw refuse(emailRefusal(kind, `field ${field}`));
  return scrub(text);
}

// Keeps a typed text the cleaning changed, as it is saved, for the line that tells its writer (DH-3190). `name` is its option
// or WORDS, and `typed` the text before this cleaning. Of a text that is cleaned twice only the last form is shown.
export function cleaned(name, typed, saved, changed = scrub(typed) !== typed) {
  const earlier = call.cleaned.find((c) => c.name === name && c.saved === typed);
  if (earlier) earlier.saved = saved; else if (changed) call.cleaned.push({ name, saved });
  return saved;
}

export const WORDS = 'the typed words';
export const shownText = (text) => text.replace(/\s*[\r\n]\s*/g, ' ');
// After the command, so that a refused write, or one with nothing to save, never claims that a text was saved.
const tellCleaned = (saved) => {
  if (!call.saves) return;
  if (call.unusedChannel) out('stderr', 'note: --channel was not recorded. This command keeps it only when an agent makes an agent the owner.\n');
  for (const c of call.cleaned) {
    if (call.unusedChannel && c.name === '--channel') continue;
    out('stderr', `note: hb ${saved} ${c.name} as: ${shownText(c.saved)}\n`);
  }
};

// The commands whose words are a text: how many words go before it, and what it is. They are joined first, as a folder's
// name may have a space. A lesson cleans its own words and names the part of the card they go to.
const TEXT_WORDS = { new: [0, 'title'], 'goal-fit': [2, 'reason'], fixes: [2, 'finding'] };

// Cleans every typed text of a command before it runs, in place: the one way in for the options and the words. The texts
// inside a file or a JSON value are cleaned where they are read (accept --batch, confirm-tryout --set-aside).
function cleanTyped(cmd, opts) {
  const clean = (text, field, name = flags([field])) => (typeof text === 'string' ? cleaned(name, text, cleanText(text, `hb task ${cmd}`, field)) : text);
  for (const [key, value] of Object.entries(opts)) {
    if (isTypedText(cmd, key)) opts[key] = Array.isArray(value) ? value.map((text) => clean(text, key)) : clean(value, key);
  }
  const [before, field] = TEXT_WORDS[cmd] ?? [Infinity];
  if (opts._.length > before) opts._ = [...opts._.slice(0, before), clean(opts._.slice(before).join(' '), field, WORDS)];
}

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

// Sets one front matter field and nothing else; arrays use a block list, as the file format does.
export function setMetaField(raw, key, value) {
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

export function print(opts, data, text) {
  const bytes = opts.json ? `${JSON.stringify(data, null, 2)}\n` : `${typeof text === 'function' ? text(data) : text ?? JSON.stringify(data, null, 2)}\n`;
  if (opts.out) fs.writeFileSync(opts.out, bytes);
  else out('stdout', bytes);
}

export const defaultBranch = (model) => model.hb.integration ?? 'main';
export const TARGET_FIELDS = ['baseline', 'integration'];
export const blankTaskTarget = (value) => value == null || (typeof value === 'string' && !value.trim());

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

export function assertTaskTarget(id, field, value, recovery = '') {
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

export function creationBranches(model, source) {
  if (source === undefined) return { baseline: defaultBranch(model), integration: defaultBranch(model) };
  const t = task(model, source);
  for (const field of TARGET_FIELDS) if (blankTaskTarget(t.meta[field])) throw new Error(`source task ${source} is missing ${field}`);
  // A source naming the retired branch gives the new task the project's integration branch instead (DH-1301).
  const live = Object.fromEntries(TARGET_FIELDS.map((field) => [field, liveBranch(model.hb, t.meta[field])]));
  for (const field of TARGET_FIELDS) assertTaskTarget(`source task ${t.id}`, field, live[field], 'Create the new task without --source-task to use the ledger defaults.');
  return live;
}
export function branchMismatches(model, t) {
  const configured = defaultBranch(model);
  return ['baseline', 'integration'].filter((field) => typeof t.meta[field] === 'string' && t.meta[field].trim() && t.meta[field] !== configured)
    .map((field) => ({ task: t.id, field, actual: t.meta[field], configured }));
}
export const mismatchText = (m) => `${m.task} ${m.field} is ${m.actual}; configured default is ${m.configured}. If genuinely wrong, have the PO or delegate use scope-change --regrill, change and save the task, run grooming and obtain READY approval again.`;

// A new IDEA task with the next id and ordinal: { id, change: [file, content] }. Its four roles are the project's role
// defaults, as `new` gives them, because hb pump acts only on a task whose coordinator or PO is its actor.
export function newIdea(model, { title, description = '', labels = [], ordinal, sourceTask, source }) {
  const prefix = model.config.task_prefix ?? 'TASK';
  const ids = [...model.tasks.keys()].map((id) => Number(id.split('-').pop())).filter(Number.isFinite);
  const id = `${prefix}-${Math.max(0, ...ids) + 1}`;
  const ordinals = [...model.tasks.values()].map((t) => t.meta.ordinal).filter(Number.isFinite);
  const { po = '', owner = '', coordinator = '', implementer = '' } = model.defaults;
  const meta = { id, title, status: 'IDEA', created_date: new Date().toISOString().slice(0, 16).replace('T', ' '), labels, dependencies: [],
    ordinal: ordinal ? Number(ordinal) : Math.max(0, ...ordinals) + 1, po, owner, coordinator, implementer, ...creationBranches(model, sourceTask), environment: '', paths: [], permissions: '', source };
  return { id, change: [`tasks/${taskFileName(id, title)}`, renderTask(meta, { description, acceptance: [], dod: [] })] };
}

// An improvement idea with the same `Cause:` line or title, or undefined. The check is exact and covers every open task,
// and every task the PO closed as declined, duplicate or not-a-fit, so that idea is not filed again; one closed as obsolete may come back.
export const improvementDuplicate = (model, line, title) => [...openTasks(model), ...byOrdinal(model).filter((t) => model.derived(t.id).closed && model.derived(t.id).closed.kind !== 'obsolete')]
  .find((t) => [].concat(t.meta.labels ?? []).includes('improvement') && (t.sections.description.split('\n').includes(line) || t.meta.title === title));

// Files one improvement idea in one ledger write unless a duplicate holds its cause or title, checked again on the tip it writes to.
export function fileIdea(opts, actor, { title, description, cause, sourceTask }) {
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
export const lessonPlan = (t, date, text) => ({ message: `Lesson for ${t.id}`, result: t.version, changes: [[t.file, appendNote(t.raw, `- ${date}: ${text}`)]] });
// A child with no record of its own counts its parent's while both name the same coordinator, so a split needs no new
// record per child; a link to a task that does not exist counts as no record.
const ownGoalFit = (model, id) => countedReceipts(model, id).valid.some((r) => r.type === 'goal-fit');
export const hasGoalFit = (model, id, own = ownGoalFit) => {
  if (own(model, id)) return true;
  const meta = model.tasks.get(id)?.meta ?? {};
  const parent = model.tasks.get(String(meta.parent_task_id ?? '').trim());
  return Boolean(parent) && (parent.meta.coordinator ?? '') === (meta.coordinator ?? '') && own(model, parent.meta.id);
};
export const goalFitHow = (id) => `hb task goal-fit ${id} yes|partly|no "<reason>" --as <coordinator>`;

// Open tasks in ordinal order: not done, not closed, not paused and not superseded.
export const openTasks = (model) => byOrdinal(model).filter((t) => {
  const d = model.derived(t.id);
  return !ended(d.stage) && !['PAUSED', 'SUPERSEDED'].includes(d.condition);
});

// --- decisions: the rules are in lib/decisions.mjs; a record is one ledger commit that writes one file and may amend one earlier file ---

export const readText = (file, what) => {
  if (typeof file !== 'string') throw new Error(`--${what} needs a file`);
  return fs.readFileSync(path.resolve(call.cwd, file), 'utf8');
};

// A JSON file an option names; the parser's own words alone do not say which file is broken (DH-2848).
export const readJson = (file, what) => {
  const text = readText(file, what);
  try { return JSON.parse(text); } catch (e) { throw new Error(`--${what} ${file} is not valid JSON: ${e.message}`); }
};

// The person whose resume of a paused task counts beyond its po, owner and PO delegates: the human owner its own accepted
// handover names while agents hold po and owner (DH-1021), else, for one such task, the project's human owner (DH-1071).
// `project` is the one hb pins into the resume receipt.
export function resumeOwners(model, t, valid = countedReceipts(model, t.meta.id).valid) {
  const tw = withOwner(model, t);
  const handover = handoverResumeOwner(valid, tw);
  const agents = !/^human:/.test(tw.meta.po ?? '') && !/^human:/.test(tw.meta.owner ?? '');
  return { handover, project: agents && !handover ? projectOwner(model) : null };
}

export function fastLaneProposalOf(model, t, d, limits, checksNone) {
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

// The command that takes an eligible task into the fast lane, as hb task status --json gives it to hb deliver.
const fastLaneCommand = (d) => `hb task fast-lane ${shellArg(d.id)} --attest observable --as ${shellArg(d.roles.coordinator.holder)}`;

export const shareLine = (h) => `${h.path}: ${h.tasks} READY tasks share it`;

// --- the next step, for the actor who asks (lib/next-step.mjs holds the table) ---

// The evidence accept takes: the last verify receipt or direct record (hb task direct), from the counted receipts.
const verifyOf = (valid) => valid.filter((r) => r.type === 'verify' || r.type === 'direct').at(-1);

// DH-2359: the after-landing line a task at ACCEPTANCE still waits for at model.now, timed from its verify receipt, or null.
export const acceptanceWait = (model, id, valid) => atAcceptance(afterLandingWait, model, id, valid);
// DH-2984: the same task's open check, also one without a time (openCheck), or null.
export const acceptanceCheck = (model, id) => atAcceptance(openCheck, model, id);
function atAcceptance(rule, model, id, valid) {
  if (model.derived(id).stage !== 'ACCEPTANCE') return null;
  // Read the receipts only at ACCEPTANCE: the brief asks for every task, and ended ones keep their stored view (DH-2294).
  valid ??= countedReceipts(model, id).valid;
  return rule(task(model, id).sections, verifyOf(valid)?.at, model.now);
}

// The main checkout, whose state folder holds hb's run records (a linked worktree has none).
export function mainCheckout() {
  const common = commonDir(call.project);
  return common && path.basename(common) === '.git' ? path.dirname(common) : call.project;
}

const NO_APPROVAL = 'no PO approval for the current version';

// The paused runs of each task in hb's run journal (DH-2382), read once per loaded model, so a command that shows many
// tasks reads the journal once.
const journalOf = (model) => (model.journalRuns ??= journalRuns(mainCheckout()));
const pausedRunsOf = (model) => (model.pausedRuns ??= pausedRuns(journalOf(model)));

const refinementLeftOf = (model, id) => {
  const { version, declined, regrill, sentBack } = model.derived(id);
  const draft = (model.receipts.get(id) ?? []).filter((r) => r.type === 'draft' && r.taskVersion === version).at(-1);
  return refinementLeft({ draft, declined, regrill, sentBack, failed: groomFailed(journalOf(model), id, version) });
};

// Whether hb deliver would stop before a groom of the task's current version (refine in src/deliver.mjs): a recorded groom
// produced or failed on that version, or a declared dependency has not landed.
export const groomsByHand = (model, id) => !!refinementLeftOf(model, id) || dependencyWaits(model, id).length > 0;

// What the next step of a task at IDEA or REFINING reads beside the common facts, asked in the order of refine in
// src/deliver.mjs: the fast lane counts only for a text no refinement was made of, and here only while a dependency waits.
function refiningFacts(model, t, d, reasons) {
  const left = refinementLeftOf(model, d.id), waits = dependencyWaits(model, d.id).length > 0;
  let fastLane = null;
  if (!left && waits) {
    const limits = fastLaneSettings(model.hb, sizeWord(model.hb, t.meta));
    const proposal = fastLaneProposalOf(model, t, d, limits, limits.enabled && checksNoneDeclaration());
    if (proposal?.eligible) fastLane = { auto: proposal.auto, command: fastLaneCommand(d) };
  }
  return { pausedRuns: pausedRunsOf(model).get(d.id) ?? [], runningGrooms: runningGrooms(journalOf(model), d.id), byHand: !!left || waits, fastLane,
    settled: left === 'settled' ? reasons.filter((r) => r !== NO_APPROVAL).join('; ') : null };
}

// Both next --parallel and DONE advice count live runs from the main checkout, never from the environment.
export function parallelProposal(model, actor, n, places) {
  return proposeSet(model, actor, n, { ...parallelSettings(model.hb), running: runningTasks(mainCheckout()), places });
}

// One proposal for all DONE tasks in this read. A failed or incomplete read cannot establish an empty queue.
function nextBuild(model, actor) {
  if (model.doneProposal && model.doneProposal.actor === actor) return model.doneProposal.id;
  let id;
  try {
    if (!model.taskErrors.length) id = parallelProposal(model, actor, 1).tasks[0]?.id ?? null;
  } catch { /* Advice is optional, including after a successful acceptance. */ }
  model.doneProposal = { actor, id };
  return id;
}

// The facts nextStep reads for one task and one actor; a null actor holds no role.
export function stepView(model, id, actor) {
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
  const verify = verifyOf(valid);
  const integration = liveBranch(model.hb, t.meta.integration) || 'main';
  // The other VERIFY tasks one lane can land with this one: same target, and the actor is coordinator or PO of each, as hb
  // lane land requires; none that waits for its clone's missing history, which has landed already (DH-2740).
  const landable = (x) => x.stage === 'VERIFY' && !x.historyFetch;
  const peers = landable(d) && lead
    ? openTasks(model).filter((o) => o.id !== id && !model.children.has(o.id) && (liveBranch(model.hb, o.meta.integration) || 'main') === integration
      && (coordinatorFor(model, o, actor.id) || roleFor(model, o, 'po', actor.id)) && landable(model.derived(o.id)) && !takenBackStep(o.id, model.derived(o.id))).map((o) => o.id) : [];
  const nextReady = d.stage === 'DONE' && !model.children.has(id) ? nextBuild(model, actor) : null;
  return {
    actorKind: model.actorKind,
    id, stage: d.stage, paused: d.condition === 'PAUSED', children: model.children.get(id) ?? [], actor: actor?.id ?? null, roles, via, lead, canResume, handoverOwner,
    po: projection.po.holder, owner, coordinator: projection.coordinator.holder, appointmentOwner: actor && appointedFor(model, t, actor.id) ? owner : null, implementer: projection.implementer.holder, builderByHandover: !!projection.implementer.via[actor?.id], claimant: d.claim?.actor.id ?? null,
    // No role default and no task naming a po, owner or coordinator: the first setup has not happened (role-default's test).
    unroled: model.unroled ??= !Object.keys(model.defaults ?? {}).length && ![...model.tasks.values()].some((x) => x.meta.po || x.meta.owner || x.meta.coordinator),
    waits: gate('IMPLEMENTING')?.reasons.find((r) => r.startsWith('dependency')) ?? null, openTask: d.open.task.length > 0, advice: d.advice?.length ?? 0, openCode: d.open.code.length > 0, takeOver: confirmationDue(d), repair: repairNext(d), failedMerge: d.repairOwed ? failedMergeText(d.repairOwed) : null, undelivered: d.repairOwed?.build?.retry ? d.repairOwed.build.run : null,
    onlyPo: gate('READY')?.reasons.length === 1 && gate('READY').reasons[0] === NO_APPROVAL,
    goalFit: hasGoalFit(model, id), reviewNeed: gate('VERIFY')?.reasons[0] ?? null, batchBaseline: d.batchBaseline, taskHead: d.inputs.taskBranch ?? null, admission: admissionSetting(model).value, integration, route: model.route, version: d.version,
    verify: verify?.file ?? null, integrated: verify?.integrated ?? null, afterLanding: acceptanceWait(model, id, valid), peers, takenBack: d.stage === 'VERIFY' && takenBackStep(id, d), checksNone: d.stage === 'VERIFY' && !!checksNoneDeclaration(), form: quotesForm(model), nextReady, ...(['IDEA', 'REFINING'].includes(d.stage) && refiningFacts(model, t, d, gate('READY')?.reasons ?? [])), groomHold: d.groomHold, startHold: d.startHold, historyFetch: d.historyFetch, file: t.file ? `backlog/${t.file}` : null,
    continuation: ['IMPLEMENTING', 'REVIEW'].includes(d.stage) && d.claim
      ? stoppedContinuation(call.project, { id, version: t.version, claim: d.claim, decisions: valid.filter((r) => r.type === 'interpretation'),
        stage: d.stage, taskHead: d.inputs.taskBranch }) : null,
  };
}

// The next step for the actor that ran a write, as `next:` lines at the end of its text. --json and --out stay exactly
// as they were, for scripts; working the step out never fails the write that already happened.
export function printNext(opts, ids, actor, model, how) {
  if (opts.json || opts.out) return;
  let lines;
  try {
    const m = model ?? load({ ...opts, noFetch: true });
    lines = ids.flatMap((id) => {
      const view = stepView(m, id, actor);
      return stepText(view, nextStep(view, how).lines);
    });
  } catch { lines = ids.map((id) => `next: hb task status ${id} names what ${id} needs`); }
  for (const line of lines) out('stdout', `${line}\n`);
}

// The owner field on every task-file write by an actor that is not a person (new, save, split children, migrate): the
// owner is a person, so an agent may set it only to a person (human:<name>) where none is set, and never changes one
// that is set. Callers pass the owner in force (the field, else the default), so an agent neither clears it nor passes
// over the default. An agent becomes the owner only on a person's words: the agent's command carries them in --channel
// (new and save; split and migrate take none). Existing values stand; a person may write any owner. Returns the words
// for the commit message, which keeps them. In a project that keeps no quotations the refusals ask for a summary (DH-2632).
export function ownerWrite(model, actor, id, before, after, channel = '') {
  before ??= ''; after ??= ''; channel = String(channel ?? '').trim();
  if (channel) call.unusedChannel = actor.kind === 'human' || before === after || !agentOwner(after);
  if (actor.kind === 'human' || before === after) return '';
  if (channel && agentOwner(after)) return ` (owner ${after}: ${channel})`;
  const kept = quotesKept(model);
  if (before) throw refuse(`${actor.id} may not change the owner of ${id} (${before}): the owner or a person changes it, as themselves, by editing the owner field and saving the file: hb task save ${id} --as human:<name>; ${agentOwnerHow(kept, before)}`);
  if (!/^human:\S+$/.test(after)) throw refuse(`${actor.id} may not make ${after} the owner of ${id}: the owner is a person (human:<name>) by default; a person names it, or the coordinator records the one a person stated: hb task role-default owner=human:<name> --channel "${kept ? '<their words>' : CHANNEL_SUMMARY}" --as <the coordinator>; ${agentOwnerHow(kept, before)}`);
  return '';
}
// The owner in force, written into a decision, a direct record or a resume when the task's own field is empty
// (state.mjs, ownerOf), so a later hand-over of the owner default leaves what was decided standing.
export const ownerInForce = (model, t) => (!t || t.meta.owner || !ownerOf(model, t) ? {} : { owner: ownerOf(model, t) });
// Whether a refusal may ask for a person's words: only where the project is known to keep them (DH-2632).
export const quotesKept = (model) => keepQuotesSetting(model).value === true;
// The form that records a person's decision, where the project keeps no quotations.
export const SUMMARY_FORM = '--person human:<name> --summary "<your account of the decision>" --source "<who decided, when and where>"';
// An agent (one actor, not a pool) as owner, and how it becomes one: a person's own command, a person's words or, with
// no quotations kept, the coordinator's summary.
export const agentOwner = (value) => /^[a-z][a-z0-9-]*:\S+$/.test(value ?? '') && !/^(human|pool):/.test(value);
export const agentOwnerHow = (kept, owner) => (kept ? `a person makes an agent the owner with their own command (--as human:<name>), or an agent's command carries the person's words: --channel "<the person's words and where they said them>"${/^human:/.test(owner ?? '') ? `; ${owner} is the owner, so the words must be ${owner}'s` : ''}`
  : `a person makes an agent the owner with their own command (--as human:<name>), or the coordinator records the person's decision as a summary: hb task role-default owner=<agent> ${SUMMARY_FORM} --as <the coordinator> (for new tasks; hb task handover moves existing ones on a summary too)${/^human:/.test(owner ?? '') ? `; ${owner} is the owner, so the decision must be ${owner}'s` : ''}`);

// A task with no PO: its product owner sets the field under their own name; an agent writes no person's name (RECORDING).
export const EMPTY_PO = (id) => `its product owner (by default the agent that set the harness up) sets po in the task file and saves it under its own name: hb task save ${id} --as <the product owner>; an agent never writes a person's name into a role`;

// The release this checkout activated; null when active.json is missing or says none.
export function activeRelease(root = call.project) {
  try {
    const release = JSON.parse(fs.readFileSync(statePath(root, 'active.json'), 'utf8')).release;
    return typeof release === 'string' && release ? release : null;
  } catch { return null; }
}

// The release this checkout works with, { id, dir }, asked once per command. A checkout keeps to the release its own
// active.json names, also when the main checkout has another one active by now: it lies here, or in the main checkout under
// the same id (DH-3189). A linked worktree without active.json works with the main checkout's. `dir` is null when the release
// lies in neither; that is said once, and a command that only reads goes on without what the release sets.
function workingRelease() {
  if (call.release) return call.release;
  const main = mainCheckout(), id = activeRelease() ?? activeRelease(main);
  const dir = id && [call.project, main].map((root) => statePath(root, 'releases', id)).find((at) => fs.existsSync(path.join(at, 'release.json')));
  call.release = { id, dir: dir || null };
  if (id && !dir) out('stderr', `note: ${releaseNowhere(id)}; the model that builds by default and whether the project has checks are unknown here\n`);
  return call.release;
}
const releaseNowhere = (id) => `release ${id}, which ${stateRel(call.project, 'active.json')} names, is neither in this checkout nor in the main checkout`;

// The model that builds by default and its class, { model, class }, as the release records it (DH-2821); undefined without
// the record. Read once per command.
function defaultBuilder() {
  if (!('builder' in call)) {
    const { dir } = workingRelease();
    try {
      const { model, class: cls } = JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8')).buildModels.default;
      call.builder = typeof model === 'string' ? { model, class: cls } : undefined;
    } catch { call.builder = undefined; }
  }
  return call.builder;
}

// The active release's declaration that no internal check runs, from the release copy in the state folder; null when it
// has none. On such a release a receipt can neither record nor claim check evidence.
export function checksNoneDeclaration() {
  if (!call) return null; // briefOf called in-process has no project to read
  return declarationOf(checksNoneSources());
}
function declarationOf({ id, release, declaration }) {
  if (!id) return null;
  try {
    if (JSON.parse(release).checks !== 'none') return null;
    const d = JSON.parse(declaration);
    return d?.checks === 'none' && typeof d.file === 'string' && typeof d.line === 'string' ? d : null;
  } catch { return null; }
}
// The release id and the text of the two files checksNoneDeclaration() reads, null when missing; part of a result key.
function checksNoneSources() {
  const { id, dir } = workingRelease();
  const read = (file) => { try { return fs.readFileSync(file(), 'utf8'); } catch { return null; } };
  return { id, release: dir && read(() => path.join(dir, 'release.json')), declaration: dir && read(() => sharedWorkflowFile(dir, 'checks-declaration.json')) };
}
// Why no check evidence can be recorded here, or null: the release declares `checks: none`, or nobody can tell whether it does.
export function checkEvidenceRefusal() {
  const sources = checksNoneSources(), { id, dir } = workingRelease();
  const declared = declarationOf(sources);
  if (declared) return checksNoneRefusal(declared);
  if (dir) {
    const update = 'no check evidence can be recorded or claimed; update this checkout from the integration branch';
    try {
      if (JSON.parse(sources.release).checks === 'none') return `release ${id} declares checks: none but checks-declaration.json is missing or invalid; ${update}`;
    } catch { return `release ${id} has an unreadable release.json; ${update}`; }
  }
  return id && !dir ? `${releaseNowhere(id)}, so hb cannot tell whether the project has checks and records no check evidence; run hb doctor in the main checkout, or update this checkout` : null;
}
const checksNoneRefusal = (d) => `the active release declares checks: none in ${d.file} (${d.line}): the project's checks are judged outside the harness, so no check evidence can be recorded or claimed; ${NO_CHECK}`;

// In the default mode a confirmed missing branch stops creation, while an unreachable origin can still leave an idea.
export function assertRemoteBranch(branch, source) {
  if (call.route.key) assertTaskTarget(source ?? 'task', 'integration', branch);
  const found = remoteGit(['ls-remote', '--exit-code'], [`refs/heads/${branch}`]);
  if (found.status === 2 || (call.route.key && found.ok && !listedHeads(found.out).has(`refs/heads/${branch}`))) throw new Error(source
    ? `${routeName()} has no ${branch}. It is the integration of source task ${source}. If the local branch ${JSON.stringify(branch)} exists, push that exact branch to ${routeName()} under your existing authority. Or create the new task without --source-task to use the ledger defaults; leave source task ${source} unchanged.`
    : `${routeName()} has no ${branch}. If the local branch ${JSON.stringify(branch)} exists, push that exact branch to ${routeName()} under your existing authority. If the ledger default names the wrong branch, set the right one: hb task set integration <branch>`);
  if (call.route.key && !found.ok) throw new Error(fetchFailure(branch, found.err, call.route));
}

// The commands live in commands/<group>.mjs by what they do (DH-2298). The table keeps the order they had when they
// lived here; a command a group adds later goes after them.
const COMMAND_GROUPS = [setupCommands, editingCommands, groomingCommands, deliveryCommands, closingCommands, readingCommands, logCommands, rejoinCommands, retargetCommands];
const ORDER = `docs init role-default new split improvement intake lesson answer goal-fit fixes save edit record
record-batch findings jev-check adjudicate fast-lane fast-lane-diff interpret recheck-target
confirm-recheck confirm-tryout ready claim next brief start next-step set goals optimise decision heartbeat release
refresh close reopen direct landed pause resume accept backfill-acceptance reject scope-change
handover appoint-coordinator delegate redact groom-hold start-hold still-waits land-yes override list sizes report show
integration-fence integration-check path-ownership evidence paths status who history groom verify
migrate`.split(/\s+/);
export const commands = Object.fromEntries([...ORDER, ...COMMAND_GROUPS.flatMap(Object.keys)]
  .map((name) => [name, COMMAND_GROUPS.find((group) => Object.hasOwn(group, name))[name]]));

// --- result cache (DH-1272) ---

// list, show and status, run as the command itself, print a stored result when nothing it depends on changed: the script,
// the ledger commit, the project and route, the options, every listed ref, the release files the fast-lane proposal reads and the model that builds by default.
// An explicit --now, a --ref that is not a full commit id (DH-1578) or --out, and a status a write prints, are read afresh;
// loadLocal readers are never cached. A --ref commit is its own ledger commit; the listed refs key its ancestry check.
// shortcut: the git object store is not in the key, so an object fetched without any ref moving is seen only after a ref moves.
function cachedRead(name, read, opts) {
  const pinned = opts.ref !== undefined && isId(opts.ref);
  if (call.cmd !== name || opts.now !== undefined || (opts.ref !== undefined && !pinned) || opts.out !== undefined) return read(opts);
  const ledger = pinned ? opts.ref : readCommit(opts);
  if (!ledger) return read(opts);
  // Shared derived tasks are stored under the refs they were derived from, never under those of a branch that moved since.
  const listed = [...(keptModel(ledger)?.shared?.refs ?? refs(call.project, call.route))].map(([ref, sha]) => `${sha} ${ref}`).sort().join('\n');
  const options = Object.entries(opts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const key = sha256(JSON.stringify([ownHash(), ledger, call.project, call.route.key ?? null, name, options, sha256(listed), checksNoneSources(), defaultBuilder() ?? null]));
  const store = cache();
  let hit = store.result(key, Date.now());
  // A status --json from the store shows the time of this read; the lease limit keeps its expired flag true to it.
  if (hit !== null && name === 'status' && opts.json) {
    try { hit = `${JSON.stringify({ ...JSON.parse(hit), now: new Date().toISOString() }, null, 2)}\n`; } catch { hit = null; }
  }
  if (hit !== null) { out('stdout', hit); return; }
  const errors = () => call.stderr.filter((text) => text !== call.long).length;
  const [from, before] = [call.stdout.length, errors()];
  const validUntil = read(pinned ? opts : { ...opts, [LEDGER_COMMIT]: ledger });
  if (errors() === before) store.putResult(key, call.stdout.slice(from).join(''), validUntil ?? null);
}
for (const name of ['list', 'show', 'status']) commands[name] = cachedRead.bind(null, name, commands[name]);

// A decision belongs to a role: an actor without it is refused before any receipt is built, so nothing is written, as
// accepting and closing already do. `roles` names every role that may decide, with the holder each has in force.
// Who may make an owner decision, naming the owner in force and, when a handover moved the role off the owner field,
// that handover (DH-1110).
export function onlyOwner(model, t) {
  const { holder, via } = effectiveRoles(model, t).owner;
  const moved = holder !== (t.meta.owner ?? '') && via[holder];
  return `only the owner (${holder || 'unset'}) or a delegate it recorded may${moved ? `; the handover ${moved} moved the owner role from ${t.meta.owner} to ${holder}` : ''}`;
}

export function decides(model, id, actor, roles, verb) {
  const t = task(model, id);
  const named = withOwner(model, t);
  if (roles.includes('owner') && !named.meta.owner) throw new Error(`${id} has no owner yet: ${noOwner(model)}`);
  if (roles.some((role) => roleFor(model, t, role, actor.id))) return;
  if (roles.length === 1 && roles[0] === 'owner') throw refuse(`${actor.id} may not ${verb} ${id}; ${onlyOwner(model, named)}`);
  if (roles.length === 1 && roles[0] === 'po' && !holderOf(model, t, 'po')) throw refuse(`${actor.id} may not ${verb} ${id}; the PO field is empty: ${EMPTY_PO(id)}`);
  const who = roles.map((role) => `${role === 'po' ? 'the PO' : `the ${role}`} (${holderOf(model, t, role) || 'unset'})`);
  throw refuse(`${actor.id} may not ${verb} ${id}; only ${who.join(' or ')} or a delegate ${who.length > 1 ? 'either' : 'it'} recorded may`);
}

// A person's decision from the chat, as the command line gives it: their words or the recorder's own account of the decision
// (DH-2618, DH-2979), whichever was given; the command checks it against the project's keepQuotes (chatForm). Null when none is given.
export function chatWords(opts) {
  const form = opts.summary !== undefined ? 'summary' : 'words';
  if (form === 'summary' && opts.words !== undefined) throw refuse('give --words or --summary, never both; nothing recorded');
  const given = ['person', form, 'source'].filter((k) => opts[k] !== undefined);
  if (!given.length) return null;
  const bad = given.length < 3 || given.some((k) => typeof opts[k] !== 'string' || !opts[k].trim());
  // The refusal asks for the form the project takes; one with no ledger yet has the default.
  const kept = () => { try { return quotesKept(load(opts)); } catch { return true; } };
  if (bad && !kept()) throw refuse(`a person's decision from the chat needs ${SUMMARY_FORM} together, none blank; nothing recorded`);
  if (bad) throw refuse('a person\'s decision from the chat needs --person human:<name>, --words "<their exact words>" and --source "<where and when they said them>" together, none blank'
    + ' (with keepQuotes false, --summary "<your account of the decision>" in place of --words); nothing recorded');
  if (!/^human:\S+$/.test(opts.person)) throw refuse(`--person ${opts.person} is not a person: name them as human:<name>; nothing recorded`);
  return { person: opts.person, [form]: opts[form], source: opts.source };
}

// Refuses a person's decision in the form this project does not record: their words or a summary (keepQuotes). `field` names
// each form as the caller takes it: the command's option, or the key of a file.
export function chatForm(model, said, field = (f) => `--${f}`) {
  const problem = said && quotesProblem(model, said.summary === undefined ? 'words' : 'summary', field);
  if (problem) throw refuse(problem);
}

// The form and the two limits on a recorded person's decision, checked before anything is written: (a) the recording agent holds the
// coordinator role on the task; (b) the person holds `role`, the one the decision needs (a resume checks (b) itself).
export function chatLimits(model, id, actor, said, role, verb) {
  if (!said) return;
  if (id === '*') throw refuse('a person\'s decision from the chat is recorded for one task, never for the whole ledger (*); nothing recorded');
  chatForm(model, said);
  saidLimits(model, id, actor, said, role, verb);
}
// The two limits alone, for an acceptance, which checks the form only when it is not recorded already.
export function saidLimits(model, id, actor, said, role, verb) {
  if (!said) return;
  const t = task(model, id);
  if (actor.kind !== 'agent' || !coordinatorFor(model, t, actor.id)) throw refuse(`limit (a): ${actor.id} may not record ${said.person}'s ${said.summary === undefined ? 'words' : 'decision'} for ${id}; only an agent holding the coordinator role on ${id} (its coordinator field, a handover, a delegation or an appointment) may; nothing recorded`);
  if (role && !roleFor(model, t, role, said.person)) {
    const holder = holderOf(model, t, role);
    throw refuse(`limit (b): ${said.person} may not ${verb} ${id}; the decision needs the ${role === 'po' ? 'PO' : role} (${holder || 'unset'}) or a delegate it recorded; nothing recorded`);
  }
}

export function control(opts, type, fields, receiptTask, check) {
  const id = receiptTask ?? opts._[0];
  const actor = makeActor(opts, call.env);
  write(opts, actor, (model) => { if (id !== '*') task(model, id); return { message: `${type} ${id}`, changes: [newReceipt(type, id, typeof fields === 'function' ? fields(model, id, actor) : fields, actor, opts.role ?? 'coordinator')], ...(check && { check: (after) => check(after, id, actor) }) }; });
  print(opts, { id, type }, `recorded ${type} for ${id}`);
}

// One stderr note per other task a successful claim shares exact files with.
export function sharedNotes(id, shared) {
  const by = new Map();
  for (const s of shared) by.set(s.with, [...(by.get(s.with) ?? []), s.path]);
  for (const [other, files] of by) out('stderr', `note: ${id} shares ${files.join(', ')} with ${other}; integration lands them one at a time and merges the files\n`);
}

const HELP = `usage: task.mjs <command> [args]
  retarget <id>... --from OLD --to NEW --expect-ledger REV --as ACTOR [--json] [--confirm DIGEST --reason R]
                                       preview idle leaves at the full ledger commit from hb task list --json; confirm as each
                                       moving task's PO or delegate. Ideas stay ideas. Other moves need fresh review and READY.
  rejoin --trusted-source REMOTE --trusted-destination REMOTE --integration BRANCH --as ACTOR [--confirm DIGEST]
  docs refresh [--commit ref]          refresh the browser documents
  init [--prefix DH] [--initial-prefix DH] [--adopt]
                                       create or adopt the ledger and the backlog/ checkout; --prefix sets it while the ledger holds no task, --initial-prefix only when creating
  new --batch FILE [--po A] [--owner A] [--coordinator A] [--implementer A] --as ACTOR --json    create tasks in one ledger write from a JSON array of {title, description?, priority?, scope?, excluded?, plan?, acceptance?, dod?, environment?, permissions?, paths?, dependencies?, alias?} (priority: high, medium or low; acceptance, dod, paths and dependencies: arrays of one-line strings; dependencies: ids of tasks the backlog has, or the alias of an entry before it; alias: a name used only in this file), its roles set for every card by flags or project defaults
  new <title> [--source-task ID] [--priority high|medium|low] [--po A] [--owner A] [--coordinator A] [--implementer A] | save <id>
                                       add a task, its roles set by flags or project defaults; commit your edit of backlog/tasks/<file>;
                                       Open Questions and Implementation Notes are edited and saved without a new task version
  edit <id> --file changes.json [--expect-version <version>] --as <actor>
                                       change the parts of one card that a JSON object names, with no backlog/ folder needed: the keys
                                       of a new --batch entry but alias; a key left out leaves its part, a list replaces the whole list,
                                       an empty text or list empties the part; it counts as a save of the same edit; --expect-version
                                       (hb task show <id> --json prints it) refuses when somebody changed the card since you read it
  edit <id> --apply "<receipt>#<finding>[,...]" [--expect-version <version>] --as <actor>
                                       put in the exact words a reviewer gave with these findings (replace: [{"old", "new"}] on a finding
                                       of a grill or a task recheck), all or none; when nothing else changed since that check, the new
                                       version needs no second check; hb task findings <id> prints the command with what can go in now
  split <parent> --run RUN --as <po-or-coordinator>
                                       create the child tasks of a settled groom run's last-round split drafts in one write
  role-default <role> <value> | <role> --clear  set or clear a default as a human
  lesson <text> [--task ID] [--source-task ID] add a dated line to a task's Implementation Notes (version and stage stay),
                                       or, without --task, create an IDEA labelled improvement, with the project's role defaults
  lesson <text> --task ID --answers <finding ref> --as <po>
                                       the PO's (or a delegate's) answer to an open task finding or a remark listed as advice:
                                       a "PO answer to <ref>:" line and an answer receipt that settles it (an advice remark then
                                       shows as answered); the builder reads it as binding guidance
  answer <id> --question <n> --decision <text> [--person human:<name> --words W|--summary S --source WHERE] --as <po, owner or coordinator>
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
  path-ownership <id> <path...> [--prospective] [--json]
                                       check a file, a folder such as src/ or ./src, or '.' for the root against current claims
                                       for unclaimed IDEA, REFINING or READY work, add --prospective for an advisory preview
                                       with the task, stage, ledger commit and matching held paths. Neither form reserves files or authorizes edits.
  paths <id> <path...> [--json]        replace only the paths of a groomed, READY or claimed task (coordinator or PO);
                                       one path-change receipt lets its grills, rechecks, READY approvals and claim keep counting
  evidence <id>... --file <path> [--file <path>...] | evidence <id> [--json] | evidence <id> --show <sha256>
                                       keep UTF-8 text files with the task (coordinator, PO, owner or a delegate; 256 KiB a file,
                                       1 MiB a call; no credential, absolute path or e-mail address) and print each reference
                                       evidence/<id>/<sha256> for a decision's --channel; with several tasks named, each keeps
                                       the same files in one write, or none does; list one task's, or print one file's bytes;
                                       evidence is text only: hb deliverables protect keeps a picture
  groom [<id>] | who | history [<id> | --task <id>] [--actor A] | verify
  sizes [--json]                       read only: estimated and delivered size of each DONE task, from the last fetched ledger
                                       --counts <file> keeps the delivered counts of each verified range in <file> and diffs
                                       only the ranges not kept there; it writes that file and refreshes hb's cache folder,
                                       so the next call works out only what changed; without --counts nothing is written
  report [--json] [--since <iso>] [--now <iso>]
                                       read only: what needs you, what finished, active claims and what is ready, for hb report
  reads [--json] [--no-fetch] -- <read> [-- <read>]...
                                       read only: several reads (list, who, verify, brief, start, goals show, optimise list,
                                       history, show, status, report) in one process on one ledger model; prints {"results":
                                       [{args, status, stdout, stderr}]}, each read answering as it would alone at
                                       the ledger commit its first read resolved, except report, which reads the current
                                       tip; --no-fetch adds it to each
  record <id> <type> --file f.json     grill, recheck, adjudication, review, verify, run, draft, ...
                                       on success, copy the ledger path after "receipt:" or read the receipt field with --json
                                       for grill and review, give each finding a nonblank string in text. A body alone is refused.
  record --example <type>              print a --file payload for one of the eleven record types; no ledger or actor needed
                                       (--out <file> writes it; a type with its own command is refused)
  record-batch --file batch.json       several receipts in one commit, idempotent per run and node; expect: {task: {version, batchBaseline, reviewedHead}} refuses the batch if those moved
  findings <id> [--subject task|code] [--json]
                                       open material findings, advice and the command to apply exact words to the task (read only)
                                       for missing explanations, read displayText before text in JSON. Advice uses text.
                                       Match the receipt in hb task history <id> --json. Open the local receipt with
                                       git show "<ledger>:<receipt>" using the findings revision and path without #ID.
  integration-check <id> --base SHA --head SHA [--json]
                                       would a verify of base..head pass the ACCEPTANCE range rules (read only)
  integration-check --batch JSON --json
                                       check 1 to 128 ordered {id,base,head} ranges on one fresh ledger (JSON array, at most 20 KiB)
  jev-check <id> --for adjudication|acceptance [--image FILE ...] [--json]
                                       ask Jev for a second opinion; writes nothing (read only)
  adjudicate <id> --run R --subject S --proposal F --digest D --artifacts DIR
                                       record a confirmed hornbook-adjudicate proposal (coordinator)
  recheck-target <id> --subject task|code [--head SHA] [--covered RECEIPT] [--expect-version V]
                                       the selected findings and coverage a hornbook-recheck run captures (read only);
                                       a code target adds its merges and the latest proof of a full read (--covered revalidates one)
  confirm-recheck <id> --run R --subject task|code --target V|SHA --proposal F --digest D --artifacts DIR
                                       record a confirmed hornbook-recheck proposal (coordinator)
  confirm-tryout <id> --run R --proposal F --digest D [--set-aside JSON]
                                       record a confirmed hornbook-tryout list (coordinator); hb run --check calls it
  ready <id> --channel "<PO words>" [--decline]
  ready <id> ... --expect-version V    refuses, writing nothing, if the task is no longer at version V
  ready <id> ... --unless-held         refuses an approval, writing nothing, if the task is under a start hold
  ready|accept|reject|resume <id> ... --person human:<name> --words "<their words>" --source "<where and when>"
                                       the task's coordinator records a person's decision from the chat (with keepQuotes false,
                                       --summary "<your account of the decision>" replaces --words here, on answer and on
                                       delegate, and is shown as a summary, never as their words); it counts as that
                                       person's when the recorder holds the coordinator role on the task (limit a) and the
                                       person holds the role the decision needs (limit b); --channel may then be omitted
  delegate <task|*> --role R --delegate <actor> --person human:<name> --words "<their words>" --source "<where and when>"
                                       the coordinator records a person's delegation from the chat: limits (a) and (b) as
                                       above, the person holding the role; for * the words, summary or source name the delegate
  close <id>... --kind declined|duplicate|obsolete|not-a-fit --reason "<one sentence>" [--of <id>]
                                       the PO closes tasks for good, in one write: stage CLOSED, out of list, next and
                                       the brief's open counts; --of names the task a duplicate repeats
  reopen <id>... --channel "<PO words>"  the PO reopens closed tasks, each back at the stage it had
  direct <id> --range <base>..<head> --implementer <actor> | direct --from <file> --checks <file> --channel "<words>"
                                       the PO, owner or a delegate records tasks delivered outside the workflows, each with
                                       its range, implementers, a ledger review of that range and passed checks, in one write, marked
                                       direct; each goes to ACCEPTANCE for the owner. Run it as hb task direct
  direct --preflight <id>...           read only: whether --as may record each task directly, who may (delegates included), and what
                                       is open now: dependencies not named here too, undecided findings and accepted defects
                                       awaiting repair, with the review range they were judged for; exits 1 when it cannot
                                       record one of them
  landed <id>... --on <branch> --commit <sha> [--pr <url>] --channel "<words>" [--same-tree]
                                       the coordinator, PO or a delegate records that tasks at DONE later landed on another branch by
                                       this full commit id on origin's branch (after a squash or rebase merge, the merge commit):
                                       one landing receipt each, in one write; stage, version and acceptance stay; a repeat writes nothing
                                       on a private workflow route the commit must also contain the accepted integration commit, or with
                                       --same-tree have the tree of it or of a later private integration commit that contains it (a release
                                       commit); the receipt names its test and the private commit compared and goes to the private ledger
  list [--closed | --all]              closed tasks are left out; --closed lists only them, --all every task
  claim <id> | claim <id> --on <first task, reviewed but not landed> | next | heartbeat <id> | release <id> --reason R
  refresh <id> [--drift] [--no-push]   merge the workflow remote's integration target into a stale task branch after a release;
                                       only the claimant, coordinator or PO pushes it, without force; --no-push keeps the merge;
                                       --drift also merges newer target commits into a branch already on the active release
  next --parallel <n>                  propose up to n tasks to run at once (read only, needs no actor)
  groom-hold <id> --reason "<why>" [--clear]
                                       the coordinator or PO holds a REFINING task from automatic grooming (hb pump, hb deliver,
                                       the brief's refine plan) until --clear; it blocks no record written by hand
  redact --strings <file> [--yes]     the default coordinator or PO replaces line n of the file with <private-n> in every
                                       commit of the ledger; a preview by count without --yes, a forced push with a lease
                                       with it; every other clone must then be cloned again (hb guide redact)
  start-hold <id> --reason "<why>" [--until <task>] [--clear]
                                       the coordinator or PO holds a REFINING or READY task from the pump's READY approval
                                       and the automatic claim (hb pump, hb task next, the brief's claim plan) until
                                       --clear or until the --until task is DONE or CLOSED; it blocks no record written by hand
  still-waits <id> --reason "<one sentence>"
                                       the coordinator or PO records that they checked why a paused or held task waits and
                                       that it still holds: hb brief names the task again after a week; nothing else changes
  accept-upgrade --file <file>         hb upgrade --accept runs this: one record of who accepted that the new release moves
                                       tasks to another stage, and why; the coordinator or PO of each moved task may
  land-yes <id>@<commit>...            the coordinator says that they read the reviewed change of each named task, so that
                                       hb pump --land may land it where pump.landAfterYes in hornbook.json is true; it counts
                                       for that commit only, accepts nothing and changes no gate
  land-yes <id> --take-back --reason "<why>"
                                       the coordinator takes that yes back when a doubt comes up: a landing hb pump --land prepared
                                       is not pushed until land-yes <id>@<commit> gives the yes again
  fast-lane <id> --attest observable | --attest signs | --full
                                       coordinator or PO selects after inspecting criteria (observable), selects an eligible
                                       proposal under auto (signs), or returns to the full route
  fast-lane-diff <id> [--attest eligible --digest SHA256 [--reason "<why>"]]
                                       inspect the reviewed diff, then attest its eligible contents and exact digest; a
                                       support-cap overage needs --reason, a source-cap overage cannot be attested
  set parallel.max|integration|fastLane|taskLimits|maxRunChars <value> [--channel "<why>"]
                                       backlog-wide settings in the ledger's hb.json; a person, the owner (an agent owner
                                       default) or a ledger-wide owner delegate changes every setting; an agent passes --channel
                                       and the commit names its role or delegation; any other agent is refused
  set taskSize small|large             how large a task may be; unset, it follows the model that builds: large for a frontier
                                       model, else small; a card's own taskSize wins (hb guide task-size); who may: a
                                       person, the owner, or a holder of any ledger-wide delegation, as for fastLane
  set taskLimits '{"large":{"supportFiles":60}}'
                                       the project's own numbers for small, large or both, any of criteria, checks, planSteps,
                                       sourceFiles, sourceLines, supportFiles, supportLines, characters; it replaces the whole
                                       setting, a name left out has hb's number and {} removes all; who may: as for taskSize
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
  set parallel.sequences '["migrations/","db/migration/V"]'
                                       folders of numbered files, each entry what stands before the number: tasks that name
                                       such a folder never block each other there, and hb lane prep merges the lowest number
                                       first and gives one that comes too late the next number (hb guide numbered-files);
                                       who may: as parallel.additive
  set pumpConfirm true|false           on when unset: hb pump run by a task's PO or a PO delegate confirms an adjudication that
                                       rejects every finding and records READY, unless the text has parts no independent
                                       reviewer has read; opt out with hb task set pumpConfirm false;
                                       who may: as the set line above, or a ledger-wide PO delegate; hb brief shows whether
                                       the value is defaulted or stored
  set keepQuotes true|false            on when unset: handover and every command with --person record the person's exact words; false:
                                       they record the recorder's summary of the decision instead; who may: as parallel.max
  set admission declared|auto          auto (the default when unset): hb deliver admits launches below parallel.max, and a landing
                                       at any number of builds; declared: every new launch needs a typed --admission; opt out
                                       with hb task set admission declared; who may: as parallel.max
  role-default <role>=<value> --channel  the owner agent (or a ledger-wide owner delegate) changes and clears po, coordinator and implementer
  role-default <role>=<host>:<name>... --person human:<name> --words "<their words>" --source "<where and when>"
                                       the coordinator default records the project's human owner's chat words to move po,
                                       owner, coordinator and implementer to agents, in one call (limits a and b);
                                       with keepQuotes false, --summary "<your account of the decision>" replaces --words, and
                                       --channel holds a summary too, never a quotation
  accept <id> --channel C [--expect-version V --expect-verify FILE|SHA [--expect-integrated SHA]]
    --expect-verify takes the current receipt path or its full integrated commit; use the path if the commit is ambiguous.
                                       accept; the bound form refuses if the task, verify or integrated result moved
  accept --batch FILE --as <actor>     accept several tasks in one write, all or none, from a JSON array of {task, version, verify,
                                       integrated, channel | person, words (keepQuotes false: summary) and source, scope?, residuals?}: each entry holds the
                                       values and the text of its own decision; the same file again adds only what is missing
  reject <id> --to STAGE --reason R --channel C
  backfill-acceptance --as <actor>     set every task's ticks and Final Summary record from its owner decision, in one commit
  interpret <id> --run R --question Q (--criterion N --answer A [--criterion M --answer B ...] --widen-scope no | --done D) --as <po>
                                       refuses, with nothing written, an --answer or --done that hb would change: a path, an
                                       address or a secret in it would be replaced; write that part another way
  pause <id> --reason R
    a pause is lifted only by a person; on a task whose po and owner are agents, its coordinator records the human owner's decision from the chat with hb task resume <id> --person human:<name> --words "..." (keepQuotes false: --summary "...") --source "..."
    a doubt about a landing needs no pause: its coordinator runs hb task land-yes <id> --take-back --reason "<why>" and gives the yes again without a person
  resume <id> --channel C | scope-change <id> --reason R [--regrill]
  handover <task...|'*'> --authorization FILE --as <appointed-agent>
                                       '*' includes DONE and CLOSED. Explicit IDs and '*' need no confirmation.
  handover open --authorization FILE --as <appointed-agent> --dry-run [--json]
  handover open --authorization FILE --as <appointed-agent> --confirm TOKEN
                                       Only open takes --confirm. Use open alone and "tasks": ["open"] in FILE.
                                       Review unfinished tasks including pauses, retained claims and role changes.
                                       For a nonempty preview replace --dry-run with --confirm TOKEN. If stale, preview again.
                                       open gives no all-task powers and changes no defaults. Upgrade readers before relying on it.
                                       For every form FILE is JSON with human owner, agent delegate, roles, tasks, source
                                       and words (the owner's exact words) or, with keepQuotes false, summary of the decision.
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
  --dry-run   preview without writing. Usually shows files, receipts, refs and stages. handover open shows roles and claims instead.
  An option or a word a command does not read is refused; --name=value works, and a text that begins with dashes goes after --`;

// One example for each backlog command a session uses most; help <command> prints it under the command's lines.
const EXAMPLES = {
  retarget: 'hb task retarget APP-3 APP-4 --from main --to release/next --expect-ledger REV --as claude:coord --json\nconfirm: hb task retarget APP-3 APP-4 --from main --to release/next --expect-ledger REV --as human:pat --confirm DIGEST --reason "Phase one"',
  start: 'hb task start --as claude:coordinator',
  'next-step': 'hb task next-step APP-3 --as codex:worker-1',
  redact: 'hb task redact --strings private-strings.txt --as claude:coordinator',
  'role-default': 'hb task role-default po human:pat --channel "chat 2026-11-11: I am the product owner" --as human:pat',
  who: 'hb task who',
  set: 'hb task set admission auto --channel "chat 2026-11-17: one delivery call builds and integrates" --as human:pat',
  new: 'hb task new "Rate-limit the export endpoint" --as claude:coordinator',
  save: 'hb task save APP-3 --as claude:coordinator',
  edit: 'hb task edit APP-3 --file changes.json --expect-version <version> --as claude:coordinator (changes.json: {"scope": "- The new scope.", "acceptance": ["The page opens"]})',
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
  'path-ownership': 'hb task path-ownership APP-3 art/a.csv book/p.txt --prospective --json',
  findings: 'hb task findings APP-3 --subject task --json',
  evidence: 'hb task evidence APP-3 --file rerun.log --as claude:coordinator (then cite evidence/APP-3/<sha256> in --channel); for several tasks: hb task evidence APP-3 APP-4 --file rerun.log --as claude:coordinator',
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
// outside: nothing names the project; it is only the folder the script was started in.
// live: the tasks of the project's runs that have not ended, which hb passes in-process for direct; never read from the environment.
// answers: what hb just asked Git about this checkout and its remotes (remoteAnswers in lib/remotes.mjs), in-process only too.
function begin({ project, env = process.env, cwd = process.cwd(), stdout, stderr, notice, live, answers, keepModel, batch, outside } = {}) {
  call = { project, env, cwd, stdout: [], stderr: [], writers: { stdout, stderr, notice }, status: 0, store: null, cmd: null, live, keepModel, batch, outside, cleaned: [], saves: false };
  setGitEnv(env);
  setRefNotice((line) => out('stderr', `${line}\n`));
  clearRefs();
  openRemoteMemo(answers);
}

// Parses the arguments and returns the command to run, or null when the help already answered the call.
function prepare(args, sync) {
  if (!call.project) throw new Error('the project is missing: pass options.project');
  const opts = parseTaskArgs(args);
  // Help is a flag, so it prints the usage in place of a command; an option value equal to --help stays a value.
  if (opts.help) { out('stdout', `${helpOf(opts._[0]) ?? HELP}\n`); return null; }
  for (const k of ['file', 'out', 'proposal', 'artifacts', 'counts', 'strings']) if (typeof opts[k] === 'string') opts[k] = path.resolve(call.cwd, opts[k]);
  // hb takes --project off the line before this script starts, and hands it on for a corrected command to repeat (DH-3072).
  call.typed = call.env.HB_TYPED_PROJECT ? [...args, '--project', call.env.HB_TYPED_PROJECT] : args;
  const cmd = call.cmd = opts._.shift();
  call.sub = opts._[0];
  // help is asked for, not a mistake: it exits 0; help <command> prints that command alone.
  if (cmd === 'help') {
    const one = opts._[0] === undefined ? HELP : helpOf(opts._[0]);
    if (!one) { out('stderr', `task: no backlog command ${opts._[0]}; every command follows\n`); call.status = 1; }
    out('stdout', `${one ?? HELP}\n`);
    return null;
  }
  // DH-3065: the whole list is behind hb task help; a missing or mistyped word gets the way on.
  if (!cmd) throw new Error('name a command, for example hb task list, or hb task show <id>; hb task help lists every command');
  if (!Object.hasOwn(commands, cmd)) {
    const near = nearest(cmd, Object.keys(commands));
    const right = noteCommand(cmd, opts._, { task: opts.task, as: opts.as, project: call.env.HB_TYPED_PROJECT }) ?? (near && retypeTask(opts, call.typed, { 0: near }));
    throw new Error(`no backlog command ${cmd}; ${right ? `run ${right}; ` : ''}hb task help lists every command`);
  }
  // Started directly in a folder that is no project, the script never works on the one it lies in (DH-2937).
  if (call.outside && noHarnessProject(call.project)) throw Object.assign(new Error(NO_HARNESS_LINE), { plain: true });
  // A word or an option the command does not read is refused before any path, remote or ledger is looked at (DH-2700).
  checkTaskArgs({ ...opts, _: [cmd, ...opts._] });
  cleanTyped(cmd, opts);
  // Before anything is fetched; the other writers come to the same guard (DH-3071).
  if (recorded() && taskWritesWorkflowRefs(args)) guardReadOnly();
  if (sync && cmd === 'groom') throw new Error('groom loads project rule modules, so it runs only through run(), not runSync()');
  // A project holding both names of its settings or pin file is refused before any command runs.
  assertStoreSeparate(call.project, call.env.HB_HOME ?? os.homedir());
  const config = workflowConfig(call.project, git);
  call.manifestError = config.manifestError;
  call.primary = config.primary;
  call.routeMismatch = !!config.routeMismatch;
  // A pinned origin snapshot may be read with GIT_DIR from a folder without .git, as hb clean did before DH-1906.
  const pinnedSnapshot = config.alias === 'origin' && cmd === 'list' && opts.ref && !commonDir(call.project);
  if (!pinnedSnapshot) guardWorkflowGitContext(call.env);
  if (config.alias !== 'origin') {
    if (call.project !== config.checkout) assertStoreSeparate(config.checkout, call.env.HB_HOME ?? os.homedir());
    setGitEnv({ ...call.env, ...quietRouteTrace });
  }
  guardWorkflowRemote(config.alias, `task ${cmd}`, cmd !== 'direct');
  call.route = resolveWorkflowRoute(call.project, config, git, call.env);
  if (config.alias !== 'origin') call.project = config.checkout;
  // From the ref the project's workflow remote keeps here, which every copy that has read the backlog holds; no fetch.
  checkTaskId([cmd, ...opts._], opts, (id) => rightId(id, () => git(call.project, ['show', `${call.route.ref(BRANCH)}:config.yml`], { allowFail: true, raw: true }).out), call.typed);
  manifestName(call.project); lockName(call.project); stateName(call.project);
  fetchWindow(call.env);
  return () => {
    let done;
    try { done = commands[cmd](opts); } catch (e) { if (e.dryRun) tellCleaned('would save'); throw e; }
    tellCleaned(opts.dryRun ? 'would save' : 'saved');
    return done;
  };
}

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
      checkTaskArgs({ ...opts, _: ['reads'] });
      if (opts._.length || !batch.length) throw new Error('usage: reads [--json] [--no-fetch] -- <read> [-- <read>]...');
      for (const r of batch) {
        const [cmd, sub] = parseTaskArgs(r)._;
        if (!BATCH_READS.has(cmd) && !BATCH_READS.has(`${cmd} ${sub}`)) throw new Error(`reads runs only ${[...BATCH_READS].join(', ')}; refused: ${r.join(' ') || '(empty)'}`);
      }
      const { project, env, cwd, live, outside } = options;
      kept = null; // a batch starts from the ledger and repository as they are now
      batchCommit = null;
      const results = batch.map((r) => ({ args: r, ...runSync(opts.noFetch && !r.includes('--no-fetch') ? [...r, '--no-fetch'] : r, { project, env, cwd, live, outside, keepModel: 'reads', batch: true }) }));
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
  // No top-level await, which would keep hb from loading this file at once. A command that never settles exits 1.
  process.exitCode = 1;
  // The project HB_PROJECT names, else the one this script lies in when started there, else the folder it is started in.
  const own = path.resolve(HERE, '../..'), cwd = process.cwd();
  const named = process.env.HB_PROJECT ?? (within(fs.realpathSync(cwd), own) ? own : undefined);
  run(process.argv.slice(2), {
    project: named ?? cwd, outside: named === undefined, env: process.env, cwd,
    stdout: (s) => process.stdout.write(s), stderr: (s) => process.stderr.write(s),
    // On Windows process.stderr can hold a text back until the work ends; this line is of use only before that.
    notice: (s) => { try { fs.writeSync(2, s); } catch { process.stderr.write(s); } },
  }).then((res) => { process.exitCode = res.status; });
}
