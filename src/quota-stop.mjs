// A verified provider usage-limit stop (DH-1172): what Archon's typed events say about a run that waits for, or failed on,
// an exhausted subscription, read from one `workflow get --verbose --events` answer. Pure: nothing here reads Archon or
// writes a file; src/run-stops.mjs reads, takes the run's record lock and records the one entry per occurrence this builds.
//
// Only `node_failed.data.provider_failure.class = quota_exhausted` counts. Prose, a transient rate limit, an auth, spend
// or operator stop, and a generic pause are never a quota signal, and the raw `evidence` text of a failure is never copied.
export const QUOTA_CLASS = 'quota_exhausted';
export const MAX_QUOTA_STEPS = 32;

const line = (value, limit) => (typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, limit) || null : null);
// Archon validates a reset as a datetime with an offset; anything else is unknown, never a guess.
const OFFSET_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
export const instant = (value) => {
  if (typeof value !== 'string' || !OFFSET_DATETIME.test(value)) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};
const stepOf = (event) => line(event.step_name ?? event.data?.node?.path ?? event.data?.node?.id, 200);

// The profile a run was launched with, corroborated by its two launch records (the host journal line and provenance.json).
// Neither: not a profiled run. Both and equal: the proof. One alone, or two that differ: unverified.
function launchProof(host, recorded) {
  if (!host && !recorded) return { profile: null, accounts: null, verified: true };
  if (host && recorded && host.id === recorded.id && host.variant === recorded.variant
      && JSON.stringify(host.accounts ?? []) === JSON.stringify(recorded.accounts ?? [])) {
    return { profile: { id: line(host.id, 100), variant: line(host.variant, 100) }, accounts: Array.isArray(host.accounts) ? host.accounts : [], verified: true };
  }
  return { profile: null, accounts: null, verified: false };
}

// The account behind a step: the one launch account of the step's bound provider, as non-secret references. A provider
// with no account, or two, is unknown.
function routeOf(proof, provider) {
  if (!proof.accounts || !provider) return null;
  const found = proof.accounts.filter((a) => a?.provider === provider);
  if (found.length !== 1) return null;
  const [{ mode, reference, accountId }] = found;
  return { mode: line(mode, 50), reference: line(reference, 300), accountId: line(accountId, 100) };
}

// The entry for the run's current pause or failed pass, or null when Archon's answer proves no quota stop.
//   detail   the status read taken just before: moving or changed evidence is not used
//   evidence the `--verbose --events` answer
//   launch   { host, recorded }: the profile the host journal and provenance.json record, each or null
export function quotaObservation({ run, detail, evidence, launch = {}, now = new Date().toISOString() }) {
  if (!evidence || evidence.id !== run || detail?.id !== run || evidence.status !== detail.status) return null;
  const state = evidence.status;
  if (state !== 'paused' && state !== 'failed') return null;
  if (evidence.truncated || evidence.has_more || evidence.next_page || evidence.next_cursor || !Array.isArray(evidence.events)) return null;
  let pause = null;
  if (state === 'paused') {
    const wait = evidence.metadata?.wait;
    if (wait?.kind !== 'quota' || typeof wait.pauseId !== 'string' || !wait.pauseId || detail.metadata?.wait?.pauseId !== wait.pauseId) return null;
    pause = { id: line(wait.pauseId, 200), node: line(wait.nodeId, 200), resumeAt: instant(wait.resumeAt), waitingSince: instant(wait.waitingSince) };
  }
  const events = evidence.events.filter((e) => e && typeof e === 'object' && e.workflow_run_id === run);
  // The current execution pass starts after the run's last resume; failures of an earlier pass are history.
  const pass = events.slice(events.findLastIndex((e) => e.event_type === 'workflow_resumed') + 1);
  let terminal = null;
  if (state === 'failed') {
    terminal = pass.findLast((e) => e.event_type === 'workflow_failed');
    if (typeof terminal?.id !== 'string' || !terminal.id) return null;
  }
  // A step's last outcome in the pass decides: a failure a later attempt completed is not a stop.
  const last = new Map();
  for (const event of pass) {
    const step = stepOf(event);
    if (step && (event.event_type === 'node_failed' || event.event_type === 'node_completed')) last.set(step, event);
  }
  const failed = [...last.entries()].filter(([, event]) => event.event_type === 'node_failed');
  const quota = failed.filter(([, event]) => event.data?.provider_failure?.class === QUOTA_CLASS && typeof event.id === 'string' && event.id);
  if (!quota.length) return null;
  const nodes = Array.isArray(evidence.nodes) ? evidence.nodes : [];
  const proof = launchProof(launch.host ?? null, launch.recorded ?? null);
  // Anything the pass shows beyond the quota failures leaves the observation unproven rather than absent.
  let complete = proof.verified && failed.length === quota.length && quota.length <= MAX_QUOTA_STEPS;
  if (terminal?.data?.exit_reason === 'outcome_unknown' || evidence.metadata?.stop_reason?.reason === 'outcome_unknown') complete = false;
  if (pause?.node && !quota.some(([step]) => step === pause.node)) complete = false;
  const steps = quota.slice(0, MAX_QUOTA_STEPS).map(([step, event]) => {
    const node = nodes.find((n) => (n?.execution?.path ?? n?.nodeId) === step || n?.nodeId === step);
    const bound = node?.execution?.runId === undefined || node.execution.runId === run ? node?.execution?.binding?.provider : null;
    const provider = line(bound, 50);
    const route = routeOf(proof, provider);
    if (!provider || (proof.profile && !route)) complete = false;
    return { step, provider, route, reset: instant(event.data.provider_failure.resetAt), eventId: line(event.id, 200) };
  });
  return {
    schema: 1, run, occurrence: state === 'paused' ? `pause:${pause.id}` : `failed:${line(terminal.id, 200)}`, state, complete,
    profile: proof.profile, pause, steps, observedAt: now,
  };
}

// The occurrences one run's journal rows recorded, in order, each once: a repeated observation never adds a second entry.
export function quotaStopsOf(rows, run) {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const entry = row?.quotaStop;
    if (row?.run !== run || entry?.run !== run || typeof entry.occurrence !== 'string' || seen.has(entry.occurrence)) continue;
    seen.add(entry.occurrence);
    out.push(entry);
  }
  return out;
}

// One plain line for the run's newest entry, for the check and wait output.
export function quotaLine(entry) {
  const reset = entry.steps.map((s) => s.reset).filter(Boolean).sort().at(-1);
  const where = entry.steps.map((s) => `${s.step} on ${s.provider ?? 'an unknown provider'}${s.route ? ` (${s.route.reference})` : ''}`).join(', ');
  return `quota: ${entry.state === 'paused' ? 'paused on' : 'failed on'} a provider usage limit at ${where}; ${reset ? `resets ${reset}` : 'reset unknown'}${entry.complete ? '' : '; incomplete'}`;
}
