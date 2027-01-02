// DH-1752: the Setup view's "How your work runs" part as pure functions: the profile runs use, each job's provider, model
// and effort, the account or key it signs in with and its ready or problem sign. DH-2883: it is also the one place that
// decides what the project's work needs now, and it returns each problem as an entry of the page's list of repairs. The
// caller passes the run journal's rows, doctor's profile roster, the release's provider profiles, the release record and
// the UI process environment; nothing here reads a file or a credential value.
import { accountProblem } from './profile-status.mjs';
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

const isSet = (env, key) => typeof env[key] === 'string' && env[key] !== '';

// How one profile route signs in, as a job's `signIn`.
function signInOfRoute(route, provider = text(route.provider)) {
  const kind = route.mode === 'api-key' ? 'key' : route.mode === 'keyless' ? 'keyless' : 'account';
  const label = kind === 'key' ? 'key' : kind === 'keyless' ? `${provider} ${text(route.vendor)}, no key`.trim() : `${provider} account`;
  const issue = accountProblem(route);
  return { kind, provider, reference: text(route.reference), label, ...(issue && { issue }) };
}

// How a step signs in. With a profile in use whose roster entry has a route for the pick's provider, that route decides
// (the same readiness rule as the Run profiles table); otherwise a key the pick needs, or the provider's usual account.
// `unread` names the providers the profile in use signs in to on routes doctor did not report.
function signInOf(pick, { routes, unread, env, accounts, modelSource, pending }) {
  const deepseek = onDeepseek({ provider: pick.provider, model: text(pick.model) });
  const provider = deepseek ? 'deepseek' : pick.provider;
  const route = routes.find((r) => r.provider === provider);
  if (route) return { signIn: signInOfRoute(route, pick.provider), sign: pending ? 'computing' : SIGN[readiness(route, env)] };
  const account = { kind: 'account', provider: pick.provider, reference: '', label: `${pick.provider} account` };
  if (!pending && unread.includes(provider)) return { signIn: account, sign: 'unknown' };
  const key = text(pick.key) || (deepseek ? DEEPSEEK.key : pick.provider === 'claude' ? ambientKey(modelSource) : '');
  // While doctor is being read the profile runs use, and so the need for a key, is not known yet.
  if (key) return { signIn: { kind: 'key', provider: pick.provider, reference: key, label: 'key' }, sign: isSet(env, key) ? 'ready' : pending ? 'computing' : 'problem' };
  return { signIn: account, sign: ACCOUNT_SIGN[pending ? 'being computed' : accounts(pick.provider)] ?? 'unknown' };
}

// One name per thing a sign-in needs: a key, a provider's runtime, or an account (the usual one has no reference).
export const needOf = ({ kind, provider, reference }) => (kind === 'key' ? `key:${reference}` : kind === 'keyless' ? `keyless:${provider}` : `account:${provider}:${reference}`);

export const routeNeed = (route) => needOf(signInOfRoute(route));

const and = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const FOLDER = { claude: ['claude auth login', 'CLAUDE_CONFIG_DIR'], codex: ['codex login', 'CODEX_HOME'] };
// What is wrong with one sign-in, and the step that repairs it.
function trouble({ kind, provider, reference, issue }, whose) {
  if (issue === 'unconfirmed') return [`${provider} is signed in, but hb cannot confirm the account`,
    'check the profile folder on the machine that runs the job, then repeat the workflow with --preflight'];
  if (issue === 'missing') return [`the ${provider} account folder is missing`, 'check the profile folder on the machine that runs the job'];
  if (kind === 'key') return [`${whose} key ${reference} is not set`, `set ${reference} where hb runs`];
  if (kind === 'keyless') return [`${whose} ${provider} runtime does not answer`, `check that the ${provider} command runs`];
  const [login, variable] = FOLDER[provider] ?? [];
  return [`${whose} ${provider} account${reference ? ` at ${reference}` : ''} is signed out`,
    !login ? 'sign it in before the next run' : reference ? `run ${login} with ${variable} set to ${reference}` : login];
}

