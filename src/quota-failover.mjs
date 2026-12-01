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
