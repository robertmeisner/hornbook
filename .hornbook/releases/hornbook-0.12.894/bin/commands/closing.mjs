// hb task commands for acceptance and roles: accept, backfill-acceptance, reject, close, reopen, handover, appoint-coordinator and delegate (DH-2298).
// Shared state and helpers come from task.mjs, which imports this module: read them only inside functions, never at load.
import { authorizationForm, authorizationProblems, authorizationStatement, freezeSelection, handoverRequest, handoverType, isOpenSelection, recordTasks, selectionRecord } from '../lib/handover.mjs';
import { openPreview, openPreviewText, reviewOpen } from '../lib/handover-open.mjs';
import { STATUSES, canonical } from '../lib/format.mjs';
import { refuse } from '../lib/groom.mjs';
import { buildSplits, splitWarning } from '../lib/build-split.mjs';
import { gapText, landingGaps, unknownText } from '../lib/landing-gap.mjs';
import { CLOSED, CLOSE_KINDS, STAGE, countedReceipts, decider, delegationHolds, namesDelegate, effectiveRoles, handoverAuthority, roleHolder, makeActor, noOwner, ownerOf, ownerWide, quotesForm, quotesProblem, takenBack, validateReceipt, withOwner } from '../lib/state.mjs';
import { applyView, decisionOf, recordOf } from '../lib/acceptance.mjs';
import { CHANNEL_SUMMARY, wordsForm } from '../lib/next-step.mjs';
import { call, chatForm, chatLimits, chatWords, cleanText, commands, decides, EMPTY_PO, holderOf, idOrder, LEDGER_COMMIT, load, newReceipt, onlyOwner, openTasks, out, ownerInForce, print, printNext, readJson, roleFor, roleReceipts, saidLimits, task, write } from '../task.mjs';

// The refusal of a delegation that would count on no task (DH-2200): an agent appointing itself is sent to the handover,
// anyone else to the holder's own delegation or the form that records it from the chat; never to acting as a person.
function grantsNothing(scope, role, actor, delegate, holder, form) {
  const arg = scope === '*' ? "'*'" : scope, of = scope === '*' ? 'on any task' : `of ${scope}`;
  if (delegate === actor.id) return `the delegation would count on no task: ${actor.id} may not give itself the ${role} role ${of}; a delegation counts only from the person who holds the role. With that person's written authorization, record it with hb task handover ${arg} --authorization <file> --as ${actor.id}; nothing recorded`;
  const person = /^human:\S+$/.test(holder) ? holder : 'human:<holder>';
  return `the delegation would count on no task: ${actor.id} does not hold the ${role} role ${of} as a person${/^human:/.test(holder) ? ` (${holder} holds it)` : ''}; only the person who holds it delegates it. A coordinator records that person's ${form === 'summary' ? 'decision' : 'words'} with hb task delegate ${arg} --role ${role} --delegate ${delegate} ${wordsForm(person, '<the coordinator>', form)}${role === 'coordinator' ? '; or record an owner-backed appointment with hb task appoint-coordinator' : ''}; nothing recorded`;
}

// The derived task, for a close or a reopen: refused for a parent and for anyone but the task's PO or a delegate.
function poDecides(model, id, actor, verb) {
  const t = task(model, id);
  const kids = model.children.get(id);
  if (kids) throw refuse(`${id} is a parent task; ${verb} its children instead: ${kids.join(', ')}`);
  if (!roleFor(model, t, 'po', actor.id)) {
    const holder = holderOf(model, t, 'po');
    throw refuse(holder
      ? `${actor.id} may not ${verb} ${id}; only the PO (${holder}) or a delegate it recorded may`
      : `${actor.id} may not ${verb} ${id}; the PO field is empty: ${EMPTY_PO(id)}`);
  }
  return model.derived(id);
}