// The problems, each `{ what, actor, step, kind, provider, reference }`: a profile in use the release does not hold, then
// each needed sign-in that does not work, worded by the jobs it stops, else the steps, else the profile.
function problemsOf({ inUse, held, needs }) {
  const out = [];
  if (inUse && held === false) out.push({ kind: 'profile', actor: 'agent', what: `Runs use the profile ${inUse.id}, which the active release does not hold, so the jobs show the release's own mapping`, step: 'start runs with a profile the release holds' });
  for (const { signIn, sign, jobs, steps, profile } of needs.values()) {
    if (sign !== 'problem') continue;
    const named = steps.length > 3 ? [...steps.slice(0, 2), `${steps.length - 2} more`] : steps;
    const who = jobs.length ? and(jobs) : steps.length ? `The step${steps.length > 1 ? 's' : ''} ${and(named)}` : `The ${profile === inUse?.id ? '' : 'default '}profile ${profile}`;
    const [why, step] = trouble(signIn, jobs.length || steps.length ? 'the' : 'its');
    const other = !jobs.length && !steps.length && inUse && profile !== inUse.id;
    out.push({ kind: signIn.kind, provider: signIn.provider, reference: signIn.reference, actor: 'person',
      what: `${who} cannot run: ${why}${other ? `. Runs use ${inUse.id}` : ''}`, step: other ? `to run on ${profile}, ${step}` : step });
  }
  return out;
}

// The part's facts: `rows` are the run journal's rows, oldest first; `roster` is doctor's profiles value; `profiles` the
// release's provider-profiles.json profiles (null when the release has none); `accounts(provider)` the usual account's
// state ('signed in', 'signed out', 'being computed' or 'unknown'); `pending` is true while doctor is being computed.
// DH-2883: `needs` is what the work needs now, by needOf's names: the sign-ins of every step of the mapping runs use, the
// routes of the profile in use and those of the default profile when runs can select it. It is empty while `pending`.
export function howWorkRuns({ rows = [], roster, profiles, release, env = {}, accounts = () => 'unknown', pending = false }) {
  const r = obj(roster);
  const inUse = profileInUse(rows, roster);
  const profile = inUse ? list(profiles).map(obj).find((p) => p.id === inUse.id) ?? null : null;
  const held = inUse && Array.isArray(profiles) ? Boolean(profile) : null;
  const routesOf = (id) => list(list(r.profiles).map(obj).find((p) => p.id === id)?.routes).map(obj);
  const routes = inUse ? routesOf(inUse.id) : [];
  const archon = obj(obj(release).archon);
  const at = { routes, unread: Object.keys(obj(profile?.accounts)), env, accounts, modelSource: archon.modelSource, pending };
  const lineOf = (workflow, step) => { const pick = pickOf(workflow, step, { profile, release }); return { workflow, step, ...pick, ...signInOf(pick, at) }; };
  const jobs = JOBS.map(([job, workflow, step]) => ({ job, ...lineOf(workflow, step) }));
  const needs = new Map();
  const need = (signIn, sign, who) => {
    const id = needOf(signIn);
    if (!needs.has(id)) needs.set(id, { signIn, sign, jobs: [], steps: [], profile: null });
    who(needs.get(id));
  };
  if (!pending && obj(release).archon) {
    for (const j of jobs) need(j.signIn, j.sign, (n) => n.jobs.push(j.job));
    const own = new Set(JOBS.map(([, workflow, step]) => `${workflow}.${step}`));
    for (const models of [archon.models, obj(profile).models]) for (const [workflow, steps] of Object.entries(obj(models))) for (const step of Object.keys(obj(steps))) {
      if (own.has(`${workflow}.${step}`)) continue;
      own.add(`${workflow}.${step}`);
      const line = lineOf(workflow, step);
      need(line.signIn, line.sign, (n) => n.steps.push(`${workflow}.${step}`));
    }
    const selectable = r.status === 'ok' && r.selectable === true && text(r.default);
    for (const id of new Set([inUse?.id, selectable].filter(Boolean))) for (const route of routesOf(id)) need(signInOfRoute(route), SIGN[readiness(route, env)], (n) => { n.profile ??= id; });
  }
  return { inUse, profile, jobs, needs, problems: problemsOf({ inUse, held, needs }) };
}
