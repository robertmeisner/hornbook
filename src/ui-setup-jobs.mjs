// DH-1752: the Setup view's "How your work runs" part as pure functions: the profile runs use, each job's provider, model
// and effort, the account or key it signs in with, its ready or problem sign, and the problems in plain sentences. The
// caller passes the run journal's rows, doctor's profile roster, the release's provider profiles, the release record and
// the UI process environment; nothing here reads a file or a credential value.
import { DEEPSEEK, ambientKey, onDeepseek } from './models.mjs';

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const text = (v) => (typeof v === 'string' ? v : '');

// Each job a person names and the workflow step that does it.
export const JOBS = [
  ['Building', 'hornbook-task', 'implement'],
  ['Reviewing', 'hornbook-task', 'review'],
  ['Fixing', 'hornbook-task', 'fix'],
  ['Grooming', 'hornbook-groom', 'draft'],
  ['Settling findings', 'hornbook-adjudicate', 'propose'],
];

// DH-1565: one profile route's readiness. An API key is read from the UI process itself, since a stored doctor result
// may come from a process with another environment.
export function readiness(r, env) {
  if (r.mode === 'api-key') return typeof env[r.reference] === 'string' && env[r.reference] !== '' ? 'ready' : 'unavailable';
  return r.state === 'ready' || r.state === 'unavailable' ? r.state : 'unverified';
}

// The profile runs use: the newest journal row that names one; else the roster's default when runs can select one;
// else null, and runs use the release's own mapping.
export function profileInUse(rows, roster) {
  let id = '';
  for (const row of rows ?? []) if (text(obj(obj(row).profile).id)) id = row.profile.id;
  if (id) return { id, from: 'journal' };
  const r = obj(roster);
  return r.status === 'ok' && r.selectable === true && text(r.default) ? { id: r.default, from: 'default' } : null;
}

const isPick = (p) => text(obj(p).provider) && text(obj(p).model);
const fields = (p) => ({ provider: p.provider, model: p.model, effort: p.effort, ...(text(p.key) && { key: p.key }) });

// A step's pick: the profile's own mapping, else the release record's mapping, else the release default.
export function pickOf(workflow, step, { profile, release }) {
  const own = obj(obj(obj(profile).models)[workflow])[step];
  if (isPick(own)) return { ...fields(own), from: 'profile' };
  const archon = obj(obj(release).archon);
  const mapped = obj(obj(archon.models)[workflow])[step];
  if (isPick(mapped)) return { ...fields(mapped), from: 'release' };
  return { provider: archon.provider, model: archon.model, effort: archon.effort, from: 'default' };
}

const SIGN = { ready: 'ready', unavailable: 'problem', unverified: 'unknown' };
const ACCOUNT_SIGN = { 'signed in': 'ready', 'signed out': 'problem', 'being computed': 'computing' };

// How a job signs in. With a profile in use whose roster entry has a route for the pick's provider, that route decides
// (the same readiness rule as the Run profiles table); otherwise a key the pick needs, or the provider's usual account.
function signInOf(pick, { routes, env, accounts, modelSource, pending }) {
  const route = routes.find((r) => r.provider === pick.provider);
  if (route) {
    const kind = route.mode === 'api-key' ? 'key' : route.mode === 'keyless' ? 'keyless' : 'account';
    const label = kind === 'key' ? 'key' : kind === 'keyless' ? `${pick.provider} ${text(route.vendor)}, no key`.trim() : `${pick.provider} account`;
    return { signIn: { kind, provider: pick.provider, reference: text(route.reference), label }, sign: pending ? 'computing' : SIGN[readiness(route, env)] };
  }
  const key = text(pick.key) || (onDeepseek({ provider: pick.provider, model: text(pick.model) }) ? DEEPSEEK.key : pick.provider === 'claude' ? ambientKey(modelSource) : '');
  if (key) {
    const set = typeof env[key] === 'string' && env[key] !== '';
    return { signIn: { kind: 'key', provider: pick.provider, reference: key, label: 'key' }, sign: set ? 'ready' : 'problem' };
  }
  const state = pending ? 'being computed' : accounts(pick.provider);
  return { signIn: { kind: 'account', provider: pick.provider, reference: '', label: `${pick.provider} account` }, sign: ACCOUNT_SIGN[state] ?? 'unknown' };
}