// Judges one acceptance on the ledger one write attempt reads, for the single form and for each entry of a file (DH-2717):
// throws when it does not hold, else returns the receipt to write, null when this decision is recorded already, and the
// note about a direct record. `expected` holds the values of a bound decision; null for a plain one. `field` names a key of
// the decision in a refusal, as the entry of a file; without it as the command's option.
function judgeAccept(model, actor, { id, expected, said, channel, scope = 'as reviewed', residuals = 'none', field }) {
  // Who decides: the person whose decision is recorded, else the actor (lib/state.mjs, decider).
  const who = decider({ actor, said });
  task(model, id);
  // The owner field, or the project's owner default while the field is empty (lib/state.mjs, ownerOf).
  const t = withOwner(model, model.tasks.get(id));
  if (!effectiveRoles(model, t).owner.holder) throw new Error(`${id} has no owner yet: ${noOwner(model)}`);
  saidLimits(model, id, actor, said, 'owner', 'decide');
  const globals = model.receipts.get('*') ?? [];
  const { valid } = countedReceipts(model, id);
  // A direct record (hb task direct) is accepted the way a verify receipt is.
  const evidence = (r) => r.type === 'verify' || r.type === 'direct';
  const verify = valid.filter(evidence).at(-1);
  if (!verify) throw new Error(`${id} has no verify receipt to accept`);
  // Who recorded a direct delivery accepts it only as the owner or the owner's ledger-wide delegate, and says so.
  let note = null;
  if (verify.type === 'direct' && verify.actor.id === who.id) {
    if (who.id !== roleHolder([...globals, ...valid], 'owner', t) && !ownerWide(globals, who, t)) throw new Error(`${who.id} recorded ${id} as delivered directly and may not also accept it; the owner (${roleHolder([...globals, ...valid], 'owner', t)}) or a delegate holding the owner's delegation for every task accepts it`);
    note = `the direct record ${verify.file} and this acceptance are by the same ${who.id === roleHolder([...globals, ...valid], 'owner', t) ? 'owner' : "ledger-wide delegate of the owner"}, ${who.id}`;
  }
  // A bound decision names the task version and verify it assessed. Every check reads the base of this write
  // attempt, so a retry after another clone advanced the ledger refuses instead of deciding on unseen evidence.
  if (expected) {
    if (model.derived(id).condition === 'PAUSED') throw new Error(`${id} is paused; an owner decision counts only after the task is resumed`);
    if (t.version !== expected.version) throw new Error(`${id} is at version ${t.version}, not the expected ${expected.version}; read the current task and decide again`);
    const matches = /^[0-9a-f]{40}$/.test(expected.verify) ? valid.filter((r) => evidence(r) && r.integrated === expected.verify) : valid.filter((r) => evidence(r) && r.file === expected.verify);
    if (matches.length !== 1 || matches[0].file !== verify.file) throw new Error(`the verify to accept is ${verify.file}, not the expected ${expected.verify}; read the current evidence and decide again`);
    if (expected.integrated !== undefined && verify.integrated !== expected.integrated) throw new Error(`the integrated result is ${verify.integrated}, not the expected ${expected.integrated}; read the current evidence and decide again`);
    if (!roleFor(model, t, 'owner', who.id)) throw new Error(`${who.id} may not decide ${id}; ${onlyOwner(model, t)}`);
    // A retry of the same decision after its own write finds it and writes nothing twice.
    if (valid.some((r) => r.type === 'owner-decision' && r.outcome === 'accept' && r.actor.id === actor.id && JSON.stringify(r.said) === JSON.stringify(said ?? undefined) && r.verify === verify.file
      && r.taskVersion === expected.version && r.channel === channel && (r.scope ?? 'as reviewed') === scope && (r.residuals ?? 'none') === residuals)) return { receipt: null, note };
  }
  // Only a new decision takes the project's form now; one recorded before the setting changed was found above (DH-2985).
  chatForm(model, said, field);
  return { note, receipt: newReceipt('owner-decision', id, { outcome: 'accept', verify: verify.file, taskVersion: t.version, channel, scope, residuals, ...ownerInForce(model, model.tasks.get(id)), ...(note && { note }), ...(said && { said }) }, actor, 'owner') };
}

const shortOfDone = (d) => (d.stage === 'DONE' ? null : `${d.id} is at ${d.stage}, not DONE: ${d.gates.find((g) => !g.ok)?.reasons.join('; ') || d.condition || 'the acceptance does not count'}`);

// --- accept --batch FILE (DH-2717) ---

const ENTRY_BOUND = ['version', 'verify', 'integrated'];
const ENTRY_SAID = ['person', 'words', 'summary', 'source'];
// A person's own words stay exact; the other texts are cleaned as the options of the single form are.
const ENTRY_TEXTS = ['channel', 'summary', 'source', 'scope', 'residuals'];
const ENTRY_KEYS = ['task', ...ENTRY_BOUND, 'channel', ...ENTRY_SAID, 'scope', 'residuals'];
// The options that decide for one task; beside --batch each entry carries its own.
const ONE_TASK = ['expectVersion', 'expectVerify', 'expectIntegrated', 'channel', ...ENTRY_SAID, 'scope', 'residuals'];

