// The ordered successor of a quota-stopped run (DH-1173): which later allowed provider profile may continue it. Pure apart
// from an injected account resolver and canonical-path lookup; nothing here launches, reads Archon or writes a file. The
// launch, custody and reconciliation parts of the handoff build on this choice and are not decided here.
//
// An answer is { profile, exhausted } for a chosen profile or { held } with the reason there is none, never a guess. The
// caller carries `tried` (profile ids) and `exhausted` (pool keys) forward from every earlier attempt of the chain.
import fs from 'node:fs';

// What identifies the quota pool behind one account route. The provider's own non-secret account id is the proof; a
// canonical folder path additionally exposes two references to the same login folder. A route name, an environment
// variable name or a profile id alone proves nothing, so a route with no account id has no pool and the caller holds.
export function poolKeys(provider, route, realpath = (p) => fs.realpathSync(p)) {
  if (!provider || !route?.accountId) return null;
  const keys = [`${provider}:${route.accountId}`];
  if (route.mode === 'config-dir' && route.reference) {
    try { keys.push(`${provider}:path:${realpath(route.reference)}`); } catch { /* an unreadable folder adds no key; the account id still holds */ }
  }
  return keys;
}

// A failed run the engine still lists as resumable keeps its recovery, with or without a reset: the engine's own record of
// a wait, or its explicit resumable flag. Anything less is a plain ended run.
export const resumableFailure = (detail) => detail?.metadata?.resumable === true || (detail?.metadata?.wait != null && typeof detail.metadata.wait === 'object');

const efforts = (profile, workflow) => JSON.stringify(profile.efforts?.[workflow] ?? null);

// Choose the first later allowed profile that can continue `workflow` after the stop described by `entry`.
//   roster     the verified release roster: { failover, profiles } in allowed order (profiles carry modelClass, efforts,
//              models, variants)
//   source     the profile id the stopped run was launched with
//   entry      the complete typed DH-1172 occurrence: its steps name the provider and account route of each exhausted step
//   tried      profile ids earlier attempts of the chain used (the source is added)
//   exhausted  pool keys earlier occurrences of the chain proved exhausted
//   resolve    (id, profile) => the profile's non-secret account routes, throwing when one is not ready
export function selectSuccessor({ roster, workflow, source, entry, tried = [], exhausted = [], resolve, realpath }) {
  if (roster?.failover !== true) return { held: 'the verified roster does not opt in to failover (providerProfiles.failover is not true)' };
  const profiles = roster.profiles ?? [];
  const at = profiles.findIndex((p) => p.id === source);
  if (at < 0) return { held: `the source profile ${JSON.stringify(source)} is not in the verified roster` };
  const from = profiles[at];
  if (!entry?.complete || !entry.steps?.length) return { held: 'the quota occurrence is not a complete typed record, so its cause is unproved' };
  if (!from.modelClass) return { held: `profile ${source} declares no modelClass, so a same-class successor cannot be proved` };
  const pools = new Set(exhausted);
  for (const step of entry.steps) {
    const keys = poolKeys(step.provider, step.route, realpath);
    if (!keys) return { held: `the exhausted route of step ${step.step} names no account id, so its quota pool is unproved` };
    keys.forEach((k) => pools.add(k));
  }
  const used = new Set([...tried, source]);
  const skipped = [];
  for (const candidate of profiles.slice(at + 1)) {
    if (used.has(candidate.id)) { skipped.push(`${candidate.id}: already tried`); continue; }
    if (candidate.modelClass !== from.modelClass) { skipped.push(`${candidate.id}: another model class`); continue; }
    if (efforts(candidate, workflow) !== efforts(from, workflow) || candidate.efforts?.[workflow] === undefined) { skipped.push(`${candidate.id}: another per-step effort`); continue; }
    if (typeof candidate.variants?.[workflow] !== 'string') { skipped.push(`${candidate.id}: no ${workflow} variant`); continue; }
    let routes;
    try { routes = resolve(candidate.id, candidate); } catch (e) { skipped.push(`${candidate.id}: not ready (${e.message})`); continue; }
    const steps = Object.values(candidate.models?.[workflow] ?? {});
    let shared = null;
    for (const { provider } of steps) {
      const found = routes.filter((r) => r.provider === provider);
      const keys = found.length === 1 ? poolKeys(provider, found[0], realpath) : null;
      if (!keys) return { held: `profile ${candidate.id} has no single provable ${provider} account, so its quota pool is unproved` };
      if (keys.some((k) => pools.has(k))) shared = provider;
    }
    if (shared) { skipped.push(`${candidate.id}: uses an exhausted ${shared} quota pool`); continue; }
    return { profile: candidate.id, exhausted: [...pools], tried: [...used], skipped };
  }
  return { held: `no later allowed profile can continue ${workflow} (${skipped.join('; ') || 'none is listed after the source'})`, skipped };
}