const and = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
// What is wrong with one route, and what to do about it.
function trouble({ kind, provider, reference }) {
  if (kind === 'key') return [`the key ${reference} is not set`, `Set ${reference} where hb runs.`];
  if (kind === 'keyless') return [`the ${provider} runtime does not answer`, `Check that the ${provider} command runs.`];
  return [`the ${provider} account${reference ? ` at ${reference}` : ''} is signed out`, `Sign it in before the next run.`];
}
const ROUTE_DOWN = { 'api-key': (r) => `its key ${r.reference} is not set`, keyless: (r) => `its ${r.provider} runtime does not answer` };
const FIX = { 'api-key': (r) => `set ${r.reference} where hb runs`, keyless: (r) => `check that the ${r.provider} command runs` };

// The problems, each a plain sentence with what to do: a default profile runs do not use that cannot run, a profile in
// use the release does not hold, and each sign-in that stops a job.
function problemsOf({ inUse, roster, held, jobs, env }) {
  const out = [];
  const r = obj(roster);
  const def = list(r.profiles).map(obj).find((p) => p.id === r.default);
  if (inUse?.from === 'journal' && def && inUse.id !== def.id && r.selectable === true) {
    const down = list(def.routes).map(obj).find((x) => readiness(x, env) === 'unavailable');
    if (down) {
      const why = (ROUTE_DOWN[down.mode] ?? ((x) => `its ${x.provider} account at ${x.reference} is signed out`))(down);
      const fix = (FIX[down.mode] ?? (() => `sign in its ${down.provider} account`))(down);
      out.push(`The default profile ${def.id} cannot run: ${why}. Runs use ${inUse.id}. To run on ${def.id}, ${fix}.`);
    }
  }
  if (inUse && held === false) out.push(`Runs use the profile ${inUse.id}, which the active release does not hold, so the jobs show the release's own mapping. Start runs with a profile the release holds.`);
  const byRoute = new Map();
  for (const j of jobs.filter((x) => x.sign === 'problem')) {
    const k = JSON.stringify([j.signIn.kind, j.signIn.provider, j.signIn.reference]);
    byRoute.set(k, [...(byRoute.get(k) ?? []), j]);
  }
  for (const group of byRoute.values()) {
    const [what, fix] = trouble(group[0].signIn);
    out.push(`${and(group.map((j) => j.job))} cannot run: ${what}. ${fix}`);
  }
  return out;
}

// The part's facts: `rows` are the run journal's rows, oldest first; `roster` is doctor's profiles value; `profiles` the
// release's provider-profiles.json profiles (null when the release has none); `accounts(provider)` the usual account's
// state ('signed in', 'signed out', 'being computed' or 'unknown'); `pending` is true while doctor is being computed.
export function howWorkRuns({ rows = [], roster, profiles, release, env = {}, accounts = () => 'unknown', pending = false }) {
  const inUse = profileInUse(rows, roster);
  const profile = inUse ? list(profiles).map(obj).find((p) => p.id === inUse.id) ?? null : null;
  const held = inUse && Array.isArray(profiles) ? Boolean(profile) : null;
  const routes = inUse ? list(list(obj(roster).profiles).map(obj).find((p) => p.id === inUse.id)?.routes).map(obj) : [];
  const modelSource = obj(obj(release).archon).modelSource;
  const jobs = JOBS.map(([job, workflow, step]) => {
    const pick = pickOf(workflow, step, { profile, release });
    return { job, workflow, step, ...pick, ...signInOf(pick, { routes, env, accounts, modelSource, pending }) };
  });
  return { inUse, profile, jobs, problems: pending ? [] : problemsOf({ inUse, roster, held, jobs, env }) };
}