// What is wrong with the form of one entry, or null.
function acceptEntryProblem(entry, i, entries) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'must be an object';
  const unknown = Object.keys(entry).find((key) => !ENTRY_KEYS.includes(key));
  if (unknown !== undefined) return `unknown key ${JSON.stringify(unknown)}; the keys are ${ENTRY_KEYS.join(', ')}`;
  const blank = ENTRY_KEYS.find((key) => (entry[key] !== undefined || key === 'task' || ENTRY_BOUND.includes(key)) && (typeof entry[key] !== 'string' || !entry[key].trim()));
  if (blank) return `${blank} must be a nonblank string`;
  if (!/^[0-9a-f]{40}$/.test(entry.integrated)) return 'integrated must be a full 40-character commit id';
  const said = ENTRY_SAID.filter((key) => entry[key] !== undefined);
  if (entry.channel !== undefined && said.length) return 'give channel or person, words (or summary) and source, never both';
  if (entry.words !== undefined && entry.summary !== undefined) return 'give words or summary, never both';
  if (entry.channel === undefined && said.length < 3) return 'needs its own words: channel, or person, words (with keepQuotes false, summary) and source together';
  if (said.length && !/^human:\S+$/.test(entry.person)) return `person ${entry.person} is not a person: name them as human:<name>`;
  return entries.findIndex((e) => e?.task === entry.task) < i ? 'the task is named twice' : null;
}

function acceptBatch(opts) {
  if (opts._.length || ONE_TASK.some((key) => opts[key] !== undefined)) throw new Error('usage: accept --batch FILE --as <actor>; each entry of the file names its own task, values and decision, so no task id and no option that decides for one task goes with it; nothing recorded');
  const entries = readJson(opts.batch, 'batch');
  if (!Array.isArray(entries) || !entries.length) throw new Error('batch must be a nonempty array of acceptances; nothing recorded');
  const faults = entries.flatMap((entry, i) => {
    const problem = acceptEntryProblem(entry, i, entries);
    return problem ? [`batch entry ${i + 1}${typeof entry?.task === 'string' ? ` (${entry.task})` : ''}: ${problem}`] : [];
  });
  if (faults.length) throw new Error(`${faults.join('; ')}; nothing recorded`);
  entries.forEach((entry, i) => {
    for (const key of ENTRY_TEXTS) if (entry[key] !== undefined) entry[key] = cleanText(entry[key], `batch entry ${i + 1} (${entry.task})`, key);
  });
  const actor = makeActor(opts, call.env);
  let judged = null;
  const res = write(opts, actor, (model) => {
    judged = { receipts: new Map(), notes: [], stages: new Map() };
    const refusals = new Map();
    for (const { task: id, version, verify, integrated, channel, person, words, summary, source, scope, residuals } of entries) {
      const said = person === undefined ? null : { person, ...(summary === undefined ? { words } : { summary }), source };
      try {
        const { receipt, note } = judgeAccept(model, actor, { id, expected: { version, verify, integrated }, said, channel: channel ?? source, scope, residuals, field: (key) => key });
        if (receipt) judged.receipts.set(id, receipt);
        if (note) judged.notes.push(note);
      } catch (e) { refusals.set(id, e.message); }
    }
    // Every task must be DONE on the ledger this write leaves, one recorded earlier included.
    const check = (after) => {
      for (const { task: id } of entries) {
        if (refusals.has(id)) continue;
        const d = after.derived(id), short = shortOfDone(d);
        if (short) refusals.set(id, short); else judged.stages.set(id, d.stage);
      }
      if (refusals.size) throw refuse(`nothing recorded; ${refusals.size} of ${entries.length} acceptances do not hold:\n${entries.filter((e) => refusals.has(e.task)).map((e) => `  ${e.task}: ${refusals.get(e.task)}`).join('\n')}`);
    };
    if (!judged.receipts.size) { check(model); return null; }
    return { message: `Owner accepts ${[...judged.receipts.keys()].join(', ')}`, changes: [...judged.receipts.values()], check };
  });
  for (const note of judged.notes) out('stderr', `note: ${note}\n`);
  const tasks = entries.map(({ task: id }) => ({ id, stage: judged.stages.get(id), recorded: judged.receipts.has(id) }));
  print(opts, { tasks, ledger: res.commit }, tasks.map((t) => `${t.id} ${t.stage}${t.recorded ? '' : ' (recorded already)'}`).join('\n'));
}