// ---- Custody, handoff journal and the orchestrator (DH-1173) ------------------------------------------------------
//
// Journal rows in the project's runs.jsonl (run = the source run, always):
//   { run, quotaCustody: { occurrence, state: 'held' | 'proved' | 'released', by?, reason? }, at }
//       hb's durable custody claim on a source whose quota stop ended it. While it is `held`, no hb entry point continues,
//       adopts or settles the source. `proved` is written once the engine's terminal evidence and the absence of another
//       writer are established; it lets ordinary settlement run. `released` is the owner's explicit give-back.
//   { run, quotaHandoff: { occurrence, intent, state: 'intent' | 'started' | 'held', ... }, at }
//       The attempt to continue the occurrence on a successor: durable intent before spawn, the bound successor after.
// The successor's own launch row carries `quotaSource: { run, occurrence, intent, tried, exhausted }`, which is what a
// later observer binds to and what the next occurrence of the chain reads its tried profiles and exhausted pools from.
import { quotaStopsOf } from './quota-stop.mjs';
import { randomUUID, createHash } from 'node:crypto';

const last = (rows, run, key) => rows.findLast((r) => r?.run === run && r[key] && typeof r[key] === 'object');
export const custodyOf = (rows, run) => last(rows, run, 'quotaCustody')?.quotaCustody ?? null;

// The reason an hb entry point must not continue, adopt or settle `run`, or null. Failover has to be opted in by the roster
// in force now: withdrawing it ends the claim, and nothing here ever holds a run that never opted in.
export function custodyHold(rows, run, { failover }) {
  const claim = custodyOf(rows, run);
  if (!claim || failover !== true || claim.state === 'released') return null;
  const continued = handoffsOf(rows, run).find((h) => h.state === 'started');
  if (continued) return `run ${run} was continued by run ${continued.successor} after its quota stop (${claim.occurrence}); it is not continued, adopted or answered again`;
  return `run ${run} is held in hb custody after its quota stop (${claim.occurrence}) so another account can continue its saved work; it is not continued, adopted, answered or settled by hb until hb run --handoff ${run} proves it safe, or the owner gives custody back with hb run --handoff ${run} --as <actor> --release-custody`;
}
// Settlement waits only while custody is unproved; once proved, ordinary recording preserves the work.
export const settlementHold = (rows, run, { failover }) => (custodyOf(rows, run)?.state === 'held' ? custodyHold(rows, run, { failover }) : null);

// Every handoff row of the run, folded into one record per intent in written order.
export function handoffsOf(rows, run, occurrence) {
  const byIntent = new Map();
  for (const row of rows) {
    const h = row?.run === run && row.quotaHandoff;
    if (!h || typeof h !== 'object' || (occurrence && h.occurrence !== occurrence)) continue;
    const key = h.intent ?? `held:${h.reason}`;
    byIntent.set(key, { ...(byIntent.get(key) ?? {}), ...h, state: h.state === 'held' && byIntent.get(key)?.state === 'started' ? 'started' : h.state });
  }
  return [...byIntent.values()];
}

// The successor launch rows that carry this intent: the journal's side of the binding.
export function launchesOf(rows, intent) {
  return rows.filter((r) => typeof r?.run === 'string' && (r.quotaSource?.intent === intent || r.deliveryLaunch?.quotaSource?.intent === intent));
}

// Tried profiles and exhausted pools an earlier link of the chain carried, from the source's own launch row.
export function chainOf(rows, run) {
  const row = rows.find((r) => r?.run === run && (r.quotaSource || r.deliveryLaunch?.quotaSource));
  const link = row?.quotaSource ?? row?.deliveryLaunch?.quotaSource ?? null;
  return { tried: [...(link?.tried ?? [])], exhausted: [...(link?.exhausted ?? [])], from: link?.run ?? null };
}