export default {

  // The PO closes one task or several for good, with one kind and one reason, in one ledger write: the tasks leave
  // list, next and the brief's open counts, and their files and receipts stay. A task with no claim is closed at any
  // stage before ACCEPTANCE, paused or not (the ledger counts the receipt while a task is paused); a claimed task is
  // released first, and a task at ACCEPTANCE or DONE has its work integrated and is left to its owner.
  close(opts) {
    const ids = [...new Set(opts._)];
    const actor = makeActor(opts, call.env);
    if (!ids.length || !CLOSE_KINDS.includes(opts.kind) || !String(opts.reason ?? '').trim()) throw new Error(`usage: close <id>... --kind ${CLOSE_KINDS.join('|')} --reason "<one sentence>" [--of <id>] --as <po>`);
    if ((opts.kind === 'duplicate') !== (opts.of !== undefined)) throw new Error('--of <id> names the task a duplicate repeats; it goes with --kind duplicate and with no other kind');
    let form;
    const res = write(opts, actor, (model, files) => {
      form = quotesForm(model);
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
    if (!opts.json && !opts.out) out('stdout', `next: to bring ${ids.length > 1 ? 'them' : 'it'} back at the stage ${ids.length > 1 ? 'each' : 'it'} had: hb task reopen ${ids.join(' ')} --channel "${form === 'summary' ? CHANNEL_SUMMARY : "<the PO's words and where>"}" --as ${actor.id}\n`);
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

  accept(opts) {
    if (opts.batch !== undefined) return acceptBatch(opts);
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    const expected = { version: opts.expectVersion, verify: opts.expectVerify, integrated: opts.expectIntegrated };
    const bound = expected.version !== undefined || expected.verify !== undefined || expected.integrated !== undefined;
    if (bound && (!expected.version || !expected.verify)) throw new Error('a bound accept needs --expect-version and --expect-verify; --expect-integrated is optional');
    if (expected.integrated !== undefined && !/^[0-9a-f]{40}$/.test(expected.integrated)) throw new Error('--expect-integrated must be a full 40-character commit id');
    const said = chatWords(opts);
    const channel = opts.channel ?? said?.source;
    let same = null;
    const res = write(opts, actor, (model) => {
      const { receipt, note } = judgeAccept(model, actor, { id, expected: bound ? expected : null, said, channel, scope: opts.scope, residuals: opts.residuals });
      same = note;
      return receipt && { message: `Owner accepts ${id}`, changes: [receipt] };
    });
    if (same) out('stderr', `note: ${same}\n`);
    // Read at the commit this write made, not the tracking ref another fetch may have moved since (DH-1864).
    const at = { ...opts, _: [id], [LEDGER_COMMIT]: res.commit };
    commands.status(at);
    const accepted = load(at);
    printNext(opts, [id], actor, accepted);
    const short = shortOfDone(accepted.derived(id));
    if (short) throw new Error(short);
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
    let owed;
    const res = write(opts, actor, (model) => {
      chatLimits(model, id, actor, said, 'owner', 'reject');
      decides(model, id, decider({ actor, said }), ['owner'], 'reject');
      const t = task(model, id);
      ({ owed } = model.derived(id).open);
      return { message: `Owner rejects ${id}`, changes: [newReceipt('owner-decision', id, { outcome: 'reject', returnTo: opts.to, reason: opts.reason, channel: opts.channel ?? said?.source, ...ownerInForce(model, t), ...(said && { said }) }, actor, 'owner')] };
    });
    out('stderr', takenBack(id, owed, res.after));
    commands.status({ ...opts, _: [id], noFetch: true });
    printNext(opts, [id], actor);
  },
  handover(opts) {
    const actor = makeActor(opts, call.env);
    const open = isOpenSelection(opts._);
    const invalid = (message) => refuse(message + (open ? '. Preview again with hb task handover open --authorization FILE --as AGENT --dry-run' : ''));
    if (!open && (opts._.includes('open') || opts.confirm !== undefined)) throw refuse('only handover open takes --confirm, and open must be the only selector');
    if (open && (opts.dryRun ? opts.confirm !== undefined : !opts.confirm)) throw invalid('use either --dry-run or --confirm TOKEN');
    let authorization;
    try { authorization = readJson(opts.authorization, 'authorization'); }
    catch (error) {
      // JSON.parse can quote part of the private decision in its diagnostic.
      if (!open) throw error;
      throw invalid(error.code ? error.message : '--authorization needs a valid JSON file');
    }
    const problems = authorizationProblems(authorization);
    if (problems.length) throw invalid(problems.join('; '));
    if (open !== isOpenSelection(authorization.tasks)) throw invalid('handover open requires tasks: ["open"] in the authorization and vice versa');
    if (actor.kind !== 'agent' || actor.id !== authorization.delegate) throw invalid('only the appointed agent records its own handover');
    let selection = null;
    const request = handoverRequest(authorization, opts._);
    const statement = authorizationStatement(authorization);
    const res = write(opts, actor, (model) => {
      // Retrying an already committed request is a no-op, including after another task was created.
      const recorded = [...model.receipts.values()].flat().find((r) => r.type === 'handover'
        && !validateReceipt(r).length && authorizationStatement(r.authorization) === statement
        && countedReceipts(model, r.task).valid.some((v) => v.file === r.file));
      if (recorded) {
        if (recorded.request !== request) throw invalid('this owner statement already has a frozen selection and roles; use the original request, or a new decision of the owner with its own words or summary and source');
        if (open && recorded.confirmation !== opts.confirm) throw invalid('handover already recorded, use its original confirmation or a new owner decision');
        // A receipt that names a stored list is compared by its list and revision, an inline one by its whole selection.
        const { list, ledger } = recorded.selection, frozen = canonical(recorded.selection);
        const same = list === undefined ? (r) => canonical(r.selection) === frozen : (r) => r.selection.list === list && r.selection.ledger === ledger;
        const tasks = list === undefined ? recorded.selection.tasks : recordTasks(list, model.handoverLists.get(list))?.tasks ?? [];
        const missing = tasks.filter((id) => !model.tasks.has(id) || !countedReceipts(model, id).valid.some((r) =>
          r.type === 'handover' && r.request === request && same(r) && (!open || r.confirmation === opts.confirm && r.commit === recorded.commit)));
        if (missing.length) throw invalid('handover has missing or ineffective evidence for ' + missing.join(', ') + '; nothing recorded; inspect the frozen batch without recreating historical appointments');
        selection = { ...recorded.selection, tasks }; return null;
      }
      const form = quotesProblem(model, authorizationForm(authorization));
      if (form) throw invalid(form);
      // Recompute open on every CAS attempt. Explicit lists and * retain the first attempt's selection.
      if (open && model.taskErrors.length) throw invalid(model.taskErrors.join('\n'));
      const review = open && reviewOpen(model, request);
      if (open && !opts.dryRun && review.token !== opts.confirm) throw invalid('invalid confirmation or changed open tasks');
      selection = open ? review.selection : selection ?? freezeSelection(model, opts._);
      const record = open ? review.record : selection.requested[0] === '*' ? selectionRecord(selection.tasks) : null;
      if (record) selection.list = record.hash;
      for (const id of selection.tasks) {
        const t = withOwner(model, task(model, id));
        if (!open && !authorization.tasks.includes('*') && !authorization.tasks.includes(id)) throw refuse('owner authorization does not cover ' + id + '; nothing recorded');
        if (!handoverAuthority(roleReceipts(model, t), t, authorization)) throw invalid('owner authorization for ' + id + ' does not name its human owner; nothing recorded');
      }
      const receipts = selection.tasks.map((id) => newReceipt(handoverType(authorization), id, {
        scope: id, authorization, selection: record ? { ...selection, tasks: [id] } : selection, request,
        ...(open && { confirmation: review.token }),
      }, actor, 'appointee'));
      // A list already on the ledger under its hash is reused; one whose text does not match makes the receipts not count.
      const changes = record && !model.handoverLists.has(record.hash) ? [...receipts, [record.path, record.text]] : receipts;
      const plan = { message: 'Owner-authorized handover of ' + (open ? selection.tasks.length + ' open tasks' : selection.tasks.join(', ')) + ' to ' + actor.id, changes, check: (after) => {
        for (const [file, text] of receipts) {
          const id = JSON.parse(text).task;
          if (!countedReceipts(after, id).valid.some((r) => r.file === file)) throw refuse('handover of ' + id + ' did not count; nothing recorded');
          const beforeState = model.derived(id), afterState = after.derived(id);
          const changed = ['stage', 'condition', 'version'].filter((key) => beforeState[key] !== afterState[key]);
          if (open && canonical(beforeState.claim) !== canonical(afterState.claim)) changed.push('claim');
          if (changed.length) throw refuse('handover of ' + id + ' would change ' + changed.join(', ') + '; nothing recorded');
        }
        if (open && opts.dryRun) plan.preview = openPreview(model, after, review, authorization);
      } };
      return plan;
    });
    if (open && opts.dryRun) return print(opts, res, openPreviewText);
    // Recorded either way; a result that leaves no one able to build (DH-2153) or to land (DH-2564) is named at once.
    const after = res.after ?? load({ ...opts, noFetch: true });
    const buildSplit = buildSplits(after, selection.tasks), { landingGap, landingUnknown } = landingGaps(after, openTasks(after));
    print(opts, { ledger: res.commit, selection, delegate: actor.id, roles: authorization.roles, unchanged: res.unchanged, buildSplit, landingGap, landingUnknown }, (res.unchanged ? 'handover already recorded for ' : 'recorded task-bound handover for ') + selection.tasks.join(', ') + ' to ' + actor.id);
    for (const g of buildSplit) out('stderr', `${splitWarning(g)}\n`);
    for (const g of landingGap) out('stderr', `warning: ${gapText(g)}\n`);
    for (const u of landingUnknown) out('stderr', `note: ${unknownText(u)}\n`);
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
    // A person's delegation recorded from the chat (DH-1115), with DH-1114's limits; for * the words (or summary) or source name the delegate.
    const said = chatWords(opts);
    let receipt = null, tasks = [];
    write(opts, actor, (model) => {
      let holder = '';
      chatForm(model, said);
      if (scope !== '*') {
        const t = task(model, scope);
        chatLimits(model, scope, actor, said);
        holder = holderOf(model, t, role);
        if (said && said.person !== holder) throw refuse(`limit (b): ${said.person} may not delegate the ${role} role of ${scope}; only its holder (${holder || 'unset'}) may; nothing recorded`);
      } else if (said && !namesDelegate(said, opts.delegate)) throw refuse(`the delegate ${opts.delegate} is not named in the ${said.summary === undefined ? 'words' : 'summary'} or source: a delegation for every task recorded from a person's ${said.summary === undefined ? 'words' : 'decision'} names the one it is given to, by its id or its name after the colon; nothing recorded`);
      receipt = newReceipt('delegation', scope === '*' ? '*' : scope, { role, delegate: opts.delegate, scope, channel: opts.channel ?? said?.source, ...(said && { said }) }, actor, role);
      return { message: `delegation ${scope}`, changes: [receipt], check: (after) => {
        tasks = [...after.tasks.values()].filter((t) => {
          if (scope !== '*' && t.id !== scope) return false;
          const authority = roleReceipts(after, t), recorded = authority.find((r) => r.file === receipt[0]);
          return recorded && delegationHolds(authority, recorded, role, { id: opts.delegate }, withOwner(after, t));
        }).map((t) => t.id).sort(idOrder);
        // A delegation recorded from the chat that grants nothing would still read as the person's decision, so it is refused.
        if (said && !tasks.length) throw refuse(`${scope === '*' ? `limits (a) and (b): the delegation would count on no task: ${actor.id} holds the coordinator role on no task where ${said.person} holds the ${role} role` : `limit (a): the delegation would count on no task: ${actor.id} holds no coordinator role on ${scope} by the receipts before it`}; nothing recorded`);
        // DH-2200: one that grants nothing is refused, except a person's * delegation, which counts once they hold the role.
        if (!tasks.length && !(actor.kind === 'human' && scope === '*')) throw refuse(grantsNothing(scope, role, actor, opts.delegate, holder, quotesForm(model)));
      } };
    });
    const effective = tasks.length > 0;
    const shown = tasks.length > 10 ? `${tasks.slice(0, 10).join(', ')} and ${tasks.length - 10} more` : tasks.join(', ');
    print(opts, { id: scope, type: 'delegation', effective, tasks }, effective
      ? `recorded delegation for ${scope}: effective, ${opts.delegate} acts as ${role} on ${shown}${scope === '*' ? ' (applies only to the tasks where the delegating person holds the role)' : ''}`
      : `recorded delegation for ${scope}: it counts on no current task, only on the tasks where ${actor.id} comes to hold the ${role} role`);
  },
};