// What a successor must reproduce. A build keeps the original claim and baseline; the other managed workflows keep their
// recorded input. `source` is the facts the production reader gathers from the source's launch proof and engine row.
export function bindingOf({ workflow, task, message, proof, subject, target }) {
  const digest = (text) => createHash('sha256').update(String(text ?? '').trim()).digest('hex');
  if (workflow === 'hornbook-task') return { kind: 'build', task, claimBaseline: proof?.claimBaseline ?? null, claimReceipt: proof?.claimReceipt ?? null, baseline: proof?.baseline ?? null, taskBranch: proof?.taskBranch ?? null };
  if (workflow === 'hornbook-groom') return { kind: 'groom', task, input: digest(message) };
  if (workflow === 'hornbook-adjudicate') return { kind: 'adjudicate', task, subject: subject ?? null, input: digest(message) };
  if (workflow === 'hornbook-recheck') return { kind: 'recheck', task, subject: subject ?? null, target: target ?? null, input: digest(message) };
  if (workflow === 'hornbook-tryout') return { kind: 'tryout', task, input: digest(message) };
  return null;
}

// The successor's actual start against the binding. `started` carries the same fields read from the successor's launch
// proof, plus for a build the preserved head and whether the successor's cut contains it.
export function verifyStart(binding, started, { preservedHead = null, contains = () => null } = {}) {
  if (!binding || !started) return ['the successor start is not readable'];
  const problems = [];
  const same = (field) => { if (binding[field] !== started[field]) problems.push(`${field} differs (source ${JSON.stringify(binding[field])}, successor ${JSON.stringify(started[field])})`); };
  if (binding.kind !== started.kind) return [`workflow kind differs (${binding.kind} against ${started.kind})`];
  same('task');
  if (binding.kind === 'build') {
    ['claimBaseline', 'claimReceipt', 'taskBranch'].forEach(same);
    if (preservedHead && contains(preservedHead, started.baseline) !== true) problems.push(`the successor's tree at ${started.baseline ?? 'no baseline'} does not contain the preserved work ${preservedHead}`);
  } else {
    ['input', 'subject', 'target'].filter((f) => f in binding).forEach(same);
  }
  return problems;
}

// One attempt to continue an occurrence. Every effect is injected, so the same function is the pump's, the deliver's and
// hb run --handoff's, and a test drives it without Archon. Returns { state, ... } and never throws for a hold.
//   io.rows()                  the journal rows
//   io.append(row)             write one durable journal row
//   io.locked(fn)              runs fn under the source run's record lock
//   io.reserve()               takes the project launch lock; returns release() or throws when held
//   io.facts()                 { status, resumable, pause, workflow, task, profile, roster, release, binding, other: [...] }
//   io.revalidate(facts)       the same facts read again under the reservation: { problems: [...] }
//   io.admit()                 null or a refusal string: authority, free slot or typed admission for this caller
//   io.resolve / io.realpath   account resolution for selectSuccessor
//   io.settle()                the ordinary settlement of the proved source: { preserved, head?, held? }
//   io.noStart(intent)         true only when the exact launch is proved never to have started
//   io.launch({ profile, source }) starts the successor; resolves { run } or throws (error.noStart marks a refusal before spawn)
//   io.started(run)            the successor's launch facts read back: the shape verifyStart compares
export async function handoffQuota(run, io, { now = () => new Date().toISOString() } = {}) {
  return io.locked(async () => {
    const said = (state, reason, extra = {}) => ({ state, reason, ...extra });
    const note = (h) => io.append({ run, quotaHandoff: h, at: now() });
    let rows = io.rows();
    const history = quotaStopsOf(rows, run);
    const entry = history.findLast((h) => h.complete && String(h.occurrence).startsWith('failed:'));
    if (!entry) return said('held', 'the run has no complete typed failed quota occurrence (a live or resumable pause keeps its own recovery)');
    const done = handoffsOf(rows, run, entry.occurrence);
    const started = done.find((h) => h.state === 'started');
    if (started) return said('started', `occurrence ${entry.occurrence} was already continued by run ${started.successor}`, { successor: started.successor, intent: started.intent });
    // An intent with no bound successor is reconciled before anything else: bound when the journal shows its launch,
    // retryable only when the launch is proved never to have started, otherwise the occurrence stays held.
    for (const open of done.filter((h) => h.state === 'intent')) {
      const bound = launchesOf(rows, open.intent).find((r) => r.run);
      if (bound) { note({ occurrence: entry.occurrence, intent: open.intent, state: 'started', successor: bound.run, profile: open.profile }); return said('started', 'recovered the binding of an interrupted launch', { successor: bound.run, intent: open.intent }); }
      if (await io.noStart(open.intent) !== true) return said('held', `launch attempt ${open.intent} on profile ${open.profile} may still register; no automatic retry of occurrence ${entry.occurrence} until it is reconciled`, { intent: open.intent });
      note({ occurrence: entry.occurrence, intent: open.intent, state: 'held', noStart: true, reason: 'the launch is proved never to have started' });
      rows = io.rows();
    }
    const facts = io.facts();
    if (facts.status !== 'failed' || facts.pause || facts.resumable) return said('held', `run ${run} is ${facts.pause ? 'at a live quota pause' : facts.resumable ? 'a resumable failure' : facts.status}; it keeps its own recovery and is not taken over`);
    if (facts.other?.length) return said('held', `another unresolved stop also blocks the run: ${facts.other.join('; ')}`);
    if (!facts.binding) return said('held', `${facts.workflow} runs are not continued automatically`);
    const chain = chainOf(rows, run);
    const choice = selectSuccessor({ roster: facts.roster, workflow: facts.workflow, source: facts.profile, entry, tried: chain.tried, exhausted: chain.exhausted, resolve: io.resolve, realpath: io.realpath });
    if (choice.held) return said('held', choice.held);
    // Custody comes first: a claim written now makes every hb entry point refuse the source before the proof is read.
    if (!custodyOf(rows, run) || custodyOf(rows, run).occurrence !== entry.occurrence) io.append({ run, quotaCustody: { occurrence: entry.occurrence, state: 'held' }, at: now() });
    const denied = await io.admit();
    if (denied) return said('held', denied);
    let release;
    try { release = io.reserve(); } catch (e) { return said('held', `the project launch reservation is not free: ${e.message}`); }
    try {
      const again = io.revalidate(facts, choice);
      if (again.problems?.length) return said('held', `the launch inputs changed or cannot be proved: ${again.problems.join('; ')}`);
      if (custodyOf(io.rows(), run)?.state !== 'proved') io.append({ run, quotaCustody: { occurrence: entry.occurrence, state: 'proved' }, at: now() });
      const settled = await io.settle();
      if (!settled?.preserved) return said('held', `the saved work is not preserved: ${settled?.held ?? 'settlement reported nothing'}`);
      const intent = randomUUID();
      const record = { occurrence: entry.occurrence, intent, profile: choice.profile, from: facts.profile, tried: choice.tried, exhausted: choice.exhausted };
      note({ ...record, state: 'intent' });
      let launched;
      try { launched = await io.launch({ profile: choice.profile, source: { run, occurrence: entry.occurrence, intent, tried: choice.tried, exhausted: choice.exhausted }, preservedHead: settled.head ?? null }); }
      catch (e) {
        if (e.noStart === true || e.launchDeferred === true) { note({ occurrence: entry.occurrence, intent, state: 'held', noStart: true, reason: e.message }); return said('held', e.message, { intent, noStart: true }); }
        return said('held', `the launch is indeterminate (${e.message}); no automatic retry until it is reconciled`, { intent });
      }
      const bound = launched?.run ?? launchesOf(io.rows(), intent).find((r) => r.run)?.run;
      if (!bound) return said('held', `the launch ${intent} returned no run; no automatic retry until it is reconciled`, { intent });
      note({ ...record, state: 'started', successor: bound });
      const problems = verifyStart(facts.binding, io.started(bound), { preservedHead: settled.head ?? null, contains: io.contains });
      if (problems.length) return said('started', `successor ${bound} started but does not match the source binding: ${problems.join('; ')}`, { successor: bound, intent, problems });
      return said('started', `continued on profile ${choice.profile}`, { successor: bound, intent, profile: choice.profile, preservedHead: settled.head ?? null });
    } finally { release(); }
  });
}
